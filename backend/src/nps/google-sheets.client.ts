import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JWT } from 'google-auth-library';

import { cellValue, type SheetCell, type SheetTable } from './nps-sheet';

const SHEETS_ORIGIN = 'https://sheets.googleapis.com';
/** Read-only. The narrowest scope that can read a sheet, and all we ever want. */
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

/**
 * How many rows we will pull from one tab.
 *
 * Her responses tab is in the hundreds and her walk-in register in the low
 * thousands. The ceiling exists so a sheet somebody pastes a decade of history
 * into cannot turn a fifteen-minute job into a memory incident; it is reported
 * when hit rather than silently truncating, because a sheet that stopped
 * importing halfway and said nothing is the worst outcome here.
 */
export const MAX_SHEET_ROWS = 20_000;

export class GoogleSheetsError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    /** True when the fix is hers (sharing) rather than ours (credentials). */
    readonly sharingProblem = false,
  ) {
    super(message);
    this.name = 'GoogleSheetsError';
  }
}

interface SheetProperties {
  sheetId: number;
  title: string;
}

/**
 * Reading her Google Sheets with a service account.
 *
 * ## Why a service account and not a shared link
 *
 * The sheets hold customer names and phone numbers. The alternative — "anyone
 * with the link can view" plus the CSV export URL — needs no credentials at
 * all, which is exactly what makes it wrong: the link is then a permanent,
 * un-revokable, un-audited read of the shop's customer list by anybody who ever
 * sees the URL. A service account keeps the sheets private; she shares each one
 * with our address the way she would with a colleague, and can un-share it the
 * same way.
 *
 * ## What has to exist for this to work
 *
 * `GOOGLE_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_SERVICE_ACCOUNT_KEY` in the
 * environment, and each sheet shared with that email as Viewer. Nothing is
 * per-tenant: the credential authenticates US, and the sheets a tenant may
 * reach are exactly the ones they have shared. That is why the key lives in the
 * environment rather than in `IntegrationCredential` — it is not the tenant's
 * secret, and storing it per-tenant would imply each tenant could rotate it.
 */
@Injectable()
export class GoogleSheetsClient {
  private readonly logger = new Logger(GoogleSheetsClient.name);

  constructor(private readonly config: ConfigService) {}

  /** The address she has to share the sheets with. Shown on the settings screen. */
  serviceAccountEmail(): string | null {
    return this.config.get<string>('GOOGLE_SERVICE_ACCOUNT_EMAIL')?.trim() || null;
  }

  configured(): boolean {
    return !!this.serviceAccountEmail() && !!this.privateKey();
  }

  private privateKey(): string | null {
    const raw = this.config.get<string>('GOOGLE_SERVICE_ACCOUNT_KEY')?.trim();
    if (!raw) return null;
    /*
     * A PEM pasted into an environment variable arrives with its newlines
     * escaped, because that is the only way most dashboards accept a multi-line
     * value. Both forms are accepted so that a key pasted into Railway's UI and
     * one loaded from a file behave the same; getting this wrong produces an
     * "invalid_grant" from Google that reads as a permissions fault.
     */
    return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
  }

  private async token(): Promise<string> {
    const email = this.serviceAccountEmail();
    const key = this.privateKey();
    if (!email || !key) {
      throw new GoogleSheetsError(
        'Google Sheets syncing is not set up on the server yet. The service-account credentials are missing.',
      );
    }
    const jwt = new JWT({ email, key, scopes: [SCOPE] });
    try {
      const { access_token: accessToken } = await jwt.authorize();
      if (!accessToken) throw new Error('no access token');
      return accessToken;
    } catch (e) {
      // Never log the key or the raw error body: a failed JWT exchange echoes
      // parts of the credential back in some Google responses.
      this.logger.error(`Service-account sign-in failed: ${(e as Error).name}`);
      throw new GoogleSheetsError(
        'The server could not sign in to Google. The service-account credentials look wrong or expired.',
      );
    }
  }

  private async get<T>(path: string, token: string): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${SHEETS_ORIGIN}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new GoogleSheetsError(`Could not reach Google Sheets: ${(e as Error).name}`);
    }

    if (res.ok) return (await res.json()) as T;

    /*
     * 403 and 404 both mean "you cannot see it", and the difference matters to
     * whoever has to fix it: Google answers 404 for a sheet that exists but is
     * not shared with us, because telling an unauthorised caller that an id is
     * real is itself a leak. So both are reported as a sharing problem, with
     * the service-account address named — that address is the whole fix, and a
     * message that omits it sends somebody to the wrong screen.
     */
    if (res.status === 403 || res.status === 404) {
      throw new GoogleSheetsError(
        `Google will not let us read that sheet. Share it with ${this.serviceAccountEmail() ?? 'our service account'} as a Viewer, then test again.`,
        res.status,
        true,
      );
    }
    if (res.status === 429 || res.status >= 500) {
      throw new GoogleSheetsError(
        'Google Sheets is rate-limiting or unavailable. The next sync will try again.',
        res.status,
      );
    }
    throw new GoogleSheetsError(`Google Sheets refused the request (${res.status}).`, res.status);
  }

  /** The tabs in a workbook, so a link with no gid can be resolved by name. */
  async tabs(spreadsheetId: string): Promise<SheetProperties[]> {
    const token = await this.token();
    const data = await this.get<{ sheets?: { properties?: SheetProperties }[] }>(
      `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.sheetId,sheets.properties.title`,
      token,
    );
    return (data.sheets ?? [])
      .map((s) => s.properties)
      .filter((p): p is SheetProperties => !!p && typeof p.title === 'string');
  }

  /**
   * One tab, as the rows the importer already understands.
   *
   * `title` rather than gid, because the Sheets values API addresses ranges by
   * tab NAME and has no gid form — so a link that named a gid is resolved to a
   * title by the caller first.
   */
  async table(spreadsheetId: string, title: string): Promise<SheetTable> {
    const token = await this.token();
    /*
     * UNFORMATTED_VALUE with a serial date, matching what `readNpsUpload` gets
     * out of the .xlsx: the importer's `parseNpsTimestamp` already understands
     * both a spreadsheet serial and a string, and asking Google to pre-format
     * the dates would hand us her locale's rendering instead — "03/12/2026",
     * which is ambiguous in exactly the way a timestamp must not be.
     */
    const range = encodeURIComponent(`${title}!A1:ZZ${MAX_SHEET_ROWS + 1}`);
    const data = await this.get<{ values?: unknown[][] }>(
      `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}` +
        '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER',
      token,
    );

    const values = data.values ?? [];
    const [headerRow = [], ...body] = values;
    const headers = headerRow.map((h) => (typeof h === 'string' ? h : String(h ?? '')));

    const rows: SheetCell[][] = [];
    const rowNumbers: number[] = [];
    body.forEach((row, i) => {
      // Google omits trailing empty cells entirely, so a row is short rather
      // than padded. A row of nothing is a gap in her sheet, not a record.
      if (!row.some((c) => c !== null && c !== undefined && c !== '')) return;
      rows.push(headers.map((_, col) => cellValue(row[col])));
      // +2: one for the header row, one because sheets count from 1 — so the
      // number reported in a skipped-row message is the one she can click to.
      rowNumbers.push(i + 2);
    });

    return { name: title, headers, rows, rowNumbers };
  }
}
