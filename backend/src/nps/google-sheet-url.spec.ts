import { BadRequestException } from '@nestjs/common';

import { parseSheetUrl, requireSheetUrl } from './google-sheet-url';

describe('parsing the link she pastes', () => {
  const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-x';

  it('reads the workbook and the tab out of a browser address', () => {
    // The form a link takes when she switches to the tab and copies the bar.
    expect(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=478123`)).toEqual({
      spreadsheetId: ID,
      gid: 478123,
    });
  });

  it('reads the gid from the query as well as the fragment', () => {
    // Google's newer links carry both; older ones only the fragment.
    expect(
      parseSheetUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=7#gid=7`)?.gid,
    ).toBe(7);
    expect(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit?gid=7`)?.gid).toBe(7);
  });

  it('treats a link with no tab as the whole workbook, not as broken', () => {
    /*
     * The share dialog always hands out the workbook, never the tab you were
     * looking at — so this is the link she is MOST likely to send, and refusing
     * it would read as "your sheet is wrong" when nothing is.
     */
    expect(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit?usp=sharing`)).toEqual({
      spreadsheetId: ID,
      gid: null,
    });
    expect(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${ID}`)).toEqual({
      spreadsheetId: ID,
      gid: null,
    });
  });

  it('survives the account and domain segments a signed-in link carries', () => {
    expect(parseSheetUrl(`https://docs.google.com/u/0/spreadsheets/d/${ID}/edit`)?.spreadsheetId).toBe(ID);
    expect(
      parseSheetUrl(`https://docs.google.com/a/nibhana.in/spreadsheets/d/${ID}/edit`)?.spreadsheetId,
    ).toBe(ID);
  });

  it('refuses a host that merely looks like Google', () => {
    /*
     * The leading dot is the whole check. Whatever comes out of this box is
     * fetched server-side carrying OUR service-account credentials, so a
     * lookalike host is a request made on somebody else's behalf as us.
     */
    expect(parseSheetUrl(`https://docs.google.com.evil.net/spreadsheets/d/${ID}/edit`)).toBeNull();
    expect(parseSheetUrl(`https://evil.net/spreadsheets/d/${ID}/edit`)).toBeNull();
    expect(parseSheetUrl(`http://docs.google.com/spreadsheets/d/${ID}/edit`)).toBeNull();
    /*
     * A sibling subdomain of google.com is still refused. `notdocs.google.com`
     * is Google's to serve, but it is not where a sheet lives, and the point of
     * an allowlist is that it lists what we expect rather than what we trust
     * the owner of. The dot is required, so only `docs.google.com` and things
     * genuinely beneath it pass.
     */
    expect(parseSheetUrl(`https://notdocs.google.com/spreadsheets/d/${ID}/edit`)).toBeNull();
    expect(
      parseSheetUrl(`https://sheets.docs.google.com/spreadsheets/d/${ID}/edit`),
    ).not.toBeNull();
  });

  it('refuses a truncated id rather than failing later as a 404', () => {
    // A link cut short by a line wrap in WhatsApp. Accepting it would surface
    // as "Google says not found", which reads as a sharing problem.
    expect(parseSheetUrl('https://docs.google.com/spreadsheets/d/1AbC/edit')).toBeNull();
  });

  it('ignores a gid that is not one', () => {
    expect(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=1e3`)?.gid).toBeNull();
    expect(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=`)?.gid).toBeNull();
  });

  it('returns null for junk rather than throwing', () => {
    expect(parseSheetUrl('')).toBeNull();
    expect(parseSheetUrl('   ')).toBeNull();
    expect(parseSheetUrl('not a url')).toBeNull();
    expect(parseSheetUrl(null)).toBeNull();
    expect(parseSheetUrl(42)).toBeNull();
  });
});

describe('what the settings screen tells her when the link is wrong', () => {
  const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-x';

  it('accepts a good link', () => {
    expect(requireSheetUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit`, 'responses')).toEqual(
      { spreadsheetId: ID, gid: null },
    );
  });

  it('names the mistake rather than restating the format', () => {
    // Pasting the FORM instead of its sheet is the likeliest slip, and the
    // generic "must be a Sheets address" does not help somebody who believes
    // they already pasted the right thing.
    expect(() =>
      requireSheetUrl('https://docs.google.com/forms/d/e/1FAIpQ/viewform', 'responses'),
    ).toThrow(/not a Sheets one/);

    expect(() => requireSheetUrl('rubbish', 'follow-ups')).toThrow(/does not look like a link/);
    expect(() => requireSheetUrl('', 'responses')).toThrow(/Paste the link/);
    expect(() => requireSheetUrl('https://example.net/x', 'responses')).toThrow(
      /must be a Google Sheets address/,
    );
  });

  it('refuses rather than returns, so a bad link cannot be saved', () => {
    expect(() => requireSheetUrl(undefined, 'responses')).toThrow(BadRequestException);
  });
});
