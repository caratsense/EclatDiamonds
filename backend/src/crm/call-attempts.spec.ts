import {
  callAttemptsForParty,
  type CallAttemptReader,
  type CallAttemptsSummary,
} from './call-attempts';
import { normaliseCallOutcome } from './call-note';
import type { AuthUser } from '../common/auth-user';

/**
 * "How many times have we tried her?" must have ONE answer.
 *
 * It had three. Both services implemented this count themselves, and in both the
 * `CallLog` half was role-filtered while the `LeadNote` half beside it was
 * organisation-wide — so a salesperson was denied a colleague's call row and
 * credited that same colleague's call NOTE, a branch-scoped manager counted
 * another branch's notes but not its calls, and the export (party-scoped on both
 * halves) read a third number. Nothing throws when that happens: two people read
 * two plausible figures off the same customer and act on whichever they saw.
 *
 * So what is asserted here is not only the arithmetic but the SCOPE, on the
 * `where` each half builds — and that a salesperson and a manager get the same
 * number out of the same rows, which is the property that was actually broken.
 */

const HO: AuthUser = {
  id: 'u_ho',
  name: 'Ayushi',
  email: 'ayushi@example.com',
  role: 'head_office',
  organisationId: 'org_1',
  storeIds: ['st_surat', 'st_bandra'],
  allStores: true,
};

/** A salesperson at one branch — the role whose two halves disagreed hardest. */
const REP: AuthUser = {
  ...HO,
  id: 'u_rep',
  name: 'Nikita',
  role: 'salesperson',
  storeIds: ['st_surat'],
  allStores: false,
};

/** A manager scoped to the OTHER branch from where the calls were made. */
const MANAGER: AuthUser = {
  ...HO,
  id: 'u_mgr',
  name: 'Rahul',
  role: 'store_manager',
  storeIds: ['st_bandra'],
  allStores: false,
};

type Group = { _count: { _all: number } };
type NoteGroup = Group & { callDisposition: string | null };
type LogGroup = Group & { disposition: string | null };

/** The outcomes, as `groupBy` hands them back: one row per distinct outcome. */
function reader(opts: { notes?: NoteGroup[]; logs?: LogGroup[] }) {
  const seen: { noteWhere?: Record<string, unknown>; logWhere?: Record<string, unknown> } = {};
  const prisma = {
    leadNote: {
      groupBy: async ({ where }: { where: Record<string, unknown> }) => {
        seen.noteWhere = where;
        return opts.notes ?? [];
      },
    },
    callLog: {
      groupBy: async ({ where }: { where: Record<string, unknown> }) => {
        seen.logWhere = where;
        return opts.logs ?? [];
      },
    },
  } as unknown as CallAttemptReader;
  return { prisma, seen };
}

const group = (n: number): Group => ({ _count: { _all: n } });

describe('the attempt count is one number, not one per role', () => {
  /** Three notes and two call rows on the same customer, all connected. */
  const rows = {
    notes: [
      { callDisposition: 'connected', ...group(2) },
      { callDisposition: 'no_answer', ...group(1) },
    ],
    logs: [{ disposition: 'connected', ...group(2) }],
  };

  it('gives a salesperson, a manager at another branch and head office the same figure', async () => {
    const answers: (CallAttemptsSummary | null)[] = [];
    for (const user of [REP, MANAGER, HO]) {
      const { prisma } = reader(rows);
      answers.push(await callAttemptsForParty(prisma, user, 'p_1'));
    }
    expect(answers[0]).toEqual({ attempts: 5, connected: 4, outcomeStated: 5, summary: 'Spoke 4 times in 5 attempts' });
    // The point of the test: all three, not just the first.
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  /*
   * THE TWO HALVES OBEY THE SAME RULE.
   *
   * Asserted on the `where` and not only on the total, because a total can agree
   * by accident on test data that happens to have nothing excluded. The rule is
   * written down in call-attempts.ts: tenant and party, with the role filter at
   * the gate that chose the party id. Anything role-shaped appearing in either
   * half is the drift coming back.
   */
  it('scopes both tables by tenant and party, and neither by role', async () => {
    const { prisma, seen } = reader(rows);
    await callAttemptsForParty(prisma, REP, 'p_1');

    expect(seen.logWhere).toEqual({ organisationId: 'org_1', partyId: 'p_1' });
    expect(seen.noteWhere).toEqual({
      organisationId: 'org_1',
      kind: 'call',
      // By customer OR by one of their leads: a call logged against an enquiry
      // carries `leadId` and no `partyId`.
      OR: [{ partyId: 'p_1' }, { lead: { partyId: 'p_1' } }],
    });

    for (const where of [seen.logWhere, seen.noteWhere]) {
      const json = JSON.stringify(where);
      for (const roleShaped of ['agentUserId', 'assigneeId', 'storeId', 'authorId', 'ownerId']) {
        expect(json).not.toContain(roleShaped);
      }
    }
  });

  it('refuses to answer at all when nobody has rung them', async () => {
    const { prisma } = reader({});
    // Null, not `{ attempts: 0 }`: a zero on the card reads as a count somebody
    // took of a customer nobody has tried.
    expect(await callAttemptsForParty(prisma, REP, 'p_1')).toBeNull();
  });

  /*
   * F1 AND F2 ARE ONE FAILURE AT THE SCREEN.
   *
   * These are the rows a caller leaves behind by tapping the customer screen's
   * "Call back later" chip three times. Before the alias they reconciled to
   * nothing, so this same sum said "3 attempts, outcome not recorded" and the
   * export wrote a blank under Calls connected — about a lead somebody spoke to
   * on every single attempt.
   */
  it('counts the outcome the customer screen actually stores as a conversation', async () => {
    const { prisma } = reader({
      notes: [{ callDisposition: normaliseCallOutcome('Call back later'), ...group(3) }],
    });
    expect(await callAttemptsForParty(prisma, REP, 'p_1')).toEqual({
      attempts: 3,
      connected: 3,
      outcomeStated: 3,
      summary: 'Spoke 3 times',
    });
  });

  /*
   * And the honesty rule the sum exists to protect: a word we cannot read is not
   * evidence either way. "Never connected" must not be claimed off an empty box
   * or off the tenant's own vocabulary.
   */
  it('does not turn an unreadable outcome into a failure to connect', async () => {
    const { prisma } = reader({
      notes: [{ callDisposition: 'Came in to collect', ...group(1) }],
      logs: [{ disposition: null, ...group(2) }],
    });
    expect(await callAttemptsForParty(prisma, HO, 'p_1')).toEqual({
      attempts: 3,
      connected: 0,
      outcomeStated: 0,
      summary: '3 attempts, outcome not recorded',
    });
  });
});
