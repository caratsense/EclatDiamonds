import { NotFoundException } from '@nestjs/common';

import { ActivityService } from './activity.service';
import { Customer360Service } from './customer360.service';
import { CALL_NOTE_EVENT_TYPE } from './call-note';
import type { AuthUser } from '../common/auth-user';

/**
 * A logged call has to land on the customer's timeline AT THE DATE OF THE CALL.
 *
 * That is the client's actual request — "when I open customer data I can see it
 * under past conversations" — and it is the one part of this feature that cannot
 * be checked by looking at the screen: a call written up three days late sorts
 * correctly against a note typed yesterday only if the projection carries the
 * stated date, and a timeline in the wrong order looks entirely plausible.
 *
 * The fake database below honours `where.partyId` and `orderBy`, which is what
 * these assertions are about. The store/role narrowing is not simulated — it is
 * asserted on the `where` the service builds, and in the reachability test at
 * the bottom.
 */

interface EventRow {
  id: string;
  organisationId: string;
  type: string;
  summary: string;
  partyId: string | null;
  leadId: string | null;
  storeId: string | null;
  actorUserId: string | null;
  entityType: string | null;
  entityId: string | null;
  channel: string | null;
  sourceSystem: string | null;
  dedupeKey: string | null;
  occurredAt: Date;
  metadata: unknown;
}

const HO: AuthUser = {
  id: 'u_ho',
  name: 'Ayushi',
  email: 'ayushi@example.com',
  role: 'head_office',
  organisationId: 'org_1',
  storeIds: ['st_surat'],
  allStores: true,
};

const REP: AuthUser = { ...HO, id: 'u_rep', name: 'Nikita', role: 'salesperson', allStores: false };

function fakeDb(opts: { reachableParties: Record<string, { id: string; storeId: string | null }> }) {
  const events: EventRow[] = [];
  const notes: Record<string, unknown>[] = [];
  let seq = 0;

  const prisma = {
    party: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        opts.reachableParties[where.id] ?? null,
    },
    leadNote: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `n_${++seq}`, createdAt: new Date(), leadId: null, ...data };
        notes.push(row);
        return row;
      },
    },
    activityEvent: {
      create: async ({ data }: { data: Omit<EventRow, 'id'> }) => {
        const row = { id: `e_${++seq}`, ...data };
        events.push(row);
        return { id: row.id };
      },
      findMany: async (args: {
        where: { partyId?: string; organisationId?: string };
        orderBy: { [k: string]: 'asc' | 'desc' }[];
      }) => {
        const matching = events.filter(
          (e) =>
            e.partyId === args.where.partyId && e.organisationId === args.where.organisationId,
        );
        const [first] = args.orderBy;
        const key = Object.keys(first)[0] as keyof EventRow;
        const dir = first[key as string] === 'desc' ? -1 : 1;
        return matching
          .slice()
          .sort((a, b) => (a[key]! < b[key]! ? -1 : a[key]! > b[key]! ? 1 : 0) * dir)
          .map((e) => ({ ...e, actorUser: null, store: null }));
      },
    },
  };

  return { prisma, events, notes };
}

function build(db: { prisma: unknown }) {
  const scope = {
    storeFilter: () => ({}),
    /*
     * `loadEditableNote` narrows the party lookup to the caller's branches, so
     * the fake scope has to answer that too. The branch rule itself is asserted
     * against a real StoreScopeService in customer-note-scope.spec.ts; here the
     * party lookup is deliberately unnarrowed.
     */
    storeOrUnbranchedFilter: () => ({ OR: [{}, { storeId: null }] }),
  } as never;
  const activity = new ActivityService(db.prisma as never, scope);
  const customers = new Customer360Service(
    db.prisma as never,
    scope,
    activity,
    {} as never,
    {} as never,
    {} as never,
  );
  return { activity, customers };
}

describe('a logged call on the customer timeline', () => {
  const reachable = { reachableParties: { p_1: { id: 'p_1', storeId: 'st_surat' } } };

  it('is dated when the call happened, not when it was written up', async () => {
    const db = fakeDb(reachable);
    const { customers } = build(db);

    await customers.addNote(HO, 'p_1', {
      text: 'Asked us to hold the 0.70ct until Saturday',
      kind: 'call',
      occurredAt: new Date('2026-11-30T00:00:00Z'),
      callDirection: 'outbound',
      callDisposition: 'connected',
    });

    expect(db.events).toHaveLength(1);
    expect(db.events[0].occurredAt).toEqual(new Date('2026-11-30T00:00:00Z'));
    // Not the moment of writing, which is what every other projection uses.
    expect(db.events[0].occurredAt.getTime()).toBeLessThan(Date.now());
  });

  /*
   * `call.noted`, not `call.logged`. The calling workspace emits `call.logged`
   * for a real CallLog with a duration and a disposition behind it; a report
   * that needs provider evidence has to be able to tell the two apart. The
   * customer screen's "Calls" filter matches the `call.` prefix, so both land
   * under it either way.
   */
  it('projects as a call, over the phone, distinguishable from telephony evidence', async () => {
    const db = fakeDb(reachable);
    const { customers } = build(db);

    await customers.addNote(HO, 'p_1', {
      text: 'Rang about the receipt',
      kind: 'call',
      occurredAt: new Date('2026-12-01T00:00:00Z'),
    });

    expect(db.events[0].type).toBe(CALL_NOTE_EVENT_TYPE);
    expect(db.events[0].type).not.toBe('call.logged');
    expect(db.events[0].channel).toBe('phone');
    expect(db.events[0].type.startsWith('call.')).toBe(true);
  });

  it('carries what was said, so the timeline is readable without opening the note', async () => {
    const db = fakeDb(reachable);
    const { customers } = build(db);

    await customers.addNote(HO, 'p_1', {
      text: 'Wants it by Diwali',
      kind: 'call',
      occurredAt: new Date('2026-12-01T00:00:00Z'),
      callDirection: 'inbound',
    });

    expect(db.events[0].summary).toBe('Call (they called) — Wants it by Diwali');
  });

  it('records the stated date as stated, so an inferred one can never pass for it', async () => {
    const db = fakeDb(reachable);
    const { customers } = build(db);

    await customers.addNote(HO, 'p_1', { text: 'Called, no answer', kind: 'call' });

    expect(db.events[0].metadata).toMatchObject({ dateStated: false });
  });

  /**
   * The assertion the whole feature rests on: a call made on the 30th and
   * written up on the 3rd sits BELOW a note typed on the 1st, because the 30th
   * is earlier than the 1st. Ordered by the call date, not the typed date.
   */
  it('orders a backdated call by the call date against a later note', async () => {
    const db = fakeDb(reachable);
    const { customers, activity } = build(db);

    // Written in this order; dated in the other.
    await customers.addNote(HO, 'p_1', {
      text: 'Spoke on Monday about the bangles',
      kind: 'call',
      occurredAt: new Date('2026-11-30T00:00:00Z'),
    });
    await customers.addNote(HO, 'p_1', { text: 'Prefers rose gold', kind: 'note' });

    const { events } = await activity.timelineForParty(HO, 'p_1', { limit: 10 });

    expect(events.map((e) => e.type)).toEqual(['customer.note', CALL_NOTE_EVENT_TYPE]);
  });

  it('asks the database for the event date, not the row date', async () => {
    const db = fakeDb(reachable);
    const spy: unknown[] = [];
    const prisma = db.prisma as unknown as {
      activityEvent: { findMany: (a: unknown) => Promise<unknown[]> };
    };
    const original = prisma.activityEvent.findMany;
    prisma.activityEvent.findMany = async (args: unknown) => {
      spy.push(args);
      return original(args as never);
    };
    const { activity } = build(db);

    await activity.timelineForParty(HO, 'p_1', { limit: 10 });

    expect((spy[0] as { orderBy: unknown[] }).orderBy[0]).toEqual({ occurredAt: 'desc' });
  });
});

describe('who may log a call', () => {
  /*
   * Store scoping on this route is by customer REACHABILITY, not by a store
   * header: `readableParty` lets a salesperson log against their own book of
   * work and refuses everything else with a 404, which is the same answer they
   * get for reading the customer. It must not be a 403 — that would confirm the
   * record exists.
   */
  it('refuses a salesperson a customer outside their book of work', async () => {
    const db = fakeDb({ reachableParties: {} });
    const { customers } = build(db);

    await expect(
      customers.addNote(REP, 'p_someone_elses', { text: 'Rang', kind: 'call' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.events).toHaveLength(0);
  });
});
