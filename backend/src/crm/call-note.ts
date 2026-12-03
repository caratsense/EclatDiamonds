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

