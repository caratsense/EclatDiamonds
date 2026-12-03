import { Prisma } from '@prisma/client';

import { type SignalReader, gatherCustomerSignals } from './customer-export';

/**
 * THE READS BEHIND THE CUSTOMERS SHEET, AND THE TWO WAYS THEY LIED.
 *
 * `customer-export-rows.spec.ts` covers what goes in a cell given a signal.
 * This covers how the signal is ARRIVED AT, because two of them were wrong in
 * ways no cell test could see:
 *
 * 1. "Wrote again" was a sum of every inbound message across all of a
 *    customer's threads, tested `>= 2`. Ad Analytics decides it per
 *    CONVERSATION (`inbound > 1`), so a customer who tapped two adverts and
 *    sent one message in each was "did not write again" twice on that screen
 *    and "Yes" in the sheet. Head office cross-checks the two, and the
 *    discrepancy reads as a counting bug in the ads screen.
 * 2. The latest visit was read by ordering every check-in of every customer on
 *    the page and keeping the first row of each run in JS. One statement, but
 *    it transferred tens of thousands of rows with their `metadata` JSON to
 *    answer two thousand questions.
 *
 * Both are shapes of the QUERY, so the tests hand `gatherCustomerSignals` a
 * double that records what it was asked and answers with rows. No database.
 */

type GroupRow = Record<string, unknown>;

interface Fixture {
  conversations?: GroupRow[];
  messages?: GroupRow[];
  visits?: GroupRow[];
  checkInGroups?: GroupRow[];
  sales?: GroupRow[];
  /** `CallLog` rows, as the calls group now reads them: one per call, not an aggregate. */
  calls?: GroupRow[];
  /** `LeadNote` rows of kind 'call' — the manually logged calls. */
  callNotes?: GroupRow[];
}

/**
 * A `SignalReader` that answers from fixtures and records which tables were
 * asked, in the order the statements were sent.
 *
 * `delay` is milliseconds every statement takes to come back. It is what makes
 * the concurrency test below possible: with a delay, a serial gather
 * interleaves start and finish, and a concurrent one sends every group's first
 * statement before any of them returns.
 */
function reader(fixture: Fixture = {}, delay = 0) {
  const events: string[] = [];
  const raw: Prisma.Sql[] = [];

  const answer = async <T>(table: string, rows: T[]): Promise<T[]> => {
    events.push(`start:${table}`);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    events.push(`done:${table}`);
    return rows;
  };

  const prisma = {
    sale: { groupBy: () => answer('sale', fixture.sales ?? []) },
    conversation: { findMany: () => answer('conversation', fixture.conversations ?? []) },
    message: { groupBy: () => answer('message', fixture.messages ?? []) },
    /*
     * `findMany`, not `groupBy`. The calls group stopped being one `_max`
     * aggregate when it had to answer the OUTCOME of the last call as well as
     * its date, and read the manually logged calls at all — see the group's own
     * comment in customer-export.ts.
     */
    callLog: { findMany: () => answer('callLog', fixture.calls ?? []) },
    leadNote: { findMany: () => answer('leadNote', fixture.callNotes ?? []) },
    checkIn: { groupBy: () => answer('checkIn', fixture.checkInGroups ?? []) },
    leadFollowUp: { findMany: () => answer('leadFollowUp', []) },
    lead: { findMany: () => answer('lead', []) },
    npsResponse: { findMany: () => answer('npsResponse', []) },
    npsFollowup: { findMany: () => answer('npsFollowup', []) },
    schemeMember: { findMany: () => answer('schemeMember', []) },
    partyTagAssignment: { findMany: () => answer('partyTagAssignment', []) },
    $queryRaw: (query: Prisma.Sql) => {
      raw.push(query);
      return answer('visit', fixture.visits ?? []);
    },
  };

  return { prisma: prisma as unknown as SignalReader, events, raw };
}

/** Every column, so every group runs. */
const everything = () => true;

/** Only the columns named, so only the groups they need run. */
const only =
  (...fields: string[]) =>
  (field: string) =>
    fields.includes(field);

const gather = (prisma: SignalReader, partyIds: string[], needs: (f: string) => boolean) =>
  gatherCustomerSignals(prisma, 'org_eclat', partyIds, needs);

describe('wrote again is decided per thread, not summed across a customer', () => {
  const thread = (id: string, partyId: string) => ({
    id,
    partyId,
    lastMessageAt: new Date('2026-11-25T09:00:00.000Z'),
    lastInboundAt: new Date('2026-11-25T08:00:00.000Z'),
  });
  const inbound = (conversationId: string, count: number) => ({
    conversationId,
    direction: 'inbound',
    _count: { _all: count },
  });
  const outbound = (conversationId: string, count: number) => ({
    conversationId,
    direction: 'outbound',
    _count: { _all: count },
  });

  it('is FALSE for two threads holding one message from them each', async () => {
    /*
     * THE CASE THAT MADE THE SHEET DISAGREE WITH THE ADS SCREEN.
     *
     * She tapped a Diwali advert and a bridal advert. Each tap sends one
     * message on her behalf — that is the ARRIVAL — and she never wrote again
     * in either thread. Ad Analytics counts her as "arrived, did not write
     * again" in both campaigns. The sum of her inbound messages is 2, which the
     * old `>= 2` test wrote as "Yes".
     */
    const { prisma } = reader({
      conversations: [thread('c-diwali', 'p1'), thread('c-bridal', 'p1')],
      messages: [
        inbound('c-diwali', 1),
        outbound('c-diwali', 2),
        inbound('c-bridal', 1),
        outbound('c-bridal', 1),
      ],
    });

    const signals = await gather(prisma, ['p1'], only('wroteAgain', 'messageCount'));

    expect(signals.get('p1')?.conversation?.wroteAgain).toBe(false);
    // The message count is still every message of both threads: that column is
    // a volume, not a measure of whether she continued.
    expect(signals.get('p1')?.conversation?.messages).toBe(5);
  });

  it('is TRUE as soon as ONE thread holds a second message from them', async () => {
    const { prisma } = reader({
      conversations: [thread('c-diwali', 'p1'), thread('c-bridal', 'p1')],
      messages: [inbound('c-diwali', 1), inbound('c-bridal', 2)],
    });

    const signals = await gather(prisma, ['p1'], only('wroteAgain'));

    // She continued the bridal conversation. One thread is enough — this is
    // "has she ever written again", not "does she always".
    expect(signals.get('p1')?.conversation?.wroteAgain).toBe(true);
  });

  it('is FALSE for a thread where only we have written more than once', async () => {
    // Four from us and one from her is still an arrival and nothing more.
    const { prisma } = reader({
      conversations: [thread('c-1', 'p1')],
      messages: [inbound('c-1', 1), outbound('c-1', 4)],
    });

    const signals = await gather(prisma, ['p1'], only('wroteAgain'));

    expect(signals.get('p1')?.conversation?.wroteAgain).toBe(false);
    expect(signals.get('p1')?.conversation?.messages).toBe(5);
  });

  it('keeps each customer’s answer to themselves', async () => {
    const { prisma } = reader({
      conversations: [thread('c-1', 'p1'), thread('c-2', 'p2')],
      messages: [inbound('c-1', 3), inbound('c-2', 1)],
    });

    const signals = await gather(prisma, ['p1', 'p2'], only('wroteAgain'));

    expect(signals.get('p1')?.conversation?.wroteAgain).toBe(true);
    expect(signals.get('p2')?.conversation?.wroteAgain).toBe(false);
  });

  it('leaves the flag false rather than absent when nothing was counted', async () => {
    // A thread with no messages at all cannot happen, but the cell renders
    // `false` as "No" and `undefined` as a blank, so the difference matters:
    // the thread EXISTS, so No is the honest answer.
    const { prisma } = reader({ conversations: [thread('c-1', 'p1')], messages: [] });

    const signals = await gather(prisma, ['p1'], only('wroteAgain'));

    expect(signals.get('p1')?.conversation?.wroteAgain).toBe(false);
  });
});

describe('the latest visit is one row per party, chosen by Postgres', () => {
  const visitRow = (partyId: string, overrides: GroupRow = {}) => ({
    partyId,
    timeIn: new Date('2026-11-21T05:30:00.000Z'),
    visitDate: new Date('2026-11-21T00:00:00.000Z'),
    purpose: 'bridal',
    purposeCode: null,
    outcome: 'sale_closed',
    repName: 'Priyanka (typed)',
    recommendedAction: 'Send the catalogue',
    referralName: 'Meera',
    referralPhone: '9820011223',
    npsMessageSentAt: null,
    npsResponseReceivedAt: null,
    metadata: { customerType: 'New' },
    storeName: 'Udaipur',
    attendedByName: 'Priyanka',
    ...overrides,
  });

  it('asks for DISTINCT ON (partyId) ordered newest first, not for every visit', async () => {
    /*
     * The old read was a `findMany` over every check-in of the page. This
     * asserts the shape that makes Postgres return one row per person: without
     * `DISTINCT ON` matching the leading `ORDER BY`, the fold would silently
     * keep whichever row came last.
     */
    const { prisma, raw } = reader({ visits: [visitRow('p1')] });

    await gather(prisma, ['p1', 'p2'], only('lastVisitAt'));

    expect(raw).toHaveLength(1);
    expect(raw[0].sql).toMatch(/DISTINCT ON \(v\."partyId"\)/);
    expect(raw[0].sql).toMatch(/ORDER BY v\."partyId", v\."timeIn" DESC/);
    // Organisation first, then the ids of the chunk — the only scoping this
    // function applies, and the party ids have already been through
    // `directoryScope`.
    expect(raw[0].values).toEqual(['org_eclat', 'p1', 'p2']);
  });

  it('reads the register’s own outcome, which her "Purchased a product" needs', async () => {
    const { prisma, raw } = reader({ visits: [visitRow('p1')] });

    const signals = await gather(prisma, ['p1'], only('visitOutcomePurchased'));

    expect(raw[0].sql).toMatch(/"outcome"/);
    expect(signals.get('p1')?.visit?.outcome).toBe('sale_closed');
  });

  it('maps the branch, the salesperson and the register JSON off that one row', async () => {
    const { prisma } = reader({ visits: [visitRow('p1')] });

    const signals = await gather(prisma, ['p1'], only('lastVisitAt'));
    const visit = signals.get('p1')?.visit;

    expect(visit?.storeName).toBe('Udaipur');
    // The joined user wins over the typed-in name: `repName` is only for rows
    // written before `attendedById` existed.
    expect(visit?.salesperson).toBe('Priyanka');
    expect(visit?.metadata).toEqual({ customerType: 'New' });
  });

  it('falls back to the typed name when nobody was linked to the visit', async () => {
    const { prisma } = reader({
      visits: [visitRow('p1', { attendedByName: null })],
    });

    const signals = await gather(prisma, ['p1'], only('salesperson'));

    expect(signals.get('p1')?.visit?.salesperson).toBe('Priyanka (typed)');
  });
});

describe('what one export costs', () => {
  it('reads nothing at all for a format that only wants the customer’s own row', async () => {
    // Name, phone, city and the two dates are on the `Party` row the caller
    // already has. A sheet of those must not pay for a single signal query.
    const { prisma, events } = reader();

    await gather(prisma, ['p1'], only('name', 'phone', 'city', 'birthday', 'createdAt'));

    expect(events).toEqual([]);
  });

  it('reads only the groups the chosen columns need', async () => {
    const { prisma, events } = reader();

    await gather(prisma, ['p1'], only('lastContactAt', 'purchased', 'nextFollowUp'));

    // "Last contact" is the later of the inbox and the phone, so it costs both
    // of those; nothing here asks for a visit, a tag or an NPS answer.
    expect(new Set(events.filter((e) => e.startsWith('start:')))).toEqual(
      // `leadNote` rides with `callLog` in the one calls group: a call logged on
      // the customer screen is a `LeadNote`, so a "last call" read off the
      // telephony table alone missed exactly the calls the column's own note
      // promises to cover.
      new Set([
        'start:conversation',
        'start:callLog',
        'start:leadNote',
        'start:sale',
        'start:leadFollowUp',
      ]),
    );
    // The message counts are a separate statement over the biggest table in the
    // database, and this format shows no message count.
    expect(events).not.toContain('start:message');
  });

  it('sends every group’s first statement before any of them comes back', async () => {
    /*
     * THE FAN-OUT, AND WHY IT IS NOT SERIAL ANY MORE.
     *
     * Eleven groups times ten chunks at the 20,000-row ceiling is 110
     * statements. Run nose to tail they held a Nest worker and a pool
     * connection for minutes and the download died at the proxy. They write
     * disjoint keys of the same bag, so they can all be in flight at once.
     *
     * A serial gather would record start:a, done:a, start:b, done:b…; a
     * concurrent one records every start before the first done.
     */
    const { prisma, events } = reader({}, 5);

    await gather(prisma, ['p1'], everything);

    const starts = events.filter((e) => e.startsWith('start:'));
    const firstDone = events.findIndex((e) => e.startsWith('done:'));
    /*
     * Eleven party-chunked GROUPS, and twelve statements: the calls group sends
     * two at once, one per call record, because a call logged by hand is a
     * `LeadNote` and a call through a provider is a `CallLog`. They are one
     * group because they fold into one slot and neither depends on the other.
     *
     * The message counts follow the conversation ids and are the one pair that
     * must stay in order, which is why they are sequential inside their group
     * and these two are not.
     */
    expect(starts).toHaveLength(12);
    expect(firstDone).toBe(12);
  });

  it('still runs the message counts AFTER the conversations they belong to', async () => {
    // The one ordering constraint in the whole gather: the message groupBy is
    // keyed by conversation id, so it cannot be queued beside the read that
    // learns those ids.
    const { prisma, events } = reader(
      {
        conversations: [
          {
            id: 'c-1',
            partyId: 'p1',
            lastMessageAt: new Date('2026-11-25T09:00:00.000Z'),
            lastInboundAt: null,
          },
        ],
        messages: [{ conversationId: 'c-1', direction: 'inbound', _count: { _all: 2 } }],
      },
      5,
    );

    const signals = await gather(prisma, ['p1'], only('wroteAgain'));

    expect(events.indexOf('done:conversation')).toBeLessThan(events.indexOf('start:message'));
    expect(signals.get('p1')?.conversation?.wroteAgain).toBe(true);
  });

  it('asks nothing of the database for an empty page', async () => {
    const { prisma, events } = reader();
    const signals = await gather(prisma, [], everything);
    expect(signals.size).toBe(0);
    expect(events).toEqual([]);
  });
});
