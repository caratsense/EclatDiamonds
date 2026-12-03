import {
  CUSTOMER_EXPORT_FIELDS,
  CUSTOMER_REGISTER_FORMAT,
  DEFAULT_CUSTOMER_FORMAT,
} from '../common/export-formats';
import {
  type CustomerRecord,
  type CustomerSignals,
  customerRow,
  googleReviewCell,
  unfillableCustomerColumns,
  visitPurchaseCell,
} from './customer-export';

/**
 * What goes in each cell of the Customers sheet.
 *
 * The complaint this answers was that the sheet was too THIN: Name, Phone,
 * Email, City, Birthday, Anniversary, Added, of which Email and City are blank
 * on nearly every live row. Every case below is therefore about the opposite
 * danger — a wide sheet that fills a cell it has no business filling. A "No"
 * where nobody answered, a 0 where nobody counted, an "N/A" that reads as an
 * answer somebody gave: none of those throw, all of them survive to the desk of
 * whoever the file was forwarded to, and each one makes a decision worse than a
 * blank would have.
 */

function customer(overrides: Partial<CustomerRecord> = {}): CustomerRecord {
  return {
    id: 'party-1',
    name: 'Shweta Maheswari',
    phone: '9647815195',
    email: null,
    city: null,
    birthday: null,
    anniversary: null,
    createdAt: new Date('2026-11-04T06:30:00.000Z'),
    store: { name: 'Mumbai - Bandra', timezone: 'Asia/Kolkata' },
    ...overrides,
  };
}

describe('a customer nobody has done anything with', () => {
  /*
   * The case that matters most, because it is the common one. Most of the
   * directory is a WhatsApp profile name and a number: no visit, no bill, no
   * thread of their own. Every column the register asks about must come out
   * EMPTY for them.
   */
  const row = customerRow(customer(), {});

  it('leaves every column blank rather than writing N/A', () => {
    for (const spec of CUSTOMER_EXPORT_FIELDS) {
      const cell = row[spec.field];
      expect(cell).toBeDefined();
      expect(cell).not.toBe('N/A');
      expect(cell).not.toBe('n/a');
      expect(cell).not.toBe('-');
      expect(cell).not.toBe(null);
    }
  });

  it('writes nothing at all for a fact nobody recorded', () => {
    expect(row.email).toBe('');
    expect(row.city).toBe('');
    expect(row.birthday).toBe('');
    expect(row.customerType).toBe('');
    expect(row.lastVisitAt).toBe('');
    expect(row.referralName).toBe('');
    expect(row.followup1).toBe('');
    expect(row.followup2).toBe('');
    expect(row.tags).toBe('');
  });

  it('never writes a zero somebody could read as a measurement', () => {
    /*
     * A 0 in "Sales" says we counted their bills and there were none. A blank
     * says no bill is linked to them, which is the truth — Gati links a bill by
     * its own party number, and a cash sale under an unmatched name has no
     * `Sale` row against the customer at all.
     */
    expect(row.salesCount).toBe('');
    expect(row.salesValue).toBe('');
    expect(row.messageCount).toBe('');
    expect(row.npsScore).toBe('');
  });

  it('says neither yes nor no about a purchase', () => {
    expect(row.purchased).toBe('');
  });

  it('still carries what IS known about them', () => {
    expect(row.name).toBe('Shweta Maheswari');
    expect(row.phone).toBe('9647815195');
    expect(row.store).toBe('Mumbai - Bandra');
  });
});

describe('Google review taken', () => {
  /*
   * Three states, as the register has them. `CheckinsService.exportXlsx` renders
   * the same field the same way and the comment there is the reason: on a
   * register head office reconciles by hand, a blank read as "no" would
   * understate every branch.
   */
  it('is YES, NO or nothing — never "false"', () => {
    expect(googleReviewCell(true)).toBe('YES');
    expect(googleReviewCell(false)).toBe('NO');
    expect(googleReviewCell(null)).toBe('');
    expect(googleReviewCell(undefined)).toBe('');
  });

  it('is blank when no visit recorded an answer', () => {
    expect(customerRow(customer(), { googleReview: null }).googleReviewTaken).toBe('');
  });

  it('is YES once any visit said yes, and NO only when every answer was no', () => {
    expect(customerRow(customer(), { googleReview: true }).googleReviewTaken).toBe('YES');
    expect(customerRow(customer(), { googleReview: false }).googleReviewTaken).toBe('NO');
  });
});

describe('did they buy', () => {
  it('says Yes and adds the bills up when there are bills', () => {
    const row = customerRow(customer(), {
      sales: { count: 2, value: 285000, lastAt: new Date('2026-11-20T10:00:00.000Z') },
    });
    expect(row.purchased).toBe('Yes');
    expect(row.salesCount).toBe(2);
    expect(row.salesValue).toBe(285000);
    expect(row.lastSaleAt).toBe('2026-11-20');
  });

  it('stays blank when the count came back zero, not "No"', () => {
    /*
     * This is the shape the aggregate CANNOT return — a party with no matching
     * sale produces no group — but it is the shape a future caller might hand
     * in, and the honest rendering of it is still a blank. "No" would put a
     * customer who paid cash under an unmatched name on head office's
     * never-bought-anything list.
     */
    const row = customerRow(customer(), { sales: { count: 0, value: 0, lastAt: null } });
    expect(row.purchased).toBe('');
    expect(row.salesCount).toBe('');
    expect(row.salesValue).toBe('');
  });
});

describe('the register’s answer to "Purchased a product"', () => {
  /*
   * HER COLUMN, HER ANSWER.
   *
   * `CUSTOMER_REGISTER_FORMAT` reproduces her headings exactly, and
   * "Purchased a product" used to be filled from linked `Sale` rows — a
   * different fact, arrived at a different way. The row below is the one that
   * made it indefensible: a bill from May put YES beside a
   * "Reason for Non-Purchase" read off last week's visit, two contradictory
   * facts on one row, both under her own headings.
   */
  const visit = (outcome: string | null, metadata: unknown = {}): CustomerSignals => ({
    visit: {
      timeIn: new Date('2026-11-27T05:30:00.000Z'),
      visitDate: new Date('2026-11-27T00:00:00.000Z'),
      storeName: 'Udaipur',
      purpose: 'bridal',
      purposeCode: null,
      outcome,
      salesperson: 'Priyanka',
      recommendedAction: null,
      referralName: null,
      referralPhone: null,
      npsMessageSentAt: null,
      npsResponseReceivedAt: null,
      metadata: metadata as never,
    },
  });

  it('is YES for a direct sale and for a custom order', () => {
    // `sale_closed` is the client's "Direct Sale"; `custom_order` is billed now
    // and made later. Money was taken on both.
    expect(visitPurchaseCell('sale_closed')).toBe('YES');
    expect(visitPurchaseCell('custom_order')).toBe('YES');
  });

  it('is NO for the three ways a visit closes without a sale', () => {
    expect(visitPurchaseCell('quote_given')).toBe('NO');
    expect(visitPurchaseCell('follow_up')).toBe('NO');
    expect(visitPurchaseCell('left')).toBe('NO');
  });

  it('is blank for a visit nobody has closed, and for an outcome we do not know', () => {
    // `in_store` is the DEFAULT a visit is opened with, so it says nobody has
    // answered yet — not NO. An outcome added to the enum later lands here too.
    expect(visitPurchaseCell('in_store')).toBe('');
    expect(visitPurchaseCell(null)).toBe('');
    expect(visitPurchaseCell(undefined)).toBe('');
    expect(visitPurchaseCell('something_added_in_2027')).toBe('');
  });

  it('answers from the visit while "Bill on record" answers from the bills', () => {
    /*
     * The contradiction that must now be two columns and not one. The register
     * says they left without buying and why; a bill from May says a bill
     * exists. Both are true, and neither may wear the other's heading.
     */
    const row = customerRow(customer(), {
      ...visit('left', { nonPurchaseReason: 'Price too high' }),
      sales: { count: 1, value: 96000, lastAt: new Date('2026-05-02T10:00:00.000Z') },
    });
    expect(row.visitOutcomePurchased).toBe('NO');
    expect(row.nonPurchaseReason).toBe('Price too high');
    expect(row.purchased).toBe('Yes');
    expect(row.lastSaleAt).toBe('2026-05-02');
  });

  it('says YES off the register for a cash sale no bill ever reached', () => {
    // The other direction, and the one her sheet already gets right: the visit
    // closed as a direct sale, Gati never matched the bill to this party.
    const row = customerRow(customer(), visit('sale_closed'));
    expect(row.visitOutcomePurchased).toBe('YES');
    expect(row.purchased).toBe('');
  });

  it('is blank when they have never walked in', () => {
    expect(customerRow(customer(), {}).visitOutcomePurchased).toBe('');
  });
});

describe('wrote again', () => {
  /*
   * The Ad Analytics measure, on a customer. One inbound is the ARRIVAL — a
   * click-to-WhatsApp tap sends the first message on their behalf — and a
   * second is a person choosing to continue. It is deliberately not called
   * "replied": that is our reply rate, which lives on the Response-time screen.
   *
   * The signal is a FLAG decided per thread, not a count of their messages:
   * `gatherCustomerSignals` sets it from one conversation's own inbound count,
   * and `customer-export-signals.spec.ts` holds the two-threads case that made
   * a party-wide sum disagree with the ads screen.
   */
  const thread = (wroteAgain: boolean, messages = 3): CustomerSignals => ({
    conversation: {
      lastMessageAt: new Date('2026-11-25T09:00:00.000Z'),
      lastInboundAt: new Date('2026-11-25T08:00:00.000Z'),
      messages,
      wroteAgain,
    },
  });

  it('is Yes on a second message from them in one thread', () => {
    expect(customerRow(customer(), thread(true)).wroteAgain).toBe('Yes');
  });

  it('is No when a thread exists and they only ever sent the first', () => {
    // No is a real answer here: we HAVE the thread, so we can see they stopped.
    expect(customerRow(customer(), thread(false)).wroteAgain).toBe('No');
  });

  it('is blank when they have no thread at all', () => {
    // Nothing to be silent on. A No here would count a customer who has never
    // been messaged as one who ignored us.
    expect(customerRow(customer(), {}).wroteAgain).toBe('');
  });

  it('counts the messages in the thread, both directions', () => {
    expect(customerRow(customer(), thread(true, 7)).messageCount).toBe(7);
  });
});

describe('last contact', () => {
  const message = new Date('2026-11-10T12:00:00.000Z');
  const call = new Date('2026-11-18T12:00:00.000Z');

  it('is the later of the last WhatsApp message and the last logged call', () => {
    /*
     * A column named for contact in general that only read the inbox would show
     * three weeks of silence on a customer a salesperson rang yesterday — and
     * the call log is where that ringing is recorded, manual rows included.
     */
    const row = customerRow(customer(), {
      conversation: { lastMessageAt: message, lastInboundAt: null, messages: 4, wroteAgain: false },
      lastCallAt: call,
    });
    expect(row.lastContactAt).toBe('2026-11-18');
    expect(row.lastMessageAt).toBe('2026-11-10');
    expect(row.lastCallAt).toBe('2026-11-18');
  });

  it('falls back to whichever of the two exists', () => {
    expect(customerRow(customer(), { lastCallAt: call }).lastContactAt).toBe('2026-11-18');
    expect(
      customerRow(customer(), {
        conversation: { lastMessageAt: message, lastInboundAt: null, messages: 1, wroteAgain: false },
      }).lastContactAt,
    ).toBe('2026-11-10');
  });

  it('is blank when neither exists', () => {
    expect(customerRow(customer(), {}).lastContactAt).toBe('');
  });

  it('keeps "they wrote" apart from "anything happened"', () => {
    // An outbound-only thread must not read as the customer having been in
    // touch — that is the whole distinction the inbox's own counts rest on.
    const row = customerRow(customer(), {
      conversation: { lastMessageAt: message, lastInboundAt: null, messages: 2, wroteAgain: false },
    });
    expect(row.lastMessageAt).toBe('2026-11-10');
    expect(row.lastInboundAt).toBe('');
  });
});

describe('the register’s answers, read off their most recent walk-in', () => {
  const visit = (metadata: unknown = {}): CustomerSignals => ({
    visit: {
      timeIn: new Date('2026-11-21T05:30:00.000Z'),
      visitDate: new Date('2026-11-21T00:00:00.000Z'),
      storeName: 'Udaipur',
      purpose: 'bridal',
      purposeCode: null,
      outcome: 'left',
      salesperson: 'Priyanka',
      recommendedAction: 'Send the Jaipur bridal catalogue',
      referralName: 'Meera',
      referralPhone: '9820011223',
      npsMessageSentAt: new Date('2026-11-22T06:00:00.000Z'),
      npsResponseReceivedAt: null,
      metadata: metadata as never,
    },
  });

  it('fills her columns from that visit', () => {
    const row = customerRow(
      customer(),
      visit({
        customerType: 'New',
        source: 'Instagram',
        occasion: 'Wedding',
        productCategory: 'Diamond',
        budgetRange: '1-2L',
        nonPurchaseReason: 'Wanted to show her mother',
        savingScheme: 'No',
        savingSchemeReason: 'Will decide after the wedding',
      }),
    );
    expect(row.lastVisitAt).toBe('2026-11-21');
    expect(row.storeVisited).toBe('Udaipur');
    expect(row.salesperson).toBe('Priyanka');
    expect(row.customerType).toBe('New');
    expect(row.visitSource).toBe('Instagram');
    expect(row.visitPurpose).toBe('bridal');
    expect(row.occasion).toBe('Wedding');
    expect(row.productCategory).toBe('Diamond');
    expect(row.budgetRange).toBe('1-2L');
    expect(row.nonPurchaseReason).toBe('Wanted to show her mother');
    expect(row.recommendedAction).toBe('Send the Jaipur bridal catalogue');
    expect(row.savingScheme).toBe('No');
    expect(row.savingSchemeReason).toBe('Will decide after the wedding');
    expect(row.referralName).toBe('Meera');
    expect(row.referralPhone).toBe('9820011223');
  });

  it('keeps NPS sent and NPS received as two separate facts', () => {
    // Sent is not answered. Her register's last two columns are two columns for
    // exactly this reason, and a customer who never replies has to stay visible.
    const row = customerRow(customer(), visit());
    expect(row.npsMessageSentAt).toBe('2026-11-22');
    expect(row.npsResponseReceivedAt).toBe('');
  });

  it('ignores a metadata value that is not a string', () => {
    // `metadata` is tenant-shaped JSON. A number or an object in there must come
    // out blank rather than as "[object Object]" in her workbook.
    const row = customerRow(customer(), visit({ productCategory: 42, occasion: { a: 1 } }));
    expect(row.productCategory).toBe('');
    expect(row.occasion).toBe('');
  });

  it('prefers the branch’s own purpose wording over the jewellery enum', () => {
    const signals = visit();
    signals.visit!.purposeCode = 'Scheme Installments';
    expect(customerRow(customer(), signals).visitPurpose).toBe('Scheme Installments');
  });

  it('is blank for every one of them when they never came in', () => {
    const row = customerRow(customer(), {});
    for (const field of [
      'lastVisitAt', 'storeVisited', 'salesperson', 'customerType', 'visitSource',
      'visitPurpose', 'occasion', 'productCategory', 'budgetRange', 'visitOutcomePurchased',
      'nonPurchaseReason', 'recommendedAction', 'savingScheme', 'savingSchemeReason',
      'referralName', 'referralPhone', 'npsMessageSentAt', 'npsResponseReceivedAt',
    ]) {
      expect(row[field]).toBe('');
    }
  });
});

describe('dates', () => {
  it('reads an instant in the branch’s timezone, not UTC', () => {
    /*
     * 20:30 UTC on 3 November is half past two in the morning on the 4th in
     * Kolkata. The old sheet sliced the ISO string and filed that customer in
     * the wrong month — the one figure somebody reconciles month by month.
     */
    const row = customerRow(
      customer({ createdAt: new Date('2026-11-03T20:30:00.000Z') }),
      {},
    );
    expect(row.createdAt).toBe('2026-11-04');
  });

  it('leaves a calendar date exactly as the day somebody wrote down', () => {
    // `birthday` is `@db.Date` — a day, not an instant. Putting it through a
    // zone would move somebody's birthday, which nobody reports as a bug.
    const row = customerRow(
      customer({ birthday: new Date('1994-06-15T00:00:00.000Z') }),
      {},
    );
    expect(row.birthday).toBe('1994-06-15');
  });

  it('falls back to a sane zone for a customer with no branch', () => {
    const row = customerRow(
      customer({ store: null, createdAt: new Date('2026-11-03T20:30:00.000Z') }),
      {},
    );
    expect(row.createdAt).toBe('2026-11-04');
    expect(row.store).toBe('');
  });
});

describe('follow-ups, leads, scheme and feedback', () => {
  it('carries the next one owed and the last one closed', () => {
    const row = customerRow(customer(), {
      nextFollowUpOn: new Date('2026-12-08T00:00:00.000Z'),
      followUpDone: {
        at: new Date('2026-11-28T09:15:00.000Z'),
        note: 'Called, coming Saturday',
      },
    });
    expect(row.nextFollowUp).toBe('2026-12-08');
    expect(row.lastFollowUpDoneAt).toBe('2026-11-28');
    expect(row.followUpNote).toBe('Called, coming Saturday');
  });

  it('leaves the outcome blank when a follow-up was closed without a note', () => {
    const row = customerRow(customer(), {
      followUpDone: { at: new Date('2026-11-28T09:15:00.000Z'), note: null },
    });
    expect(row.lastFollowUpDoneAt).toBe('2026-11-28');
    expect(row.followUpNote).toBe('');
  });

  it('names the campaign only when the enquiry came from an ad', () => {
    const fromAd = customerRow(customer(), {
      lead: { stage: 'quotation', source: 'meta_ads', campaign: 'Diwali Udaipur' },
    });
    expect(fromAd.leadStage).toBe('quotation');
    expect(fromAd.leadSource).toBe('meta_ads');
    expect(fromAd.campaign).toBe('Diwali Udaipur');

    // Blank, never "Organic" — we cannot prove where a walk-in heard of us.
    const walkIn = customerRow(customer(), {
      lead: { stage: 'inquiry', source: 'walk_in', campaign: '' },
    });
    expect(walkIn.campaign).toBe('');
  });

  it('keeps the real scheme membership apart from the register’s answer', () => {
    const row = customerRow(customer(), {
      scheme: { status: 'active', enrolledAt: new Date('2026-07-01T00:00:00.000Z') },
      visit: {
        timeIn: new Date('2026-11-21T05:30:00.000Z'),
        visitDate: null,
        storeName: 'Udaipur',
        purpose: 'scheme',
        purposeCode: null,
        outcome: 'follow_up',
        salesperson: null,
        recommendedAction: null,
        referralName: null,
        referralPhone: null,
        npsMessageSentAt: null,
        npsResponseReceivedAt: null,
        metadata: { savingScheme: 'No' } as never,
      },
    });
    // They disagree, and that is worth seeing rather than hiding: the ticket
    // says no, the membership table says active.
    expect(row.schemeStatus).toBe('active');
    expect(row.savingScheme).toBe('No');
  });

  it('writes a zero NPS score, which is a detractor, but never invents one', () => {
    expect(customerRow(customer(), { npsScore: 0 }).npsScore).toBe(0);
    expect(customerRow(customer(), { npsScore: 9 }).npsScore).toBe(9);
    expect(customerRow(customer(), { npsScore: null }).npsScore).toBe('');
  });

  it('puts the two follow-up answers in two columns, newest first', () => {
    // Her sheet asks for Followup and Followup 2 side by side. The NPS workbook
    // joins them into one cell; this deliberately does not.
    const row = customerRow(customer(), { followups: ['Very happy', 'Still deciding'] });
    expect(row.followup1).toBe('Very happy');
    expect(row.followup2).toBe('Still deciding');
  });

  it('leaves Followup 2 blank when they have answered only once', () => {
    const row = customerRow(customer(), { followups: ['Very happy'] });
    expect(row.followup1).toBe('Very happy');
    expect(row.followup2).toBe('');
  });

  it('joins the tags the way the directory row shows them', () => {
    expect(customerRow(customer(), { tags: ['VIP', 'Bridal'] }).tags).toBe('VIP, Bridal');
  });
});

describe('the catalogue and the builder agree', () => {
  /*
   * The bug these catch only shows up in the downloaded file: a column the
   * chooser offers that the builder never writes, discovered by whoever the
   * file was forwarded to rather than by us.
   */
  it('offers no column nothing fetches or writes', () => {
    expect(unfillableCustomerColumns()).toEqual([]);
  });

  it('writes a defined cell for every column in the catalogue', () => {
    const row = customerRow(customer(), {});
    for (const spec of CUSTOMER_EXPORT_FIELDS) {
      expect(row[spec.field]).toBeDefined();
    }
  });

  it('fills every column of the default and of her register preset', () => {
    const filled: CustomerSignals = {
      sales: { count: 1, value: 125000, lastAt: new Date('2026-11-20T10:00:00.000Z') },
      conversation: {
        lastMessageAt: new Date('2026-11-25T09:00:00.000Z'),
        lastInboundAt: new Date('2026-11-25T08:00:00.000Z'),
        messages: 6,
        wroteAgain: true,
      },
      lastCallAt: new Date('2026-11-26T09:00:00.000Z'),
      googleReview: true,
      nextFollowUpOn: new Date('2026-12-08T00:00:00.000Z'),
      followUpDone: { at: new Date('2026-11-28T09:15:00.000Z'), note: 'Called' },
      lead: { stage: 'inquiry', source: 'meta_ads', campaign: 'Diwali Udaipur' },
      npsScore: 9,
      followups: ['Very happy', 'Still deciding'],
      scheme: { status: 'active', enrolledAt: new Date('2026-07-01T00:00:00.000Z') },
      tags: ['VIP'],
      visit: {
        timeIn: new Date('2026-11-21T05:30:00.000Z'),
        visitDate: new Date('2026-11-21T00:00:00.000Z'),
        storeName: 'Udaipur',
        purpose: 'bridal',
        purposeCode: null,
        outcome: 'sale_closed',
        salesperson: 'Priyanka',
        recommendedAction: 'Send the catalogue',
        referralName: 'Meera',
        referralPhone: '9820011223',
        npsMessageSentAt: new Date('2026-11-22T06:00:00.000Z'),
        npsResponseReceivedAt: new Date('2026-11-23T06:00:00.000Z'),
        metadata: {
          customerType: 'New',
          source: 'Instagram',
          occasion: 'Wedding',
          productCategory: 'Diamond',
          budgetRange: '1-2L',
          nonPurchaseReason: 'Thinking about it',
          savingScheme: 'Yes',
          savingSchemeReason: 'Enrolled on the day',
        } as never,
      },
    };
    const row = customerRow(
      customer({ email: 'shweta@example.com', city: 'Mumbai', birthday: new Date('1994-06-15T00:00:00.000Z'), anniversary: new Date('2019-02-02T00:00:00.000Z') }),
      filled,
    );
    for (const column of [...DEFAULT_CUSTOMER_FORMAT, ...CUSTOMER_REGISTER_FORMAT]) {
      expect(row[column.field]).toBeDefined();
      // Every one of these has a value in `filled`, so a blank here is a field
      // the builder forgot rather than an honest absence.
      expect(row[column.field]).not.toBe('');
    }
  });
});
