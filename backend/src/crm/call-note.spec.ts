import {
  CALL_DATE_FLOOR,
  CALL_OUTCOME_SUGGESTIONS,
  CALL_OUTCOMES,
  callNoteSummary,
  findCallOutcome,
  describeCallAttempts,
  describeCallOutcome,
  effectiveNoteDate,
  isNextCallDateAllowed,
  isStatedCallDateAllowed,
  IST_OFFSET_MINUTES,
  nextCallTaskTitle,
  normaliseCallOutcome,
  outcomeBooksNextCall,
  outcomeConnected,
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

/**
 * THE OUTCOME OF A CALL, AND THE TWO SPELLINGS IT USED TO HAVE.
 *
 * "No answer" is the commonest result of a call, and until these rules existed
 * it was stored two ways: `'no_answer'` by the calling queue's dialog and
 * `'No answer'` by the customer screen's. Both are right and the pair is
 * useless — any report grouping on the column counts one outcome as two kinds
 * of thing, and nothing throws. Hence a canonical spelling for the words we
 * know, and the tenant's own words left exactly as typed.
 */
describe('reconciling the two spellings of an outcome', () => {
  it('stores one value for the queue spelling and the customer-screen spelling', () => {
    // The pair that made a disposition report meaningless.
    expect(normaliseCallOutcome('no_answer')).toBe('no_answer');
    expect(normaliseCallOutcome('No answer')).toBe('no_answer');
    expect(normaliseCallOutcome('NO ANSWER')).toBe('no_answer');
    expect(normaliseCallOutcome('no-answer')).toBe('no_answer');
  });

  it('matches the label a person taps as well as the value a select sends', () => {
    expect(normaliseCallOutcome('Spoke to them')).toBe('connected');
    expect(normaliseCallOutcome('connected')).toBe('connected');
    expect(normaliseCallOutcome('Asked to call back')).toBe('callback');
  });

  it('keeps "Switched off" as its own outcome and does not fold it into no answer', () => {
    /*
     * The Callings dialog has offered "Switched off" as a one-tap suggestion
     * since it shipped. A phone that is off and a phone that rings out are
     * different facts about reachability, so folding one into the other would
     * relabel outcomes people have already typed.
     */
    expect(normaliseCallOutcome('Switched off')).toBe('switched_off');
    expect(normaliseCallOutcome('switched_off')).toBe('switched_off');
  });

  /*
   * THE CHIP THAT DID NOT RECONCILE, AND THE GUARD SO NONE EVER DOES AGAIN.
   *
   * The Callings dialog shipped four one-tap chips: "Connected", "No answer",
   * "Switched off", "Call back later". Three matched — the first three are a
   * value or a label — and the fourth, the commonest follow-up outcome on that
   * screen, matched nothing: `outcomeKey` reduces it to `call back later`, and
   * the map held only `callback` and `asked to call back`.
   *
   * What that cost is the whole feature: a caller who rang somebody three times,
   * spoke every time and tapped "Call back later" every time read as "3
   * attempts, outcome not recorded", with 3 in the export's Call attempts column
   * and a BLANK in Calls connected. Nobody could tell that lead from one nobody
   * had ever reached.
   */
  it('reconciles "Call back later", the chip the customer screen actually shipped', () => {
    expect(normaliseCallOutcome('Call back later')).toBe('callback');
    expect(normaliseCallOutcome('call back later')).toBe('callback');
    expect(normaliseCallOutcome('Call back')).toBe('callback');
    // And it is a conversation, so those three attempts now read as three
    // conversations rather than as a blank.
    expect(outcomeConnected(normaliseCallOutcome('Call back later'))).toBe(true);
  });

  /*
   * THE BUILD-BREAKER.
   *
   * Every string offered as a one-tap chip must reconcile to a known outcome,
   * because a chip is the one place the words are chosen by us rather than by
   * the tenant: an unreconciled chip is our blank column, not their vocabulary.
   * A chip added to `CALL_OUTCOME_SUGGESTIONS` that no outcome answers to fails
   * here rather than shipping. The frontend list mirrors this one and its own
   * test asserts the mirror, because a `.tsx` file cannot import from here.
   */
  it('reconciles every outcome offered as a one-tap suggestion', () => {
    // Asserted as the LIST of offenders rather than one chip at a time, so a
    // failure names the chip that broke instead of only its index.
    expect(CALL_OUTCOME_SUGGESTIONS.filter((chip) => !findCallOutcome(chip))).toEqual([]);

    // Not merely found: stored under the canonical value, so two screens
    // offering the same outcome cannot group apart in a report.
    expect(
      CALL_OUTCOME_SUGGESTIONS.filter(
        (chip) => normaliseCallOutcome(chip) !== findCallOutcome(chip)?.value,
      ),
    ).toEqual([]);

    // And readable afterwards, which is the whole of it: an outcome that comes
    // back `undefined` from `outcomeConnected` is the blank Calls-connected
    // column "Call back later" shipped with.
    expect(
      CALL_OUTCOME_SUGGESTIONS.filter(
        (chip) => outcomeConnected(normaliseCallOutcome(chip)) === undefined,
      ),
    ).toEqual([]);
  });

  /** Both halves of the pair: every alias we carry still points somewhere. */
  it('reconciles every alias in the outcome table', () => {
    expect(
      CALL_OUTCOMES.flatMap((o) =>
        (o.aliases ?? []).filter((alias) => normaliseCallOutcome(alias) !== o.value),
      ),
    ).toEqual([]);
  });

  it("leaves the tenant's own words exactly as they typed them", () => {
    // The column is free text on purpose: "ring resized" means nothing to a
    // clinic and "prescription collected" means nothing to a jeweller. Nothing
    // is refused and nothing is rewritten.
    expect(normaliseCallOutcome('Came in to collect the resized band')).toBe(
      'Came in to collect the resized band',
    );
    expect(normaliseCallOutcome('  husband will call  ')).toBe('husband will call');
  });

  it('reads an empty outcome as nobody having said, not as an outcome', () => {
    expect(normaliseCallOutcome('')).toBeNull();
    expect(normaliseCallOutcome('   ')).toBeNull();
    expect(normaliseCallOutcome(null)).toBeNull();
    expect(normaliseCallOutcome(undefined)).toBeNull();
  });

  it('shows the stored value back in words, and never invents one', () => {
    expect(describeCallOutcome('no_answer')).toBe('No answer');
    expect(describeCallOutcome('Came in to collect')).toBe('Came in to collect');
    // Not "Unknown" and not "N/A": both read as an answer somebody gave.
    expect(describeCallOutcome(null)).toBeNull();
    expect(describeCallOutcome('')).toBeNull();
  });
});

describe('whether an outcome means somebody actually spoke', () => {
  it('knows a conversation from a failed attempt', () => {
    expect(outcomeConnected('connected')).toBe(true);
    expect(outcomeConnected('callback')).toBe(true);
    expect(outcomeConnected('not_interested')).toBe(true);
    expect(outcomeConnected('no_answer')).toBe(false);
    expect(outcomeConnected('switched_off')).toBe(false);
    expect(outcomeConnected('wrong_number')).toBe(false);
  });

  /*
   * THE THIRD STATE, AND WHY IT IS NOT `false`.
   *
   * A `false` here would turn "nobody wrote down how it went" into "we failed
   * to reach them" — a lead reported as unreachable on the strength of an empty
   * box. Same for a tenant's own word: we cannot read it, so we do not claim to.
   */
  it('says it does not know, rather than no, for an outcome it cannot read', () => {
    expect(outcomeConnected(null)).toBeUndefined();
    expect(outcomeConnected('')).toBeUndefined();
    expect(outcomeConnected('Came in to collect')).toBeUndefined();
  });

  it('starts the next-call tick on for the outcomes that usually owe one', () => {
    // A default for a checkbox, never a rule that books anything.
    expect(outcomeBooksNextCall('no_answer')).toBe(true);
    expect(outcomeBooksNextCall('callback')).toBe(true);
    expect(outcomeBooksNextCall('connected')).toBe(false);
    expect(outcomeBooksNextCall('do_not_contact')).toBe(false);
    expect(outcomeBooksNextCall('wrong_number')).toBe(false);
    // An outcome in the tenant's own words gets no default at all: guessing on
    // a word we cannot read would book a call nobody asked for.
    expect(outcomeBooksNextCall('Came in to collect')).toBe(false);
  });
});

/**
 * "3 attempts, never connected" is a different lead from "spoke twice, still
 * deciding", and no count of calls tells them apart. This is the sentence that
 * does — and the whole risk in it is over-claiming: "never connected" said of a
 * customer somebody rang three times without filling the outcome box in is a
 * measurement invented out of an empty column.
 */
describe('how many times we have tried somebody', () => {
  it('is nothing at all when nobody has rung them', () => {
    // A blank, not "0 attempts", which reads as a count somebody took.
    expect(describeCallAttempts({ attempts: 0, connected: 0, outcomeStated: 0 })).toBeNull();
    expect(describeCallAttempts(null)).toBeNull();
    expect(describeCallAttempts(undefined)).toBeNull();
  });

  it('is the client’s own question when every attempt failed', () => {
    expect(describeCallAttempts({ attempts: 3, connected: 0, outcomeStated: 3 })).toBe(
      '3 attempts, never connected',
    );
    expect(describeCallAttempts({ attempts: 1, connected: 0, outcomeStated: 1 })).toBe(
      '1 attempt, never connected',
    );
  });

  it('says how it went when somebody got through', () => {
    expect(describeCallAttempts({ attempts: 1, connected: 1, outcomeStated: 1 })).toBe('Spoke once');
    expect(describeCallAttempts({ attempts: 2, connected: 2, outcomeStated: 2 })).toBe('Spoke twice');
    expect(describeCallAttempts({ attempts: 4, connected: 2, outcomeStated: 4 })).toBe(
      'Spoke twice in 4 attempts',
    );
    expect(describeCallAttempts({ attempts: 5, connected: 3, outcomeStated: 5 })).toBe(
      'Spoke 3 times in 5 attempts',
    );
  });

  /*
   * THE OVER-CLAIM THIS EXISTS TO REFUSE.
   *
   * Three calls logged by a caller who never touched the outcome box is three
   * attempts and nothing known about any of them. Reported as "never
   * connected" it becomes a lead head office writes off.
   */
  it('refuses to call it "never connected" when nobody recorded an outcome', () => {
    expect(describeCallAttempts({ attempts: 3, connected: 0, outcomeStated: 0 })).toBe(
      '3 attempts, outcome not recorded',
    );
  });

  it('is careful when only some of the attempts said how they went', () => {
    // Two outcomes recorded, neither a conversation, and a third nobody filled
    // in. "None recorded as connected" is a fact; "never connected" would be a
    // guess about the third.
    expect(describeCallAttempts({ attempts: 3, connected: 0, outcomeStated: 2 })).toBe(
      '3 attempts, none recorded as connected',
    );
  });
});

/**
 * The mirror of the stated-call-date rule. A call that happened may not be
 * dated tomorrow; a call that is OWED may not be dated yesterday — booking one
 * into the past puts a task in the Calls Due queue already red, under a heading
 * the caller never asked for and cannot explain.
 */
describe('the day a next call may be booked for', () => {
  const now = d('2026-12-03T04:00:00Z'); // 09:30 in Kolkata
  const ymd = (s: string) => new Date(`${s}T00:00:00Z`);

  it('allows today, whatever the clock says', () => {
    expect(isNextCallDateAllowed(ymd('2026-12-03'), now)).toBe(true);
    // The 00:00–05:29 IST window its mirror was written for: before half past
    // five the branch's "today" and UTC's are different days.
    expect(isNextCallDateAllowed(ymd('2026-12-03'), d('2026-12-02T19:00:00Z'))).toBe(true);
  });

  it('allows tomorrow, which is the whole point of booking one', () => {
    expect(isNextCallDateAllowed(ymd('2026-12-04'), now)).toBe(true);
  });

  it('refuses a day that has already gone at the branch', () => {
    expect(isNextCallDateAllowed(ymd('2026-12-02'), now)).toBe(false);
    expect(isNextCallDateAllowed(ymd('2019-01-01'), now)).toBe(false);
  });

  it('refuses the mistyped year that books a call nobody will ever find', () => {
    // 2206 for 2026 — one keystroke, and a task no queue surfaces.
    expect(isNextCallDateAllowed(ymd('2206-12-04'), now)).toBe(false);
  });

  it('allows a year out, because an anniversary call is a real booking', () => {
    expect(isNextCallDateAllowed(ymd('2027-11-30'), now)).toBe(true);
  });

  it('refuses a date that is not a date', () => {
    expect(isNextCallDateAllowed(new Date('not a date'), now)).toBe(false);
  });
});

describe('what the booked follow-up is called in the queue', () => {
  /*
   * The queue row shows the title and little else before the dialog is opened,
   * so "Follow-up call" on its own is the row a caller skips.
   */
  it('names the customer and why they are being rung', () => {
    expect(nextCallTaskTitle({ customerName: 'Shweta Maheswari', outcome: 'no_answer' })).toBe(
      'Call Shweta Maheswari back — No answer',
    );
  });

  it('leaves out an outcome nobody recorded rather than filling it in', () => {
    expect(nextCallTaskTitle({ customerName: 'Shweta Maheswari', outcome: null })).toBe(
      'Call Shweta Maheswari back',
    );
  });

  it('still says something useful for a customer with no name on file', () => {
    expect(nextCallTaskTitle({ customerName: null, outcome: 'callback' })).toBe(
      'Call back — Asked to call back',
    );
  });
});
