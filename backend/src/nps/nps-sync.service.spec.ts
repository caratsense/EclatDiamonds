import { BadRequestException } from '@nestjs/common';

import { GoogleSheetsError } from './google-sheets.client';
import { NPS_SHEETS_PROVIDER_CODE, NpsSyncService } from './nps-sync.service';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-x';
const OTHER = '2ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-y';
const link = (id: string, gid?: number) =>
  `https://docs.google.com/spreadsheets/d/${id}/edit${gid === undefined ? '' : `#gid=${gid}`}`;

const user = {
  id: 'u1',
  organisationId: 'org1',
  name: 'Manager',
  email: 'm@x.in',
  role: 'store_manager',
  storeIds: ['s1'],
  allStores: false,
} as never;

/** Her workbook: ten tabs, of which two matter. */
const HER_TABS = [
  { title: 'Type', sheetId: 0 },
  { title: 'Walkin Register Answers', sheetId: 11 },
  { title: 'NPS Responses', sheetId: 22 },
  { title: 'Followup answers', sheetId: 33 },
];

function harness(over: Partial<Record<string, unknown>> = {}) {
  const integrationRow: Record<string, unknown> | null = (over.row as never) ?? null;
  const updates: Record<string, unknown>[] = [];
  const creates: Record<string, unknown>[] = [];

  const prisma = {
    integration: {
      findFirst: jest.fn(async () => integrationRow),
      findMany: jest.fn(async () => (over.rows as never) ?? []),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return { id: 'i1', ...data };
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        creates.push(data);
        return { id: 'i1', ...data };
      }),
    },
  };

  const table = jest.fn(async (_spreadsheetId: string, title: string) => ({
    name: title,
    headers: ['Timestamp'],
    rows: [['x']],
    rowNumbers: [2],
  }));

  const sheets = {
    configured: () => (over.configured as boolean) ?? true,
    serviceAccountEmail: () => 'nibhana-sync@example.iam.gserviceaccount.com',
    tabs: jest.fn(async (id: string) => (over.tabs as never) ?? (id === ID ? HER_TABS : [])),
    table,
  };

  const nps = { importTables: jest.fn(async () => ({ responses: null, followups: null })) };
  const audit = { record: jest.fn(async () => {}) };

  const service = new NpsSyncService(
    prisma as never,
    sheets as never,
    nps as never,
    audit as never,
  );
  return { service, prisma, sheets, nps, audit, table, updates, creates };
}

describe('connecting her sheets', () => {
  it('finds both tabs in ONE workbook when the link names no tab', async () => {
    /*
     * The link she is most likely to send: the share dialog hands out the
     * workbook, never the tab. Both tabs then have to be found by name inside
     * it, which is also why one pasted link is enough for her whole file.
     */
    const h = harness();
    const res = await h.service.connect(user, { responsesUrl: link(ID) });

    expect(res.responsesSheet).toBe('NPS Responses');
    expect(res.followupsSheet).toBe('Followup answers');
    expect(h.table).toHaveBeenCalledWith(ID, 'NPS Responses');
    expect(h.table).toHaveBeenCalledWith(ID, 'Followup answers');
    // One workbook means one listing, not one per tab.
    expect(h.sheets.tabs).toHaveBeenCalledTimes(1);
  });

  it('obeys a gid, because she chose it', async () => {
    const h = harness();
    await h.service.connect(user, { responsesUrl: link(ID, 11) });
    // gid 11 is the walk-in register. She pointed at it; we read it rather
    // than quietly correcting her to the tab we expected.
    expect(h.table).toHaveBeenCalledWith(ID, 'Walkin Register Answers');
  });

  it('accepts a second workbook for the follow-ups', async () => {
    const h = harness({
      tabs: undefined,
    });
    h.sheets.tabs = jest.fn(async (id: string) =>
      id === ID ? HER_TABS : [{ title: 'Followup answers', sheetId: 1 }],
    ) as never;

    await h.service.connect(user, {
      responsesUrl: link(ID),
      followupsUrl: link(OTHER),
    });
    expect(h.table).toHaveBeenCalledWith(OTHER, 'Followup answers');
    // Two workbooks, so two listings — the single-listing shortcut must not
    // silently read the wrong file.
    expect(h.sheets.tabs).toHaveBeenCalledTimes(2);
  });

  it('refuses to save a workbook with no responses tab, and names what it found', async () => {
    // Saving this would leave a screen claiming it syncs while importing
    // nothing. The tab list is in the message because that is the fix.
    const h = harness({ tabs: [{ title: 'Sheet1', sheetId: 0 }] });
    await expect(h.service.connect(user, { responsesUrl: link(ID) })).rejects.toThrow(
      /no tab we recognise.*Sheet1/s,
    );
    expect(h.prisma.integration.create).not.toHaveBeenCalled();
  });

  it('refuses before reading anything when the server has no credentials', async () => {
    // Nothing she pastes can fix a missing service account, so she is told
    // that rather than sent round the loop again.
    const h = harness({ configured: false });
    await expect(h.service.connect(user, { responsesUrl: link(ID) })).rejects.toThrow(
      BadRequestException,
    );
    expect(h.sheets.tabs).not.toHaveBeenCalled();
  });

  it('refuses a link that is not a Google Sheet', async () => {
    const h = harness();
    await expect(
      h.service.connect(user, { responsesUrl: 'https://evil.net/spreadsheets/d/x/edit' }),
    ).rejects.toThrow(BadRequestException);
    expect(h.sheets.tabs).not.toHaveBeenCalled();
  });
});

describe('the scheduled pull', () => {
  const connected = {
    id: 'i1',
    config: { responsesUrl: link(ID), followupsUrl: null },
    status: 'connected',
  };

  it('feeds the SAME importer the uploaded file uses', async () => {
    // The whole point of the extraction: one path, so the scheduled half
    // cannot drift from the half somebody is watching.
    const h = harness({ row: connected });
    await h.service.runFor('org1');
    expect(h.nps.importTables).toHaveBeenCalledWith('org1', {
      responses: expect.objectContaining({ name: 'NPS Responses' }),
      followups: expect.objectContaining({ name: 'Followup answers' }),
    });
  });

  it('records a sharing failure on the tenant’s own row', async () => {
    const h = harness({ row: connected });
    h.sheets.tabs = jest.fn(async () => {
      throw new GoogleSheetsError('Share it with us as a Viewer', 404, true);
    }) as never;

    await expect(h.service.runFor('org1')).rejects.toThrow(GoogleSheetsError);
    // needs_attention rather than failed: she can fix it in Google, and the
    // message that says how is kept where her settings screen will show it.
    expect(h.updates.at(-1)).toMatchObject({
      status: 'needs_attention',
      lastError: 'Share it with us as a Viewer',
    });
  });

  it('marks a good run so the screen can say when it last worked', async () => {
    const h = harness({ row: connected });
    await h.service.runFor('org1');
    expect(h.updates.at(-1)).toMatchObject({ status: 'connected', lastError: null });
    expect(h.updates.at(-1)?.lastSyncAt).toBeInstanceOf(Date);
  });

  it('refuses to run when nothing is connected', async () => {
    const h = harness({ row: null });
    await expect(h.service.runFor('org1')).rejects.toThrow(/No sheet is connected/);
  });

  it('keeps going when one tenant’s sheet is broken', async () => {
    /*
     * One shop un-sharing a sheet is an ordinary Tuesday. If it stopped the
     * sweep, the shops after it in the list would silently stop syncing and
     * nothing on their own screens would say why.
     */
    const h = harness({ rows: [{ organisationId: 'a' }, { organisationId: 'b' }] });
    const runFor = jest
      .spyOn(h.service, 'runFor')
      .mockImplementationOnce(async () => {
        throw new GoogleSheetsError('nope');
      })
      .mockImplementationOnce(async () => ({ responses: null, followups: null }));

    await expect(h.service.runAll()).resolves.toEqual({ ran: 1, failed: 1 });
    expect(runFor).toHaveBeenCalledTimes(2);
  });

  it('does nothing at all when the server has no credentials', async () => {
    const h = harness({ configured: false, rows: [{ organisationId: 'a' }] });
    await expect(h.service.runAll()).resolves.toEqual({ ran: 0, failed: 0 });
    expect(h.prisma.integration.findMany).not.toHaveBeenCalled();
  });

  it('only sweeps rows filed under this provider', async () => {
    const h = harness({ rows: [] });
    await h.service.runAll();
    expect(h.prisma.integration.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerCode: NPS_SHEETS_PROVIDER_CODE }),
      }),
    );
  });
});
