import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { StoreScopeService } from '../common/store-scope.service';
import { businessDate } from '../common/tz.util';
import { AuditService } from '../common/audit.service';
import { isSalesScoped, partyWorkedBy, readableParty } from '../common/sales-scope';
import { ROLE_RANK } from '../common/role.util';
import { AuthUser } from '../common/auth-user';
import { ActivityService } from './activity.service';
import { IdentityService } from './identity.service';
import { AttributionService } from './attribution.service';
import { NOTE_KINDS } from './dto/crm.dto';
import { callAttemptsForParty } from './call-attempts';
import {
  CALL_NOTE_CHANNEL,
  CALL_NOTE_EVENT_TYPE,
  CALL_NOTE_KIND,
  callNoteSummary,
  effectiveNoteDate,
  nextCallTaskTitle,
  normaliseCallOutcome,
  plainNoteSummary,
  sortByEventDate,
} from './call-note';

/**
 * Customer 360 (Phase A3) — everything known about one customer, assembled from
 * the modules that own each part rather than from a duplicated summary table.
 *
 * WHY NO DENORMALISED SUMMARY: a `Party.lifetimeValue` column would be wrong the
 * moment a sale is voided by a path that forgot to update it, and a customer
 * whose displayed total does not match their own invoice list destroys trust in
 * the whole screen. Totals here are computed from the rows, every time.
 *
 * STORE SCOPING: every section is filtered through StoreScopeService, so a
 * salesperson opening a customer sees that customer's history AT THE STORES THEY
 * WORK IN. The customer record itself is organisation-wide, which is correct —
 * they are one person — but their purchases at another branch are not this
 * salesperson's to read.
 */
/**
 * Every field the notes/calls stack reads, in one place.
 *
 * Shared by the list, the writes, the edit lookup and the last-call query so
 * they cannot drift: a field added to the list but not to the row a write
 * returns is how a freshly logged call renders blank until the page is
 * refreshed. `authorId` is here for the edit permission, never to be rendered.
 */
const NOTE_FIELDS = {
  id: true,
  kind: true,
  text: true,
  createdAt: true,
  occurredAt: true,
  callDirection: true,
  callDisposition: true,
  authorId: true,
  authorName: true,
  partyId: true,
  leadId: true,
} as const satisfies Prisma.LeadNoteSelect;

@Injectable()
export class Customer360Service {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: StoreScopeService,
    private readonly activity: ActivityService,
    private readonly identity: IdentityService,
    private readonly attribution: AttributionService,
    private readonly audit: AuditService,
  ) {}

  /** Find a customer by any known identity — the showroom "who is this?" lookup. */
  async lookup(user: AuthUser, kind: string, value: string) {
    const result = await this.identity.resolve(
      user,
      { kind: kind as never, value },
      { createIfMissing: false },
    );
    if (!result.partyId) {
      return { found: false as const, reason: result.reason ?? 'No customer matched.' };
    }
    const party = await this.prisma.party.findFirst({
      where: { id: result.partyId, ...readableParty(user) },
      select: { id: true, name: true, phone: true, email: true, city: true, createdAt: true },
    });
    /*
     * A number that belongs to a colleague's customer is not a way to read that
     * customer. The salesperson learns the number is known — enough not to open
     * a duplicate record — and nothing else: no name, no contact, no history.
     */
    if (!party) {
      return {
        found: true as const,
        restricted: true as const,
        reason: 'This customer is looked after by a colleague. Ask your manager to assign them to you.',
      };
    }
    return { found: true as const, customer: party };
  }

  /**
   * The full profile. One round of parallel reads — each section is independently
   * bounded, so a customer with 4,000 timeline events does not turn this into a
   * slow query.
   */
  async profile(user: AuthUser, partyId: string) {
    const organisationId = user.organisationId;
    const storeScope = this.scope.storeFilter(user);
    // A salesperson sees a customer they work with, and only their own dealings
    // with them — never a colleague's leads, visits, quotes or bills, nor the
    // customer's payment ledger.
    const mine = isSalesScoped(user);

    const party = await this.prisma.party.findFirst({
      where: { id: partyId, ...readableParty(user) },
      select: {
        id: true,
        name: true,
        legalName: true,
        code: true,
        types: true,
        phone: true,
        whatsapp: true,
        email: true,
        addressLine1: true,
        addressLine2: true,
        city: true,
        state: true,
        pincode: true,
        gstin: true,
        birthday: true,
        anniversary: true,
        isBlacklisted: true,
        attributes: true,
        storeId: true,
        legacyId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!party) throw new NotFoundException('Customer not found');

    const [
      contactPoints,
      leads,
      conversations,
      visits,
      interactions,
      quotes,
      sales,
      payments,
      returns,
      followUps,
      openMerges,
      lastCall,
      callAttempts,
    ] = await Promise.all([
      this.identity.contactPointsFor(user, partyId),
      this.prisma.lead.findMany({
        where: { organisationId, partyId, ...storeScope, ...(mine ? { ownerId: user.id } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: {
          id: true, ref: true, stage: true, source: true, value: true, outcome: true,
          interest: true, lastActivity: true, closedAt: true, createdAt: true,
          owner: { select: { id: true, name: true } },
          store: { select: { id: true, name: true } },
        },
      }),
      this.prisma.conversation.findMany({
        // Scoped like the inbox. This read the organisation's every thread with
        // the customer, other branches and the head-office queue included.
        where: {
          organisationId,
          partyId,
          audience: 'customer',
          AND: [user.allStores ? { OR: [storeScope, { storeId: null }] } : storeScope],
          ...(mine ? { assignedUserId: user.id } : {}),
        },
        orderBy: { lastMessageAt: 'desc' },
        take: 20,
        select: {
          id: true, channel: true, status: true, handling: true, subject: true,
          lastMessageAt: true, lastInboundAt: true, handoffReason: true,
          assignedUser: { select: { id: true, name: true } },
        },
      }),
      this.prisma.checkIn.findMany({
        where: {
          organisationId,
          partyId,
          ...storeScope,
          ...(mine ? { OR: [{ repId: user.id }, { attendedById: user.id }] } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: {
          id: true, purpose: true, outcome: true, createdAt: true,
          store: { select: { id: true, name: true } },
        },
      }),
      this.prisma.productInteraction.findMany({
        where: { organisationId, partyId, OR: [storeScope, { storeId: null }] },
        orderBy: { occurredAt: 'desc' },
        take: 50,
        select: {
          id: true, kind: true, sku: true, occurredAt: true, notes: true, channel: true,
          product: { select: { id: true, sku: true, name: true, imageUrl: true } },
          user: { select: { id: true, name: true } },
        },
      }),
      this.prisma.quote.findMany({
        where: { organisationId, partyId, ...storeScope, ...(mine ? { assignedRepId: user.id } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: { id: true, ref: true, status: true, kind: true, createdAt: true },
      }),
      this.prisma.sale.findMany({
        where: { organisationId, partyId, ...storeScope, ...(mine ? { salesPersonId: user.id } : {}) },
        orderBy: { docDate: 'desc' },
        take: 50,
        select: {
          id: true, docNo: true, docType: true, docDate: true, totalAmount: true,
          store: { select: { id: true, name: true } },
        },
      }),
      this.prisma.payment.findMany({
        // The payment ledger is a manager's; a salesperson gets none of it.
        where: mine ? { id: '__none__' } : { organisationId, partyId, ...storeScope },
        orderBy: { paidAt: 'desc' },
        take: 50,
        select: {
          id: true, mode: true, amount: true, paidAt: true, reference: true,
          reversesPaymentId: true, reversalReason: true,
        },
      }),
      // Returns/exchanges were linked to the customer in the pipeline pass but
      // never read back here, so a customer's own return history was invisible
      // on their profile — the one screen a counter asks about it from.
      this.prisma.returnRecord.findMany({
        where: { organisationId, partyId, ...storeScope, ...(mine ? { raisedById: user.id } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: {
          id: true, ref: true, type: true, status: true, item: true, value: true,
          createdAt: true,
          store: { select: { id: true, name: true } },
        },
      }),
      // Open follow-ups across this customer's leads. Only the outstanding ones:
      // a completed follow-up is already on the timeline, and repeating it here
      // would bury the two that still need doing.
      this.prisma.leadFollowUp.findMany({
        // `storeScope` rather than a hand-rolled storeIds check: it is the one
        // definition of "stores this user may read", and it stays bounded to the
        // organisation even for head office.
        where: {
          done: false,
          lead: { organisationId, partyId, ...(mine ? { ownerId: user.id } : {}) },
          ...storeScope,
        },
        orderBy: { dueDate: 'asc' },
        take: 25,
        select: {
          id: true, seq: true, dueDate: true, note: true,
          lead: { select: { id: true, ref: true, interest: true } },
        },
      }),
      this.prisma.mergeCandidate.count({
        where: {
          organisationId,
          status: 'open',
          OR: [{ primaryPartyId: partyId }, { duplicatePartyId: partyId }],
        },
      }),
      this.lastCallFor(user, partyId),
      this.callAttemptsFor(user, partyId),
    ]);

    const timeline = await this.activity.timelineForParty(user, partyId, { limit: 50 });
    const attribution = await this.attribution.forParty(user, partyId);

    // Totals are computed over the rows the caller may actually see. Stated
    // explicitly in the payload, because a store manager's "lifetime value" and
    // head office's are legitimately different numbers and a bare figure with no
    // scope note would look like a bug to whichever of them saw the smaller one.
    const totalSpend = sales.reduce((sum, s) => sum.plus(s.totalAmount), new Prisma.Decimal(0));
    // A reversal is stored as a second Payment row carrying the NEGATIVE amount
    // (PaymentsService.reverse), so a plain sum already nets them out. Filtering
    // reversals here would double-count the original.
    const totalPaid = payments.reduce((sum, p) => sum.plus(p.amount), new Prisma.Decimal(0));

    return {
      customer: party,
      identity: {
        contactPoints,
        openMergeReviews: openMerges,
      },
      summary: {
        scope: user.allStores ? 'all_stores' : 'your_stores',
        scopeNote: user.allStores
          ? 'Totals cover every store in the organisation.'
          : 'Totals cover only the stores you are assigned to; this customer may have more history elsewhere.',
        leadCount: leads.length,
        visitCount: visits.length,
        saleCount: sales.length,
        totalSpend: totalSpend.toFixed(2),
        totalPaid: totalPaid.toFixed(2),
        firstSeen: party.createdAt,
        lastActivityAt: timeline.events[0]?.occurredAt ?? null,
        /**
         * "When did we last speak to them?" — answerable without opening the
         * timeline, because that is what the question is for. Null when nobody
         * has logged a call, which is a real answer and not a zero.
         *
         * Read from the notes, not from the timeline: the timeline is a
         * best-effort projection and a dropped event would turn a call that
         * happened into "never spoken to".
         */
        lastCall,
        /**
         * "…and how did it go?" — the other half of the same question, and the
         * half a date cannot answer. "3 attempts, never connected" is a
         * different lead from "spoke twice, still deciding", and until this was
         * here the screen showed one date for both of them.
         *
         * Three numbers and a sentence, never a single total: see
         * `CallAttempts` for why one figure would be a fourth number nobody
         * could reconcile. Null when nobody has logged a call at all — a blank
         * is the honest answer and a zero would read as a count somebody took.
         */
        callAttempts,
      },
      leads,
      conversations,
      visits,
      productInteractions: interactions,
      quotes,
      sales,
      payments,
      returns,
      followUps,
      timeline: timeline.events,
      timelineNextCursor: timeline.nextCursor,
      /**
       * Real attribution now (Phase A10). Still explicitly `unattributed` when
       * nothing is known — the point was never to produce a source, it was to
       * stop implying one.
       */
      attribution,
    };
  }

  /**
   * Record that a customer showed interest in a product.
   *
   * Universal on purpose: `kind` covers viewed/shown/shortlisted/tried/quoted/
   * rejected/purchased, and none of those words assume what the product is.
   */
  async recordInteraction(
    user: AuthUser,
    input: {
      kind: string;
      partyId?: string;
      leadId?: string;
      productId?: string;
      sku?: string;
      storeId?: string;
      channel?: string;
      notes?: string;
      quantity?: number;
    },
  ) {
    const organisationId = user.organisationId;

    // Which store did this happen at?
    //
    // `user.storeIds[0]` was WRONG and is deliberately not used: for head office
    // that is an arbitrary store out of dozens, so a product interaction would be
    // filed against a branch the customer never visited — and it would look
    // perfectly plausible in every report afterwards.
    //
    // A single-store user has exactly one answer, so that is safe to infer.
    // Anyone with a wider scope must say which store, or the interaction is
    // recorded organisation-wide with no store at all. An honestly unattributed
    // row beats a confidently wrong one.
    const storeId =
      input.storeId ?? (user.storeIds.length === 1 ? user.storeIds[0] : null);
    if (storeId) {
      this.scope.assertStoreAllowed(user, storeId);
      await this.scope.assertTradingStore(storeId);
    }

    // Every referenced record must belong to the caller's organisation. Checked
    // explicitly rather than trusting the id, since these arrive from a client.
    if (input.partyId) await this.assertOwned('party', input.partyId, organisationId);
    if (input.leadId) await this.assertOwned('lead', input.leadId, organisationId);
    // And, for a salesperson, it must be their own customer and their own lead.
    if (isSalesScoped(user)) {
      if (
        input.partyId &&
        !(await this.prisma.party.count({ where: { id: input.partyId, ...readableParty(user) } }))
      ) {
        throw new NotFoundException('Customer not found');
      }
      if (
        input.leadId &&
        !(await this.prisma.lead.count({ where: { id: input.leadId, organisationId, ownerId: user.id } }))
      ) {
        throw new NotFoundException('Lead not found');
      }
    }
    if (input.productId) await this.assertOwned('product', input.productId, organisationId);

    // Phase A4 — a scanned or typed SKU becomes a real catalogue link when one
    // exists in THIS organisation. Without this, a showroom scan produced a
    // free-text row that never joined the catalogue, so "which pieces get shown
    // but never sold?" stayed unanswerable.
    //
    // Falling back to free text (rather than rejecting) is deliberate: an item
    // that is not in the catalogue yet still happened, and losing that is worse
    // than storing it unlinked.
    let productId = input.productId ?? null;
    let stockContext: { stockItemId: string; status: string } | null = null;
    const sku = input.sku?.trim();
    if (!productId && sku) {
      const product = await this.prisma.product.findFirst({
        where: { organisationId, sku },
        select: { id: true },
      });
      productId = product?.id ?? null;
    }
    if (sku) {
      // Which physical piece, when the tenant tracks individual stock. Scoped to
      // the caller's stores as well as their organisation.
      const stockItem = await this.prisma.stockItem.findFirst({
        where: { organisationId, sku, ...(storeId ? { storeId } : {}) },
        select: { id: true, status: true },
        orderBy: { updatedAt: 'desc' },
      });
      if (stockItem) stockContext = { stockItemId: stockItem.id, status: stockItem.status };
    }

    const interaction = await this.prisma.productInteraction.create({
      data: {
        organisationId,
        storeId,
        partyId: input.partyId ?? null,
        leadId: input.leadId ?? null,
        productId,
        // The SKU is kept even when it resolved, so the interaction still records
        // exactly what was scanned if the catalogue row is later renamed.
        sku: sku ?? null,
        kind: input.kind,
        userId: user.id,
        channel: input.channel ?? 'store',
        quantity: input.quantity ?? null,
        notes: input.notes ?? null,
        metadata: stockContext ?? undefined,
      },
      include: { product: { select: { sku: true, name: true } } },
    });

    const label = interaction.product?.name ?? input.sku ?? 'an item';
    await this.activity.recordFor(user, {
      type: `product.${input.kind}`,
      summary: `${user.name} recorded "${input.kind}" for ${label}`,
      partyId: input.partyId ?? null,
      leadId: input.leadId ?? null,
      storeId,
      entityType: 'ProductInteraction',
      entityId: interaction.id,
      channel: input.channel ?? 'store',
    });

    return interaction;
  }

  /* ------------------------------------------------------ customer notes */

  /**
   * What this business knows about a person, in its own words.
   *
   * Returns notes written ABOUT the customer and notes written on any of their
   * leads, newest first — one list, because "what do we make of her?" is one
   * question, and nobody asking it cares which record a colleague happened to
   * have open when they typed the answer.
   *
   * Reachability is `readableParty`, the same rule the profile uses: a
   * salesperson reads customers they work with, everyone else reads their
   * organisation's.
   *
   * ## Why `kind` is a filter and not something the caller sifts afterwards
   *
   * The Callings card asks this endpoint for the calls on a customer. Filtering
   * client-side off an unfiltered page is how it told a repeat customer's
   * manager "No calls logged" while the summary card three inches above read
   * "Last call — 14 Nov": sixty plain notes typed since that call filled the
   * page of fifty, so the calls never left the database. One screen, two
   * contradictory answers to the question the feature was built for. The page
   * limit has to apply to the rows the caller actually asked for.
   */
  async notesFor(user: AuthUser, partyId: string, limit = 50, kind?: string) {
    if (kind !== undefined && !NOTE_KINDS.includes(kind)) {
      // Named rather than silently returning nothing: an unknown kind is a
      // caller bug, and an empty list reads as "this customer has none".
      throw new BadRequestException(`kind must be one of ${NOTE_KINDS.join(', ')}`);
    }

    const party = await this.prisma.party.findFirst({
      where: { id: partyId, ...readableParty(user) },
      select: { id: true },
    });
    if (!party) throw new NotFoundException('Customer not found');

    const rows = await this.prisma.leadNote.findMany({
      // Either key reaching this customer qualifies. The lead branch is what
      // makes a note left on an opportunity also show up on the person.
      //
      // `organisationId` is stated as well as implied. Reachability already
      // comes from the `readableParty` check above, but this was the one read in
      // the notes/calls stack that leant entirely on an indirect scope, and a
      // table with two nullable parents is the wrong place to leave that.
      where: {
        organisationId: user.organisationId,
        ...(kind !== undefined ? { kind } : {}),
        OR: [{ partyId }, { lead: { partyId } }],
      },
      /*
       * Paged on `createdAt`, NOT on the stated date.
       *
       * `createdAt` is immutable and indexed, which is what a page boundary
       * needs: a note whose stated date somebody corrects must not jump across
       * the limit and vanish. The call DATE is what the reader cares about, so
       * ordering by it is applied to the returned page below, and the customer's
       * timeline — the view that must be in call-date order — gets that order
       * from the database because the projection's `occurredAt` IS the call
       * date.
       */
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 200),
      select: NOTE_FIELDS,
    });

    /*
     * The page, re-ordered by WHEN THE EVENT HAPPENED.
     *
     * The comment above used to promise this and nothing did it, so the API
     * returned typed-date order while its own documentation said call-date
     * order and the only thing holding the list right was the frontend sorting
     * it again. A caller that trusted the documented order — a report, a second
     * screen — would have put a call written up three days late at the top and
     * answered "when did we last speak to them" with the wrong call.
     */
    return sortByEventDate(rows).map((r) => this.presentNote(user, r));
  }

  /**
   * Record what somebody makes of this customer, or log a call they made.
   *
   * Deliberately NOT attached to a lead: a view of the person outlives any one
   * opportunity, and what Éclat asked for — what the branch thinks of this
   * customer — is not a fact about a sale that may never happen.
   *
   * With `kind: 'call'` this is the manual call log the client asked for. See
   * call-note.ts for why it is a note and not a `CallLog`.
   */
  async addNote(
    user: AuthUser,
    partyId: string,
    input: {
      text: string;
      kind: string;
      occurredAt?: Date | null;
      callDirection?: string | null;
      callDisposition?: string | null;
      /**
       * The day the NEXT call is owed, if the person booking this one said so.
       *
       * Opt-in and never inferred — see `CreateCustomerNoteDto.nextCallOn`.
       * Honoured only on a call: a next call booked off a WhatsApp note would
       * be a task whose reason nobody could reconstruct.
       */
      nextCallOn?: Date | null;
    },
  ) {
    const party = await this.prisma.party.findFirst({
      where: { id: partyId, ...readableParty(user) },
      select: { id: true, name: true, storeId: true },
    });
    if (!party) throw new NotFoundException('Customer not found');

    /*
     * The outcome, in ONE spelling.
     *
     * The two dialogs that write a call outcome seeded two: `'no_answer'` from
     * the calling queue and `'No answer'` from this screen's own suggestion
     * chips. A report grouping on the column therefore counted one outcome as
     * two kinds of thing — and "no answer" is the commonest result of a call,
     * so that was most of the measurement. The tenant's own words still go
     * through untouched; see `normaliseCallOutcome`.
     */
    const outcome = normaliseCallOutcome(input.callDisposition);

    const note = await this.prisma.leadNote.create({
      data: {
        organisationId: user.organisationId,
        partyId,
        leadId: null,
        authorId: user.id,
        // Denormalised beside authorId, as the lead path already does, so a note
        // still says who wrote it after that person has left the business.
        authorName: user.name,
        kind: input.kind,
        text: input.text.trim(),
        occurredAt: input.occurredAt ?? null,
        callDirection: input.callDirection ?? null,
        callDisposition: outcome,
      },
      select: NOTE_FIELDS,
    });

    this.projectNote(user, note, party.storeId);

    const nextCall =
      input.kind === CALL_NOTE_KIND && input.nextCallOn
        ? await this.bookNextCall(user, {
            partyId,
            customerName: party.name,
            storeId: party.storeId,
            dueDate: input.nextCallOn,
            outcome,
          })
        : null;

    return { ...this.presentNote(user, note), nextCall };
  }

  /**
   * Put the next call into somebody's Calls Due queue.
   *
   * ## Why a `Task` and not a `LeadFollowUp`
   *
   * `LeadFollowUp` is the richer record — it has a `reminderAt`, a sweep that
   * notifies the assignee, the sidebar badge and the reminders strip. It also
   * has `leadId` NOT NULL, and the common case on this screen is a call logged
   * against a CUSTOMER with no open enquiry: a repeat buyer rung about a repair,
   * a scheme member rung about an instalment. For them a `LeadFollowUp` cannot
   * exist at all, so booking the next call through it would work for some
   * customers and silently do nothing for the rest — the worst of the two
   * failures available here.
   *
   * `Task` takes a `partyId` on its own, and it IS the Calls Due queue: the
   * calling workspace reads `Task` and nothing else. So a call logged on the
   * customer screen now lands in the same queue a call logged from that queue
   * reschedules into, which is the whole of "drive the next action".
   *
   * ## What this deliberately does NOT do
   *
   * It does not promise a reminder. `Task` has no `reminderAt` column and no
   * sweep behind it; giving it one means a migration, a notifier and idempotent
   * claiming, which is a feature and not a field. The UI therefore says the
   * call "appears in Calls Due on <date>", which is true, rather than implying
   * a bell that will never ring.
   *
   * ## Scope
   *
   * No new guard: `readableParty` has already refused a customer this caller
   * may not reach, and the branch is the customer's own (`party.storeId`),
   * which may be null — an unbranched task is a supported, head-office-visible
   * row that `storeOrUnbranchedFilter` already accounts for in the queue. The
   * assignee is the caller: the person who took the call is the person who
   * promised the next one, and handing it to somebody else from here would be a
   * task appearing in a colleague's queue with no conversation behind it.
   */
  private async bookNextCall(
    user: AuthUser,
    input: {
      partyId: string;
      customerName: string | null;
      storeId: string | null;
      dueDate: Date;
      outcome: string | null;
    },
  ) {
    /*
     * Reduced to the calendar date AT THE BRANCH before it is written.
     *
     * `Task.dueDate` is `@db.Date`, so Postgres truncates whatever instant it
     * is given by UTC. The same mistake in `CallingService.logCall` put every
     * callback booked between midnight and 05:29 IST on the previous day, and
     * the task was overdue the moment it was created. The form here sends a
     * plain `YYYY-MM-DD`, but the DTO accepts any ISO 8601 instant and an
     * integration will eventually send one.
     */
    const tz = await this.scope.resolveTimezone(user, input.storeId ?? undefined);
    const dueDate = businessDate(input.dueDate, tz);

    const task = await this.prisma.task.create({
      data: {
        organisationId: user.organisationId,
        storeId: input.storeId,
        partyId: input.partyId,
        title: nextCallTaskTitle({ customerName: input.customerName, outcome: input.outcome }),
        /*
         * The remark is NOT copied in. It is already on the call note, where it
         * is editable and audited; a second copy on the task would be the one
         * that goes stale the moment the note is corrected, and the caller would
         * read the stale one before dialling.
         */
        detail: 'Booked when the previous call was logged on the customer record.',
        priority: 'normal',
        status: 'open',
        assigneeId: user.id,
        // Denormalised beside `assigneeId` because that is what the Task table
        // already does, and the queue still names an assignee who has left.
        assignee: user.name,
        createdById: user.id,
        dueDate,
      },
      select: { id: true, dueDate: true, title: true },
    });

    await this.audit.record(user, {
      action: 'crm.next_call_booked',
      entityType: 'Task',
      entityId: task.id,
      storeId: input.storeId,
      summary: `Next call booked for ${task.dueDate?.toISOString().slice(0, 10) ?? 'no date'} while logging a call.`,
      metadata: { partyId: input.partyId, outcome: input.outcome },
    });

    return {
      id: task.id,
      dueDate: task.dueDate,
      title: task.title,
      /**
       * Said out loud so the screen cannot imply otherwise: this is a queue
       * entry, not a notification. Nobody is told on the day.
       */
      remindsNobody: true as const,
    };
  }

  /**
   * One note as a screen reads it.
   *
   * `authorId` is dropped: `canEdit` is what the screen actually needs from it,
   * and a list of notes is not a place to hand out staff ids. `authorName` is
   * already denormalised for display.
   */
  private presentNote<T extends { authorId: string | null; leadId: string | null }>(
    user: AuthUser,
    row: T,
  ) {
    const { authorId, ...rest } = row;
    return {
      ...rest,
      /** True when this was written against one opportunity, not the person. */
      onLead: row.leadId != null,
      /** Who may fix this one — decided here so the screen never has to guess. */
      canEdit: this.mayEditNote(user, authorId),
    };
  }

  /**
   * Fix a mistyped call or note.
   *
   * There IS an edit path, rather than "log another one", because the field most
   * likely to be wrong is the date — and a wrong date is not a harmless typo
   * here: it is the answer to "when did we last speak to them", and a second row
   * correcting the first would leave both in the count and the earlier one still
   * at the top of the list.
   *
   * The author may fix their own; a store manager and above may fix anybody's at
   * a customer they can already read. A salesperson cannot quietly rewrite a
   * colleague's record of a call.
   */
  async updateNote(
    user: AuthUser,
    partyId: string,
    noteId: string,
    input: {
      text?: string;
      /**
       * `null` clears it; `undefined` leaves it alone.
       *
       * Clearing matters as much as changing: a date typed onto a note that
       * genuinely has none cannot be taken back otherwise, and the note then
       * claims a stated call date for ever — which is the `dateStated`
       * distinction defeated from the other side.
       */
      occurredAt?: Date | null;
      /** `null` clears it; `undefined` leaves it alone. */
      callDirection?: string | null;
      callDisposition?: string;
    },
  ) {
    const { note, storeId } = await this.loadEditableNote(user, partyId, noteId);

    const touchesCallFields = input.callDirection !== undefined || input.callDisposition !== undefined;
    if (touchesCallFields && note.kind !== CALL_NOTE_KIND) {
      // `UpdateCustomerNoteDto` cannot check this for itself: it does not accept
      // `kind`, deliberately, so the kind it would compare against is only known
      // once the row is loaded.
      throw new BadRequestException(
        `Direction and outcome only apply to a note of kind '${CALL_NOTE_KIND}'`,
      );
    }

    const updated = await this.prisma.leadNote.update({
      where: { id: note.id },
      data: {
        ...(input.text !== undefined ? { text: input.text.trim() } : {}),
        ...(input.occurredAt !== undefined ? { occurredAt: input.occurredAt } : {}),
        ...(input.callDirection !== undefined ? { callDirection: input.callDirection } : {}),
        // Normalised on the way in, exactly as on the create: a correction that
        // retyped "No answer" would otherwise re-introduce the second spelling
        // the create path had just stopped writing.
        ...(input.callDisposition !== undefined
          ? { callDisposition: normaliseCallOutcome(input.callDisposition) }
          : {}),
      },
      select: NOTE_FIELDS,
    });

    /*
     * The projection is rewritten, not added to. The timeline is a projection of
     * this row (see ActivityService's header), so a corrected call date that
     * left the old event in place would show the same call twice, on two days,
     * one of which never happened.
     */
    this.prisma.activityEvent
      .deleteMany({
        where: {
          organisationId: user.organisationId,
          entityType: 'LeadNote',
          entityId: note.id,
        },
      })
      .then(() => this.projectNote(user, updated, storeId))
      .catch(() => undefined);

    return this.presentNote(user, updated);
  }

  /**
   * Remove a call or note that should never have been written.
   *
   * A hard delete, with its timeline event taken with it. A soft-deleted note
   * would still be counted by `party-history`, which reports the number of notes
   * and calls on a person to the deletion-approval screen — so "deleted" has to
   * mean the count goes down, or the screen lies about what is on file.
   *
   * Which is exactly why it is AUDITED, and why the audit row carries the text.
   * The count going down is the intent, so there is nothing left on the customer
   * to notice the removal from: no row, no timeline event, and a history count
   * that now reads one lower with no explanation. A store manager removing a
   * colleague's record of what a customer said has to be findable afterwards,
   * and the trail is the only place it can be found. Best-effort, like
   * `PartiesService`' own deletion trail: the note is already gone and a failed
   * audit write must not pretend otherwise.
   */
  async deleteNote(user: AuthUser, partyId: string, noteId: string) {
    const { note, storeId } = await this.loadEditableNote(user, partyId, noteId);

    await this.prisma.leadNote.delete({ where: { id: note.id } });

    await this.audit.record(user, {
      action: 'crm.customer_note_deleted',
      entityType: 'LeadNote',
      entityId: note.id,
      storeId,
      summary:
        note.kind === CALL_NOTE_KIND
          ? `Logged call deleted from a customer${note.authorName ? `, written up by ${note.authorName}` : ''}`
          : `Customer note deleted${note.authorName ? `, written by ${note.authorName}` : ''}`,
      metadata: {
        kind: note.kind,
        // The words themselves, because a trail saying only "a note was
        // deleted" cannot answer the question anybody asks it.
        text: note.text,
        partyId,
        onLead: note.leadId != null,
        authorId: note.authorId,
        authorName: note.authorName,
        writtenAt: note.createdAt.toISOString(),
        occurredAt: note.occurredAt?.toISOString() ?? null,
        callDirection: note.callDirection,
        callDisposition: note.callDisposition,
      },
    });

    this.prisma.activityEvent
      .deleteMany({
        where: {
          organisationId: user.organisationId,
          entityType: 'LeadNote',
          entityId: note.id,
        },
      })
      .catch(() => undefined);

    return { id: note.id, deleted: true as const };
  }

  /**
   * The most recent call on this customer — "when did we last speak to them?"
   *
   * On the summary card rather than only in the timeline, because that is the
   * question a manager opens a customer to answer and it should not cost them a
   * tab and a scroll.
   *
   * TWO queries, not one ordered by a coalesce. A call logged before this column
   * existed has `occurredAt` NULL and is dated by when it was typed; a call
   * logged since is dated by when it happened. No single `ORDER BY` puts those
   * two on one scale (`NULLS LAST` buries yesterday's untyped call under last
   * month's stated one), so each is asked for separately and the later of the two
   * wins — which is exact, rather than nearly right over a window.
   */
  private async lastCallFor(user: AuthUser, partyId: string) {
    const reach: Prisma.LeadNoteWhereInput = {
      organisationId: user.organisationId,
      kind: CALL_NOTE_KIND,
      OR: [{ partyId }, { lead: { partyId } }],
    };

    const [stated, undated, telephony] = await Promise.all([
      this.prisma.leadNote.findFirst({
        where: { ...reach, occurredAt: { not: null } },
        orderBy: { occurredAt: 'desc' },
        select: NOTE_FIELDS,
      }),
      this.prisma.leadNote.findFirst({
        where: { ...reach, occurredAt: null },
        orderBy: { createdAt: 'desc' },
        select: NOTE_FIELDS,
      }),
      /*
       * THE OTHER CALL TABLE, AND WHY IT HAD TO BE READ HERE.
       *
       * There are two unconnected records of a call and each reader was blind
       * to the other's. A call logged in the Calls Due queue writes a `CallLog`
       * row; a call logged on this screen writes a `LeadNote`. This query read
       * notes only, so "when did we last speak to them" came back "No call
       * logged" for a customer an agent had rung from the queue that morning —
       * and the export column, which reads `CallLog` only, said the opposite
       * for the same customer on the same day.
       *
       * The bridge is on the READ side and only on the read side. `call-note.ts`
       * records why the manual path refuses to ALSO write a `CallLog` — no
       * duration, no numbers, no provider evidence, and `party-history` would
       * count one call as "1 call, 1 note" — and that reasoning stands.
       */
      this.prisma.callLog.findFirst({
        where: this.callReach(user, partyId),
        orderBy: { startedAt: 'desc' },
        select: {
          id: true,
          startedAt: true,
          provider: true,
          direction: true,
          disposition: true,
          notes: true,
          agent: { select: { name: true } },
        },
      }),
    ]);

    const candidates = [stated, undated].filter((n): n is NonNullable<typeof n> => !!n);
    const fromNote = candidates.length
      ? candidates.reduce((best, n) =>
          effectiveNoteDate(n).getTime() > effectiveNoteDate(best).getTime() ? n : best,
        )
      : null;

    const noteCall = fromNote
      ? {
          id: fromNote.id,
          /** When the call happened, as somebody stated it. */
          at: effectiveNoteDate(fromNote),
          /**
           * False when nobody ever stated a date and this is the moment the row
           * was typed instead. The screen says so out loud — an inferred date
           * presented as a measured one is the thing this codebase refuses to
           * do.
           */
          dateStated: fromNote.occurredAt != null,
          text: fromNote.text,
          direction: fromNote.callDirection,
          disposition: fromNote.callDisposition,
          authorName: fromNote.authorName,
          onLead: fromNote.leadId != null,
          /** Which record this came off, so the screen can say which. */
          source: 'note' as const,
        }
      : null;

    const telephonyCall = telephony
      ? {
          id: telephony.id,
          at: telephony.startedAt,
          /*
           * A `CallLog` whose provider is 'manual' was typed by a person after
           * the fact, and `logCall` hardcodes `startedAt: new Date()` — so its
           * "call time" is the moment of the WRITE-UP, exactly the inferred
           * date the note path keeps separate. Reported as inferred for that
           * reason. A provider row's `startedAt` came off the network and is
           * measured.
           */
          dateStated: telephony.provider !== 'manual',
          text: telephony.notes ?? '',
          direction: telephony.direction,
          disposition: telephony.disposition,
          authorName: telephony.agent?.name ?? null,
          onLead: false,
          source: 'telephony' as const,
        }
      : null;

    const both = [noteCall, telephonyCall].filter((c): c is NonNullable<typeof c> => !!c);
    if (both.length === 0) return null;
    return both.reduce((best, c) => (c.at.getTime() > best.at.getTime() ? c : best));
  }

  /**
   * How many times anybody has tried this customer, and how many of those were
   * a conversation.
   *
   * Delegated to `callAttemptsForParty`, which is also what the calling queue's
   * panel reads. It used to be implemented here AND there, and the two drifted
   * in the one way that matters: in both, the `CallLog` half went through
   * `callReach` while the `LeadNote` half beside it was organisation-wide, so
   * one sum obeyed two rules and the two screens answered "attempts"
   * differently. call-attempts.ts carries the rule and the reasoning.
   *
   * `callReach` below is UNCHANGED and still governs the call LIST and
   * `lastCallFor`: a colleague's call is still a colleague's dealing. A count
   * that names nobody is a different kind of fact from a list of what was said,
   * and the gate for this one is `readableParty`, which has already refused a
   * customer this caller may not reach.
   */
  private async callAttemptsFor(user: AuthUser, partyId: string) {
    return callAttemptsForParty(this.prisma, user, partyId);
  }

  /**
   * Which `CallLog` rows this caller may read about this customer.
   *
   * Lifted verbatim from `CallingService.callsForParty` rather than
   * re-reasoned, because the two screens have to agree: a salesperson's own
   * calls and the calls on their tasks, a manager's branches. A customer being
   * readable is not the same as every call to them being readable — the number
   * on the other end of a colleague's call is still a colleague's dealing.
   */
  private callReach(user: AuthUser, partyId: string): Prisma.CallLogWhereInput {
    return {
      organisationId: user.organisationId,
      partyId,
      ...(isSalesScoped(user)
        ? { OR: [{ agentUserId: user.id }, { task: { assigneeId: user.id } }] }
        : { OR: [{ storeId: { in: user.storeIds } }, { storeId: null }] }),
    };
  }

  /**
   * May this caller correct that note? The author, or a store manager and above.
   *
   * No `@Roles()` on the controller, as with adding one: a salesperson already
   * logs a call on a lead through `POST /leads/:id/activities` with no rank
   * required, and making the same act legal on an opportunity and illegal on the
   * person would be an arbitrary line. What rank buys is other people's rows.
   */
  private mayEditNote(user: AuthUser, authorId: string | null): boolean {
    if (authorId && authorId === user.id) return true;
    return ROLE_RANK[user.role] >= ROLE_RANK.store_manager;
  }

  /**
   * The note behind an edit or a delete, with the party's branch for its
   * re-projection — or a 404 if this caller cannot reach the customer, and a 403
   * if they can read the note but may not change it.
   *
   * ## Why this is scoped harder than reading one
   *
   * `readableParty` alone is the wrong gate for a WRITE. For anybody who is not
   * sales-scoped it is `{ organisationId }` and nothing else, so with
   * `mayEditNote` passing every store manager and above, the Bandra manager
   * could delete a call a Kala Ghoda salesperson logged on a Kala Ghoda
   * customer — the row gone, its timeline event gone with it, and
   * `party-history`'s count for that person quietly smaller. Multi-store is
   * first-class here (CLAUDE.md): a branch's record of its own conversations is
   * not another branch's to rewrite.
   *
   * So the party lookup is narrowed to the caller's branches, the way
   * `directoryScope` narrows the customer directory — but through
   * `storeOrUnbranchedFilter`, which keeps a customer with NO branch reachable.
   * `directoryScope`'s stricter half would have made every note on the ~400
   * unbranched customers uneditable by anybody below head office, including by
   * the person who wrote it, and an uncorrectable wrong call date is the failure
   * the edit path exists to prevent. An unbranched customer is not AT another
   * branch, so a branch scope has nothing to exclude there.
   *
   * No store HEADER is consulted on purpose. The header is the branch picker's
   * current choice, and narrowing by it would mean head office with "Bandra"
   * selected could not correct a note on a Kala Ghoda customer whose page they
   * are looking at — a write addressed by customer id is about that customer,
   * not about whatever the picker happens to say.
   *
   * `mayEditNote` stays the second gate: this decides WHOSE customers, that
   * decides whose rows.
   */
  private async loadEditableNote(user: AuthUser, partyId: string, noteId: string) {
    const party = await this.prisma.party.findFirst({
      where: {
        id: partyId,
        organisationId: user.organisationId,
        AND: [
          this.scope.storeOrUnbranchedFilter(user),
          // A salesperson's own book of work, on top of the branch — the same
          // pair `PartiesService.exportXlsx` ANDs together. Pushed into `AND`
          // because both fragments carry a top-level `OR` of their own.
          ...(isSalesScoped(user) ? [partyWorkedBy(user.id)] : []),
        ],
      },
      select: { id: true, storeId: true },
    });
    if (!party) throw new NotFoundException('Customer not found');

    const note = await this.prisma.leadNote.findFirst({
      // Addressed through the customer on purpose: a note id alone would be a
      // way to edit a row belonging to somebody this caller cannot read.
      where: {
        id: noteId,
        organisationId: user.organisationId,
        OR: [{ partyId }, { lead: { partyId } }],
      },
      select: NOTE_FIELDS,
    });
    if (!note) throw new NotFoundException('Note not found');

    if (!this.mayEditNote(user, note.authorId)) {
      throw new ForbiddenException(
        'This was written by a colleague. Ask your store manager to correct it.',
      );
    }

    return { note, storeId: party.storeId };
  }

  /**
   * Put a note on the customer's timeline. Best effort, like every other
   * activity write: the note is already saved and a timeline failure must not
   * undo it.
   *
   * A call projects as `call.noted` with `occurredAt` set to the date of the
   * CALL, not the moment of writing — which is what puts it in the right place
   * in "past conversations", since the timeline orders by `occurredAt`.
   */
  private projectNote(
    user: AuthUser,
    note: {
      id: string;
      kind: string;
      text: string;
      createdAt: Date;
      occurredAt: Date | null;
      callDirection: string | null;
      callDisposition: string | null;
      partyId: string | null;
      leadId: string | null;
    },
    storeId: string | null,
  ): void {
    const isCall = note.kind === CALL_NOTE_KIND;
    this.activity
      .recordFor(user, {
        type: isCall ? CALL_NOTE_EVENT_TYPE : 'customer.note',
        summary: isCall ? callNoteSummary(note) : plainNoteSummary(note.text),
        partyId: note.partyId,
        leadId: note.leadId,
        storeId: storeId ?? undefined,
        channel: isCall ? CALL_NOTE_CHANNEL : undefined,
        occurredAt: effectiveNoteDate(note),
        entityType: 'LeadNote',
        entityId: note.id,
        ...(isCall
          ? {
              // So a reader of the raw event can still tell a stated call date
              // from the moment it was written up, without loading the note.
              metadata: {
                loggedAt: note.createdAt.toISOString(),
                dateStated: note.occurredAt != null,
                ...(note.callDirection ? { direction: note.callDirection } : {}),
                ...(note.callDisposition ? { disposition: note.callDisposition } : {}),
              },
            }
          : {}),
      })
      .catch(() => undefined);
  }

  private async assertOwned(
    model: 'party' | 'lead' | 'product',
    id: string,
    organisationId: string,
  ): Promise<void> {
    const found = await (this.prisma[model] as unknown as {
      findFirst(args: unknown): Promise<{ id: string } | null>;
    }).findFirst({ where: { id, organisationId }, select: { id: true } });
    if (!found) throw new NotFoundException(`${model} not found`);
  }
}
