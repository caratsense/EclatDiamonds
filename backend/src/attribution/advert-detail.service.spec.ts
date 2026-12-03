import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthUser } from '../common/auth-user';
import { StoreScopeService } from '../common/store-scope.service';
import { AdvertDetailService } from './advert-detail.service';

/**
 * THE DRILL-DOWN IS A SECOND DOOR ONTO THE SAME ROWS, AND IT MUST BE LOCKED
 * THE SAME WAY.
 *
 * `ad-enquiry-counts.service.spec.ts` pinned the boundary around the ranking.
 * This panel reads the same `Conversation` rows for one advert — and reads
 * further into them than the ranking does, down to the customer's own first
 * message — so an unscoped drill-down would leak more than an unscoped ranking,
 * and would do it one advert at a time where nobody is adding the totals up.
 *
 * It also has to count over the SAME window and the SAME branches as the row it
 * opens from, which is why the predicate is shared from `ad-enquiry-counts.
 * service` rather than copied. These tests exercise the real `detail` with the
 * real StoreScopeService and capture the SQL it sends; no database is needed to
 * answer which branches reached the query and who may read an enquiry that
 * reached none.
 */

function capturingPrisma(responses: unknown[][] = [[]]) {
  const queries: Prisma.Sql[] = [];
  const queue = [...responses];
  const prisma = {
    $queryRaw: async (query: Prisma.Sql) => {
      queries.push(query);
      return queue.shift() ?? [];
    },
  };
  return { prisma, queries };
}

/** Meta is asked, and is entitled to say nothing. The panel still opens. */
const silentMeta = { resolve: async () => null };

/**
 * A metadata service that records every advert it was asked about.
 *
 * `resolve` is a Meta Graph call on a cache miss, and `adId` is a path
 * parameter — so WHETHER it is called is part of the contract, not an
 * implementation detail. See the abuse case in `AdvertDetailService`.
 */
function countingMeta() {
  const asked: string[] = [];
  return {
    asked,
    resolve: async (_organisationId: string, adId: string) => {
      asked.push(adId);
      return null;
    },
  };
}

const scope = new StoreScopeService(undefined as never);

function detail(prisma: unknown, meta: unknown = silentMeta): AdvertDetailService {
  return new AdvertDetailService(prisma as never, scope, meta as never);
}

function user(role: AuthUser['role'], storeIds: string[]): AuthUser {
  return {
    id: 'u1',
    name: 'Tester',
    email: 'tester@example.com',
    role,
    organisationId: 'org_eclat',
    storeIds,
    allStores: role === 'head_office',
  } as AuthUser;
}

const manager = user('store_manager', ['mumbai-bandra']);
const areaManager = user('area_manager', ['mumbai-bandra', 'mumbai-borivali']);
const headOffice = user('head_office', ['mumbai-bandra', 'mumbai-borivali', 'indore-ratnamani']);

const AD_ID = '120256795604450226';

/** The branch ids that reached the aggregate, in the order the SQL names them. */
function branchParams(query: Prisma.Sql): string[] {
  // organisationId, then the ad id, then `since`, then one per scoped branch.
  return query.values.slice(3) as string[];
}

/** Whether the aggregate admitted threads that reached no branch. */
function admitsUnrouted(query: Prisma.Sql): boolean {
  return /"storeId"\s+IS\s+NULL/.test(query.sql);
}

describe('AdvertDetailService scope', () => {
  it('asks only for the branches a store manager runs', async () => {
    const { prisma, queries } = capturingPrisma();
    const report = await detail(prisma).detail(manager, AD_ID);

    expect(queries).toHaveLength(1);
    expect(queries[0].values[0]).toBe('org_eclat');
    expect(queries[0].values[1]).toBe(AD_ID);
    expect(branchParams(queries[0])).toEqual(['mumbai-bandra']);
    expect(report.storeIds).toEqual(['mumbai-bandra']);
  });

  it('refuses a branch outside the caller, rather than widening to what they can see', async () => {
    const { prisma, queries } = capturingPrisma();
    await expect(
      detail(prisma).detail(manager, AD_ID, { storeId: 'mumbai-borivali' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Refused BEFORE the aggregate ran: a leak cannot be filtered out afterwards.
    expect(queries).toHaveLength(0);
  });

  it('narrows to the one branch an area manager picked, not to both of theirs', async () => {
    const { prisma, queries } = capturingPrisma();
    const report = await detail(prisma).detail(areaManager, AD_ID, {
      storeId: 'mumbai-borivali',
    });

    expect(branchParams(queries[0])).toEqual(['mumbai-borivali']);
    expect(report.storeIds).toEqual(['mumbai-borivali']);
  });

  it('admits enquiries that reached no branch for head office only', async () => {
    // The inbox's own rule (ConversationsService branchClause): a thread at no
    // branch belongs to nobody yet, so it fails closed to head office. Here it
    // matters twice over — the panel reads the customer's first message, not
    // just a count of it.
    const asHo = capturingPrisma();
    const hoReport = await detail(asHo.prisma).detail(headOffice, AD_ID);
    expect(admitsUnrouted(asHo.queries[0])).toBe(true);
    expect(hoReport.includesUnrouted).toBe(true);

    for (const person of [manager, areaManager]) {
      const asStaff = capturingPrisma();
      const report = await detail(asStaff.prisma).detail(person, AD_ID);
      expect(admitsUnrouted(asStaff.queries[0])).toBe(false);
      expect(report.includesUnrouted).toBe(false);
    }
  });

  it('drops the unrouted column once head office picks a branch', async () => {
    // A CHOSEN BRANCH MEANS THAT BRANCH (client, 28 Nov). Picking Bandra must
    // not add other people's strays to what Bandra is shown.
    const { prisma, queries } = capturingPrisma();
    const report = await detail(prisma).detail(headOffice, AD_ID, { storeId: 'mumbai-bandra' });

    expect(branchParams(queries[0])).toEqual(['mumbai-bandra']);
    expect(admitsUnrouted(queries[0])).toBe(false);
    expect(report.includesUnrouted).toBe(false);
  });

  it('treats "all" as the whole scope, not as a branch named all', async () => {
    const { prisma, queries } = capturingPrisma();
    const report = await detail(prisma).detail(headOffice, AD_ID, { storeId: 'all' });

    expect(branchParams(queries[0])).toHaveLength(3);
    expect(report.includesUnrouted).toBe(true);
  });

  it('reads nothing for a person with no branches, without querying', async () => {
    const { prisma, queries } = capturingPrisma();
    const report = await detail(prisma).detail(user('store_manager', []), AD_ID);

    expect(queries).toHaveLength(0);
    expect(report.platforms).toEqual([]);
    expect(report.creative).toBeNull();
    expect(report.creativeThreadsRead).toBe(0);
  });

  it('asks Meta nothing about an id with no rows this caller may see', async () => {
    /*
     * THE PATH PARAMETER MUST NOT BUY A GRAPH CALL.
     *
     * `resolve` hits the Meta Graph on a cache miss and caches a failure for
     * ten minutes per distinct id, against the tenant's single ad account. It
     * ran BEFORE the branch guard once, which made a loop over 20,000 invented
     * 17-digit ids into 20,000 Graph calls — after which the ad account's rate
     * limit is spent and every campaign name on the screen falls back to "Not
     * named by Meta", so an abuse reads to the whole organisation as a broken
     * Meta connection.
     *
     * Both doors: a caller with no branches at all, and an id that simply has
     * no enquiries in the window.
     */
    const noBranches = countingMeta();
    await detail(capturingPrisma().prisma, noBranches).detail(
      user('store_manager', []),
      AD_ID,
    );
    expect(noBranches.asked).toEqual([]);

    const noRows = countingMeta();
    const { prisma, queries } = capturingPrisma([[]]);
    const report = await detail(prisma, noRows).detail(headOffice, 'not-an-advert-of-ours');
    // The aggregate ran — that is the cheap, bound-parameter query — and
    // answered nothing, so nobody was asked about the id.
    expect(queries).toHaveLength(1);
    expect(noRows.asked).toEqual([]);
    // Reported as unnamed because Meta was never asked, which is what
    // `AdvertDetail.named` documents. The panel shows its empty state here.
    expect(report.named).toBe(false);
    expect(report.campaignName).toBeNull();
  });

  it('asks Meta once for an advert that does have enquiries', async () => {
    const meta = countingMeta();
    const { prisma } = capturingPrisma([
      [
        {
          platform: 'instagram',
          enquiries: 4n,
          replied: 1n,
          first_at: null,
          last_at: null,
        },
      ],
      [],
    ]);
    await detail(prisma, meta).detail(manager, AD_ID);

    expect(meta.asked).toEqual([AD_ID]);
  });

  it('refuses an advert nobody named', async () => {
    // Answering a report for an empty ad id would answer "no enquiries", which
    // on this screen reads as a quiet advert rather than as a caller bug.
    const { prisma } = capturingPrisma();
    await expect(detail(prisma).detail(manager, '   ')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(detail(prisma).detail(manager, 'x'.repeat(101))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('AdvertDetailService figures', () => {
  /** One row of the per-platform aggregate, as Postgres hands it back. */
  const platformRow = (over: Record<string, unknown>) => ({
    platform: null,
    enquiries: 0n,
    replied: 0n,
    first_at: null,
    last_at: null,
    ...over,
  });

  it('reports the surfaces and the two edges, and restates no count of the row', async () => {
    const { prisma, queries } = capturingPrisma([
      [
        platformRow({
          platform: 'instagram',
          enquiries: 31n,
          replied: 12n,
          first_at: new Date('2026-11-05T04:00:00.000Z'),
          last_at: new Date('2026-11-29T11:00:00.000Z'),
        }),
        platformRow({
          platform: null,
          enquiries: 9n,
          replied: 3n,
          first_at: new Date('2026-11-02T06:00:00.000Z'),
          last_at: new Date('2026-11-20T06:00:00.000Z'),
        }),
      ],
      // The creative sample: one thread's first inbound message, referral and all.
      [
        {
          payload: {
            referral: {
              source_id: AD_ID,
              headline: 'Diwali edit',
              source_url: 'https://www.instagram.com/p/abc',
              thumbnail_url: 'https://scontent.example/new.jpg',
            },
          },
        },
      ],
    ]);

    const report = await detail(prisma).detail(headOffice, AD_ID, {
      days: 30,
      since: '2026-11-03T09:00:00.000Z',
    });

    expect(queries).toHaveLength(2);
    /*
     * NO SECOND COUNT OF THE ROW'S OWN FIGURES.
     *
     * ARRIVED, "wrote again", its share and the no-branch count were on this
     * payload, folded out of these very rows — and they disagreed with the
     * ranking row the panel opens from, because the ranking's window is rolling
     * and the browser holds its answer for five minutes while this query is
     * bounded below only. A thread landing in between made the panel read "13
     * of 41" under a row reading "12 of 40". The panel now renders those three
     * facts from the row's own props, so the payload must not offer a rival
     * set to drift from.
     */
    for (const key of ['enquiries', 'replied', 'repliedPct', 'unrouted']) {
      expect(report).not.toHaveProperty(key);
    }
    // The earliest of the per-group minima, and the latest of the maxima — no
    // second query, and never one group's edge mistaken for the advert's.
    expect(report.firstEnquiryAt).toBe('2026-11-02T06:00:00.000Z');
    expect(report.lastEnquiryAt).toBe('2026-11-29T11:00:00.000Z');
    // The split is a BREAKDOWN of the row's arrivals, kept per surface, and
    // unknown origin sorts last: it is the absence of a surface, not one.
    expect(report.platforms).toEqual([
      { platform: 'instagram', enquiries: 31, replied: 12 },
      { platform: null, enquiries: 9, replied: 3 },
    ]);
    // The window the ranking answered with, used verbatim.
    expect(report.since).toBe('2026-11-03T09:00:00.000Z');
    expect(report.windowDays).toBe(30);
    // The creative, read off the customer's own first message. No Graph call.
    expect(report.creative).toEqual({
      headline: 'Diwali edit',
      body: null,
      sourceUrl: 'https://www.instagram.com/p/abc',
      thumbnailUrl: 'https://scontent.example/new.jpg',
      platform: 'instagram',
    });
    expect(report.creativeThreadsRead).toBe(1);
  });

  it('does not go looking for a creative when nobody arrived', async () => {
    // One query, not two. An advert with no threads in the window has no first
    // inbound message to read, and asking for one is a scan for nothing.
    const { prisma, queries } = capturingPrisma([[]]);
    const report = await detail(prisma).detail(headOffice, AD_ID);

    expect(queries).toHaveLength(1);
    expect(report.platforms).toEqual([]);
    expect(report.creative).toBeNull();
    expect(report.creativeThreadsRead).toBe(0);
  });

  it('opens the panel for an advert Meta would not name', async () => {
    // A deleted ad, an expired token, a Graph outage and an advert past the
    // ranking's lookup cap all answer "no campaign". Those are the moments the
    // client most needs to see the clicks still arriving, so the panel opens
    // anyway — named by its id, with `named: false` said out loud.
    const { prisma } = capturingPrisma([
      [platformRow({ platform: 'facebook', enquiries: 9n, replied: 4n })],
      [],
    ]);
    const report = await detail(prisma).detail(headOffice, AD_ID);

    expect(report.named).toBe(false);
    expect(report.campaignName).toBeNull();
    expect(report.adSetName).toBeNull();
    expect(report.adId).toBe(AD_ID);
    // The panel still has something to show: which surface they tapped it on.
    expect(report.platforms.map((p) => p.platform)).toEqual(['facebook']);
  });

  it('carries what Meta did say, from the cache the ranking already filled', async () => {
    const { prisma } = capturingPrisma([
      [platformRow({ platform: 'instagram', enquiries: 3n })],
      [],
    ]);
    const meta = {
      resolve: async () => ({
        adSetId: '120256795581750226',
        adSetName: 'Lead Campaign Kala Ghoda',
        campaignId: '120256795581730226',
        campaignName: 'blue diamond 24/11',
      }),
    };
    const report = await detail(prisma, meta).detail(headOffice, AD_ID);

    expect(report.named).toBe(true);
    expect(report.campaignName).toBe('blue diamond 24/11');
    expect(report.adSetName).toBe('Lead Campaign Kala Ghoda');
  });
});
