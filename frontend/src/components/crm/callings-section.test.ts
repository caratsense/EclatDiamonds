import { describe, expect, it } from "vitest";

import {
  callAttemptsLine,
  callDate,
  callDateIsStated,
  dateForInput,
  describeDirection,
  isFutureCallDate,
  isNextCallDateAllowed,
  lastSpokeLine,
  NEXT_CALL_HORIZON_DAYS,
  nextCallWindow,
  occurredAtForEdit,
  outcomeBooksNextCall,
  sortByCallDate,
  splitCalls,
  SUGGESTED_DISPOSITIONS,
  todayForInput,
} from "@/components/crm/callings-section";
import type { CustomerNote, LastCall } from "@/lib/queries/crm";

/**
 * Callings rests on one distinction, and every rule it implies fails SILENTLY if
 * it is wrong — which is why they are tested here rather than left to the
 * screen. A list ordered by the typed date answers "when did we last speak to
 * them" with the wrong call and looks entirely plausible doing it; a Notes count
 * that still includes calls reports four events as five and nobody notices
 * until the client adds them up against her own workbook.
 */

const note = (over: Partial<CustomerNote> & { id: string }): CustomerNote => ({
  kind: "note",
  text: "",
  createdAt: "2026-12-01T09:00:00Z",
  occurredAt: null,
  callDirection: null,
  callDisposition: null,
  authorName: "Nikita",
  partyId: "p_1",
  leadId: null,
  onLead: false,
  canEdit: true,
  ...over,
});

/** Monday's call, written up on Wednesday. */
const MONDAY_CALL = note({
  id: "n_call",
  kind: "call",
  text: "Hold the 0.70ct until Saturday",
  createdAt: "2026-12-02T09:00:00Z",
  occurredAt: "2026-11-30T00:00:00Z",
  callDirection: "outbound",
  callDisposition: "connected",
});

/** A plain note typed on Tuesday, with no stated date of its own. */
const TUESDAY_NOTE = note({ id: "n_note", text: "Prefers rose gold", createdAt: "2026-12-01T09:00:00Z" });

describe("the date a logged call is about", () => {
  it("is the stated call date when somebody stated one", () => {
    expect(callDate(MONDAY_CALL)).toBe("2026-11-30T00:00:00Z");
    expect(callDateIsStated(MONDAY_CALL)).toBe(true);
  });

  /*
   * Null means nobody said when it happened — true of every note written before
   * the field existed. The typed date is then the best answer available, and
   * `callDateIsStated` is what stops it being shown as a stated one.
   */
  it("falls back to the typed date, and says that is what it did", () => {
    expect(callDate(TUESDAY_NOTE)).toBe("2026-12-01T09:00:00Z");
    expect(callDateIsStated(TUESDAY_NOTE)).toBe(false);
  });
});

describe("calls come out of the notes count", () => {
  /*
   * The panel would otherwise read "Notes (2) · Callings (1)" for two things,
   * and a manager counting what is on file would get three.
   */
  it("splits one list in two without losing or duplicating a row", () => {
    const { calls, notes } = splitCalls([MONDAY_CALL, TUESDAY_NOTE]);
    expect(calls.map((c) => c.id)).toEqual(["n_call"]);
    expect(notes.map((n) => n.id)).toEqual(["n_note"]);
  });

  it("copes with the list not having arrived yet", () => {
    expect(splitCalls(undefined)).toEqual({ calls: [], notes: [] });
  });

  it("leaves a visit and a WhatsApp log on the notes side", () => {
    const { calls, notes } = splitCalls([
      note({ id: "v", kind: "visit" }),
      note({ id: "w", kind: "whatsapp" }),
    ]);
    expect(calls).toEqual([]);
    expect(notes.map((n) => n.id)).toEqual(["v", "w"]);
  });
});

describe("ordering calls by when the call happened", () => {
  /*
   * THE assertion. The server pages the notes list on `createdAt`, so a call
   * written up late arrives at the top; ordered by the call date it belongs
   * three days back, which is where a reader expects to find it.
   */
  it("puts the later CALL first, not the later typing", () => {
    expect(sortByCallDate([MONDAY_CALL, TUESDAY_NOTE]).map((n) => n.id)).toEqual([
      "n_note",
      "n_call",
    ]);
  });

  it("breaks a same-day tie on the typed date, so the order is total", () => {
    const earlier = note({
      id: "a",
      kind: "call",
      createdAt: "2026-12-01T09:00:00Z",
      occurredAt: "2026-11-30T00:00:00Z",
    });
    const later = note({
      id: "b",
      kind: "call",
      createdAt: "2026-12-01T11:00:00Z",
      occurredAt: "2026-11-30T00:00:00Z",
    });
    expect(sortByCallDate([earlier, later]).map((n) => n.id)).toEqual(["b", "a"]);
  });

  it("does not mutate the query cache's own array", () => {
    const rows = [MONDAY_CALL, TUESDAY_NOTE];
    sortByCallDate(rows);
    expect(rows.map((n) => n.id)).toEqual(["n_call", "n_note"]);
  });
});

describe("the date field the form opens on", () => {
  const AT_NOON_IST = { now: new Date("2026-12-03T06:30:00Z"), timeZone: "Asia/Kolkata" };

  it("defaults to today at the branch", () => {
    expect(todayForInput(AT_NOON_IST)).toBe("2026-12-03");
  });

  /*
   * The reason the rule counts DAYS and not instants. Half past midnight in
   * Mumbai is still the previous day in UTC, and a form that refused "today"
   * for the manager writing up the evening's calls would look broken.
   */
  it("still says today just after midnight at the branch", () => {
    expect(
      todayForInput({ now: new Date("2026-12-02T18:35:00Z"), timeZone: "Asia/Kolkata" }),
    ).toBe("2026-12-03");
    expect(
      isFutureCallDate("2026-12-03", {
        now: new Date("2026-12-02T18:35:00Z"),
        timeZone: "Asia/Kolkata",
      }),
    ).toBe(false);
  });

  it("refuses tomorrow and accepts last month", () => {
    expect(isFutureCallDate("2026-12-04", AT_NOON_IST)).toBe(true);
    expect(isFutureCallDate("2026-11-04", AT_NOON_IST)).toBe(false);
  });

  it("treats an empty picker as nothing to complain about yet", () => {
    expect(isFutureCallDate("", AT_NOON_IST)).toBe(false);
  });

  it("reopens an existing call on the date of the call", () => {
    expect(dateForInput(MONDAY_CALL, { timeZone: "Asia/Kolkata" })).toBe("2026-11-30");
  });

  it("reopens an undated note on the date it was typed", () => {
    expect(dateForInput(TUESDAY_NOTE, { timeZone: "Asia/Kolkata" })).toBe("2026-12-01");
  });
});

describe("correcting a call without inventing a date for it", () => {
  /*
   * THE failure this exists to stop. A call nobody dated is shown — and
   * reopened — on the day it was typed, because that is the best answer
   * available. Somebody fixes a typo in the remark and presses Save: if the
   * form sends that inferred date back, `occurredAt` is set, `dateStated` flips
   * to true, and both "date not stated" labels vanish from a call nobody ever
   * dated. An inferred date now reads as a measured one, which is the one thing
   * this feature refuses to do.
   */
  it("sends no date at all when the user never touched the field", () => {
    expect(occurredAtForEdit(dateForInput(TUESDAY_NOTE, { timeZone: "Asia/Kolkata" }), false))
      .toBeUndefined();
  });

  it("sends the date she picked when she picked one", () => {
    expect(occurredAtForEdit("2026-11-28", true)).toBe("2026-11-28");
  });

  /*
   * Also true of a call that already HAS a stated date: `occurredAt` may carry
   * a time of day, and re-sending a `YYYY-MM-DD` round trip would flatten it to
   * midnight on an edit of the remark alone. Omitted means untouched.
   */
  it("leaves an already stated date alone rather than re-sending it", () => {
    expect(occurredAtForEdit(dateForInput(MONDAY_CALL, { timeZone: "Asia/Kolkata" }), false))
      .toBeUndefined();
  });
});

describe("saying who called", () => {
  it("names the two directions in plain words", () => {
    expect(describeDirection("outbound")).toBe("we called");
    expect(describeDirection("inbound")).toBe("they called");
  });

  /** Nothing, not "unknown": nobody was asked, so nothing was answered. */
  it("says nothing when nobody said", () => {
    expect(describeDirection(null)).toBeNull();
    expect(describeDirection(undefined)).toBeNull();
  });
});

describe('the summary card\'s "when did we last speak to them"', () => {
  const opts = { now: new Date("2026-12-03T06:30:00Z"), timeZone: "Asia/Kolkata" };
  const lastCall = (over: Partial<LastCall>): LastCall => ({
    id: "n_call",
    at: "2026-11-30T00:00:00Z",
    dateStated: true,
    text: "Hold the 0.70ct until Saturday",
    direction: "outbound",
    disposition: "connected",
    authorName: "Nikita",
    onLead: false,
    ...over,
  });

  /** Weekday AND date, which is the rule `calendarDate` exists to enforce. */
  it("names the day of the call", () => {
    expect(lastSpokeLine(lastCall({}), opts)).toBe("Monday, 30 Nov");
  });

  it("gives the year once the call is from another one", () => {
    expect(lastSpokeLine(lastCall({ at: "2025-10-14T00:00:00Z" }), opts)).toBe("14 Oct 2025");
  });

  it("says Yesterday for a call made yesterday, because that is how it is read", () => {
    expect(lastSpokeLine(lastCall({ at: "2026-12-02T10:00:00Z" }), opts)).toContain("Yesterday");
  });

  /*
   * The honesty rule, on the one number a manager is most likely to quote back
   * to somebody. A call whose date nobody stated is dated by when it was typed,
   * and the card says so instead of letting an inferred date pass for a
   * measured one.
   */
  it("says out loud when the date is only when it was written up", () => {
    expect(lastSpokeLine(lastCall({ dateStated: false }), opts)).toContain("date not stated");
  });

  /** A blank, not a zero and not "N/A": nobody has logged a call. */
  it("is honest about never having spoken to them", () => {
    expect(lastSpokeLine(null, opts)).toBe("No call logged");
  });
});

/**
 * THE CHIPS, AND THE ONE THAT DID NOT RECONCILE.
 *
 * The dialog shipped `["Connected", "No answer", "Switched off", "Call back
 * later"]`. Three of those are a known outcome's value or label and reconciled;
 * the fourth — the commonest follow-up outcome on this screen — matched nothing,
 * so a caller who rang somebody three times, spoke every time and tapped it
 * every time produced "3 attempts, outcome not recorded" and a BLANK in the
 * export's Calls connected column.
 *
 * The chips are now the canonical labels, which is what stops the next one
 * needing an alias. These assertions are the client half of that guard: the
 * server's `call-note.spec.ts` asserts every label still reconciles, and this
 * asserts the list offered here is still that list, with the next-call default
 * each chip carries stated chip by chip. Adding a chip fails here until somebody
 * decides what its tick does.
 */
describe("the outcomes offered as one tap", () => {
  it("offers the canonical labels, and a decided next-call tick for each", () => {
    expect(SUGGESTED_DISPOSITIONS.map((chip) => [chip, outcomeBooksNextCall(chip)])).toEqual([
      // Spoke to them and the matter is closed.
      ["Spoke to them", false],
      // Could not reach them: the attempt is still owed.
      ["No answer", true],
      ["Switched off", true],
      // They answered and asked to be rung again.
      ["Asked to call back", true],
    ]);
  });

  /** The spelling two months of rows are stored under still has to work. */
  it("still ticks for the outcome this screen used to offer", () => {
    expect(outcomeBooksNextCall("Call back later")).toBe(true);
    expect(outcomeBooksNextCall("call back later")).toBe(true);
    // And the queue's stored values, which the same box can be typed with.
    expect(outcomeBooksNextCall("no_answer")).toBe(true);
    expect(outcomeBooksNextCall("switched_off")).toBe(true);
    expect(outcomeBooksNextCall("callback")).toBe(true);
    expect(outcomeBooksNextCall("connected")).toBe(false);
  });

  /*
   * An outcome in the tenant's own words gets NO default, exactly as the
   * server's `outcomeBooksNextCall` returns false for a word it cannot read.
   * Guessing a follow-up off "came in to collect" would tick a box she did not
   * tick, and a date she never picked is the one thing that must never be sent.
   */
  it("guesses nothing from a word it cannot read", () => {
    expect(outcomeBooksNextCall("Came in to collect the resized band")).toBe(false);
    expect(outcomeBooksNextCall("")).toBe(false);
    expect(outcomeBooksNextCall(null)).toBe(false);
    expect(outcomeBooksNextCall(undefined)).toBe(false);
  });
});

/**
 * The day a next call may be booked for — the mirror of the stated-call rule
 * above, and of `isNextCallDateAllowed` on the server. Restated here only so the
 * picker cannot offer a day the server will refuse, and so Save can say why it
 * is waiting instead of posting into a 400.
 */
describe("the window the next call may be booked in", () => {
  const opts = { now: new Date("2026-12-03T06:30:00Z"), timeZone: "Asia/Kolkata" };

  it("opens today at the branch and runs two years out", () => {
    expect(nextCallWindow(opts)).toEqual({ min: "2026-12-03", max: "2028-12-02" });
    expect(NEXT_CALL_HORIZON_DAYS).toBe(730);
  });

  /*
   * TODAY IS ALLOWED, AND BEFORE HALF PAST FIVE TOO.
   *
   * "Ring her again this evening" is a real instruction and a follow-up due
   * today is precisely what the Calls Due queue is for. `00:10` IST is the hole
   * a clock comparison would fall into: 2026-12-02T18:40Z is still the 3rd at
   * the branch, and a UTC instant check would refuse the branch's own today.
   */
  it("allows today, including before dawn at the branch", () => {
    expect(isNextCallDateAllowed("2026-12-03", opts)).toBe(true);
    expect(
      isNextCallDateAllowed("2026-12-03", {
        now: new Date("2026-12-02T18:40:00Z"),
        timeZone: "Asia/Kolkata",
      }),
    ).toBe(true);
  });

  it("refuses a day that has already ended, and the year-box typo", () => {
    expect(isNextCallDateAllowed("2026-12-02", opts)).toBe(false);
    // `2206` for `2026` — a follow-up a hundred and eighty years out, which no
    // queue will ever surface and nobody will ever find.
    expect(isNextCallDateAllowed("2206-12-03", opts)).toBe(false);
    // Nothing picked is not a day: the form waits rather than filling one in.
    expect(isNextCallDateAllowed("", opts)).toBe(false);
  });
});

/**
 * "3 attempts, never connected" — rendered, never recomposed.
 *
 * The payload carries the three numbers beside the sentence and this is the one
 * place that refuses to build a second sentence out of them: the wording is a
 * measurement with a rule behind it ("never connected" only when every attempt
 * recorded an outcome), and a client that re-derived it would disagree with the
 * card above it the first time that rule was refined.
 */
describe("the call-attempts line", () => {
  it("renders the server's own sentence", () => {
    expect(
      callAttemptsLine({ attempts: 4, connected: 2, outcomeStated: 4, summary: "Spoke twice in 4 attempts" }),
    ).toBe("Spoke twice in 4 attempts");
  });

  /** A blank, not a zero: nobody has rung them, and "0 attempts" reads as a count. */
  it("is blank when nobody has ever rung them", () => {
    expect(callAttemptsLine(null)).toBe("");
    expect(callAttemptsLine(undefined)).toBe("");
    // And blank when the server declined to word it, rather than wording it here.
    expect(callAttemptsLine({ attempts: 3, connected: 0, outcomeStated: 0, summary: null })).toBe("");
  });
});
