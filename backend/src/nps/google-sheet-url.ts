import { BadRequestException } from '@nestjs/common';

/**
 * Turning what she pastes into something the Sheets API can be asked for.
 *
 * She will paste the URL out of her browser's address bar, because that is the
 * only link a Google Sheet ever shows you. That URL carries two things we need
 * and a great deal we do not:
 *
 *   https://docs.google.com/spreadsheets/d/1AbC.../edit?usp=sharing#gid=478123
 *                                          ^^^^^^^              ^^^^^^
 *                                          the workbook         the TAB
 *
 * The `gid` is the part that matters and the part most likely to be missing.
 * Her workbook has ten tabs; two of them are the ones we read. A link copied
 * while the "NPS Responses" tab is open carries that tab's gid, and a link
 * copied from the share dialog carries none at all — the share dialog always
 * hands out the workbook, never the tab you were looking at. So a missing gid
 * is not an error: it means "the whole workbook", and the caller then has to
 * find the right tab by name, exactly as the uploaded-file path already does.
 *
 * ## Why the host is checked
 *
 * The same reasoning as the advert creative's media hosts. This string is typed
 * by a person into a settings box, and whatever comes out of it is handed to a
 * server-side fetch carrying OUR service-account credentials. A URL on another
 * host is not a sheet we can read; it is a request we would make on somebody
 * else's behalf, authenticated as us. Refused by hostname, with the leading dot
 * required, so `docs.google.com.example.net` is not a Google host.
 */

/** The hosts a real Google Sheets link is served from. */
const GOOGLE_SHEET_HOSTS = ['docs.google.com', 'drive.google.com'] as const;

/**
 * A spreadsheet id as Google mints them: long, and URL-safe.
 *
 * The length floor is what stops a truncated paste ("…/d/1AbC/edit", the tail
 * lost to a line wrap in WhatsApp) from being accepted and then failing much
 * later as a 404 from Google that reads like a permission problem.
 */
const SPREADSHEET_ID = /^[A-Za-z0-9_-]{20,}$/;

export interface SheetLink {
  spreadsheetId: string;
  /**
   * The tab, when the link named one. `null` means the workbook — the caller
   * resolves the tab by name instead.
   */
  gid: number | null;
}

/**
 * Parse a pasted Google Sheets URL. Returns null for anything that is not one,
 * so a caller can decide whether that deserves a message or a skip.
 */
export function parseSheetUrl(raw: unknown): SheetLink | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  const google = GOOGLE_SHEET_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  if (!google) return null;

  /*
   * `/spreadsheets/d/<id>` is the shape, but a signed-in link may carry an
   * account segment first (`/u/0/`) and an organisation may serve `/a/<domain>/`.
   * Rather than enumerate those prefixes, take the segment after the `d` that
   * follows `spreadsheets` — which is the one part of the path Google has never
   * moved.
   */
  const segments = url.pathname.split('/').filter(Boolean);
  const sheetsAt = segments.indexOf('spreadsheets');
  if (sheetsAt === -1) return null;
  const dAt = segments.indexOf('d', sheetsAt);
  if (dAt === -1) return null;
  const spreadsheetId = segments[dAt + 1];
  if (!spreadsheetId || !SPREADSHEET_ID.test(spreadsheetId)) return null;

  return { spreadsheetId, gid: gidFrom(url) };
}

/**
 * The tab id, from the fragment or the query.
 *
 * Google writes it to the fragment (`#gid=0`) when you switch tabs and to the
 * query (`?gid=0#gid=0`) on a newer link, and both forms reach us because she
 * will paste whichever her browser happened to show. The query is read first
 * only because it is the form Google is moving towards; they agree whenever
 * both are present.
 */
function gidFrom(url: URL): number | null {
  const fromQuery = url.searchParams.get('gid');
  const fromHash = new URLSearchParams(url.hash.replace(/^#/, '')).get('gid');
  const raw = fromQuery ?? fromHash;
  if (raw === null) return null;
  // A gid is an unsigned 32-bit integer. `Number` would accept "1e3" and " 12",
  // which are not gids anybody's browser produced.
  if (!/^\d{1,10}$/.test(raw)) return null;
  const gid = Number(raw);
  return Number.isSafeInteger(gid) ? gid : null;
}

/**
 * The same parse, but for the settings screen, where a bad link is worth a
 * sentence rather than a silent null.
 *
 * The messages name what is wrong with THIS string rather than restating the
 * format: somebody who has pasted a Google Docs link does not need to be told
 * what a spreadsheet URL looks like, they need to be told they pasted a Doc.
 */
export function requireSheetUrl(raw: unknown, label: string): SheetLink {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new BadRequestException(`Paste the link to the ${label} sheet.`);
  }
  const link = parseSheetUrl(raw);
  if (link) return link;

  const trimmed = raw.trim();
  let host = '';
  try {
    host = new URL(trimmed).hostname.toLowerCase();
  } catch {
    throw new BadRequestException(
      `That does not look like a link. Open the ${label} sheet in Google Sheets and copy the address from the browser.`,
    );
  }
  if (host.endsWith('google.com') && !/\/spreadsheets\//.test(trimmed)) {
    throw new BadRequestException(
      `That is a Google link, but not a Sheets one — check you copied the ${label} SHEET and not the form or a document.`,
    );
  }
  throw new BadRequestException(
    `The ${label} link must be a Google Sheets address (docs.google.com/spreadsheets/…).`,
  );
}
