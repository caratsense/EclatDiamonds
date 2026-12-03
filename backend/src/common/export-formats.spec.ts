import { BadRequestException } from '@nestjs/common';

import {
  CUSTOMER_EXPORT_FIELDS,
  CUSTOMER_REGISTER_FORMAT,
  DEFAULT_CUSTOMER_FORMAT,
  DEFAULT_LEAD_FORMAT,
  DEFAULT_NPS_FORMAT,
  EXPORT_FORMATS_SETTINGS_KEY,
  EXPORT_FORMAT_KINDS,
  LEAD_EXPORT_FIELDS,
  NPS_EXPORT_FIELDS,
  defaultExportFormat,
  exportFieldCatalogue,
  exportFormatPresets,
  readExportFormat,
  sanitiseExportFormat,
  withExportFormat,
} from './export-formats';

/**
 * The client's own sheets, and the rules that keep a chooser from offering a
 * column the export cannot fill.
 *
 * Every assertion here has a failure mode that reaches a person as a wrong
 * spreadsheet rather than as an error: a heading with nothing underneath it, a
 * renamed column she has to rename back, or a tenant's whole export failing
 * because one field was retired.
 */
describe('the default formats are the client’s own sheets', () => {
  it('is her twenty Master Leads columns, in her order', () => {
    expect(DEFAULT_LEAD_FORMAT.map((c) => c.header)).toEqual([
      'No.',
      'Date',
      'Customer Name',
      'Contact No (Lead)',
      'Location (City)',
      'Customer Type',
      'Product Catergory',
      'Product Interested in',
      'Store Visited',
      'Status (Purchase / Non purchase)',
      'Value of Purchase Made',
      'Lead Source 1',
      'Lead Source 2',
      'Store Name',
      'Salesperson Name',
      'Sales Rs',
      'Sale Date',
      'Transaction channel (Website, Store)',
      'Remarks',
      'Purchase Ocassion',
    ]);
  });

  it('keeps her spellings', () => {
    /*
     * "Catergory" and "Ocassion" are hers. Correcting them is not a tidy-up: a
     * heading that does not match her workbook is a heading somebody renames by
     * hand on every single download, which is the work this feature removes.
     */
    const headers = DEFAULT_LEAD_FORMAT.map((c) => c.header);
    expect(headers).toContain('Product Catergory');
    expect(headers).toContain('Purchase Ocassion');
    expect(headers).not.toContain('Product Category');
    expect(headers).not.toContain('Purchase Occasion');
  });

  it('keeps the NPS headings as the form’s whole questions', () => {
    // Her NPS tab is the Google Form's output, so the heading IS the question.
    // Shortening them would stop our file lining up with hers.
    expect(DEFAULT_NPS_FORMAT[0].header).toBe('Timestamp');
    expect(DEFAULT_NPS_FORMAT.map((c) => c.header)).toContain(
      'How likely are you to recommend Nibhana to your friends and family?',
    );
  });

  it('offers no default column the export cannot fill', () => {
    // The bug this prevents only shows up in the downloaded file.
    const leadFields = new Set(LEAD_EXPORT_FIELDS.map((f) => f.field));
    for (const c of DEFAULT_LEAD_FORMAT) expect(leadFields.has(c.field)).toBe(true);
    const npsFields = new Set(NPS_EXPORT_FIELDS.map((f) => f.field));
    for (const c of DEFAULT_NPS_FORMAT) expect(npsFields.has(c.field)).toBe(true);
    const customerFields = new Set(CUSTOMER_EXPORT_FIELDS.map((f) => f.field));
    for (const c of DEFAULT_CUSTOMER_FORMAT) expect(customerFields.has(c.field)).toBe(true);
    // The preset is a format somebody can apply in one click, so it is held to
    // exactly the same rule as a default.
    for (const c of CUSTOMER_REGISTER_FORMAT) expect(customerFields.has(c.field)).toBe(true);
  });

  it('names every column exactly once in each default', () => {
    for (const format of [
      DEFAULT_LEAD_FORMAT,
      DEFAULT_NPS_FORMAT,
      DEFAULT_CUSTOMER_FORMAT,
      CUSTOMER_REGISTER_FORMAT,
    ]) {
      expect(new Set(format.map((c) => c.field)).size).toBe(format.length);
    }
  });

  it('keeps the first seven customer columns where they have always been', () => {
    /*
     * The seven this export shipped with, in their original order and under
     * their original headings. Widening the sheet must not move column D: a
     * tenant with a formula pointing at it would get City's data under Email's
     * heading and no error anywhere.
     */
    expect(DEFAULT_CUSTOMER_FORMAT.slice(0, 7)).toEqual([
      { field: 'name', header: 'Name' },
      { field: 'phone', header: 'Phone' },
      { field: 'email', header: 'Email' },
      { field: 'city', header: 'City' },
      { field: 'birthday', header: 'Birthday' },
      { field: 'anniversary', header: 'Anniversary' },
      { field: 'createdAt', header: 'Added' },
    ]);
  });

  it('is her Walkin Register Answers tab, in her order', () => {
    expect(CUSTOMER_REGISTER_FORMAT.map((c) => c.header)).toEqual([
      'Date',
      'Store Location',
      'Customer Name',
      'Mobile Number',
      'Type of Customer',
      'Birthday',
      'Anniversary',
      'Sales Person Name',
      'Source (How did they come to know about us?)',
      'Purpose of Visit',
      'Purchase Occasion',
      'Product Category',
      'Budget Range',
      'Purchased a product',
      'Reason for Non-Purchase',
      'Sales Person Recommended Action  (needed from HQ)',
      'Saving Scheme Enrolled',
      'Reason if not Enrolled',
      'GOOGLE REVIEW TAKEN',
      'REFERRAL NAME',
      'REFFERAL NUMBER',
      'Value of purchase',
      'NPS Message Sent',
      'NPS Response Received',
      'Followup',
      'Followup 2',
    ]);
  });

  it('keeps her register spellings and capitals', () => {
    /*
     * "REFFERAL NUMBER" is hers, and so is the double space in the HQ action
     * heading. Both are what her COUNTIFS and her eye match on; correcting
     * either puts the renaming work straight back where it was.
     */
    const headers = CUSTOMER_REGISTER_FORMAT.map((c) => c.header);
    expect(headers).toContain('REFFERAL NUMBER');
    expect(headers).not.toContain('REFERRAL NUMBER');
    expect(headers).toContain('Sales Person Recommended Action  (needed from HQ)');
  });

  it('fills her "Purchased a product" from her register, not from the bills', () => {
    /*
     * Her heading, her answer. It pointed at `purchased` — linked `Sale` rows —
     * which put a YES from a May bill on the same row as a
     * "Reason for Non-Purchase" read off last week's visit: two contradictory
     * facts under two of her own headings. `visitOutcomePurchased` is
     * `CheckIn.outcome`, which is the question her column asks.
     */
    const column = CUSTOMER_REGISTER_FORMAT.find((c) => c.header === 'Purchased a product');
    expect(column?.field).toBe('visitOutcomePurchased');

    // The sale-derived column is still offered, under a heading that says what
    // it can prove — but never inside her tab wearing her heading.
    expect(CUSTOMER_REGISTER_FORMAT.map((c) => c.field)).not.toContain('purchased');
    expect(CUSTOMER_EXPORT_FIELDS.find((f) => f.field === 'purchased')?.label).toBe(
      'Bill on record',
    );
  });

  it('carries 26 of the 27 columns of her tab, as its note says', () => {
    // The note is what somebody reads before applying the preset, so the count
    // in it has to be the count in the array. It said "All 26 columns" of a tab
    // that has 27 headings.
    expect(CUSTOMER_REGISTER_FORMAT).toHaveLength(26);
    expect(exportFormatPresets('customers')[0].note).toContain('26 of the 27 columns');
  });

  it('names a preset for the customers sheet and none for the others', () => {
    // A preset is an alternative SHAPE, not a second stored format. Leads and
    // NPS have one honest shape each — hers — so they offer none.
    expect(exportFormatPresets('customers').map((p) => p.name)).toEqual([
      'Walkin Register Answers',
    ]);
    expect(exportFormatPresets('leads')).toEqual([]);
    expect(exportFormatPresets('nps')).toEqual([]);
  });
});

describe('every kind is wired up', () => {
  /*
   * `exportFieldCatalogue` and `defaultExportFormat` were ternaries on
   * `kind === 'leads'`, which handed any third kind the NPS catalogue — so the
   * customers chooser would have refused every real customer column and
   * accepted `concerns`. This is the test that would have caught it.
   */
  it('gives each kind its own catalogue and its own default', () => {
    const catalogues = EXPORT_FORMAT_KINDS.map((kind) => exportFieldCatalogue(kind));
    expect(new Set(catalogues).size).toBe(EXPORT_FORMAT_KINDS.length);
    const defaults = EXPORT_FORMAT_KINDS.map((kind) => defaultExportFormat(kind));
    expect(new Set(defaults).size).toBe(EXPORT_FORMAT_KINDS.length);
  });

  it('has a default drawn from that same kind’s catalogue, for every kind', () => {
    for (const kind of EXPORT_FORMAT_KINDS) {
      const known = new Set(exportFieldCatalogue(kind).map((f) => f.field));
      for (const column of defaultExportFormat(kind)) {
        expect(known.has(column.field)).toBe(true);
      }
    }
  });
});

describe('readExportFormat', () => {
  const stored = (columns: unknown) => ({
    [EXPORT_FORMATS_SETTINGS_KEY]: { leads: columns },
  });

  it('gives a tenant who has configured nothing the default', () => {
    expect(readExportFormat(null, 'leads')).toBe(defaultExportFormat('leads'));
    expect(readExportFormat({}, 'leads')).toBe(defaultExportFormat('leads'));
    expect(readExportFormat({ exportFormats: {} }, 'nps')).toBe(defaultExportFormat('nps'));
    // By identity for every kind: `describeFormat`'s `isDefault` pill is a
    // reference comparison against this very object, so a kind that returned a
    // copy would report "Yours" to a tenant who has configured nothing.
    for (const kind of EXPORT_FORMAT_KINDS) {
      expect(readExportFormat(null, kind)).toBe(defaultExportFormat(kind));
    }
  });

  it('keeps the tenant’s order and their headings', () => {
    const format = readExportFormat(
      stored([
        { field: 'phone', header: 'Mobile' },
        { field: 'customerName', header: 'Client' },
      ]),
      'leads',
    );
    expect(format).toEqual([
      { field: 'phone', header: 'Mobile' },
      { field: 'customerName', header: 'Client' },
    ]);
  });

  it('DROPS a retired field rather than throwing', () => {
    /*
     * Tolerant on read, strict on write. A field removed in a later release must
     * make one column disappear, not make a tenant's every export 500 — they
     * cannot fix a stored format they can no longer download a file to inspect.
     */
    const format = readExportFormat(
      stored([
        { field: 'customerName', header: 'Client' },
        { field: 'a_field_we_removed', header: 'Gone' },
      ]),
      'leads',
    );
    expect(format).toEqual([{ field: 'customerName', header: 'Client' }]);
  });

  it('falls back to the default when dropping leaves nothing', () => {
    // A workbook with no columns is not a smaller workbook.
    expect(readExportFormat(stored([{ field: 'nope', header: 'x' }]), 'leads')).toBe(
      defaultExportFormat('leads'),
    );
  });

  it('ignores a duplicate field instead of writing the column twice', () => {
    const format = readExportFormat(
      stored([
        { field: 'phone', header: 'Mobile' },
        { field: 'phone', header: 'Phone again' },
      ]),
      'leads',
    );
    expect(format).toHaveLength(1);
  });

  it('uses our own name when a stored heading is blank', () => {
    const format = readExportFormat(stored([{ field: 'phone', header: '   ' }]), 'leads');
    expect(format[0].header).toBe('Phone');
  });
});

describe('sanitiseExportFormat', () => {
  it('refuses a column the export cannot fill, naming it', () => {
    // Refuses rather than repairs: a silently dropped column is discovered in
    // the next download, by which time nobody knows what they changed.
    expect(() => sanitiseExportFormat('leads', [{ field: 'invented', header: 'X' }])).toThrow(
      BadRequestException,
    );
  });

  it('refuses an empty sheet', () => {
    expect(() => sanitiseExportFormat('leads', [])).toThrow(BadRequestException);
  });

  it('refuses the same column twice', () => {
    expect(() =>
      sanitiseExportFormat('leads', [
        { field: 'phone', header: 'A' },
        { field: 'phone', header: 'B' },
      ]),
    ).toThrow(BadRequestException);
  });

  it('accepts the shipped default unchanged', () => {
    // A limit or a check that rejects our own default is a broken check.
    expect(sanitiseExportFormat('leads', [...DEFAULT_LEAD_FORMAT])).toHaveLength(
      DEFAULT_LEAD_FORMAT.length,
    );
    expect(sanitiseExportFormat('nps', [...DEFAULT_NPS_FORMAT])).toHaveLength(
      DEFAULT_NPS_FORMAT.length,
    );
    expect(sanitiseExportFormat('customers', [...DEFAULT_CUSTOMER_FORMAT])).toHaveLength(
      DEFAULT_CUSTOMER_FORMAT.length,
    );
  });

  it('accepts the register preset unchanged, headings and all', () => {
    /*
     * The preset is what the screen sends when somebody applies it, so a
     * sanitiser that refused any part of it would turn a one-click button into
     * an error message with no way forward. Headings are compared too: the
     * double space in the HQ action is interior, so trimming must keep it.
     */
    const saved = sanitiseExportFormat('customers', [...CUSTOMER_REGISTER_FORMAT]);
    expect(saved).toEqual([...CUSTOMER_REGISTER_FORMAT]);
  });

  it('takes a blank heading as "use our name for it"', () => {
    expect(sanitiseExportFormat('leads', [{ field: 'phone', header: '' }])[0].header).toBe(
      'Phone',
    );
  });

  it('refuses a column the OTHER export can fill', () => {
    // `concerns` is an NPS column. Offering it on the leads sheet would produce
    // a heading the lead builder has nothing to put under.
    expect(() => sanitiseExportFormat('leads', [{ field: 'concerns', header: 'X' }])).toThrow(
      BadRequestException,
    );
  });

  it('refuses every other kind’s columns, for every kind', () => {
    /*
     * The cross-product, because the hazard is a lookup that quietly returns
     * the WRONG kind's catalogue — in which case each kind still validates
     * something, just not its own. A field one kind owns and another does not
     * must be refused by that other one, in both directions.
     *
     * `serial` (leads), `concerns` (NPS) and `googleReviewTaken` (customers)
     * are each owned by exactly one kind, which this asserts rather than
     * assumes.
     */
    for (const kind of EXPORT_FORMAT_KINDS) {
      const mine = new Set(exportFieldCatalogue(kind).map((f) => f.field));
      for (const other of EXPORT_FORMAT_KINDS) {
        if (other === kind) continue;
        const theirs = exportFieldCatalogue(other)
          .map((f) => f.field)
          .filter((field) => !mine.has(field));
        expect(theirs.length).toBeGreaterThan(0);
        for (const field of theirs) {
          expect(() => sanitiseExportFormat(kind, [{ field, header: 'X' }])).toThrow(
            BadRequestException,
          );
        }
      }
    }
  });
});

describe('withExportFormat', () => {
  it('leaves every other settings key alone', () => {
    /*
     * `settings` is one JSONB column shared by branding, the assistant switches,
     * the qualification policy and ad-set routing. Writing a whole new object
     * here is what `updateOrgSettings`' row lock exists to make safe — but only
     * if what we hand it still carries the neighbours.
     */
    const next = withExportFormat({ branding: { logo: 'x' } }, 'leads', [
      { field: 'phone', header: 'Mobile' },
    ]);
    expect(next.branding).toEqual({ logo: 'x' });
  });

  it('leaves the other exports’ formats alone', () => {
    const next = withExportFormat(
      {
        [EXPORT_FORMATS_SETTINGS_KEY]: {
          nps: [{ field: 'concerns', header: 'Notes' }],
          customers: [{ field: 'googleReviewTaken', header: 'GOOGLE REVIEW TAKEN' }],
        },
      },
      'leads',
      [{ field: 'phone', header: 'Mobile' }],
    );
    const bag = next[EXPORT_FORMATS_SETTINGS_KEY] as Record<string, unknown>;
    expect(bag.nps).toEqual([{ field: 'concerns', header: 'Notes' }]);
    expect(bag.customers).toEqual([
      { field: 'googleReviewTaken', header: 'GOOGLE REVIEW TAKEN' },
    ]);
  });

  it('removes the key for a reset, rather than storing an empty list', () => {
    // An absent key reads as the default. An empty array would need
    // `readExportFormat` to guess whether it meant "default" or "no columns".
    const next = withExportFormat(
      { [EXPORT_FORMATS_SETTINGS_KEY]: { leads: [{ field: 'phone', header: 'M' }] } },
      'leads',
      null,
    );
    expect(next[EXPORT_FORMATS_SETTINGS_KEY]).toEqual({});
    expect(readExportFormat(next, 'leads')).toBe(defaultExportFormat('leads'));
  });
});
