import {
  CALL_DATE_FLOOR,
  callNoteSummary,
  effectiveNoteDate,
  isStatedCallDateAllowed,
  IST_OFFSET_MINUTES,
  plainNoteSummary,
  sortByEventDate,
} from './call-note';

/**
 * Manual call logging rests on one distinction: the date a call HAPPENED is not
 * the date somebody wrote it up. Every rule that distinction implies fails
 * silently if it is wrong — a list ordered by the typed date answers "when did
 * we last speak to them" with the wrong call and looks perfectly plausible
 * doing it — so the rules are pinned here rather than left to the screen.
 */

const d = (iso: string) => new Date(iso);

describe('the date a note describes', () => {
  it('is the stated date when somebody stated one', () => {
    expect(
      effectiveNoteDate({ createdAt: d('2026-12-03T10:00:00Z'), occurredAt: d('2026-12-01T00:00:00Z') }),
    ).toEqual(d('2026-12-01T00:00:00Z'));
  });

  /*
   * NULL means nobody said when it happened, which is true of every note
   * written before the column existed. The typed date is then the best answer
   * available — not the epoch, and not dressed up as a stated one.
   */
  it('falls back to the typed date when nobody stated one', () => {
    expect(effectiveNoteDate({ createdAt: d('2026-12-03T10:00:00Z'), occurredAt: null })).toEqual(
      d('2026-12-03T10:00:00Z'),
    );
  });
});

describe('ordering calls by when they happened', () => {
  // Monday's call, written up on Wednesday, against a note typed on Tuesday.
  const mondayCallLoggedWednesday = {
    id: 'n_call',
    createdAt: d('2026-12-02T09:00:00Z'),
    occurredAt: d('2026-11-30T00:00:00Z'),
  };
  const tuesdayNote = { id: 'n_note', createdAt: d('2026-12-01T09:00:00Z'), occurredAt: null };

  it('puts the later EVENT first, not the later typing', () => {
    expect(sortByEventDate([mondayCallLoggedWednesday, tuesdayNote]).map((n) => n.id)).toEqual([
      'n_note',
      'n_call',
    ]);
  });

  it('breaks a same-day tie on the typed date, so the order is total', () => {
    const earlier = { id: 'a', createdAt: d('2026-12-01T09:00:00Z'), occurredAt: d('2026-11-30T00:00:00Z') };
    const later = { id: 'b', createdAt: d('2026-12-01T11:00:00Z'), occurredAt: d('2026-11-30T00:00:00Z') };
    expect(sortByEventDate([earlier, later]).map((n) => n.id)).toEqual(['b', 'a']);
  });

  it('does not mutate the list it was given', () => {
    const rows = [mondayCallLoggedWednesday, tuesdayNote];
    sortByEventDate(rows);
    expect(rows.map((n) => n.id)).toEqual(['n_call', 'n_note']);
  });
});

describe('a call date a person could actually have called on', () => {
  /*
   * The whole reason this rule counts calendar days instead of comparing
   * instants. "2026-12-03" from a date input parses as midnight UTC, which is
   * 05:30 that morning in Asia/Kolkata — so a bare `> Date.now()` refuses TODAY
   * for anybody logging a call before half past five, which is exactly when the
   * evening's calls get written up.
   */
  it('accepts today even when the clock has not reached 05:30 IST', () => {
    const now = d('2026-12-03T00:30:00Z'); // 06:00 IST on the 3rd
    expect(isStatedCallDateAllowed(d('2026-12-03T00:00:00Z'), now)).toBe(true);
  });

  it('accepts today at the very first minute of the Indian day', () => {
    const now = d('2026-12-02T18:35:00Z'); // 00:05 IST on the 3rd
    expect(isStatedCallDateAllowed(d('2026-12-03T00:00:00Z'), now)).toBe(true);
  });

  it('refuses tomorrow', () => {
    const now = d('2026-12-03T06:00:00Z');
    expect(isStatedCallDateAllowed(d('2026-12-04T00:00:00Z'), now)).toBe(false);
  });

  it('accepts last month', () => {
    const now = d('2026-12-03T06:00:00Z');
    expect(isStatedCallDateAllowed(d('2026-11-04T00:00:00Z'), now)).toBe(true);
  });

  /*
   * The floor. `occurredAt: '1899-01-01'` was accepted and wrote an
   * `ActivityEvent` at that instant, which then sits below every other event on
   * the customer's timeline for ever and makes "when did we first hear from
   * her" read as the nineteenth century. A mistyped year is the whole
   * mechanism, and the day either side of the floor is what pins it.
   */
  it('refuses a call dated before the business kept records', () => {
    const now = d('2026-12-03T06:00:00Z');
    expect(isStatedCallDateAllowed(d('1899-01-01T00:00:00Z'), now)).toBe(false);
    expect(isStatedCallDateAllowed(d('1999-12-31T00:00:00Z'), now)).toBe(false);
  });

  it('accepts the floor itself, and the legacy years above it', () => {
    const now = d('2026-12-03T06:00:00Z');
    expect(isStatedCallDateAllowed(d(`${CALL_DATE_FLOOR}T00:00:00Z`), now)).toBe(true);
    expect(isStatedCallDateAllowed(d('2019-07-14T00:00:00Z'), now)).toBe(true);
  });

  it('refuses a date it cannot read at all', () => {
    expect(isStatedCallDateAllowed(new Date('not a date'), d('2026-12-03T06:00:00Z'))).toBe(false);
  });

  it('takes the offset as a parameter, for the day the business opens abroad', () => {
    // 23:00 UTC on the 3rd is already the 4th in IST, so the 4th is allowed
    // there and refused in UTC. Same instant, two answers, both correct.
    const now = d('2026-12-03T23:00:00Z');
    expect(isStatedCallDateAllowed(d('2026-12-04T00:00:00Z'), now, IST_OFFSET_MINUTES)).toBe(true);
    expect(isStatedCallDateAllowed(d('2026-12-04T00:00:00Z'), now, 0)).toBe(false);
  });
});

describe('what a logged call says on the timeline', () => {
  it('carries the remark, because that is why the row exists', () => {
    expect(
      callNoteSummary({ text: 'Wants the 0.70ct sent on approval', callDirection: 'outbound', callDisposition: 'connected' }),
    ).toBe('Call (we called, connected) — Wants the 0.70ct sent on approval');
  });

  /*
   * An absent outcome stays absent. "N/A" reads as an answer somebody gave;
   * nothing reads as nothing, which is the truth.
   */
  it('omits what was never given rather than filling it in', () => {
    expect(callNoteSummary({ text: 'Rang about the receipt' })).toBe('Call — Rang about the receipt');
    expect(callNoteSummary({ text: 'Rang about the receipt', callDirection: 'inbound' })).toBe(
      'Call (they called) — Rang about the receipt',
    );
  });

  it('shortens a long remark without losing that it is a call', () => {
    const summary = callNoteSummary({ text: 'x'.repeat(400) });
    expect(summary.startsWith('Call — ')).toBe(true);
    expect(summary.endsWith('…')).toBe(true);
  });

  it('leaves every other kind of note reading as it always did', () => {
    expect(plainNoteSummary('Prefers rose gold')).toBe('Note added — Prefers rose gold');
  });
});
