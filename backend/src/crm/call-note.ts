/**
 * Manual call logging — the pure part.
 *
 * The client asked for "an option under notes where manager can put date of
 * call", and then to see it "under past conversations" on the customer. That is
 * two facts about one event that the rest of the system kept conflating: WHEN
 * the call happened, and WHEN somebody got round to writing it up.
 *
 * ## Why a note and not a CallLog
 *
 * `CallLog` is a telephony record. Its rows carry a provider, a duration, two
 * numbers and a disposition, and `CallingService.logCall` can only write one
 * against a Task, hardcoding `startedAt: new Date()`. Reaching it from here
 * would mean a second task-free endpoint whose rows have no duration, no
 * numbers and no provider evidence — a row shaped like measured telephony,
 * sitting in the call reports beside real ones. A blank is the honest answer, so
 * the manual remark stays what it is: a note, of `kind: 'call'`, a word both
 * note DTOs already accepted.
 *
 * Writing both would be worse than either: `party-history.ts` counts `callLog`
 * and `leadNote` separately, so one call would show up as "1 call, 1 note", and
 * the customer timeline would carry it twice.
 *
 * Everything here is deliberately free of Nest and Prisma so the decisions can
 * be asserted directly — see call-note.spec.ts.
 */

/** The `LeadNote.kind` a manually logged call is stored under. */
export const CALL_NOTE_KIND = 'call';

/**
 * The timeline type a manually logged call projects as.
 *
 * NOT `call.logged`, which the calling workspace already emits for a real
 * `CallLog` row: that event points at a record with a duration and a
 * disposition behind it, and a report that needs provider evidence has to be
 * able to tell the two apart. The customer screen's "Calls" filter matches the
 * `call.` prefix, so both still land under it.
 */
export const CALL_NOTE_EVENT_TYPE = 'call.noted';

/** Phone, for every manually logged call. The channel IS the point of the kind. */
export const CALL_NOTE_CHANNEL = 'phone';

/** 'inbound' (they rang us) | 'outbound' (we rang them) — `CallLog`'s own words. */
export const CALL_DIRECTIONS = ['inbound', 'outbound'] as const;
export type CallDirection = (typeof CALL_DIRECTIONS)[number];

/** The subset of a note row the date and summary rules need. */
export interface DatedNote {
  createdAt: Date;
  occurredAt?: Date | null;
}

/**
 * When this note's event happened, as far as anybody has said.
 *
 * The one place the `occurredAt ?? createdAt` fallback is spelled out. Every
 * note written before the column existed has `occurredAt` NULL, which means
 * "nobody stated a date" rather than "it happened at the epoch" — so the typed
 * date is the best available answer, and it is not dressed up as a stated one.
 */
export function effectiveNoteDate<T extends DatedNote>(note: T): Date {
  return note.occurredAt ?? note.createdAt;
}

/**
 * Notes ordered by when their event happened, newest first.
 *
 * Deliberately not the order the database returns. `notesFor` pages on
 * `createdAt` because that is the indexed, immutable key a cursor can rely on;
 * a list of CALLS, though, is read to answer "when did we last speak to them",
 * and a call logged late would sit at the top of a typed-date list and give the
 * wrong answer. Ties fall back to the typed date, then to the id, so the order
 * is total and a re-render never reshuffles two calls dated the same day.
 *
 * APPLIED BY `notesFor`, over the page it returns. It was written and then not
 * called, so the endpoint's own comment promised call-date order while the API
 * returned typed-date order, and the only thing holding the list right was the
 * frontend sorting it a second time. Any other caller that believed the
 * documentation would have had the wrong call at the top.
 */
export function sortByEventDate<T extends DatedNote & { id: string }>(notes: readonly T[]): T[] {
  return [...notes].sort((a, b) => {
    const delta = effectiveNoteDate(b).getTime() - effectiveNoteDate(a).getTime();
    if (delta !== 0) return delta;
    const typed = b.createdAt.getTime() - a.createdAt.getTime();
    return typed !== 0 ? typed : b.id.localeCompare(a.id);
  });
}

/** Human-readable direction, for a summary line somebody reads in a hurry. */
export function describeDirection(direction?: string | null): string | null {
  if (direction === 'outbound') return 'we called';
  if (direction === 'inbound') return 'they called';
  return null;
}

/**
 * The one-line summary a logged call shows on the customer's timeline.
 *
 * Carries the remark, because "what was said" is the whole reason the row
 * exists and a timeline reading "Call logged" tells a manager nothing. Direction
 * and disposition are appended only when they were actually given — an absent
 * disposition is left absent rather than filled with "N/A", which reads as an
 * answer somebody gave.
 */
export function callNoteSummary(input: {
  text: string;
  callDirection?: string | null;
  callDisposition?: string | null;
}): string {
  const remark = input.text.trim();
  const shortened = remark.length > 120 ? `${remark.slice(0, 117)}…` : remark;
  const qualifiers = [describeDirection(input.callDirection), input.callDisposition?.trim()]
    .filter((p): p is string => !!p)
    .join(', ');
  return qualifiers ? `Call (${qualifiers}) — ${shortened}` : `Call — ${shortened}`;
}

/** The summary line for every other note kind. Unchanged from before calls existed. */
export function plainNoteSummary(text: string): string {
  const remark = text.trim();
  return `Note added — ${remark.length > 80 ? `${remark.slice(0, 77)}…` : remark}`;
}

/**
 * Asia/Kolkata, in minutes. Every branch is in one zone today (see the note in
 * store-scope.service.ts), and the DTO has no store to ask — validation runs
 * before the party is loaded. Taken as a parameter by the rule below so the day
 * the business opens abroad, that rule takes the store's offset instead of this.
 */
export const IST_OFFSET_MINUTES = 330;

/**
 * The earliest day a call may be dated to, as the form spells a date.
 *
 * There was no floor at all, so `occurredAt: '1899-01-01'` was accepted and
 * wrote an `ActivityEvent` at that instant — a row that then sits below every
 * other event on the customer's timeline for ever and makes "when did we first
 * hear from her" read as the nineteenth century. A typo in the year field is
 * the whole mechanism: 1026 for 2026, 1999 for 2019.
 *
 * 2000-01-01 rather than something tighter, because the floor's job is to
 * refuse the impossible and not to second-guess the business. The legacy
 * APRS-SJEP data predates CaratOS by years and a call remembered from it is a
 * legitimate thing to write up; a call from before this millennium is not.
 */
export const CALL_DATE_FLOOR = '2000-01-01';

/**
 * `CALL_DATE_FLOOR` in the same shifted coordinates the rule below compares in:
 * the first moment of that day AT THE BRANCH, so the bound lands on a calendar
 * day rather than 05:30 into one.
 */
const CALL_DATE_FLOOR_LOCAL = Date.parse(`${CALL_DATE_FLOOR}T00:00:00Z`);

/**
 * Is this stated call date one a person could already have made the call on?
 *
 * ## Why a whole calendar day of slack rather than `> Date.now()`
 *
 * The form sends a date, not an instant: "2026-12-03" parses as midnight UTC,
 * which is 05:30 the same morning in Asia/Kolkata. A bare comparison against
 * `now` therefore refuses TODAY for anybody logging a call before half past
 * five — the exact hour a night-shift manager writes up the evening's calls.
 *
 * So the rule is stated in days, not instants: the call may not be dated to a
 * calendar day that has not begun at the business yet. Tomorrow is refused,
 * today is accepted whatever the clock says, and no silent 5h30m hole opens up
 * in the middle of the night.
 *
 * The lower bound is `CALL_DATE_FLOOR` — see it for why a date that old is a
 * typo and not a memory.
 */
export function isStatedCallDateAllowed(
  stated: Date,
  now: Date,
  tzOffsetMinutes = IST_OFFSET_MINUTES,
): boolean {
  if (Number.isNaN(stated.getTime())) return false;
  const statedLocal = stated.getTime() + tzOffsetMinutes * 60_000;
  if (statedLocal < CALL_DATE_FLOOR_LOCAL) return false;
  const localNow = new Date(now.getTime() + tzOffsetMinutes * 60_000);
  const startOfTomorrowLocal = Date.UTC(
    localNow.getUTCFullYear(),
    localNow.getUTCMonth(),
    localNow.getUTCDate() + 1,
  );
  return statedLocal < startOfTomorrowLocal;
}


/* ===================================================== the outcome of a call
 *
 * ## Why there is a canonical list at all, when the column is free text
 *
 * `LeadNote.callDisposition` and `CallLog.disposition` are both free text, and
 * that is deliberate: the vocabulary is the tenant's ("prescription collected"
 * means nothing to a jeweller) and an enum would need a migration per customer.
 * What was NOT deliberate is that the two screens which write those columns
 * seeded two different spellings of the same outcome. The calling queue's
 * dialog offered `{ value: 'no_answer', label: 'No answer' }`; the customer
 * screen's Callings dialog offered the bare string `"No answer"`. One outcome,
 * two stored values, and any report that groups on the column counts them as
 * two kinds of thing — which is the whole of "no answer" as a measurement.
 *
 * So: the words stay free, and the KNOWN words get one spelling. Anything a
 * person types that matches a known outcome is stored under that outcome's
 * canonical value; anything else is stored exactly as typed, trimmed. Nothing
 * is refused.
 */

/**
 * One outcome a call can come to, and the two facts a reader needs from it.
 *
 * `connected` is the question lead quality actually turns on: "3 attempts,
 * never connected" is a different lead from "spoke twice, still deciding", and
 * no count of calls can tell them apart. It is a property of the OUTCOME, not
 * of the row, which is why it lives here and not in a column — a tenant who
 * invents their own outcome gets `undefined` from `outcomeConnected`, i.e.
 * nobody knows, which is reported as "not recorded" rather than as a failure
 * to connect.
 *
 * `booksNextCall` is only ever a DEFAULT for the "book the next call" tick on
 * the form. It is not a rule engine and must never book anything by itself: the
 * vocabulary is the tenant's, so an outcome-to-interval table is per-tenant
 * configuration — a module, not a field.
 */
export interface CallOutcome {
  value: string;
  label: string;
  /** Did a person actually speak to them? */
  connected: boolean;
  /** Does this outcome usually mean another call is owed? A default only. */
  booksNextCall: boolean;
  /**
   * Other spellings of this same outcome that are ALREADY IN THE DATABASE.
   *
   * Not a thesaurus and not an invitation to collect synonyms: every entry here
   * is a spelling some screen actually shipped and people actually tapped, so
   * the rows exist and have to reconcile. New screens offer `label`, which needs
   * no alias — see `CALL_OUTCOME_SUGGESTIONS`.
   *
   * This exists because of one shipped chip. The customer screen's Callings
   * dialog offered "Call back later", which `outcomeKey` reduces to
   * `call back later` — a key the map held neither as the value (`callback`) nor
   * as the label (`asked to call back`). It was the commonest follow-up outcome
   * on that screen and the only one of the four chips that did not reconcile, so
   * a caller who spoke to somebody three times and tapped it each time read as
   * "3 attempts, outcome not recorded": 3 in Call attempts and a BLANK in Calls
   * connected, on a lead that connected every single time. The measurement this
   * whole file exists to produce, failing on its own default chip.
   */
  aliases?: readonly string[];
}

/**
 * The outcomes every business shares, with the two spellings reconciled.
 *
 * `value` is what gets stored. `label` is what a human reads, and also what the
 * customer screen used to store, which is why both are matched on the way in.
 *
 * `switched_off` is here and not in the frontend's older `CALL_DISPOSITIONS`
 * list because the Callings dialog has been offering "Switched off" as a
 * one-tap suggestion since it shipped. Folding it into `no_answer` would
 * relabel outcomes people have already typed — a phone that is off and a phone
 * that rings out are different facts about reachability — so it is an outcome
 * in its own right.
 */
export const CALL_OUTCOMES: readonly CallOutcome[] = [
  { value: 'connected', label: 'Spoke to them', connected: true, booksNextCall: false },
  { value: 'no_answer', label: 'No answer', connected: false, booksNextCall: true },
  { value: 'switched_off', label: 'Switched off', connected: false, booksNextCall: true },
  { value: 'busy', label: 'Busy', connected: false, booksNextCall: true },
  {
    value: 'callback',
    label: 'Asked to call back',
    connected: true,
    booksNextCall: true,
    /*
     * "Call back later" is the exact string the Callings dialog shipped as its
     * fourth one-tap chip; "call back" is the short form people type in the free
     * box beside it. Both mean a person answered and asked to be rung again,
     * which is why they reconcile to an outcome whose `connected` is true.
     */
    aliases: ['call back later', 'call back'],
  },
  { value: 'not_interested', label: 'Not interested', connected: true, booksNextCall: false },
  { value: 'wrong_number', label: 'Wrong number', connected: false, booksNextCall: false },
  {
    value: 'do_not_contact',
    label: 'Asked not to be contacted',
    connected: true,
    booksNextCall: false,
  },
];

/** Whatever a person typed, reduced to the one key both spellings share. */
function outcomeKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

/**
 * Every spelling of a known outcome, pointing at the outcome.
 *
 * Built from the value, the label AND the aliases, because three screens stored
 * one of each: `'no_answer'` from the queue, `'No answer'` from the customer
 * card, and `'Call back later'` from that card's one-tap chip — see
 * `CallOutcome.aliases` for what the third one cost.
 */
const OUTCOMES_BY_KEY = new Map<string, CallOutcome>(
  CALL_OUTCOMES.flatMap((o) =>
    [o.value, o.label, ...(o.aliases ?? [])].map((spelling) => [
      outcomeKey(spelling),
      o,
    ] as [string, CallOutcome]),
  ),
);

/**
 * The outcomes offered as one tap, in the order a caller meets them.
 *
 * Canonical LABELS, deliberately: a chip is the one place the words a person
 * taps are chosen by us rather than by the tenant, so a chip that does not
 * reconcile is our bug and not their vocabulary. Offering the label means every
 * future chip reconciles by construction and needs no alias — which is the half
 * of the "Call back later" failure that is worth keeping fixed. The free text
 * box underneath is untouched; the words are still the tenant's.
 *
 * Asserted against `findCallOutcome` in call-note.spec.ts, so a chip added here
 * (or a label renamed out from under one) fails the build rather than shipping
 * a blank Calls-connected column. The frontend's own list mirrors this one and
 * its test asserts the mirror — a `.tsx` file cannot import from the server.
 */
export const CALL_OUTCOME_SUGGESTIONS: readonly string[] = [
  'Spoke to them',
  'No answer',
  'Switched off',
  'Asked to call back',
];

/** The known outcome a typed string names, or undefined for the tenant's own words. */
export function findCallOutcome(raw: string | null | undefined): CallOutcome | undefined {
  if (!raw) return undefined;
  return OUTCOMES_BY_KEY.get(outcomeKey(raw));
}

/**
 * What to STORE for an outcome somebody typed or tapped.
 *
 * A known outcome collapses to its canonical value, so "No answer", "no answer"
 * and "no_answer" become one row type in every later report. Anything unknown
 * is kept exactly as typed (trimmed), because it is the tenant's own word for
 * something and rewriting it would lose the only meaning it has. Empty becomes
 * `null`: a blank outcome is "nobody said", which is a real answer.
 */
export function normaliseCallOutcome(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return findCallOutcome(trimmed)?.value ?? trimmed;
}

/**
 * The outcome as a person reads it. The tenant's own words come back unchanged.
 *
 * Null in, null out — never "N/A" and never "Unknown", both of which read as an
 * answer somebody gave.
 */
export function describeCallOutcome(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const known = findCallOutcome(stored);
  return known ? known.label : stored.trim() || null;
}

/**
 * Did this outcome mean somebody actually spoke to the customer?
 *
 * THREE states, and the third is the point: `undefined` for an outcome nobody
 * recorded, or one in the tenant's own words whose meaning we cannot read. A
 * `false` there would turn "we did not write down how it went" into "we failed
 * to reach them", which is the number this whole feature exists to get right.
 */
export function outcomeConnected(stored: string | null | undefined): boolean | undefined {
  if (!stored) return undefined;
  return findCallOutcome(stored)?.connected;
}

/** Whether the "book the next call" tick should start ON for this outcome. */
export function outcomeBooksNextCall(stored: string | null | undefined): boolean {
  return findCallOutcome(stored)?.booksNextCall ?? false;
}

/* ============================================= how many times we have tried */

/**
 * The attempt counts behind "3 attempts, never connected".
 *
 * THREE numbers and not one, for the same reason `lastCallFor` runs two queries
 * instead of one coalesce: they answer three different questions, and a single
 * figure would be a fourth number nobody could reconcile against either screen.
 *
 * `outcomeStated` is what keeps `connected` honest. Without it, a customer rung
 * three times by somebody who never filled the outcome box in reads as "never
 * connected" — a measurement invented out of an empty column.
 */
export interface CallAttempts {
  /** Every logged call, both tables, both directions. */
  attempts: number;
  /** How many of them an outcome says a person actually spoke on. */
  connected: number;
  /** How many of them recorded an outcome that can be read at all. */
  outcomeStated: number;
}

/** "once", "twice", "5 times" — the way somebody says it out loud. */
function times(n: number): string {
  if (n === 1) return 'once';
  if (n === 2) return 'twice';
  return `${n} times`;
}

function attemptsWord(n: number): string {
  return n === 1 ? '1 attempt' : `${n} attempts`;
}

/**
 * "3 attempts, never connected" / "Spoke twice in 4 attempts".
 *
 * The one line that answers the client's lead-quality question without opening
 * anything. Null when nobody has logged a call — a blank is the honest answer,
 * and "0 attempts" would read as a count somebody took of a customer nobody has
 * rung.
 *
 * "Never connected" is claimed ONLY when every attempt recorded an outcome and
 * none of them was a conversation. Where some outcomes are missing it says
 * "none recorded as connected", which is longer and is the difference between a
 * fact and a guess: a caller who logs the call but skips the outcome box must
 * not manufacture a lead marked unreachable.
 */
export function describeCallAttempts(a: CallAttempts | null | undefined): string | null {
  if (!a || a.attempts <= 0) return null;
  if (a.connected > 0) {
    if (a.connected === a.attempts) return `Spoke ${times(a.connected)}`;
    return `Spoke ${times(a.connected)} in ${attemptsWord(a.attempts)}`;
  }
  if (a.outcomeStated === 0) return `${attemptsWord(a.attempts)}, outcome not recorded`;
  if (a.outcomeStated < a.attempts) {
    return `${attemptsWord(a.attempts)}, none recorded as connected`;
  }
  return `${attemptsWord(a.attempts)}, never connected`;
}

/* ====================================================== the NEXT call owed */

/**
 * The furthest ahead a next call may be booked. Two years.
 *
 * The mirror of `CALL_DATE_FLOOR`, and it exists for the mirror-image typo:
 * `2206` for `2026` in the year box books a follow-up a hundred and eighty
 * years out, which no queue will ever surface and nobody will ever find. Two
 * years, because a gold-savings maturity or an anniversary call a year out is a
 * legitimate thing to book and nothing in jewellery retail is owed in three.
 */
export const NEXT_CALL_HORIZON_DAYS = 730;

/**
 * Is this a day a next call could sensibly be owed on?
 *
 * The exact mirror of `isStatedCallDateAllowed`: that one refuses a day which
 * has not begun at the branch, this one refuses a day that has already ENDED
 * there. Today is allowed by both — "ring her again this evening" is a real
 * instruction, and a follow-up due today is precisely what the Calls Due queue
 * is for.
 *
 * Stated in whole calendar days at the branch for the same reason as its
 * mirror: the form sends `YYYY-MM-DD`, which parses as midnight UTC and so as
 * 05:30 the same morning in Asia/Kolkata. Compared against an instant, "today"
 * would be refused for anybody booking before half past five.
 */
export function isNextCallDateAllowed(
  picked: Date,
  now: Date,
  tzOffsetMinutes = IST_OFFSET_MINUTES,
): boolean {
  if (Number.isNaN(picked.getTime())) return false;
  const pickedLocal = picked.getTime() + tzOffsetMinutes * 60_000;
  const localNow = new Date(now.getTime() + tzOffsetMinutes * 60_000);
  const startOfTodayLocal = Date.UTC(
    localNow.getUTCFullYear(),
    localNow.getUTCMonth(),
    localNow.getUTCDate(),
  );
  if (pickedLocal < startOfTodayLocal) return false;
  return pickedLocal <= startOfTodayLocal + NEXT_CALL_HORIZON_DAYS * 86_400_000;
}

/**
 * The title the booked follow-up carries into the Calls Due queue.
 *
 * It has to say WHO and WHY, because a queue row shows the title and little
 * else before the dialog is opened: "Follow-up call" on its own is the row a
 * caller skips. The outcome is appended only when there was one — an absent
 * outcome is left absent rather than filled in.
 */
export function nextCallTaskTitle(input: {
  customerName?: string | null;
  outcome?: string | null;
}): string {
  const who = input.customerName?.trim();
  const because = describeCallOutcome(input.outcome);
  const subject = who ? `Call ${who} back` : 'Call back';
  return because ? `${subject} — ${because}` : subject;
}
