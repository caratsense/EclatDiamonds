import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { Customer360Service } from './customer360.service';
import { StoreScopeService } from '../common/store-scope.service';
import type { AuthUser } from '../common/auth-user';

/**
 * A branch's record of its own conversations is not another branch's to rewrite.
 *
 * `loadEditableNote` used to reach the customer through `readableParty` alone,
 * which for anybody who is not sales-scoped is `{ organisationId }` and nothing
 * else — and `mayEditNote` passes every store manager and above. So the Bandra
 * manager could hard-delete a call a Kala Ghoda salesperson logged on a Kala
 * Ghoda customer: the row gone, its timeline event gone with it, and
 * `party-history`'s count for that person quietly one lower with nothing left on
 * the customer to show it ever existed.
 *
 * Nothing on the screen would have revealed it, which is why it is pinned here.
 * The store scope is the REAL `StoreScopeService` — the rule under test is the
 * one it defines, and a fake of it would only assert that this file agrees with
 * itself.
 */

interface PartyRow {
  id: string;
  organisationId: string;
  storeId: string | null;
  /** Staff working this customer, for the salesperson's book-of-work clause. */
  workedBy: string[];
}

interface NoteRow {
  id: string;
  organisationId: string;
  kind: string;
  text: string;
  createdAt: Date;
  occurredAt: Date | null;
  callDirection: string | null;
  callDisposition: string | null;
  authorId: string | null;
  authorName: string | null;
  partyId: string | null;
  leadId: string | null;
}

/** The relations `partyWorkedBy` reaches a customer through. */
const WORK_KEYS = ['leads', 'conversations', 'checkIns', 'quotes', 'tasks'];

/** Every string anywhere in a `some: {…}` clause — the staff ids it names. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsIn);
  return [];
}

/**
 * Does this party satisfy the `where` the service built?
 *
 * Throws on any clause it does not understand, deliberately: a fake that
 * silently ignores a filter would pass this suite the day somebody removes the
 * branch scope again.
 */
function matches(party: PartyRow, clause: Record<string, unknown>): boolean {
  return Object.entries(clause).every(([key, value]) => {
    if (key === 'id') return party.id === value;
    if (key === 'organisationId') return party.organisationId === value;
    if (key === 'AND') return (value as Record<string, unknown>[]).every((c) => matches(party, c));
    if (key === 'OR') return (value as Record<string, unknown>[]).some((c) => matches(party, c));
    if (key === 'storeId') {
      if (value === null) return party.storeId === null;
      if (typeof value === 'string') return party.storeId === value;
      const list = (value as { in?: string[] }).in;
      if (list) return party.storeId != null && list.includes(party.storeId);
      throw new Error(`the fake cannot read storeId: ${JSON.stringify(value)}`);
    }
    if (WORK_KEYS.includes(key)) {
      const some = (value as { some?: unknown }).some;
      return stringsIn(some).some((id) => party.workedBy.includes(id));
    }
    throw new Error(`the fake does not understand the clause "${key}"`);
  });
}

function fakeDb(parties: PartyRow[], notes: NoteRow[]) {
  const deleted: string[] = [];
  const updated: { id: string; data: Record<string, unknown> }[] = [];

  const prisma = {
    party: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        parties.find((p) => matches(p, where)) ?? null,
    },
    leadNote: {
      findFirst: async ({ where }: { where: { id: string; organisationId: string } }) =>
        notes.find((n) => n.id === where.id && n.organisationId === where.organisationId) ?? null,
      delete: async ({ where }: { where: { id: string } }) => {
        deleted.push(where.id);
        return { id: where.id };
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        updated.push({ id: where.id, data });
        const row = notes.find((n) => n.id === where.id)!;
        return { ...row, ...data };
      },
    },
    activityEvent: { deleteMany: async () => ({ count: 0 }) },
  };

  return { prisma, deleted, updated };
}

interface AuditRow {
  action: string;
  entityId: string;
  storeId?: string | null;
  metadata?: Record<string, unknown>;
}

function build(db: { prisma: unknown }) {
  const trail: AuditRow[] = [];
  const customers = new Customer360Service(
    db.prisma as never,
    // The real rule, not a stand-in. `storeOrUnbranchedFilter` reads only
    // `user.storeIds`, so it needs no database.
    new StoreScopeService({} as never),
    { recordFor: async () => undefined } as never,
    {} as never,
    {} as never,
    { record: async (_u: AuthUser, e: AuditRow) => void trail.push(e) } as never,
  );
  return { customers, trail };
}

const BANDRA_MANAGER: AuthUser = {
  id: 'u_bandra_mgr',
  name: 'Rohit',
  email: 'rohit@example.com',
  role: 'store_manager',
  organisationId: 'org_1',
  storeIds: ['st_bandra'],
  allStores: false,
};

const KALA_GHODA_MANAGER: AuthUser = {
  ...BANDRA_MANAGER,
  id: 'u_kg_mgr',
  name: 'Meera',
  storeIds: ['st_kala_ghoda'],
};

const HEAD_OFFICE: AuthUser = {
  ...BANDRA_MANAGER,
  id: 'u_ho',
  name: 'Ayushi',
  role: 'head_office',
  storeIds: ['st_bandra', 'st_kala_ghoda'],
  allStores: true,
};

const KG_REP: AuthUser = {
  ...BANDRA_MANAGER,
  id: 'u_kg_rep',
  name: 'Nikita',
  role: 'salesperson',
  storeIds: ['st_kala_ghoda'],
};

const KALA_GHODA_CUSTOMER: PartyRow = {
  id: 'p_kg',
  organisationId: 'org_1',
  storeId: 'st_kala_ghoda',
  workedBy: ['u_kg_rep'],
};

/** One of the ~400 customers nobody has given a branch yet. */
const UNBRANCHED_CUSTOMER: PartyRow = {
  id: 'p_none',
  organisationId: 'org_1',
  storeId: null,
  workedBy: ['u_kg_rep'],
};

const callOn = (partyId: string, id: string): NoteRow => ({
  id,
  organisationId: 'org_1',
  kind: 'call',
  text: 'Asked us to hold the 0.70ct until Saturday',
  createdAt: new Date('2026-12-02T09:00:00Z'),
  occurredAt: new Date('2026-11-30T00:00:00Z'),
  callDirection: 'outbound',
  callDisposition: 'connected',
  authorId: 'u_kg_rep',
  authorName: 'Nikita',
  partyId,
  leadId: null,
});

describe('a note on another branch’s customer', () => {
  it('cannot be deleted by a manager of a different branch', async () => {
    const note = callOn('p_kg', 'n_1');
    const db = fakeDb([KALA_GHODA_CUSTOMER], [note]);
    const { customers, trail } = build(db);

    /*
     * A 404 and not a 403, the same answer reading the customer gives: a 403
     * would confirm that this customer and this note exist, which is itself
     * something a manager of another branch has not been given.
     */
    await expect(customers.deleteNote(BANDRA_MANAGER, 'p_kg', 'n_1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(db.deleted).toEqual([]);
    expect(trail).toEqual([]);
  });

  it('cannot be rewritten by a manager of a different branch either', async () => {
    const db = fakeDb([KALA_GHODA_CUSTOMER], [callOn('p_kg', 'n_1')]);
    const { customers } = build(db);

    await expect(
      customers.updateNote(BANDRA_MANAGER, 'p_kg', 'n_1', { text: 'Said something else' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.updated).toEqual([]);
  });
});

describe('a note on a customer the caller’s own branch keeps', () => {
  it('is deleted, and the removal is on the audit trail with what it said', async () => {
    const db = fakeDb([KALA_GHODA_CUSTOMER], [callOn('p_kg', 'n_1')]);
    const { customers, trail } = build(db);

    await expect(customers.deleteNote(KALA_GHODA_MANAGER, 'p_kg', 'n_1')).resolves.toEqual({
      id: 'n_1',
      deleted: true,
    });
    expect(db.deleted).toEqual(['n_1']);

    /*
     * The count going down is the intent of a hard delete, so the trail is the
     * only place the removal can be found afterwards — and it has to carry the
     * words, because "a note was deleted" cannot answer the question anybody
     * asks it.
     */
    expect(trail).toHaveLength(1);
    expect(trail[0].action).toBe('crm.customer_note_deleted');
    expect(trail[0].entityId).toBe('n_1');
    expect(trail[0].storeId).toBe('st_kala_ghoda');
    expect(trail[0].metadata).toMatchObject({
      kind: 'call',
      text: 'Asked us to hold the 0.70ct until Saturday',
      authorName: 'Nikita',
      occurredAt: '2026-11-30T00:00:00.000Z',
    });
  });

  it('is reachable by head office, whose branches are the whole organisation', async () => {
    const db = fakeDb([KALA_GHODA_CUSTOMER], [callOn('p_kg', 'n_1')]);
    const { customers } = build(db);

    await expect(customers.deleteNote(HEAD_OFFICE, 'p_kg', 'n_1')).resolves.toMatchObject({
      deleted: true,
    });
  });
});

/*
 * The cost of getting the branch scope slightly wrong, asserted so nobody pays
 * it: `directoryScope`'s stricter half excludes a customer with a null branch
 * for everybody below head office, which would have left every note on the
 * unbranched customers uncorrectable — including by the person who wrote it.
 * An unbranched customer is not AT another branch, so a branch scope has
 * nothing to exclude there.
 */
describe('a note on a customer with no branch', () => {
  it('stays correctable by a branch manager', async () => {
    const db = fakeDb([UNBRANCHED_CUSTOMER], [callOn('p_none', 'n_2')]);
    const { customers } = build(db);

    await expect(
      customers.updateNote(KALA_GHODA_MANAGER, 'p_none', 'n_2', { text: 'Hold it until Sunday' }),
    ).resolves.toMatchObject({ text: 'Hold it until Sunday' });
    expect(db.updated).toEqual([{ id: 'n_2', data: { text: 'Hold it until Sunday' } }]);
  });
});

describe('the second gate is still whose row it is', () => {
  /*
   * The branch scope decides WHOSE CUSTOMERS; `mayEditNote` decides whose rows.
   * A salesperson at the right branch, working this customer, still may not
   * quietly rewrite a colleague's record of a call — and that refusal is a 403,
   * because they can legitimately read both the customer and the note.
   */
  it('refuses a salesperson a colleague’s note on their own customer', async () => {
    const note = { ...callOn('p_kg', 'n_1'), authorId: 'u_someone_else', authorName: 'Priya' };
    const db = fakeDb([KALA_GHODA_CUSTOMER], [note]);
    const { customers } = build(db);

    await expect(
      customers.updateNote(KG_REP, 'p_kg', 'n_1', { text: 'Said something else' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.updated).toEqual([]);
  });

  it('lets a salesperson correct their own', async () => {
    const db = fakeDb([KALA_GHODA_CUSTOMER], [callOn('p_kg', 'n_1')]);
    const { customers } = build(db);

    await expect(
      customers.updateNote(KG_REP, 'p_kg', 'n_1', { text: 'Hold it until Sunday' }),
    ).resolves.toMatchObject({ text: 'Hold it until Sunday' });
  });

  /*
   * And a customer outside their book of work is not theirs at all, whatever
   * branch they are at — the reachability half of the AND.
   */
  it('refuses a salesperson a customer nobody assigned them', async () => {
    const stranger: PartyRow = { ...KALA_GHODA_CUSTOMER, id: 'p_other', workedBy: ['u_other_rep'] };
    const db = fakeDb([stranger], [callOn('p_other', 'n_3')]);
    const { customers } = build(db);

    await expect(customers.deleteNote(KG_REP, 'p_other', 'n_3')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(db.deleted).toEqual([]);
  });
});
