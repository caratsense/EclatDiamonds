import { describe, expect, it } from "vitest";

import {
  callDate,
  callDateIsStated,
  dateForInput,
  describeDirection,
  isFutureCallDate,
  lastSpokeLine,
  occurredAtForEdit,
  sortByCallDate,
  splitCalls,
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
