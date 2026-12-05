import { BadRequestException, Injectable, Logger } from '@nestjs/common';

import { AuditService } from '../common/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../common/auth-user';
import { GoogleSheetsClient, GoogleSheetsError } from './google-sheets.client';
import { requireSheetUrl, type SheetLink } from './google-sheet-url';
import {
  NPS_FOLLOWUPS_SHEET,
  NPS_RESPONSES_SHEET,
  normaliseHeader,
  type SheetTable,
} from './nps-sheet';
import { NpsService } from './nps.service';

/** The provider code this connection is filed under. */
export const NPS_SHEETS_PROVIDER_CODE = 'google_sheets_nps';

/**
 * Pulling her form responses in, instead of waiting for somebody to upload them.
 *
 * ## Why this exists
 *
 * The responses live in Google Forms, which writes them to a Google Sheet. Our
 * only way in was a person exporting that workbook and uploading the .xlsx —
 * which means the CRM is as current as the last time somebody remembered. The
 * client's instruction was direct: the responses should reach us, and she
 * should only have to paste the links.
 *
 * ## What is stored, and what is not
 *
 * The two links, on the `Integration.config` of a `google_sheets_nps` row. No
 * credential is stored per tenant: we authenticate as OUR service account and
 * the sheets a tenant can reach are exactly the ones they have shared with it.
 * Un-sharing in Google is therefore a real revocation rather than a setting we
 * promise to honour.
 *
 * ## Why a tab is resolved by name when the link does not name one
 *
 * Her share dialog hands out the workbook, never the tab — so the commonest
 * link carries no gid. The tab is then found the way the uploaded file already
 * finds it: by name, tolerantly. One pasted link can therefore cover both tabs
 * of one workbook, which is what her sheet actually is.
 */
@Injectable()
export class NpsSyncService {
  private readonly logger = new Logger(NpsSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sheets: GoogleSheetsClient,
    private readonly nps: NpsService,
    private readonly audit: AuditService,
  ) {}

  /** What the settings screen shows: the links, the state, and who to share with. */
  async status(organisationId: string) {
    const row = await this.integration(organisationId);
    const config = (row?.config ?? {}) as Record<string, unknown>;
    return {
      serviceAccountEmail: this.sheets.serviceAccountEmail(),
      /** False when the server has no credentials — nothing she does will help. */
      serverReady: this.sheets.configured(),
      responsesUrl: typeof config.responsesUrl === 'string' ? config.responsesUrl : null,
      followupsUrl: typeof config.followupsUrl === 'string' ? config.followupsUrl : null,
      status: row?.status ?? 'not_configured',
      lastSyncAt: row?.lastSyncAt ?? null,
      lastError: row?.lastError ?? null,
    };
  }

  /**
   * Save the links.
   *
   * Both are read before anything is written: saving a pair where the second is
   * unreadable would leave the screen claiming a working connection that syncs
   * half of what she expects. The probe is the same read the scheduled job
   * does, so "Test" passing means the job will pass.
   */
  async connect(
    user: AuthUser,
    input: { responsesUrl: string; followupsUrl?: string | null },
  ) {
    if (!this.sheets.configured()) {
      throw new BadRequestException(
        'Google Sheets syncing is not set up on the server yet. The service-account credentials are missing.',
      );
    }

    const responses = requireSheetUrl(input.responsesUrl, 'responses');
    const followups = input.followupsUrl?.trim()
      ? requireSheetUrl(input.followupsUrl, 'follow-ups')
      : null;

    const probe = await this.readBoth(responses, followups);
    if (!probe.responses) {
      throw new BadRequestException(
        // The tab list is the fix, so it has to be readable: `tabNames` holds
        // {title, gid} pairs, and joining those straight into the sentence
        // printed "[object Object]" — a message that names nothing, in the one
        // place somebody is stuck.
        `That workbook has no tab we recognise as the responses. Looked for “${NPS_RESPONSES_SHEET}”. Tabs found: ${probe.tabNames.map((t) => t.title).join(', ') || 'none'}.`,
      );
    }

    const row = await this.upsert(user.organisationId, {
      responsesUrl: input.responsesUrl.trim(),
      followupsUrl: followups ? input.followupsUrl!.trim() : null,
    });

    await this.audit.record(user, {
      action: 'integration.connection_tested',
      entityType: 'Integration',
      entityId: row.id,
      // The link is a location, not a secret — but it names the shop's own
      // customer sheet, so the trail records THAT it changed and which tabs
      // were read, never the rows behind them.
      summary: `NPS sheet connection saved — read “${probe.responses.name}”${probe.followups ? ` and “${probe.followups.name}”` : ''}`,
    });

    return {
      integrationId: row.id,
      responsesSheet: probe.responses.name,
      followupsSheet: probe.followups?.name ?? null,
      responseRows: probe.responses.rows.length,
      followupRows: probe.followups?.rows.length ?? 0,
    };
  }

  /** Pull now, on demand. Same path as the schedule, so it proves the schedule. */
  async runFor(organisationId: string) {
    const row = await this.integration(organisationId);
    const config = (row?.config ?? {}) as Record<string, unknown>;
    const responsesUrl = typeof config.responsesUrl === 'string' ? config.responsesUrl : null;
    if (!responsesUrl) {
      throw new BadRequestException('No sheet is connected yet. Paste the link first.');
    }
    const followupsUrl = typeof config.followupsUrl === 'string' ? config.followupsUrl : null;

    const responses = requireSheetUrl(responsesUrl, 'responses');
    const followups = followupsUrl ? requireSheetUrl(followupsUrl, 'follow-ups') : null;

    try {
      const tables = await this.readBoth(responses, followups);
      const result = await this.nps.importTables(organisationId, {
        responses: tables.responses,
        followups: tables.followups,
      });
      await this.mark(organisationId, { ok: true });
      return result;
    } catch (e) {
      const message =
        e instanceof GoogleSheetsError ? e.message : 'The sheet could not be read.';
      await this.mark(organisationId, { ok: false, error: message });
      throw e;
    }
  }

  /**
   * Every tenant with a connection, on the schedule.
   *
   * One tenant's failure must not stop the next: a sheet somebody un-shared is
   * an ordinary Tuesday, and it is recorded on that tenant's own row where
   * their settings screen will show it.
   */
  async runAll(): Promise<{ ran: number; failed: number }> {
    if (!this.sheets.configured()) return { ran: 0, failed: 0 };

    const rows = await this.prisma.integration.findMany({
      where: { providerCode: NPS_SHEETS_PROVIDER_CODE, status: { not: 'disabled' } },
      select: { organisationId: true },
    });

    let ran = 0;
    let failed = 0;
    for (const { organisationId } of rows) {
      try {
        await this.runFor(organisationId);
        ran += 1;
      } catch (e) {
        failed += 1;
        // The message only. A failure here names a sheet, not a customer, but
        // the habit is worth keeping where NPS rows are nearby.
        this.logger.warn(
          `NPS sheet sync failed for ${organisationId}: ${(e as Error).message}`,
        );
      }
    }
    return { ran, failed };
  }

  // ------------------------------------------------------------------ reading

  /**
   * Both tabs, from one link or two.
   *
   * A link that named a gid is taken at its word; a link that named none is
   * searched by tab name. The follow-ups link is optional and defaults to the
   * responses workbook, because in her file both tabs live in one sheet — so
   * the common case is one link pasted twice over, and asking for it twice
   * would be asking her to do our matching for us.
   */
  private async readBoth(responses: SheetLink, followups: SheetLink | null) {
    const tabNames = await this.tabTitles(responses.spreadsheetId);

    const responsesTitle = await this.resolveTab(responses, tabNames, NPS_RESPONSES_SHEET);
    const responsesTable = responsesTitle
      ? await this.sheets.table(responses.spreadsheetId, responsesTitle)
      : null;

    const followupsLink = followups ?? { spreadsheetId: responses.spreadsheetId, gid: null };
    const followupsTabs =
      followupsLink.spreadsheetId === responses.spreadsheetId
        ? tabNames
        : await this.tabTitles(followupsLink.spreadsheetId);
    const followupsTitle = await this.resolveTab(
      followupsLink,
      followupsTabs,
      NPS_FOLLOWUPS_SHEET,
    );
    const followupsTable = followupsTitle
      ? await this.sheets.table(followupsLink.spreadsheetId, followupsTitle)
      : null;

    return { responses: responsesTable, followups: followupsTable, tabNames };
  }

  private async tabTitles(spreadsheetId: string) {
    const tabs = await this.sheets.tabs(spreadsheetId);
    return tabs.map((t) => ({ title: t.title, gid: t.sheetId }));
  }

  /**
   * Which tab to read.
   *
   * A gid wins, because she chose it. Otherwise the expected name, compared the
   * way `normaliseHeader` compares a column: her tab is "NPS Responses" today
   * and may be "NPS responses " tomorrow, and a trailing space is not a reason
   * to stop syncing. Returns null rather than guessing at a tab — reading the
   * walk-in register as if it were the response sheet is precisely the failure
   * the uploaded-file path already documents.
   */
  private async resolveTab(
    link: SheetLink,
    tabs: { title: string; gid: number }[],
    expected: string,
  ): Promise<string | null> {
    if (link.gid !== null) {
      const byGid = tabs.find((t) => t.gid === link.gid);
      if (byGid) return byGid.title;
    }
    const want = normaliseHeader(expected);
    return tabs.find((t) => normaliseHeader(t.title) === want)?.title ?? null;
  }

  // ------------------------------------------------------------------ storage

  private integration(organisationId: string) {
    return this.prisma.integration.findFirst({
      where: { organisationId, providerCode: NPS_SHEETS_PROVIDER_CODE },
    });
  }

  private async upsert(
    organisationId: string,
    config: { responsesUrl: string; followupsUrl: string | null },
  ) {
    const existing = await this.integration(organisationId);
    const data = {
      config,
      status: 'connected',
      lastError: null,
      lastHealthAt: new Date(),
    };
    if (existing) {
      return this.prisma.integration.update({ where: { id: existing.id }, data });
    }
    return this.prisma.integration.create({
      data: {
        organisationId,
        providerCode: NPS_SHEETS_PROVIDER_CODE,
        name: 'NPS form responses (Google Sheets)',
        ...data,
      },
    });
  }

  private async mark(organisationId: string, outcome: { ok: boolean; error?: string }) {
    const existing = await this.integration(organisationId);
    if (!existing) return;
    await this.prisma.integration.update({
      where: { id: existing.id },
      data: outcome.ok
        ? { status: 'connected', lastSyncAt: new Date(), lastError: null }
        : { status: 'needs_attention', lastError: outcome.error ?? 'The sheet could not be read.' },
    });
  }
}

/** Re-exported so the sheet table type is reachable from one import in tests. */
export type { SheetTable };
