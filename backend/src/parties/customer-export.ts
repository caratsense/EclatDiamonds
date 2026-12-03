import { Prisma, PrismaClient } from '@prisma/client';

import { CUSTOMER_EXPORT_FIELDS } from '../common/export-formats';
import { zonedParts } from '../common/tz.util';
import {
  CALL_NOTE_KIND,
  type CallAttempts,
  describeCallOutcome,
  effectiveNoteDate,
  outcomeConnected,
} from '../crm/call-note';

/**
 * What goes in each cell of the Customers sheet, and the batched reads behind
 * it.
 *
 * ## Why this is a file and not a method
 *
 * Every rule below decides something whose failure reaches a person as a WRONG
 * SPREADSHEET rather than as an error: a customer who bought twice reading as
 * never having bought, a zero NPS score invented out of an unparsed answer, or
 * a blank Google-review cell read as "no". None of those throw, so none of them
 * are caught by anything except a test that can call the rule directly — which
 * is why `customerRow` is a pure function of a row and its signals, exactly as
 * `leadRow` is in `crm/lead-export.service.ts`.
 *
 * ## Why the reads are batched rather than relation sub-selects
 *
 * The leads export fetches its extras as `take: 1` relation sub-selects, and
 * the comment there explains why that was kept: gating them on the chosen
 * columns collapsed Prisma's inferred payload. That trade is affordable for
 * leads because the export refuses over 50,000 rows and each sub-select is one
 * correlated subquery per lead.
 *
 * It is not affordable here. Thirteen signals across ten tables, for ten
 * thousand customers, is a hundred and thirty thousand correlated subqueries in
 * one statement. So each signal is ONE top-level aggregate over
 * `partyId IN (…)`, folded into a map in memory — and because these are
 * separate queries rather than nested selects, gating them on the chosen format
 * costs nothing in types and saves the whole query. That is what makes the
 * short format genuinely cheap: Name / Phone / Last contact is three reads, not
 * thirteen.
 */

/**
 * How many ids go in one `IN (…)`.
 *
 * Not a page size — every chunk's results are folded into the same map. A
 * ten-thousand-element `IN` is a parameter list Postgres plans badly and some
 * poolers refuse outright, and the failure would arrive as a dead export on the
 * biggest tenant only.
 */
const ID_CHUNK = 2_000;

/** The customer itself, as the export selects it. */
export type CustomerRecord = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  city: string | null;
  birthday: Date | null;
  anniversary: Date | null;
  createdAt: Date;
  store: { name: string; timezone: string | null } | null;
};

/** The one walk-in every register answer is read off: their most recent. */
export type VisitFacts = {
  timeIn: Date;
  visitDate: Date | null;
  storeName: string | null;
  purpose: string;
  purposeCode: string | null;
  /**
   * What was decided when the customer left that visit — the register's own
   * answer to "Purchased a product", as a `CheckinOutcome` value.
   *
   * Carried as a string rather than the enum because the read below is raw SQL
   * (see `gatherCustomerSignals`), and because an outcome added to the enum
   * later must leave this cell blank rather than fail to compile a sheet.
   */
  outcome: string | null;
  salesperson: string | null;
  recommendedAction: string | null;
  referralName: string | null;
  referralPhone: string | null;
  npsMessageSentAt: Date | null;
  npsResponseReceivedAt: Date | null;
  metadata: Prisma.JsonValue | null;
};

/**
 * Everything known about one customer that does not live on their own row.
 *
 * Each key is absent when the chosen columns never asked for it, which is NOT
 * the same as present-and-empty: `sales: undefined` means nobody counted, while
 * `sales: { count: 0 … }` would mean somebody counted and found none. The row
 * builder renders both as a blank cell, so the distinction never reaches the
 * file — it exists so a future reader of this type cannot mistake "not asked"
 * for "asked and nothing there".
 */
export interface CustomerSignals {
  sales?: { count: number; value: number; lastAt: Date | null };
  /** Folded across every customer thread they have. */
  conversation?: {
    lastMessageAt: Date | null;
    lastInboundAt: Date | null;
    messages: number;
    /**
     * True once ANY ONE of their threads holds a second inbound message.
     *
     * A flag and not a party-wide inbound total, which is what it was: a total
     * of `>= 2` says Yes for a customer who tapped two different adverts and
     * sent exactly one message in each — whom Ad Analytics counts, correctly,
     * as "arrived, did not write again" in both campaigns. Head office
     * cross-checking the sheet against that screen then sees what looks like a
     * counting bug in the ads screen. "Wrote again" is a fact about a
     * CONVERSATION, so it is decided per conversation and OR-ed, never summed.
     */
    wroteAgain: boolean;
  };
  /**
   * The date of their most recent call, over BOTH call records.
   *
   * It used to be `MAX(CallLog.startedAt)` alone, which missed every call a
   * salesperson logged on the customer screen — while the column's own
   * catalogue note promised "including ones a salesperson dialled from their
   * own handset and logged afterwards". That promise was false for exactly the
   * calls it named: the manual path writes a `LeadNote`, deliberately (see
   * `call-note.ts`), and this read only the telephony table.
   */
  lastCallAt?: Date | null;
  /**
   * Whether somebody STATED the day of that call, or it is only the day it was
   * written up.
   *
   * `false` is a real answer and the one that matters: a manually logged call
   * with no stated date, and a `CallLog` row with `provider: 'manual'` (whose
   * `startedAt` is hardcoded to the moment of the write-up), are both dated by
   * when somebody typed them. Presenting either as the day of the call is the
   * one thing the whole feature exists not to do, and a spreadsheet on
   * somebody else's desk is where it would never be caught.
   */
  lastCallStated?: boolean;
  /** How that call went, as stored. Null when nobody recorded an outcome. */
  lastCallOutcome?: string | null;
  /** How many times they have been tried, and how many of those connected. */
  callAttempts?: CallAttempts;
  visit?: VisitFacts;
  /** true if ANY visit said yes, false only if every answer was no, null if none answered. */
  googleReview?: boolean | null;
  nextFollowUpOn?: Date | null;
  followUpDone?: { at: Date; note: string | null };
  lead?: { stage: string; source: string; campaign: string };
  npsScore?: number | null;
  /** Most recent follow-up answers first. */
  followups?: string[];
  scheme?: { status: string; enrolledAt: Date | null };
  tags?: string[];
}

// ============================================================= the cells

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * An INSTANT as the branch reads it off the wall.
 *
 * The seven columns this export used to carry sliced the ISO string, which puts
 * a customer added at 02:00 in Kolkata on the previous day — a row in the wrong
 * month of a file somebody reconciles by month. The leads export has done it in
 * the branch's timezone since it was written; this now matches.
 */
function dayIn(d: Date | null | undefined, tz: string): string {
  if (!d) return '';
  const p = zonedParts(d, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/**
 * A CALENDAR date, which has no timezone to be read in.
 *
 * `birthday`, `anniversary`, `dueDate` and `visitDate` are `@db.Date`: they are
 * a day somebody wrote down, stored at UTC midnight. Putting one through a zone
 * would move a birthday, which is the kind of wrong nobody reports as a bug.
 */
function calendarDay(d: Date | null | undefined): string {
  return d ? d.toISOString().slice(0, 10) : '';
}

/**
 * The register's three states, kept as three.
 *
 * Copied deliberately from `CheckinsService.exportXlsx`, where the comment says
 * why: on a register head office reconciles by hand, a blank reading as "no"
 * would understate every branch. Nullable here means NOT RECORDED.
 */
export function googleReviewCell(answer: boolean | null | undefined): string {
  if (answer == null) return '';
  return answer ? 'YES' : 'NO';
}

/**
 * Was the day of the last call STATED, or only inferred from when it was typed?
 *
 * Three states, like `googleReviewCell` above, and the third one is why this is
 * a function: blank means there is no logged call to date at all, and must not
 * be read as NO. A NO is a claim about a call that exists.
 *
 * `undefined` for `stated` against a real date is treated as NO rather than
 * blank — on purpose. It can only happen if a new signal source arrives that
 * does not say which it is, and in that case the honest answer is "we cannot
 * tell you this was the day of the call", which is what NO means here. The
 * alternative is a blank that a reader takes for "no call", beside a date.
 */
export function callDateStatedCell(
  lastCallAt: Date | null | undefined,
  stated: boolean | undefined,
): string {
  if (!lastCallAt) return '';
  return stated ? 'YES' : 'NO';
}

/**
 * The register's answer to "Purchased a product", kept as three states.
 *
 * Her column asks what was decided when the customer LEFT, which is
 * `CheckIn.outcome`. `sale_closed` is the client's "Direct Sale" and
 * `custom_order` is billed now and made later, so both are money taken; the
 * three closing states that are not a sale are an honest NO, because the
 * register was filled in and said so.
 *
 * `in_store` is the DEFAULT a visit is opened with, so it means nobody has
 * closed the visit yet — blank, never NO. An outcome added to the enum later
 * lands here too, which is the safe side to fail on.
 */
export function visitPurchaseCell(outcome: string | null | undefined): string {
  if (outcome === 'sale_closed' || outcome === 'custom_order') return 'YES';
  if (outcome === 'quote_given' || outcome === 'follow_up' || outcome === 'left') return 'NO';
  return '';
}

/** A JSON value that is a non-empty string, or ''. The register's answers. */
function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * One row of the Customers sheet, keyed by catalogue field name.
 *
 * Every absent fact is `''`. Not "N/A", which reads as an answer somebody gave,
 * and not `0`, which reads as a count somebody took — see the notes on
 * `salesCount` and `npsScore` in the catalogue, both of which would otherwise
 * drag a tenant's own averages down with numbers we invented.
 */
export function customerRow(
  party: CustomerRecord,
  signals: CustomerSignals = {},
  timezone?: string,
): Record<string, unknown> {
  const tz = timezone ?? party.store?.timezone ?? 'Asia/Kolkata';
  const visit = signals.visit;
  const survey = (visit?.metadata ?? {}) as Record<string, unknown>;
  const sales = signals.sales;
  const conversation = signals.conversation;

  /*
   * The later of WhatsApp and the phone. A column named for contact in general
   * that only looked at the inbox would show silence on a customer a
   * salesperson rang yesterday — and the call log is where the ringing is
   * recorded, manual rows included.
   */
  const lastContact = latest(conversation?.lastMessageAt ?? null, signals.lastCallAt ?? null);

  return {
    // who they are
    name: party.name,
    phone: party.phone ?? '',
    email: party.email ?? '',
    city: party.city ?? '',
    customerType: str(survey.customerType),
    birthday: calendarDay(party.birthday),
    anniversary: calendarDay(party.anniversary),
    createdAt: dayIn(party.createdAt, tz),

    // which branch, and whose customer
    store: party.store?.name ?? '',
    storeVisited: visit?.storeName ?? '',
    salesperson: visit?.salesperson ?? '',

    // the enquiry they came in on
    leadStage: signals.lead?.stage ?? '',
    leadSource: signals.lead?.source ?? '',
    campaign: signals.lead?.campaign ?? '',
    tags: (signals.tags ?? []).join(', '),

    // the conversation
    lastContactAt: dayIn(lastContact, tz),
    lastMessageAt: dayIn(conversation?.lastMessageAt, tz),
    lastInboundAt: dayIn(conversation?.lastInboundAt, tz),
    lastCallAt: dayIn(signals.lastCallAt, tz),
    /*
     * YES / NO / blank, exactly like `googleReviewCell` and for the same reason:
     * three states, kept as three. NO is a real and important answer here — it
     * says the date in the cell to the left is when the call was written up,
     * not when it was made.
     */
    lastCallDateStated: callDateStatedCell(signals.lastCallAt, signals.lastCallStated),
    /*
     * In words, so the sheet reads "No answer" rather than "no_answer", and in
     * the tenant's own words where they used their own. Blank, never "Unknown":
     * nobody recorded an outcome is not an outcome.
     */
    lastCallOutcome: describeCallOutcome(signals.lastCallOutcome) ?? '',
    /*
     * Blank and never 0.
     *
     * A 0 says we counted their calls and there were none, which is the one
     * thing this cell can never prove: a call made from a handset and never
     * written up leaves no row anywhere. Blank says nobody has logged a call,
     * which is what is actually known.
     */
    callAttempts: signals.callAttempts?.attempts || '',
    /*
     * 0 IS a real answer here, and the only column in this sheet where a zero
     * is written on purpose. "3 attempts, 0 connected" is the lead head office
     * is looking for; a blank in this cell beside a 3 in the one before it
     * would read as "we did not count", which would hide exactly that lead.
     *
     * It is still blank when nobody has rung them (there is nothing to count)
     * and blank when NO attempt recorded an outcome we can read — because then
     * "0 connected" would be a measurement made out of an empty box. See
     * `CallAttempts.outcomeStated`.
     */
    callsConnected:
      signals.callAttempts && signals.callAttempts.outcomeStated > 0
        ? signals.callAttempts.connected
        : '',
    // Blank rather than 0 when there is no thread at all: a 0 would read as a
    // thread we had counted and found empty, which cannot happen.
    messageCount: conversation ? conversation.messages : '',
    /*
     * Yes on a SECOND inbound message IN ONE THREAD. One is the arrival — a
     * click-to-WhatsApp tap sends the first message on the customer's behalf —
     * and a second is a person choosing to continue. The same measure the Ad
     * Analytics screen calls "wrote again" rather than "replied", because our
     * reply rate is a different number living on the Response-time screen.
     *
     * Per thread, not summed across their threads: see the flag's own comment
     * on `CustomerSignals.conversation` for the two-adverts case that made the
     * sum disagree with the ads screen.
     *
     * No is only written when a thread exists, so a blank is never read as the
     * customer having gone quiet on us.
     */
    wroteAgain: conversation ? (conversation.wroteAgain ? 'Yes' : 'No') : '',

    // follow-ups
    nextFollowUp: calendarDay(signals.nextFollowUpOn),
    lastFollowUpDoneAt: dayIn(signals.followUpDone?.at, tz),
    followUpNote: signals.followUpDone?.note ?? '',

    // did they buy — asked of the REGISTER here, and of the bills below
    /*
     * The register's own answer, on their most recent walk-in, under her own
     * heading. `purchased` below is a different fact arrived at a different
     * way and is labelled "Bill on record" for that reason: a bill from May
     * next to a "Reason for Non-Purchase" off last week's visit is two
     * contradictory facts on one row.
     */
    visitOutcomePurchased: visitPurchaseCell(visit?.outcome),

    /*
     * Yes, or blank — never No.
     *
     * A bill reaches us from Gati and is linked to a customer by Gati's own
     * party number; a walk-in who paid cash under a name nobody matched has no
     * `Sale` row against them. So "at least one bill" is provable and "never
     * bought" is not, and writing No here would hand head office a list of
     * customers to win back that is partly customers who already came back.
     */
    purchased: sales && sales.count > 0 ? 'Yes' : '',
    salesCount: sales && sales.count > 0 ? sales.count : '',
    salesValue: sales && sales.count > 0 ? sales.value : '',
    lastSaleAt: dayIn(sales?.lastAt, tz),

    // their most recent walk-in
    lastVisitAt: visit ? (visit.visitDate ? calendarDay(visit.visitDate) : dayIn(visit.timeIn, tz)) : '',
    // The branch's own vocabulary wins where it has one: `purpose` is a closed
    // jewellery enum and `purposeCode` is what a tenant actually configured.
    visitPurpose: visit ? (visit.purposeCode ?? visit.purpose) : '',
    visitSource: str(survey.source),
    occasion: str(survey.occasion),
    productCategory: str(survey.productCategory),
    budgetRange: str(survey.budgetRange),
    nonPurchaseReason: str(survey.nonPurchaseReason),
    recommendedAction: visit?.recommendedAction ?? '',

    // feedback
    npsMessageSentAt: dayIn(visit?.npsMessageSentAt, tz),
    npsResponseReceivedAt: dayIn(visit?.npsResponseReceivedAt, tz),
    // Blank, not 0, when the answer never read as a number: a zero here is a
    // detractor, and inventing one would drag the branch average down.
    npsScore: signals.npsScore ?? '',
    googleReviewTaken: googleReviewCell(signals.googleReview),

    // scheme and referral
    savingScheme: str(survey.savingScheme),
    savingSchemeReason: str(survey.savingSchemeReason),
    schemeStatus: signals.scheme?.status ?? '',
    referralName: visit?.referralName ?? '',
    referralPhone: visit?.referralPhone ?? '',

    // the follow-up form's own answers
    followup1: signals.followups?.[0] ?? '',
    followup2: signals.followups?.[1] ?? '',
  };
}

/** Which of two instants is later, either of which may be absent. */
function latest(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

// ======================================================== the batched reads

/**
 * Which signals each column needs.
 *
 * One list per QUERY, not per column, because the query is the unit being
 * saved. A format that asks for any one of a group pays for that group once.
 */
const NEEDS: Record<string, readonly string[]> = {
  sales: ['purchased', 'salesCount', 'salesValue', 'lastSaleAt'],
  conversation: ['lastContactAt', 'lastMessageAt', 'lastInboundAt', 'messageCount', 'wroteAgain'],
  messages: ['messageCount', 'wroteAgain'],
  calls: [
    'lastContactAt',
    'lastCallAt',
    'lastCallDateStated',
    'lastCallOutcome',
    'callAttempts',
    'callsConnected',
  ],
  visit: [
    'customerType', 'storeVisited', 'salesperson', 'lastVisitAt', 'visitPurpose', 'visitSource',
    'occasion', 'productCategory', 'budgetRange', 'visitOutcomePurchased', 'nonPurchaseReason',
    'recommendedAction', 'npsMessageSentAt', 'npsResponseReceivedAt', 'savingScheme',
    'savingSchemeReason', 'referralName', 'referralPhone',
  ],
  googleReview: ['googleReviewTaken'],
  followUps: ['nextFollowUp', 'lastFollowUpDoneAt', 'followUpNote'],
  lead: ['leadStage', 'leadSource', 'campaign'],
  nps: ['npsScore'],
  npsFollowups: ['followup1', 'followup2'],
  scheme: ['schemeStatus'],
  tags: ['tags'],
};

/**
 * A guard that fails loudly here rather than quietly in a file.
 *
 * `NEEDS` above lists every field that costs a query. A catalogue field missing
 * from it would be a column whose signal is never fetched — a heading with an
 * empty column under it, for the one tenant who chose it. The fields that read
 * straight off the customer's own row are the exceptions, named once.
 */
const ON_THE_PARTY_ROW: readonly string[] = [
  'name', 'phone', 'email', 'city', 'birthday', 'anniversary', 'createdAt', 'store',
];

/** Every catalogue field that is fetched by one of the queries below. */
export const CUSTOMER_SIGNAL_FIELDS: ReadonlySet<string> = new Set(
  Object.values(NEEDS).flat(),
);

/** Catalogue fields that need no query at all. Asserted against the catalogue. */
export const CUSTOMER_ROW_FIELDS: ReadonlySet<string> = new Set(ON_THE_PARTY_ROW);

/** The tables the gather below reads. Narrowed so the spec can hand it a double. */
export type SignalReader = Pick<
  PrismaClient,
  | 'sale' | 'conversation' | 'message' | 'callLog' | 'leadNote' | 'checkIn' | 'leadFollowUp'
  | 'lead' | 'npsResponse' | 'npsFollowup' | 'schemeMember' | 'partyTagAssignment'
  // The latest visit is `DISTINCT ON`, which Prisma's query builder has no
  // spelling for. See the `visit` group below for why it has to be raw.
  | '$queryRaw'
>;

/** One row of the latest-visit query. Raw SQL, so every column is named here. */
type VisitRow = {
  partyId: string | null;
  timeIn: Date;
  visitDate: Date | null;
  purpose: string;
  purposeCode: string | null;
  outcome: string | null;
  repName: string | null;
  recommendedAction: string | null;
  referralName: string | null;
  referralPhone: string | null;
  npsMessageSentAt: Date | null;
  npsResponseReceivedAt: Date | null;
  metadata: Prisma.JsonValue | null;
  storeName: string | null;
  attendedByName: string | null;
};

function chunked<T>(items: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The signals bag for one party, created on first write. */
function slot(map: Map<string, CustomerSignals>, partyId: string): CustomerSignals {
  const found = map.get(partyId);
  if (found) return found;
  const fresh: CustomerSignals = {};
  map.set(partyId, fresh);
  return fresh;
}

/**
 * Everything the chosen columns need, for a whole page of customers at once.
 *
 * The ONLY scoping this applies is `organisationId` plus the ids it was handed.
 * That is correct and it is also load-bearing: the ids have already been through
 * `directoryScope` and the salesperson filter, so a salesperson's export cannot
 * reach another branch's customer here. Re-deriving store scope per signal would
 * be a second opinion about whose customers these are, and the two would drift.
 *
 * What it does NOT narrow is a customer's own history by branch: a Bandra
 * customer's visit to Andheri is still their visit. The leads export reads it
 * the same way.
 *
 * ## What one export costs
 *
 * One statement per chunk of 2,000 ids per signal GROUP the chosen columns ask
 * for — so the twelve-column default is four groups and the register preset is
 * four, while a tenant who ticks every box is eleven plus the message counts.
 * At the 20,000-row ceiling that is 40 statements for either of the shipped
 * shapes and 110 for a format that asks for everything. The groups run at once
 * (see below), so the ceiling in ROUND TRIPS is ten, not a hundred and ten.
 */
export async function gatherCustomerSignals(
  prisma: SignalReader,
  organisationId: string,
  partyIds: readonly string[],
  needs: (field: string) => boolean,
): Promise<Map<string, CustomerSignals>> {
  const signals = new Map<string, CustomerSignals>();
  if (!partyIds.length) return signals;
  const wants = (group: keyof typeof NEEDS) => NEEDS[group].some(needs);
  const batches = chunked(partyIds);

  /*
   * THE GROUPS RUN TOGETHER; THE CHUNKS INSIDE A GROUP RUN ONE AFTER ANOTHER.
   *
   * All of it was serial, which at the 20,000-row ceiling is ten chunks times
   * eleven groups: a hundred and ten round trips nose to tail, holding one Nest
   * worker and one pool connection for as long as that takes. A quarterly
   * register download for a big tenant hit the proxy's timeout long before it
   * could be a wrong number — and the thing being improved on was a `take:
   * 10000` of seven cheap columns.
   *
   * Running the groups at once is safe because each writes DISJOINT keys of the
   * same bag: `sales`, `lastCallAt`, `visit`, `tags` and the rest never touch
   * one another's. `slot` is get-or-create with no await between the get and
   * the set, and every fold below is a plain synchronous loop, so two groups
   * cannot lose each other's write. The one genuine ordering constraint is that
   * the message counts need the conversation ids, which is why that pair stays
   * inside ONE group, sequentially, instead of being queued as two.
   *
   * The chunks inside a group stay serial deliberately. Eleven concurrent
   * statements is a load a small pool absorbs by queueing; a hundred and ten
   * would be every signal of every chunk at once, which is how one export
   * starves every other request in the process.
   */
  const queued: Promise<void>[] = [];
  /** Start a group NOW and keep its promise for the `Promise.all` at the end. */
  const queue = (run: () => Promise<void>) => void queued.push(run());

  if (wants('sales')) {
    queue(async () => {
      for (const ids of batches) {
        const rows = await prisma.sale.groupBy({
          by: ['partyId'],
          /*
           * Only uncancelled `sale` documents. The directory's own `_count` on
           * the relation includes proformas, returns and cancelled bills, which
           * is why it is not reused: a "Value of purchase" column built on it
           * would add a return to the money that came in.
           */
          where: { organisationId, partyId: { in: [...ids] }, isCancelled: false, docType: 'sale' },
          _count: { _all: true },
          _sum: { totalAmount: true },
          _max: { docDate: true },
        });
        for (const row of rows) {
          if (!row.partyId) continue;
          slot(signals, row.partyId).sales = {
            count: row._count._all,
            value: row._sum.totalAmount ? Number(row._sum.totalAmount) : 0,
            lastAt: row._max.docDate ?? null,
          };
        }
      }
    });
  }

  if (wants('conversation')) {
    queue(async () => {
      /** conversationId -> partyId, so the message counts can be folded per person. */
      const owner = new Map<string, string>();
      for (const ids of batches) {
        const rows = await prisma.conversation.findMany({
          // `audience: 'customer'` keeps the staff digest threads out: they go
          // through the same outbox and would otherwise read as us having been
          // in touch with the customer.
          where: { organisationId, audience: 'customer', partyId: { in: [...ids] } },
          select: { id: true, partyId: true, lastMessageAt: true, lastInboundAt: true },
        });
        for (const row of rows) {
          if (!row.partyId) continue;
          owner.set(row.id, row.partyId);
          const bag = slot(signals, row.partyId);
          const prior = bag.conversation;
          bag.conversation = {
            lastMessageAt: latest(prior?.lastMessageAt ?? null, row.lastMessageAt),
            lastInboundAt: latest(prior?.lastInboundAt ?? null, row.lastInboundAt),
            messages: prior?.messages ?? 0,
            wroteAgain: prior?.wroteAgain ?? false,
          };
        }
      }

      if (wants('messages') && owner.size) {
        /*
         * Grouped by thread AND direction in one pass. `Message` is the biggest
         * table in the database, so the count and the "wrote again" test must not
         * be two scans of it — and `direction` in the `by` is what lets one result
         * answer both.
         */
        for (const convIds of chunked([...owner.keys()])) {
          const rows = await prisma.message.groupBy({
            by: ['conversationId', 'direction'],
            where: { organisationId, conversationId: { in: convIds } },
            _count: { _all: true },
          });
          for (const row of rows) {
            const partyId = owner.get(row.conversationId);
            if (!partyId) continue;
            const bag = slot(signals, partyId).conversation;
            if (!bag) continue;
            bag.messages += row._count._all;
            /*
             * Decided on THIS thread's own inbound count, then OR-ed in — not
             * added to a running total and tested at the end. A customer who
             * tapped two different adverts and sent one message in each has two
             * inbound messages and has written again in neither, which is
             * exactly what Ad Analytics reports for those two campaigns.
             *
             * One (conversationId, direction) pair appears in one group of one
             * chunk, so `row._count._all` IS that thread's whole inbound count.
             */
            if (row.direction === 'inbound' && row._count._all > 1) bag.wroteAgain = true;
          }
        }
      }
    });
  }

  if (wants('calls')) {
    queue(async () => {
      for (const ids of batches) {
        /*
         * BOTH CALL RECORDS, AND WHY THIS IS ROWS AND NOT AN AGGREGATE.
         *
         * It was `callLog.groupBy({ _max: startedAt })` — one aggregate, and
         * wrong in two ways. It missed every call logged on the customer screen
         * (a `LeadNote` of kind 'call'; `call-note.ts` records why the manual
         * path deliberately writes no `CallLog`), so the column's own catalogue
         * note promised handset-dialled calls it could not see. And a `_max`
         * cannot carry the OUTCOME of the call it found, which is the column
         * head office actually needs: a date tells "No answer" and "Spoke to
         * her for twenty minutes" apart not at all.
         *
         * So four scalar columns per call row are fetched and folded here. That
         * is the pattern the `visit` group below was rewritten AWAY from, and
         * the objection there does not apply: that one transferred every
         * check-in of every customer WITH its `metadata` JSON and two joined
         * tables, to keep one row in a hundred. These rows are four scalars
         * with no JSON and no joins, and a jewellery customer has a handful of
         * calls, not a check-in history. If a tenant ever runs real telephony at
         * volume — hundreds of calls per customer — the fix is the same
         * `DISTINCT ON` the visit group uses, over a UNION of the two tables.
         *
         * The two statements run together because they write the same disjoint
         * slot and neither depends on the other.
         */
        const [notes, logs] = await Promise.all([
          prisma.leadNote.findMany({
            /*
             * By customer OR by one of their leads, which is the same reach
             * `Customer360Service.lastCallFor` uses. A call logged against an
             * enquiry carries `leadId` and no `partyId`, so a plain `partyId`
             * filter would make the sheet and the customer screen give two
             * different answers to "when did we last speak to them".
             */
            where: {
              organisationId,
              kind: CALL_NOTE_KIND,
              OR: [{ partyId: { in: [...ids] } }, { lead: { partyId: { in: [...ids] } } }],
            },
            select: {
              partyId: true,
              createdAt: true,
              occurredAt: true,
              callDisposition: true,
              lead: { select: { partyId: true } },
            },
          }),
          prisma.callLog.findMany({
            /*
             * Organisation and party, matching the note half above — and now
             * matching both screens too. `callAttemptsForParty` (crm/call-attempts.ts)
             * was made to count the same way for the same reason this gather
             * does: an attempt is a party-level fact, the role filter belongs at
             * the gate that chose these ids, and a sheet whose "Call attempts"
             * disagreed with the customer card was one of three numbers for one
             * question.
             */
            where: { organisationId, partyId: { in: [...ids] } },
            select: {
              partyId: true,
              startedAt: true,
              provider: true,
              disposition: true,
            },
          }),
        ]);

        /** One call, reduced to the four things every column here needs. */
        type Attempt = {
          partyId: string;
          at: Date;
          /** Did somebody state the DAY of the call, or is this the write-up? */
          stated: boolean;
          outcome: string | null;
        };

        const attempts: Attempt[] = [];
        for (const n of notes) {
          const partyId = n.partyId ?? n.lead?.partyId;
          if (!partyId) continue;
          attempts.push({
            partyId,
            at: effectiveNoteDate(n),
            // NULL `occurredAt` means nobody stated a date — true of every note
            // written before the column existed — so the row is dated by when
            // it was typed and says so.
            stated: n.occurredAt != null,
            outcome: n.callDisposition,
          });
        }
        for (const c of logs) {
          if (!c.partyId) continue;
          attempts.push({
            partyId: c.partyId,
            at: c.startedAt,
            /*
             * `logCall` hardcodes `startedAt: new Date()` for a manual row, so
             * a 'manual' provider's "call time" IS the moment of the write-up —
             * the same inferred date the note path keeps separate. A provider's
             * row came off the network and is measured.
             */
            stated: c.provider !== 'manual',
            outcome: c.disposition,
          });
        }

        for (const a of attempts) {
          const bag = slot(signals, a.partyId);
          const tally: CallAttempts =
            bag.callAttempts ?? (bag.callAttempts = { attempts: 0, connected: 0, outcomeStated: 0 });
          tally.attempts += 1;
          // `undefined` for an outcome nobody recorded AND for one in the
          // tenant's own words: neither is evidence either way, so neither
          // counts as stated. See `outcomeConnected`.
          const connected = outcomeConnected(a.outcome);
          if (connected !== undefined) {
            tally.outcomeStated += 1;
            if (connected) tally.connected += 1;
          }
          // Latest wins, and the outcome and the stated flag travel WITH the
          // date they belong to. Reading "the latest date" and "the most recent
          // outcome" from two separate aggregates is how a sheet ends up
          // pairing Tuesday's date with Monday's outcome.
          if (!bag.lastCallAt || a.at > bag.lastCallAt) {
            bag.lastCallAt = a.at;
            bag.lastCallStated = a.stated;
            bag.lastCallOutcome = a.outcome;
          }
        }
      }
    });
  }

  if (wants('visit')) {
    queue(async () => {
      for (const ids of batches) {
        /*
         * ONE ROW PER PARTY, picked by Postgres rather than by us.
         *
         * This was a `findMany` ordered by (partyId, timeIn desc) that kept the
         * first row of each run while iterating. One statement, but it
         * transferred EVERY check-in of every customer on the page — `metadata`
         * JSON, the branch and the salesperson joined on — to keep one row in a
         * hundred. On a two-year-old tenant that is tens of thousands of rows
         * per chunk to answer two thousand questions, ten times over, and it is
         * how a quarterly export OOMs instead of being slow.
         *
         * `DISTINCT ON` is the Postgres feature for precisely this and Prisma
         * has no spelling for it: `groupBy` cannot return `metadata` at all,
         * and the two-step "max timeIn, then fetch those rows" needs an OR of
         * two thousand (partyId, timeIn) pairs. The joins are LEFT because a
         * visit always has a branch but need not have an `attendedBy`.
         *
         * `outcome` rides along because it is the register's own answer to
         * "Purchased a product" — her column, which used to be filled from
         * linked bills instead. See `visitPurchaseCell`.
         */
        const rows = await prisma.$queryRaw<VisitRow[]>(Prisma.sql`
          SELECT DISTINCT ON (v."partyId")
                 v."partyId"               AS "partyId",
                 v."timeIn"                AS "timeIn",
                 v."visitDate"             AS "visitDate",
                 v."purpose"::text         AS "purpose",
                 v."purposeCode"           AS "purposeCode",
                 v."outcome"::text         AS "outcome",
                 v."repName"               AS "repName",
                 v."recommendedAction"     AS "recommendedAction",
                 v."referralName"          AS "referralName",
                 v."referralPhone"         AS "referralPhone",
                 v."npsMessageSentAt"      AS "npsMessageSentAt",
                 v."npsResponseReceivedAt" AS "npsResponseReceivedAt",
                 v."metadata"              AS "metadata",
                 s."name"                  AS "storeName",
                 u."name"                  AS "attendedByName"
          FROM "CheckIn" v
          LEFT JOIN "Store" s ON s."id" = v."storeId"
          LEFT JOIN "User" u ON u."id" = v."attendedById"
          WHERE v."organisationId" = ${organisationId}
            AND v."partyId" IN (${Prisma.join(ids)})
          ORDER BY v."partyId", v."timeIn" DESC
        `);
        for (const row of rows) {
          if (!row.partyId) continue;
          // No "first of the run" test any more: DISTINCT ON returns one row per
          // party, and a party is in exactly one chunk.
          slot(signals, row.partyId).visit = {
            timeIn: row.timeIn,
            visitDate: row.visitDate ?? null,
            storeName: row.storeName ?? null,
            purpose: row.purpose,
            purposeCode: row.purposeCode ?? null,
            outcome: row.outcome ?? null,
            // The id first, the display string second: `repName` is kept only for
            // rows written before `attendedById` existed, and a name is not an
            // identity.
            salesperson: row.attendedByName ?? row.repName ?? null,
            recommendedAction: row.recommendedAction ?? null,
            referralName: row.referralName ?? null,
            referralPhone: row.referralPhone ?? null,
            npsMessageSentAt: row.npsMessageSentAt ?? null,
            npsResponseReceivedAt: row.npsResponseReceivedAt ?? null,
            metadata: row.metadata ?? null,
          };
        }
      }
    });
  }

  if (wants('googleReview')) {
    queue(async () => {
      for (const ids of batches) {
        /*
         * Folded across EVERY visit, which is why it is its own query rather than
         * a field off the latest one. A review given on somebody's first visit
         * has not stopped having happened, and reading only the most recent visit
         * would retract it the next time they walked in.
         */
        const rows = await prisma.checkIn.groupBy({
          by: ['partyId', 'googleReviewTaken'],
          where: { organisationId, partyId: { in: [...ids] } },
          _count: { _all: true },
        });
        for (const row of rows) {
          if (!row.partyId) continue;
          const bag = slot(signals, row.partyId);
          if (row.googleReviewTaken === true) bag.googleReview = true;
          else if (row.googleReviewTaken === false && bag.googleReview !== true) {
            bag.googleReview = false;
          } else if (bag.googleReview === undefined) {
            // A null answer is "not recorded", and the only thing it may set is
            // the absence of an answer — never NO.
            bag.googleReview = null;
          }
        }
      }
    });
  }

  if (wants('followUps')) {
    queue(async () => {
      for (const ids of batches) {
        /*
         * One read for both questions. `LeadFollowUp` has no `partyId`, so it is
         * reached through the lead — the same path `Customer360Service` takes.
         * Ordered by due day so the first outstanding row IS the next one owed.
         */
        const rows = await prisma.leadFollowUp.findMany({
          where: { lead: { organisationId, partyId: { in: [...ids] } } },
          orderBy: { dueDate: 'asc' },
          select: {
            done: true,
            dueDate: true,
            doneAt: true,
            note: true,
            lead: { select: { partyId: true } },
          },
        });
        for (const row of rows) {
          const partyId = row.lead?.partyId;
          if (!partyId) continue;
          const bag = slot(signals, partyId);
          if (!row.done) {
            if (!bag.nextFollowUpOn) bag.nextFollowUpOn = row.dueDate;
            continue;
          }
          if (!row.doneAt) continue;
          if (!bag.followUpDone || row.doneAt > bag.followUpDone.at) {
            bag.followUpDone = { at: row.doneAt, note: row.note ?? null };
          }
        }
      }
    });
  }

  if (wants('lead')) {
    queue(async () => {
      for (const ids of batches) {
        const rows = await prisma.lead.findMany({
          where: { organisationId, partyId: { in: [...ids] } },
          orderBy: { createdAt: 'desc' },
          select: { partyId: true, stage: true, source: true, outcome: true, attributes: true },
        });
        /*
         * WHICH lead, said out loud: their most recent OPEN enquiry, and their
         * most recent of any kind only if none is open.
         *
         * A customer can have several, and "the latest" alone would put a stage
         * of `won` beside a person currently being quoted for something else.
         * `open` tracks separately so the first open row wins however many closed
         * ones were created after it.
         */
        const closed = new Set<string>();
        const open = new Set<string>();
        for (const row of rows) {
          if (!row.partyId) continue;
          const isOpen = row.outcome === 'open';
          if (isOpen ? open.has(row.partyId) : closed.has(row.partyId) || open.has(row.partyId)) {
            continue;
          }
          const attrs = (row.attributes ?? {}) as Record<string, unknown>;
          slot(signals, row.partyId).lead = {
            stage: row.stage,
            source: row.source,
            campaign: str(attrs.campaignName),
          };
          if (isOpen) open.add(row.partyId);
          else closed.add(row.partyId);
        }
      }
    });
  }

  if (wants('nps')) {
    queue(async () => {
      for (const ids of batches) {
        const rows = await prisma.npsResponse.findMany({
          where: { organisationId, partyId: { in: [...ids] } },
          orderBy: { submittedAt: 'desc' },
          select: { partyId: true, score: true },
        });
        for (const row of rows) {
          if (!row.partyId) continue;
          const bag = slot(signals, row.partyId);
          if (bag.npsScore === undefined) bag.npsScore = row.score ?? null;
        }
      }
    });
  }

  if (wants('npsFollowups')) {
    queue(async () => {
      for (const ids of batches) {
        const rows = await prisma.npsFollowup.findMany({
          where: { organisationId, partyId: { in: [...ids] } },
          orderBy: { submittedAt: 'desc' },
          select: { partyId: true, response: true },
        });
        for (const row of rows) {
          if (!row.partyId) continue;
          const bag = slot(signals, row.partyId);
          // Her sheet wants two columns, not one cell with both joined into it —
          // that is what the NPS workbook does, and she asked for Followup and
          // Followup 2 side by side.
          bag.followups ??= [];
          if (bag.followups.length < 2) bag.followups.push(row.response ?? '');
        }
      }
    });
  }

  if (wants('scheme')) {
    queue(async () => {
      for (const ids of batches) {
        const rows = await prisma.schemeMember.findMany({
          where: { organisationId, partyId: { in: [...ids] } },
          orderBy: { enrolledAt: 'desc' },
          select: { partyId: true, status: true, enrolledAt: true },
        });
        for (const row of rows) {
          if (!row.partyId) continue;
          const bag = slot(signals, row.partyId);
          if (!bag.scheme) bag.scheme = { status: row.status, enrolledAt: row.enrolledAt };
        }
      }
    });
  }

  if (wants('tags')) {
    queue(async () => {
      for (const ids of batches) {
        const rows = await prisma.partyTagAssignment.findMany({
          where: { organisationId, partyId: { in: [...ids] } },
          select: { partyId: true, tag: { select: { name: true, sortOrder: true } } },
        });
        const ordered = new Map<string, { name: string; sortOrder: number }[]>();
        for (const row of rows) {
          const list = ordered.get(row.partyId) ?? [];
          list.push(row.tag);
          ordered.set(row.partyId, list);
        }
        for (const [partyId, list] of ordered) {
          // Same order as the chips on the directory row, so the sheet and the
          // screen read the same way round.
          slot(signals, partyId).tags = list
            .sort((a, b) => a.sortOrder - b.sortOrder)
            .map((t) => t.name);
        }
      }
    });
  }

  /*
   * One rejection fails the export, which is right: a sheet missing a signal
   * nobody was told about is the failure this whole file exists to prevent.
   * `Promise.all` has a handler on every queued group, so the losing groups
   * cannot surface as unhandled rejections either.
   */
  await Promise.all(queued);
  return signals;
}

/**
 * Catalogue columns that nothing above would fetch or write.
 *
 * The one failure the format machinery cannot catch on its own:
 * `sanitiseExportFormat` refuses a column the CATALOGUE does not name, and this
 * names a catalogue column the BUILDER has nothing to put under. It reaches a
 * person as a heading with an empty column beneath it, for the one tenant who
 * ticked that box — so `customer-export-rows.spec.ts` asserts it is empty.
 */
export function unfillableCustomerColumns(): string[] {
  return CUSTOMER_EXPORT_FIELDS.filter(
    (f) => !CUSTOMER_SIGNAL_FIELDS.has(f.field) && !CUSTOMER_ROW_FIELDS.has(f.field),
  ).map((f) => f.field);
}
