import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { CreateCustomerNoteDto, UpdateCustomerNoteDto } from './dto/crm.dto';
import { IST_OFFSET_MINUTES } from './call-note';

/**
 * The server's own rules for a logged call, asserted here rather than trusted to
 * the form.
 *
 * The form is the one layer a caller can skip, and these two rules are what make
 * a logged call worth reading: a remark, because a call with nothing said on it
 * is a row a manager cannot act on, and a date that has already happened,
 * because the date is the whole point of the feature and one in the future is
 * not a record of anything.
 */

const errorsFor = <T extends object>(cls: new () => T, payload: Record<string, unknown>) =>
  validateSync(plainToInstance(cls, payload)).map((e) => e.property);

/** Today and tomorrow as the business sees them, not as the test runner's clock does. */
const localDay = (daysFromToday: number) =>
  new Date(Date.now() + IST_OFFSET_MINUTES * 60_000 + daysFromToday * 86_400_000)
    .toISOString()
    .slice(0, 10);

describe('CreateCustomerNoteDto — a remark is required', () => {
  it('refuses a note with no text at all', () => {
    expect(errorsFor(CreateCustomerNoteDto, { kind: 'call' })).toContain('text');
  });

  /*
   * A space satisfies `@MinLength(1)`. A call row whose remark is "   " is
   * worse than no row: the manager believes the call was written up, and there
   * is nothing there to read.
   */
  it('refuses a remark that is only whitespace', () => {
    expect(errorsFor(CreateCustomerNoteDto, { kind: 'call', text: '   ' })).toContain('text');
  });

  it('accepts a real remark', () => {
    expect(errorsFor(CreateCustomerNoteDto, { kind: 'call', text: 'Asked us to call back Friday' }))
      .toEqual([]);
  });
});

describe('CreateCustomerNoteDto — the call date', () => {
  const base = { kind: 'call', text: 'Asked us to call back Friday' };

  it("refuses a call dated tomorrow", () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: localDay(1) })).toContain(
      'occurredAt',
    );
  });

  it('refuses a call dated next month', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: localDay(30) })).toContain(
      'occurredAt',
    );
  });

  /*
   * Today is what the form defaults to, so if this ever fails the common case
   * is broken. It must hold whatever time of day the suite runs at — see
   * `isStatedCallDateAllowed` for the 05:30 IST hole a naive rule opens.
   */
  it('accepts today, which is what the form sends by default', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: localDay(0) })).toEqual([]);
  });

  it('accepts a call written up weeks later', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: localDay(-21) })).toEqual([]);
  });

  it('refuses something that is not a date', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: 'last Tuesday' })).toContain(
      'occurredAt',
    );
  });

  /*
   * The other end of the rule. There was no floor, so this was accepted and
   * wrote an `ActivityEvent` in the nineteenth century — a row that then sits
   * below every other event on the customer's timeline for ever. A mistyped
   * year is the whole mechanism.
   */
  it('refuses a call dated before this business could have made one', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: '1899-01-01' })).toContain(
      'occurredAt',
    );
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: '1999-12-31' })).toContain(
      'occurredAt',
    );
  });

  /** The floor itself is a real day, and so is a call remembered from the old ERP. */
  it('accepts the floor and anything after it', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: '2000-01-01' })).toEqual([]);
    expect(errorsFor(CreateCustomerNoteDto, { ...base, occurredAt: '2019-07-14' })).toEqual([]);
  });

  /** Optional on every kind: the thousands of notes already written carry none. */
  it('accepts a note with no date at all', () => {
    expect(errorsFor(CreateCustomerNoteDto, { text: 'Prefers rose gold' })).toEqual([]);
  });
});

describe('CreateCustomerNoteDto — call fields belong to a call', () => {
  it('accepts a direction and an outcome on a call', () => {
    expect(
      errorsFor(CreateCustomerNoteDto, {
        kind: 'call',
        text: 'Wants it by Diwali',
        callDirection: 'outbound',
        callDisposition: 'connected',
      }),
    ).toEqual([]);
  });

  /*
   * A direction on a WhatsApp note is a column nothing can read back
   * meaningfully, and any later call report would have to guess which kinds to
   * trust. Refused at the door, not written and quietly ignored.
   */
  it('refuses a direction on a note that is not a call', () => {
    expect(
      errorsFor(CreateCustomerNoteDto, {
        kind: 'whatsapp',
        text: 'Sent the certificate',
        callDirection: 'outbound',
      }),
    ).toContain('callDirection');
  });

  it('refuses an outcome on a plain note', () => {
    expect(
      errorsFor(CreateCustomerNoteDto, { text: 'Prefers rose gold', callDisposition: 'connected' }),
    ).toContain('callDisposition');
  });

  it('refuses a direction that is neither of the two', () => {
    expect(
      errorsFor(CreateCustomerNoteDto, { kind: 'call', text: 'Rang', callDirection: 'sideways' }),
    ).toContain('callDirection');
  });

  /** Free text, like `CallLog.disposition` — the vocabulary is the tenant's. */
  it('accepts an outcome in the tenant\'s own words', () => {
    expect(
      errorsFor(CreateCustomerNoteDto, {
        kind: 'call',
        text: 'Rang',
        callDisposition: 'switched off',
      }),
    ).toEqual([]);
  });
});

describe('UpdateCustomerNoteDto — correcting a mistyped call', () => {
  it('accepts a correction of the date alone', () => {
    expect(errorsFor(UpdateCustomerNoteDto, { occurredAt: localDay(-2) })).toEqual([]);
  });

  it('applies the same future rule as the original write', () => {
    expect(errorsFor(UpdateCustomerNoteDto, { occurredAt: localDay(1) })).toContain('occurredAt');
  });

  it('applies the same floor as the original write', () => {
    expect(errorsFor(UpdateCustomerNoteDto, { occurredAt: '1899-01-01' })).toContain('occurredAt');
  });

  /*
   * Clearing is a correction too. A date typed by mistake onto a note that
   * genuinely has none was permanent, so the note went on claiming a stated
   * call date nobody ever stated — the `dateStated` distinction defeated from
   * the other side. `null` is accepted here and the controller turns it into a
   * real clear; the direction field has carried the same explicit null for the
   * same reason from the start.
   */
  it('accepts an explicit null, which clears the stated date', () => {
    expect(errorsFor(UpdateCustomerNoteDto, { occurredAt: null })).toEqual([]);
  });

  it('refuses a correction that blanks the remark', () => {
    expect(errorsFor(UpdateCustomerNoteDto, { text: '  ' })).toContain('text');
  });

  /*
   * `kind` is deliberately absent. A note turning into a call afterwards would
   * move an event onto the timeline under a type no report counted it under.
   * Asserted under the app's own pipe options (main.ts: whitelist +
   * forbidNonWhitelisted) so this is the 400 a real request would get, not a
   * silent no-op.
   */
  it('refuses an attempt to change the kind', () => {
    const errors = validateSync(plainToInstance(UpdateCustomerNoteDto, { kind: 'call' }), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    expect(errors.map((e) => e.property)).toContain('kind');
  });
});

/**
 * BOOKING THE NEXT CALL IN THE SAME GESTURE.
 *
 * `nextCallOn` turns the record into a loop: "I rang her, she asked me to try
 * again Thursday" is one decision, and split across two requests it is a
 * decision an agent can make and then fail to record. Which makes the date the
 * load-bearing part — a next call booked for a day that has gone arrives in the
 * Calls Due queue already overdue, and one booked for 2206 arrives nowhere at
 * all.
 */
describe('CreateCustomerNoteDto — booking the next call', () => {
  const base = { kind: 'call', text: 'No answer, try again Thursday' };

  it('accepts today — "ring her again this evening" is a real instruction', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, nextCallOn: localDay(0) })).toEqual([]);
  });

  it('accepts a day in the future, which is the ordinary case', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, nextCallOn: localDay(3) })).toEqual([]);
  });

  /*
   * The exact mirror of the `occurredAt` rule above, and it has to be its own
   * decorator: a call that HAPPENED may not be dated tomorrow, a call that is
   * OWED may not be dated yesterday. Reusing one rule for both would have
   * refused every booking.
   */
  it('refuses a next call booked for a day that has gone', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, nextCallOn: localDay(-1) })).toContain(
      'nextCallOn',
    );
  });

  it('refuses the mistyped year that books a call nobody will ever find', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, nextCallOn: '2206-12-04' })).toContain(
      'nextCallOn',
    );
  });

  it('refuses something that is not a date at all', () => {
    expect(errorsFor(CreateCustomerNoteDto, { ...base, nextCallOn: 'next Thursday' })).toContain(
      'nextCallOn',
    );
  });

  /*
   * A next call booked off a WhatsApp note would be a task whose reason nobody
   * could reconstruct — the same rule the direction and the outcome already
   * carry, refused at the door with a 400 that names the field rather than
   * written and quietly ignored.
   */
  it('refuses a next call on a note that is not a call', () => {
    expect(
      errorsFor(CreateCustomerNoteDto, {
        kind: 'whatsapp',
        text: 'Sent the catalogue',
        nextCallOn: localDay(2),
      }),
    ).toContain('nextCallOn');
  });

  it('is optional, because most calls book nothing', () => {
    // Absent means no next call was booked, and it has to keep meaning that:
    // nothing on the server may default it, or a task appears in somebody's
    // queue that nobody asked for.
    expect(errorsFor(CreateCustomerNoteDto, base)).toEqual([]);
  });
});
