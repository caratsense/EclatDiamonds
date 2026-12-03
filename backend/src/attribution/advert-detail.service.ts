import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthUser } from '../common/auth-user';
import { StoreScopeService } from '../common/store-scope.service';
import { adCardFrom, extractMetaReferral } from '../integrations/meta-referral';
import { MetaAdMetadataService } from '../integrations/meta-ad-metadata.service';
import { PrismaService } from '../prisma/prisma.service';
import { enquiryBranchScope, includesUnroutedEnquiries } from './ad-enquiry-counts.service';
import {
  CREATIVE_SAMPLE,
  pickCreative,
  pinnedWindow,
  summarisePlatforms,
  type AdvertDetail,
  type CreativeCandidate,
  type PlatformTally,
} from './advert-detail';

/** One row of the per-platform aggregate: counts for one Meta surface, or none. */
interface PlatformRow {
  platform: string | null;
  enquiries: bigint;
  replied: bigint;
  first_at: Date | null;
  last_at: Date | null;
}

/** The first inbound message of one sampled thread, payload and all. */
interface SampleRow {
  payload: unknown;
}

/**
 * The advert behind a row in the ranking — which creative, which surface, when.
 *
 * ## Why this is a second endpoint and the ranking is not
 *
 * The per-advert COUNTS were never missing: `groupAdEnquiries` keeps every
 * advert inside its campaign and ships them with the ranking, so the drill-down
 * expands data already on the wire. Re-deriving those counts in a second route
 * would be the one failure the grouping's header exists to prevent — two
 * endpoints that can disagree about a campaign's total. This route DID re-derive
 * them for a while, and they did disagree: see `advert-detail.ts`.
 *
 * What earns its own route is the CREATIVE. Recovering the headline and the
 * thumbnail means reading the first inbound message of a thread and looking
 * inside its payload, which is a different query with a different cost, and
 * dragging it into every load of the ranking would make the cheap screen
 * expensive to answer the question nobody has asked yet. So it is lazy: opened
 * per advert, when somebody opens that advert.
 *
 * ## It reads over the ranking's window, not its own
 *
 * The caller passes back the `since` the report answered with and it is used
 * verbatim (see `pinnedWindow`), so the surface split and the two timestamps
 * cover the stretch of time the row covers. The predicate, the branch scope and
 * the unrouted rule are the ranking's own, shared from
 * `ad-enquiry-counts.service` rather than copied. Only the lower bound is
 * pinned, which is why the advert's ARRIVED and "wrote again" are the row's and
 * are not answered here.
 *
 * ## Scope
 *
 * Identical to the ranking's, deliberately: `effectiveStoreIds` throws on a
 * branch outside the caller rather than quietly widening, and an enquiry that
 * reached no branch is head office's alone on "All Stores".
 *
 * ## Nothing here touches Meta until the enquiries are known to exist
 *
 * `adId` is a path parameter, and `MetaAdMetadataService.resolve` is a Graph
 * call on a cache miss that caches a failure for ten minutes — so resolving
 * before the scope guard made 20,000 invented ids into 20,000 Graph calls
 * against the tenant's one ad account, after which every campaign name on the
 * screen reads "Not named by Meta" and the whole module looks disconnected.
 * The lookup is therefore the LAST thing that happens, below the no-branches
 * guard and below the check for any rows at all, and the route carries
 * `@RateLimit('integration')` for the same reason `sync` does.
 */
@Injectable()
export class AdvertDetailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: StoreScopeService,
    private readonly adMetadata: MetaAdMetadataService,
  ) {}

  async detail(
    user: AuthUser,
    adId: string,
    opts: { storeId?: string; days?: number; since?: string } = {},
  ): Promise<AdvertDetail> {
    const id = (adId ?? '').trim();
    // Not a Graph path and not interpolated into SQL — it is a bound parameter
    // either way — but an empty or absurd id is a caller bug, and answering a
    // report for it would answer "no enquiries", which reads as a quiet advert.
    if (!id || id.length > 100) {
      throw new BadRequestException('Name the advert whose detail you want.');
    }

    const { windowDays, since } = pinnedWindow(opts.since, opts.days);
    const storeIds = this.scope.effectiveStoreIds(user, opts.storeId);
    const includesUnrouted = includesUnroutedEnquiries(user, opts.storeId);

    /*
     * The empty answer, and the one Meta has not been asked about.
     *
     * Every field that would need a lookup or a query is null here, which is
     * what lets both early exits below return it as it stands. An advert that
     * brought nobody this caller may see is therefore reported unnamed — a
     * `named: false` that means "not asked", documented as such on
     * `AdvertDetail`, rather than one Graph call bought with a path parameter.
     */
    const base: AdvertDetail = {
      adId: id,
      windowDays,
      since: since.toISOString(),
      storeIds,
      includesUnrouted,
      campaignId: null,
      campaignName: null,
      adSetName: null,
      adName: null,
      named: false,
      firstEnquiryAt: null,
      lastEnquiryAt: null,
      platforms: [],
      creative: null,
      creativeThreadsRead: 0,
    };
    // A person assigned to no branch reads nothing, and reads it without a 500.
    if (!storeIds.length && !includesUnrouted) return base;

    const branchScope = enquiryBranchScope(storeIds, includesUnrouted);
    const rows = await this.byPlatform(user.organisationId, id, since, branchScope);
    if (!rows.length) return base;

    const tallies: PlatformTally[] = rows.map((r) => ({
      platform: r.platform,
      enquiries: Number(r.enquiries),
      replied: Number(r.replied),
    }));

    const sampled = await this.creativeSample(user.organisationId, id, since, branchScope);
    /*
     * The card AND the referral it came off, kept together per thread.
     *
     * `adCardFrom` projects the headline, the body, the deep link and the
     * poster frame; the VIDEO sits on two keys it does not project
     * (`media_type`, `video_url`), which `AdReferral.raw` has been storing
     * verbatim all along. Carrying the pair means `pickCreative` chooses one
     * customer's message whole — pulling the video out of a second array
     * indexed in parallel is precisely how a video ends up stitched to another
     * message's headline.
     */
    const candidates: CreativeCandidate[] = sampled.map((row) => {
      const referral = extractMetaReferral(row.payload);
      return { card: adCardFrom(referral), raw: referral?.raw ?? null };
    });

    // LAST, and only for an advert that genuinely has enquiries this caller may
    // see — see the class comment. Normally free: the ranking filled the same
    // six-hour cache a moment ago for every advert on the screen.
    const meta = await this.adMetadata.resolve(user.organisationId, id);

    return {
      ...base,
      campaignId: meta?.campaignId ?? null,
      campaignName: meta?.campaignName ?? null,
      adSetName: meta?.adSetName ?? null,
      // The advert's own name, which came back on the request that was already
      // being made — see `MetaAdMetadata.adName`. It is what tells two
      // creatives of one ad set apart on the row above this panel.
      adName: meta?.adName ?? null,
      // The same test `groupAdEnquiries` applies: named by anything at all. A
      // campaign Meta answered with an empty name is no more use than silence.
      named: !!(meta?.campaignId || meta?.campaignName || meta?.adSetName || meta?.adName),
      // MIN and MAX of the per-platform MINs and MAXes — the aggregate already
      // did the work per group, so the overall pair needs no second query.
      firstEnquiryAt: edge(rows.map((r) => r.first_at), 'min'),
      lastEnquiryAt: edge(rows.map((r) => r.last_at), 'max'),
      platforms: summarisePlatforms(tallies),
      creative: pickCreative(candidates),
      creativeThreadsRead: sampled.length,
    };
  }

  /**
   * One advert's enquiries, split by the surface the advert was tapped on.
   *
   * The subquery is `AdEnquiryCountsService.tally`'s, narrowed to one ad id and
   * grouped by platform instead of by branch — same table, same predicate, same
   * correlated inbound count riding `Message(conversationId, sentAt)`. Raw SQL
   * for the same reason: "wrote again" is a HAVING over a thread's inbound
   * messages, and counting it in the process would mean reading every thread of
   * the advert into memory to count rows the database can count in place.
   *
   * There is no no-branch column: that count is the ranking row's, and the row
   * is on the screen above the panel. The branch predicate still decides WHICH
   * threads reach this aggregate, unchanged.
   */
  private async byPlatform(
    organisationId: string,
    adId: string,
    since: Date,
    branchScope: Prisma.Sql,
  ): Promise<PlatformRow[]> {
    return this.prisma.$queryRaw<PlatformRow[]>(Prisma.sql`
      SELECT t.platform,
             COUNT(*)::bigint AS enquiries,
             COUNT(*) FILTER (WHERE t.inbound > 1)::bigint AS replied,
             MIN(t.created_at) AS first_at,
             MAX(t.created_at) AS last_at
      FROM (
        SELECT c."sourcePlatform" AS platform,
               c."createdAt"      AS created_at,
               (
                 SELECT COUNT(*)
                 FROM "Message" m
                 WHERE m."conversationId" = c."id"
                   AND m."direction" = 'inbound'
               ) AS inbound
        FROM "Conversation" c
        WHERE c."organisationId" = ${organisationId}
          AND c."sourceAdId" = ${adId}
          -- Staff notice threads go out through the same outbox and are not
          -- customers who answered an advert.
          AND c."audience" = 'customer'
          AND c."createdAt" >= ${since}
          AND ${branchScope}
      ) t
      GROUP BY t.platform
    `);
  }

  /**
   * The first inbound message of the newest few threads from this advert.
   *
   * The referral — headline, body copy, deep link, Meta's thumbnail of the
   * creative, and for a video advert the VIDEO — rides on that one message and
   * nowhere else, so this is the only place the creative can be read from
   * without a Graph call. It is also the only place the video can be read from
   * AT ALL: Meta's video node refuses a Page-owned video under our scopes, and
   * every one of this account's creatives is Page-owned (see `advert-detail.ts`).
   *
   * NEWEST FIRST, and that ordering now does real work. Both signed URLs expire
   * about four days after the referral arrives and nothing can re-mint them, so
   * the freshest copy of the same creative is the difference between a player
   * and a line of apology. Capped at `CREATIVE_SAMPLE` because one ad id is one
   * creative, so every row describes the same advert and reading 167 payloads
   * to learn it once is pure cost.
   *
   * LATERAL rather than a join on the whole message table: it takes exactly one
   * row per thread, on the `(conversationId, sentAt)` index, and never
   * materialises an advert's whole transcript.
   */
  private async creativeSample(
    organisationId: string,
    adId: string,
    since: Date,
    branchScope: Prisma.Sql,
  ): Promise<SampleRow[]> {
    return this.prisma.$queryRaw<SampleRow[]>(Prisma.sql`
      SELECT first_inbound."payload" AS payload
      FROM "Conversation" c
      CROSS JOIN LATERAL (
        SELECT m."payload"
        FROM "Message" m
        WHERE m."conversationId" = c."id"
          AND m."direction" = 'inbound'
        ORDER BY m."sentAt" ASC
        LIMIT 1
      ) first_inbound
      WHERE c."organisationId" = ${organisationId}
        AND c."sourceAdId" = ${adId}
        AND c."audience" = 'customer'
        AND c."createdAt" >= ${since}
        AND ${branchScope}
      ORDER BY c."createdAt" DESC
      LIMIT ${CREATIVE_SAMPLE}
    `);
  }
}

/** The earliest or latest of the per-group edges, as an ISO string or null. */
function edge(dates: (Date | null)[], pick: 'min' | 'max'): string | null {
  const times = dates.filter((d): d is Date => !!d).map((d) => d.getTime());
  if (!times.length) return null;
  return new Date(pick === 'min' ? Math.min(...times) : Math.max(...times)).toISOString();
}
