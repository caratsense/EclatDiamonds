import { PrismaClient } from '@prisma/client';

import { AuthUser } from '../common/auth-user';
import {
  CALL_NOTE_KIND,
  type CallAttempts,
  describeCallAttempts,
  outcomeConnected,
} from './call-note';

/**
 * "3 attempts, never connected" — the ONE read of the ONE rule, for every
 * screen that asks.
 *
 * ## Why this is a file and not two methods
 *
 * It WAS two methods, one on `CallingService` and one on `Customer360Service`,
 * and they drifted in the way two implementations of one number always drift:
 * in both of them the `CallLog` half was role-filtered (`agentUserId`/
 * `task.assigneeId` for a salesperson, the caller's branches otherwise) while
 * the `LeadNote` half beside it was filtered by organisation, kind and party
 * alone. The two halves of one sum obeyed two different rules, so a salesperson
 * was denied a colleague's `CallLog` and credited that same colleague's call
 * NOTE, and a branch-scoped manager was denied another branch's call rows while
 * counting that branch's call notes. Two people opened the same customer and
 * read two different "attempts"; the customer export, scoped by party on both
 * halves, read a third. Three numbers for one question is the "13 of 41 under
 * 12 of 40" failure the Ad Analytics drill-down was stripped back to avoid.
 *
 * One function, called from both services, cannot drift. There is no role
 * parameter to pass, so there is none to pass differently.
 *
 * ## THE RULE: an attempt is a party-level fact, counted organisation-wide
 *
 * Of the two defensible rules this is the one the codebase already states, in
 * `gatherCustomerSignals`: "What it does NOT narrow is a customer's own history
 * by branch: a Bandra customer's visit to Andheri is still their visit." Being
 * rung is the same kind of fact. "How many times has anybody tried this person"
 * has one answer, and a manager who reads 4 while her colleague reads 2 cannot
 * act on either.
 *
 * The role filter for this question therefore sits at the GATE, not in the
 * tally: nobody reaches a `partyId` here without having been let through
 * `readableParty` (the customer screen) or `loadTask`'s organisation + branch +
 * assignee check (the calling queue). Callers MUST keep it that way — this
 * function trusts the party id it is handed and scopes only the tenant.
 *
 * ## What this is NOT
 *
 * It is not permission to READ a colleague's calls. `Customer360Service.callReach`
 * stays exactly as it is for the call LIST and for `lastCallFor`: "a customer
 * being readable is not the same as every call to them being readable — the
 * number on the other end of a colleague's call is still a colleague's
 * dealing." A count of attempts names nobody, quotes nothing that was said and
 * cannot be traced to a branch. A list can, which is why the list is narrower.
 * That asymmetry is deliberate and is the reason the comment that used to claim
 * these were "scoped exactly as `callsForParty` scopes the same two tables" had
 * to go: it was false for half the query and is now false for both halves.
 */

/** The two tables an attempt can be recorded in. Narrowed so a spec can double it. */
export type CallAttemptReader = Pick<PrismaClient, 'callLog' | 'leadNote'>;

/** The three numbers, and the sentence a screen renders from them. */
export type CallAttemptsSummary = CallAttempts & { summary: string | null };

/**
 * How many times this customer has been tried, and how many of those were a
 * conversation.
 *
 * ## Derived, never stored
 *
 * A `Party.callAttempts` column would have to be decremented by the audited
 * hard delete on the notes path, corrected by the edit path, and backfilled for
 * every call already logged — and a counter that drifts from its own rows is
 * precisely the failure above. Both indexes for the derived question already
 * exist: `LeadNote @@index([partyId, kind, occurredAt])` and
 * `CallLog @@index([organisationId, partyId, startedAt])`.
 *
 * ## Why `groupBy` and not `count`
 *
 * One statement per table answers all three numbers. A count per number would
 * be six statements for one card, and the three would be read at three slightly
 * different instants — which is how a card ends up saying "spoke 3 times in 2
 * attempts" for a second after somebody logs a call.
 *
 * ## Why the two tables are summed HERE and not reported separately
 *
 * `lastCallFor` deliberately reports which record its answer came off, because
 * a date has to be traceable to the row that states it. An ATTEMPT does not: a
 * customer rung twice from the queue and once from the handset has been rung
 * three times, and splitting that into "2 and 1" would ask the manager to add
 * up two numbers to answer one question. The sum is honest because both rows
 * mean the same thing — somebody tried — which is not true of the dates.
 */
export async function callAttemptsForParty(
  prisma: CallAttemptReader,
  user: Pick<AuthUser, 'organisationId'>,
  partyId: string,
): Promise<CallAttemptsSummary | null> {
  const [noteGroups, logGroups] = await Promise.all([
    prisma.leadNote.groupBy({
      by: ['callDisposition'],
      where: {
        organisationId: user.organisationId,
        kind: CALL_NOTE_KIND,
        /*
         * By customer OR by one of their leads, the same reach `lastCallFor`
         * and the customer export both use. A call logged against an enquiry
         * carries `leadId` and no `partyId`, so a plain `partyId` filter would
         * make three screens give three answers to "how many times have we
         * tried her".
         */
        OR: [{ partyId }, { lead: { partyId } }],
      },
      _count: { _all: true },
    }),
    prisma.callLog.groupBy({
      by: ['disposition'],
      where: { organisationId: user.organisationId, partyId },
      _count: { _all: true },
    }),
  ]);

  const tally: CallAttempts = { attempts: 0, connected: 0, outcomeStated: 0 };
  const add = (outcome: string | null, n: number) => {
    tally.attempts += n;
    // `outcomeConnected` returns undefined for an outcome nobody recorded AND
    // for one in the tenant's own words. Neither counts towards `connected`,
    // and neither counts as stated: a word we cannot read is not evidence
    // either way, and `describeCallAttempts` is built to say so rather than
    // guess. See `CallAttempts`.
    const connected = outcomeConnected(outcome);
    if (connected === undefined) return;
    tally.outcomeStated += n;
    if (connected) tally.connected += n;
  };

  for (const g of noteGroups) add(g.callDisposition, g._count._all);
  for (const g of logGroups) add(g.disposition, g._count._all);

  // Null, not a bag of zeroes. Nobody has rung them, and a `0` on the card
  // would read as a count somebody took.
  if (tally.attempts === 0) return null;
  return { ...tally, summary: describeCallAttempts(tally) };
}
