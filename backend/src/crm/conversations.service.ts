import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ATTACHABLE_IMAGE_MIMES, OmnichannelService } from '../omnichannel/omnichannel.service';
import { StorageService } from '../storage/storage.service';
import { sniffImageMime } from '../products/image-fetch.util';
import { isOwnAttachmentKey } from './outbound-attachment';
import { LeadSource, Prisma, Role } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { canOpen } from '../auth/access';
import { ResponseSlaService } from './response-sla.service';
import { StoreScopeService } from '../common/store-scope.service';
import { AuditService } from '../common/audit.service';
import { SequenceService } from '../common/sequence.service';
import { AuthUser } from '../common/auth-user';
import { isSalesScoped } from '../common/sales-scope';
import { ActivityService } from './activity.service';
import { IdentityService, ContactKind } from './identity.service';
import { AdSetRulesService, type AdSetRoutingContext } from './adset-rules.service';
import {
  bodyParametersFrom,
  templateAssetIdFrom,
  templateCardFrom,
  templateComponentsFrom,
} from '../omnichannel/template-card';
import {
  businessSenderNameFrom,
  signAsBusiness,
  stripOutboundSignature,
} from '../omnichannel/outbound-signature';
import {
  adCardFrom,
  extractMetaReferral,
  platformFromSourceUrl,
} from '../integrations/meta-referral';
import { AttributionService } from './attribution.service';
import { RequalificationService } from './requalification.service';
import { AdvancedCrmService } from './advanced-crm.service';
import { LeadIntakeService } from './lead-intake.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { AdReferral } from '../integration/contracts/ad-referral';
import { ProvenanceTagsService } from './provenance-tags.service';
import { explainDeliveryError } from '../integrations/whatsapp-delivery-errors';

/**
 * ConversationsService — the unified inbox (Phase A3).
 *
 * Channel-neutral by construction: nothing here knows what WhatsApp or Instagram
 * is. A channel adapter (Phase A5/A6) calls `ingestInbound` with a normalised
 * message and this decides threading, identity and AI-vs-human handling. Adding
 * a channel therefore means writing an adapter, not touching this file.
 *
 * OUTBOUND SENDING IS NOT IMPLEMENTED HERE. `queueOutbound` records the message
 * and marks it 'queued'; actually delivering it needs a provider integration
 * with real credentials, which does not exist yet. A queued message is honestly
 * labelled as such rather than being reported 'sent' by a function that never
 * contacted a provider.
 */

const HANDLING = ['ai', 'human', 'unassigned'];
const STATUSES = ['open', 'snoozed', 'closed'];

/** How long an inbox preview may run before it is cut. */
const PREVIEW_MAX = 120;

/**
 * One line describing a thread's newest message, for the inbox list.
 *
 * Media with no caption carries no text, so it is described by its kind rather
 * than previewing as a blank row.
 *
 * An agent's stored body still carries the `*Name*` signature `signAsBusiness`
 * added. The sender travels beside the preview as `authorName`, so the
 * signature is dropped here — without this every staff reply would preview as
 * a name instead of what they said.
 *
 * BOTH signature shapes are stripped: the business name every reply now carries
 * and the sender's own name every reply stored before November 2026 carries.
 * 'Head Office' is a real account name in production, so stripping only the
 * current shape would turn the preview of those threads into the words "Head
 * Office" — the very thing the change was made to stop showing people.
 */
function previewOf(
  m: {
    body: string | null;
    mediaType: string | null;
    authorType: string;
    authorUser?: { name: string } | null;
  },
  /*
   * The approved template's wording, for a message that carries none of its
   * own. A template send stores no body — the words live with the provider —
   * so the newest message on a broadcast thread had nothing to preview and the
   * list showed a blank line against every customer who had just been sent an
   * invitation. The caller resolves this; it is null for an ordinary message.
   */
  templateBody?: string | null,
  /** What this tenant signs with now. The caller resolves it once per list. */
  businessName?: string | null,
): string {
  let text = m.body?.trim() ?? '';
  if (m.authorType === 'agent') {
    text = stripOutboundSignature(text, [businessName, m.authorUser?.name]).trim();
  }
  if (!text) text = templateBody?.trim() ?? '';
  if (!text) {
    if (!m.mediaType) return '';
    return m.mediaType.startsWith('image/') ? 'Photo' : 'Attachment';
  }
  return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX - 1)}…` : text;
}

export interface InboundMessage {
  organisationId: string;
  channel: string;
  /** Provider thread id. Falls back to the sender identity when absent. */
  externalThreadId?: string;
  /** Provider message id — the webhook idempotency key. */
  externalId?: string;
  /** How the sender identifies on this channel. */
  senderKind: ContactKind;
  senderValue: string;
  /**
   * The name the sender shows on this channel — WhatsApp's profile name.
   *
   * Their own words for who they are, and the only name available before anyone
   * has spoken to them. Used ONLY when creating a customer: it never overwrites
   * a name a colleague has already typed, because a WhatsApp profile can say
   * "Jewellery Lover 💍" and the branch's own record should win.
   */
  senderName?: string | null;
  body?: string;
  mediaUrl?: string;
  mediaType?: string;
  sentAt?: Date;
  storeId?: string | null;
  integrationId?: string | null;
  /**
   * WHICH of the tenant's numbers this arrived on.
   *
   * Recorded on the conversation so every reply leaves from the same number. A
   * tenant with eight numbers across two accounts would otherwise answer from
   * whichever was registered first, which starts a second thread on the
   * customer's phone and reads to them as a different business.
   */
  senderAssetId?: string | null;
  payload?: Prisma.InputJsonValue;
  /**
   * The adapter recognised this message as an unambiguous opt-out.
   *
   * The message is still filed — a withdrawal of consent is exactly the thing a
   * human must be able to see in the inbox — but nothing may act on it as sales
   * intent. Re-scoring someone who just asked to be left alone is how an
   * opted-out customer ends up at the top of a call list.
   */
  optOut?: boolean;
  /** Normalised campaign metadata supplied by the channel adapter. */
  routing?: AdSetRoutingContext;
  /**
   * The ad click this message came from, if the adapter measured one.
   *
   * Provider-neutral (`AdReferral`) so the inbox stays channel-agnostic. Absent
   * for the overwhelming majority of messages — only the first message of an
   * ad-originated thread carries one, and absence is never treated as organic.
   */
  adReferral?: AdReferral | null;
}

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: StoreScopeService,
    private readonly activity: ActivityService,
    private readonly identity: IdentityService,
    private readonly adSetRules: AdSetRulesService,
    private readonly attribution: AttributionService,
    private readonly sequence: SequenceService,
    private readonly audit: AuditService,
    private readonly requalification: RequalificationService,
    private readonly advanced: AdvancedCrmService,
    private readonly intake: LeadIntakeService,
    private readonly sla: ResponseSlaService,
    @Inject(forwardRef(() => OmnichannelService))
    private readonly omnichannel: OmnichannelService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationsService,
    private readonly provenanceTags: ProvenanceTagsService,
  ) {}

  private readonly logger = new Logger(ConversationsService.name);

  /**
   * Accept an inbound message from a channel adapter.
   *
   * Idempotent on `externalId`: a redelivered webhook returns the message that
   * already exists instead of creating a second copy. Providers retry for days,
   * so this is the difference between one conversation and forty.
   *
   * Takes an organisationId rather than an AuthUser because the caller is a
   * webhook, not a person — the tenant has already been established by the
   * integration the webhook arrived on, never by anything in the payload.
   */
  async ingestInbound(msg: InboundMessage) {
    const organisationId = msg.organisationId;
    const ref = msg.adReferral ?? null;

    // The measured ad ids take precedence over anything the adapter guessed:
    // a rule must fire on what the provider actually reported.
    const routingContext: AdSetRoutingContext | undefined =
      ref || msg.routing
        ? {
            ...(msg.routing ?? {}),
            ...(ref?.adId ? { adId: ref.adId } : {}),
            ...(ref?.adSetId ? { adSetId: ref.adSetId } : {}),
          }
        : undefined;
    const route = await this.adSetRules.resolve(organisationId, routingContext, 'conversations');
    let inboundStoreId = msg.storeId ?? null;
    if (inboundStoreId) {
      const physicalStore = await this.prisma.store.findFirst({
        where: {
          id: inboundStoreId,
          organisationId,
          isAggregate: false,
          isHolding: false,
          attendanceOnly: false,
          status: { not: 'closed' },
        },
        select: { id: true },
      });
      // The inbound number mapping may be older than the store lifecycle
      // boundary. Preserve the message, but leave it centrally unassigned
      // instead of filing it into a closed office or import holding bucket.
      if (!physicalStore) {
        this.logger.warn(
          `Inbound message mapped to store ${inboundStoreId}, which is closed or not a physical ` +
            'branch; filing it without a branch. Re-point the number mapping.',
        );
        inboundStoreId = null;
      }
    }

    if (msg.externalId) {
      const seen = await this.prisma.message.findUnique({
        where: { organisationId_externalId: { organisationId, externalId: msg.externalId } },
        select: { id: true, conversationId: true },
      });
      if (seen) {
        return { duplicate: true as const, messageId: seen.id, conversationId: seen.conversationId };
      }
    }

    // Identity: who is this? Tenant-scoped by the unique key — a lookup can
    // never reach another organisation's customer even when two tenants have the
    // same number on file.
    const normalized = await this.normalizeSender(organisationId, msg);
    let holder = normalized
      ? await this.prisma.contactPoint.findUnique({
          where: {
            organisationId_kind_valueNormalized: {
              organisationId,
              kind: msg.senderKind,
              valueNormalized: normalized,
            },
          },
          select: { partyId: true },
        })
      : null;

    // An ad click is different from ordinary inbound traffic: the person tapped
    // an ad and opened a chat, so they ARE a customer contact and their number
    // is right there. Leaving that anonymous produced a lead with no phone on
    // it, which is a lead nobody can call.
    //
    // Ordinary (non-ad) messages deliberately keep the old behaviour and stay
    // anonymous until a person attaches them — this does not create a customer
    // for every wrong number that texts the business.
    if (!holder?.partyId && ref && normalized) {
      const resolved = await this.identity.resolveInbound(organisationId, {
        kind: msg.senderKind,
        value: msg.senderValue,
        // Their WhatsApp profile name, so a branch manager opening this sees a
        // person rather than a phone number. `resolveInbound` falls back to the
        // normalised number when the provider sent none.
        name: msg.senderName ?? null,
        storeId: route?.storeId ?? null,
        source: 'ctwa',
      });
      if (resolved.partyId) holder = { partyId: resolved.partyId };
    }

    const threadKey = msg.externalThreadId ?? normalized ?? null;
    if (!threadKey) {
      throw new BadRequestException(
        'An inbound message needs either a thread id or a readable sender identity.',
      );
    }

    // 1C: what does this thread already look like? A conversation that has
    // ALREADY been routed keeps its store and owner — a customer who clicks a
    // second ad next week must not silently move an active thread (and its
    // history, and its owner's pipeline) to another branch.
    const priorThread = await this.prisma.conversation.findUnique({
      where: {
        organisationId_channel_externalThreadId: {
          organisationId,
          channel: msg.channel,
          externalThreadId: threadKey,
        },
      },
      select: { id: true, storeId: true, matchedRuleId: true, handling: true, assignedUserId: true },
    });

    /**
     * 1A — is this thread genuinely nobody's yet?
     *
     * The previous test was `!matchedRuleId`, which is WRONG: a conversation a
     * manager assigned by hand has no matched rule, so a later ad would happily
     * seize a thread that already had a store, an owner and a human handling it.
     *
     * Operationally unassigned means all four are absent — no store, no
     * assignee, handling still 'unassigned', and no rule. Any one of them means
     * somebody (a person or an earlier rule) already owns this, and first
     * ownership wins until an authorised user resolves it.
     */
    const operationallyUnassigned =
      !priorThread ||
      (!priorThread.storeId &&
        !priorThread.assignedUserId &&
        priorThread.handling === 'unassigned' &&
        !priorThread.matchedRuleId);

    const applyRoute = Boolean(route) && operationallyUnassigned;

    /**
     * A later ad wanted something DIFFERENT from what this thread already has —
     * a different branch, a different owner, or a different handling mode. Any
     * of those is a decision for a person, not something to apply silently.
     * A later ad that agrees with the current state is not a conflict.
     */
    const routingConflict = Boolean(
      route &&
        priorThread &&
        !operationallyUnassigned &&
        ((route.storeId && route.storeId !== priorThread.storeId) ||
          (route.assignedUserId && route.assignedUserId !== priorThread.assignedUserId) ||
          (route.handling && route.handling !== priorThread.handling)),
    );

    const conversation = await this.prisma.conversation.upsert({
      where: {
        organisationId_channel_externalThreadId: {
          organisationId,
          channel: msg.channel,
          externalThreadId: threadKey,
        },
      },
      create: {
        organisationId,
        channel: msg.channel,
        externalThreadId: threadKey,
        partyId: holder?.partyId ?? null,
        storeId: route?.storeId ?? inboundStoreId,
        integrationId: msg.integrationId ?? null,
        status: 'open',
        handling: route?.handling ?? 'unassigned',
        assignedUserId: route?.assignedUserId ?? null,
        handoffReason: route?.handling === 'human'
          ? `Automation rule "${route.ruleName}" routes this conversation to a person.`
          : null,
        lastMessageAt: msg.sentAt ?? new Date(),
        lastInboundAt: msg.sentAt ?? new Date(),
        senderAssetId: msg.senderAssetId ?? null,
        sourceAdId: ref?.adId ?? null,
        sourceAdSetId: ref?.adSetId ?? null,
        sourceCampaignId: ref?.campaignId ?? null,
        sourceClickId: ref?.clickId ?? null,
        // Instagram or Facebook, read from the referral's own source_url — the
        // same signal WhatsApp uses to label the thread "Instagram ad". Null
        // when the host says nothing recognisable, never defaulted.
        sourcePlatform: platformFromSourceUrl(ref?.sourceUrl ?? null),
        matchedRuleId: route?.ruleId ?? null,
      },
      update: {
        // A thread that was closed and gets a new message is open again — a
        // customer replying to a resolved conversation is not resolved.
        status: 'open',
        lastMessageAt: msg.sentAt ?? new Date(),
        lastInboundAt: msg.sentAt ?? new Date(),
        // Fill in the customer if the thread was anonymous and now resolves.
        ...(holder?.partyId ? { partyId: holder.partyId } : {}),
        /*
         * THE SENDER MOVES WITH THE CUSTOMER; THE BRANCH DOES NOT.
         *
         * A thread is keyed on the customer's own number, so a customer who
         * writes to two of the tenant's numbers lands in ONE conversation. The
         * number to answer on is the one they last wrote to, because that is
         * where their 24-hour customer-care window is open — replying on the
         * other one needs an approved template and arrives as a different
         * business.
         *
         * Deliberately unlike `storeId`, which is set once and never re-routed:
         * moving an active thread (and its history, and its owner's pipeline) to
         * another branch is a decision for a person. Which NUMBER carries the
         * reply is not — it is dictated by where the customer just wrote.
         */
        ...(msg.senderAssetId ? { senderAssetId: msg.senderAssetId } : {}),
        // The ad origin is deliberately NOT updated here. It is set once, when
        // the thread is created, so a customer who later clicks a second ad does
        // not rewrite the ad that originated the conversation — first-touch
        // attribution would otherwise drift to the most recent click. A referral
        // on a later message is still preserved on the Message payload and on
        // its own AttributionTouch, so nothing is lost.
        ...(applyRoute && route ? {
          matchedRuleId: route.ruleId,
          storeId: route.storeId,
          assignedUserId: route.assignedUserId,
          handling: route.handling,
          handoffReason: route.handling === 'human'
            ? `Automation rule "${route.ruleName}" routes this conversation to a person.`
            : null,
        } : {}),
        // A conflicting later ad raises a flag for a person instead of moving
        // the thread. The store, the owner and the handling all stay put.
        ...(routingConflict ? { routingReviewRequired: true } : {}),
      },
      select: { id: true, partyId: true, storeId: true },
    });

    /**
     * 1D — the pre-check above is an optimisation; THIS is the authority.
     *
     * Two simultaneous deliveries of the same provider message both pass the
     * `findUnique` (neither has committed yet) and both arrive here. The unique
     * index on (organisationId, externalId) settles it. The loser must return
     * the winner's message and do nothing else — creating a second lead, a
     * second attribution touch or a second AI draft for one customer message is
     * exactly the damage idempotency exists to prevent.
     */
    let message: { id: string };
    try {
      message = await this.prisma.message.create({
        data: {
          organisationId,
          conversationId: conversation.id,
          direction: 'inbound',
          authorType: 'customer',
          body: msg.body ?? null,
          mediaUrl: msg.mediaUrl ?? null,
          mediaType: msg.mediaType ?? null,
          externalId: msg.externalId ?? null,
          status: 'received',
          sentAt: msg.sentAt ?? new Date(),
          payload: msg.payload,
        },
        select: { id: true },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        msg.externalId
      ) {
        const winner = await this.prisma.message.findUnique({
          where: { organisationId_externalId: { organisationId, externalId: msg.externalId } },
          select: { id: true, conversationId: true },
        });
        if (winner) {
          return {
            duplicate: true as const,
            messageId: winner.id,
            conversationId: winner.conversationId,
          };
        }
      }
      throw err;
    }

    await this.activity.record({
      organisationId,
      type: 'message.received',
      summary: `Inbound ${msg.channel} message${msg.body ? `: ${truncate(msg.body)}` : ''}`,
      partyId: conversation.partyId,
      storeId: conversation.storeId,
      channel: msg.channel,
      entityType: 'Conversation',
      entityId: conversation.id,
      // Only dedupe when the provider gave a real id; otherwise leave it null so
      // two genuinely identical messages both appear.
      dedupeKey: msg.externalId ? `message:${msg.externalId}` : null,
      occurredAt: msg.sentAt ?? new Date(),
    });

    /*
     * Start the first-response clock.
     *
     * This is the ONLY producer hook the SLA has: everything after it — whether
     * anybody replied, whether it is late, whether it has escalated — is decided
     * by a sweep reading Message rows, so a new outbound path cannot silently
     * cause false breaches. `open` is a no-op when the tenant has no target set,
     * when a clock is already running on this thread, and on a replay.
     *
     * Deliberately AFTER the message is committed, and it swallows its own
     * errors: a measurement failing must never be why a customer's message is
     * not stored.
     */
    await this.sla.open({
      organisationId,
      conversationId: conversation.id,
      storeId: conversation.storeId,
      messageId: message.id,
      at: msg.sentAt ?? new Date(),
    });

    /*
     * THIS CUSTOMER HAS ANSWERED THE FEEDBACK ASK.
     *
     * `FeedbackRequest.repliedAt` was read in four places — the second-ask rule,
     * two NPS stages and the export — and written in NONE, so the column was
     * permanently null and every rule resting on it was inert. The visible
     * consequence: somebody who answered on WhatsApp still got the second ask
     * a day later, which is exactly the nagging the two-step feature was
     * written to avoid.
     *
     * A reply is any inbound message from that customer, not a form submission:
     * `respondedAt` is the form, and most people simply reply. Narrow on
     * purpose — only a request that actually went out, has not been answered,
     * and has not already been marked. `updateMany` with those conditions is
     * also the claim, so the second and third messages of a conversation do not
     * keep rewriting the first reply's timestamp.
     *
     * After the commit and swallowing its own errors, for the same reason the
     * SLA clock above is: a feedback bookkeeping failure must never be why a
     * customer's message is not stored.
     */
    if (conversation.partyId) {
      try {
        const at = msg.sentAt ?? new Date();
        await this.prisma.feedbackRequest.updateMany({
          where: {
            organisationId,
            partyId: conversation.partyId,
            sentAt: { not: null },
            respondedAt: null,
            repliedAt: null,
            /*
             * A REPLY ANSWERS AN ASK THAT IS STILL OPEN, not every ask this
             * customer has ever been sent.
             *
             * Without these two conditions the write matched any request that
             * had ever gone out and never been answered — unbounded in time.
             * A customer writing in today about a new enquiry would retro-stamp
             * a survey from March as replied-to: the NPS export then prints
             * "replied 23 Nov" against a May survey nobody engaged with, and
             * that survey's chaser is suppressed for good. Two reviewers found
             * it independently, which is how much it stood out.
             *
             * `status` and `expiresAt` are the same liveness test the rest of
             * this module already applies — feedback.service.ts:658 and
             * visit-feedback.service.ts:103 — so a reply is read against the
             * ask that is actually waiting on one.
             */
            status: { in: ['pending', 'sent'] },
            OR: [{ expiresAt: null }, { expiresAt: { gt: at } }],
          },
          // The message's own time, not the clock, so a webhook replayed an
          // hour later still records when the customer actually wrote.
          data: { repliedAt: at },
        });
      } catch (err) {
        this.logger.warn(
          `Could not mark a feedback request as replied to (${err instanceof Error ? err.message : String(err)}).`,
        );
      }
    }

    // A later ad pointed somewhere else. Recorded as a ROW, not just a sentence:
    // the original and proposed assignment are operational state somebody has to
    // act on, and state that lives only in a log line cannot be queried,
    // counted or resolved.
    if (routingConflict && route && priorThread) {
      await this.prisma.conversationRoutingConflict.create({
        data: {
          organisationId,
          conversationId: conversation.id,
          originalStoreId: priorThread.storeId,
          originalAssignedUserId: priorThread.assignedUserId,
          originalRuleId: priorThread.matchedRuleId,
          originalHandling: priorThread.handling,
          proposedStoreId: route.storeId,
          proposedAssignedUserId: route.assignedUserId,
          proposedRuleId: route.ruleId,
          proposedRuleName: route.ruleName,
          proposedHandling: route.handling,
          sourceAdId: ref?.adId ?? null,
          sourceAdSetId: ref?.adSetId ?? null,
          sourceCampaignId: ref?.campaignId ?? null,
        },
      });
      await this.activity.record({
        organisationId,
        type: 'conversation.routing_conflict',
        summary:
          `A later ad matched rule "${route.ruleName}", which routes to a different store. ` +
          `This conversation stayed with its original store and owner and is flagged for review.`,
        partyId: conversation.partyId,
        storeId: conversation.storeId,
        channel: msg.channel,
        entityType: 'Conversation',
        entityId: conversation.id,
        occurredAt: msg.sentAt ?? new Date(),
      });
    }

    /**
     * 2A - re-score the conversation now that the customer has said something.
     *
     * Deliberately AFTER the message is committed and deliberately not awaited
     * for its result: an assessment is queued, debounced per conversation, and
     * allowed to fail without touching this request. Replays never reach here -
     * both duplicate paths returned above.
     */
    if (!msg.optOut) {
      await this.requalification.schedule(organisationId, conversation.id);
    }

    // Measured attribution for an ad-originated thread. Best-effort and after
    // the message is safely stored: marketing provenance must never be the
    // reason an inbound customer message fails to persist.
    const leadId = ref
      ? await this.recordAdOrigin(organisationId, ref, conversation, msg.externalId ?? null)
      : null;

    // A tenant may opt a location into the fair assignment queue. This runs
    // only after the inbound message and any ad-origin lead are durable; a
    // malformed policy or an empty roster can therefore never turn a successful
    // provider webhook into a retry. Explicit ad-rule owners still win because
    // the round-robin command is idempotent on an already-owned conversation.
    const automaticAssignment = conversation.storeId
      ? await this.advanced.autoAssignInbound(organisationId, conversation.id, leadId)
      : null;

    /*
     * NO notification is emitted here, deliberately.
     *
     * Routing a thread to a branch is not yet news for a person: the bot is
     * still qualifying, and the manager is told at handoff — see
     * `handToAPerson` in WhatsAppBotService, which names the owner it just
     * assigned and carries the qualification summary as the body. Emitting on
     * arrival as well would ring the same manager twice for one lead, the
     * second time with less to act on than the first.
     *
     * A lead that routes and is then abandoned mid-qualification therefore
     * never rings. That is the existing design — the bell means "a person is
     * needed now" — and changing it is a product decision, not a bug to patch
     * from inside intake.
     */

    return {
      duplicate: false as const,
      messageId: message.id,
      conversationId: conversation.id,
      partyId: conversation.partyId,
      /** The lead this ad click opened, when a store was known. */
      leadId,
      /** True when the sender did not match any customer — surfaced, not hidden. */
      unidentifiedSender: !conversation.partyId,
      routing: route,
      automaticAssignment,
    };
  }

  /**
   * Record where an ad-originated conversation came from.
   *
   * Two rules govern this and they pull against each other:
   *
   *  - A CTWA click IS a lead — the person tapped an ad and opened a chat.
   *  - A Lead requires a store, and a store must NEVER be guessed.
   *
   * So a lead is created only when routing supplied a real store. With no
   * matching rule the conversation stays visible and unassigned (the referral is
   * still preserved on the row), and someone assigns it — rather than the
   * platform inventing a branch and quietly mis-crediting a city's numbers.
   *
   * The touch is written whenever it can be anchored to a party or a lead, and
   * is marked `measured` because the provider reported these ids — as distinct
   * from the `declared` touch a salesperson's source dropdown produces.
   */
  /**
   * Tell a branch that a lead has just been moved to them BY HAND.
   *
   * Only `assign` calls this. The automatic path has its own notification at
   * handoff (`handToAPerson`), which fires when the bot stops and a person is
   * genuinely needed; emitting here as well would ring one manager twice for
   * one lead. A manual reassign has no such notification of its own, and it is
   * the case that needs one most — the receiving manager has no other reason to
   * look, because the thread was somebody else's a moment ago.
   *
   * ## Who is told
   *
   * The owner, when the reassign named one. Otherwise every store manager
   * attached to the destination — a lead parked at a branch with no owner is
   * exactly the case where somebody has to notice and claim it, so silence
   * would be the worst of the three outcomes.
   *
   * Head office is deliberately NOT fanned out to. It spans every branch, so a
   * bell that rings for all of them is a bell nobody reads; head office already
   * sees these threads in the inbox and in the audit trail.
   *
   * ## Why it can never fail the caller
   *
   * Best-effort by contract, like every other `emit` site. A reassign whose
   * notification is lost is a missed bell; a reassign that fails because of a
   * bell loses the routing decision itself. The `catch` is the whole point.
   */
  private async notifyLeadRouted(input: {
    organisationId: string;
    conversationId: string;
    storeId: string;
    /** One sentence for the body — what put this lead here. */
    reason: string;
    adHeadline?: string | null;
    /** Set for a manual reassign, so the actor is not told about their own act. */
    actor?: AuthUser;
  }): Promise<void> {
    try {
      /*
       * Read the owner back rather than take it from the caller. `assign`
       * writes `assignedUserId` only when the dialog supplied one, so a
       * reassign that moved the BRANCH alone leaves the previous owner in
       * place — and that person is who must be told, not whoever the caller
       * happened to pass. One query removes the whole class of mistake.
       */
      const convo = await this.prisma.conversation.findUnique({
        where: { id: input.conversationId },
        select: {
          assignedUserId: true,
          externalThreadId: true,
          party: { select: { name: true } },
          store: { select: { name: true } },
        },
      });
      if (!convo) return;

      let recipients = convo.assignedUserId ? [convo.assignedUserId] : [];
      if (!recipients.length) {
        const managers = await this.prisma.user.findMany({
          where: {
            organisationId: input.organisationId,
            isActive: true,
            role: Role.store_manager,
            userStores: { some: { storeId: input.storeId } },
          },
          select: { id: true },
        });
        recipients = managers.map((m) => m.id);
      }
      if (input.actor) {
        const actorId = input.actor.id;
        recipients = recipients.filter((id) => id !== actorId);
      }
      if (!recipients.length) return;

      const who = convo.party?.name ?? convo.externalThreadId ?? 'a new enquiry';
      const branch = convo.store?.name ?? 'your branch';

      await this.notifications.emit(recipients, {
        kind: 'lead_assigned',
        title: `New lead at ${branch}: ${who}`,
        body: [input.reason, input.adHeadline ? `Ad: ${input.adHeadline}` : null]
          .filter(Boolean)
          .join(' '),
        // `thread` is the param the inbox actually reads to select a
        // conversation; anything else lands on the list with nothing open.
        href: `/conversations?thread=${input.conversationId}`,
        storeId: input.storeId,
        entityType: 'Conversation',
        entityId: input.conversationId,
        // A lead waiting for a first call outranks a routine approval.
        priority: 'high',
        actorId: input.actor?.id ?? null,
        actorName: input.actor?.name ?? null,
        /*
         * One bell per conversation per recipient. A later reassign refreshes
         * that row (and un-reads it, because the situation changed) instead of
         * stacking a second copy for the same lead.
         */
        dedupeKey: `lead_assigned:${input.conversationId}`,
      });
    } catch (err) {
      this.logger.warn(
        `lead routing notification failed for ${input.conversationId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Where the lead came FROM, as the CRM's own vocabulary says it.
   *
   * This was hardcoded `'whatsapp'`, which is true of the channel the customer
   * wrote on and says nothing about where they clicked. Every ad lead in
   * production therefore read "WhatsApp" -- 105 of 107, with not one filed
   * under Instagram or Meta Ads -- while the conversations behind them split
   * roughly 30 Facebook to 14 Instagram. Filtering the pipeline by Instagram
   * returned nothing, and the honest reading of that screen was that no advert
   * had ever produced a lead.
   *
   * The platform is the one the referral's own source URL names
   * (`platformFromSourceUrl`), so this re-states a fact Meta already gave us
   * rather than inferring one. `LeadSource` has no `facebook`, so a Facebook
   * click is the generic `meta_ads`; anything the provider did not name stays
   * `whatsapp`, which is where an organic enquiry genuinely belongs.
   */
  private leadSourceFor(platform: string | null): LeadSource {
    if (platform === 'instagram') return 'instagram';
    if (platform === 'facebook' || platform === 'messenger') return 'meta_ads';
    return 'whatsapp';
  }

  private async recordAdOrigin(
    organisationId: string,
    ref: AdReferral,
    conversation: { id: string; partyId: string | null; storeId: string | null },
    providerMessageId: string | null,
  ): Promise<string | null> {
    try {
      let leadId: string | null = null;

      if (conversation.storeId) {
        // 1A: reuse is scoped to the DESTINATION STORE, not just the tenant.
        //
        // A customer who clicks a Hyderabad ad must not have that attribution
        // attached to their open Mumbai lead — the Hyderabad branch would never
        // see the enquiry and Mumbai's numbers would absorb the credit.
        //
        // Whether one customer should instead carry a single organisation-wide
        // lead across branches is a product decision nobody has made. Store
        // scoping is the conservative reading (it cannot mis-credit a branch),
        // and the decision is recorded in docs/DECISIONS.md rather than assumed.
        const existing = conversation.partyId
          ? await this.prisma.lead.findFirst({
              where: {
                organisationId,
                partyId: conversation.partyId,
                storeId: conversation.storeId,
                outcome: 'open',
              },
              select: { id: true },
              orderBy: { createdAt: 'desc' },
            })
          : null;

        if (existing) {
          leadId = existing.id;
        } else {
          const party = conversation.partyId
            ? await this.prisma.party.findFirst({
                where: { id: conversation.partyId, organisationId },
                select: { name: true, phone: true, whatsapp: true },
              })
            : null;
          /**
           * 1C — check-then-create is NOT the concurrency protection.
           *
           * Two messages carrying the same click can arrive together, both see
           * no open lead, and both create one. `originKey` plus the unique index
           * on (organisationId, originKey) is what actually prevents that; the
           * lookup above is only an optimisation.
           *
           * The key is the CLICK where the provider gave one, because a click is
           * the thing that happened once. It falls back to the conversation when
           * there is no click id. It is NULL for every human-created lead, so
           * this constrains automatic creation only and never caps how many
           * genuine opportunities a customer may have.
           */
          const originKey = ref.clickId ? `click:${ref.clickId}` : `convo:${conversation.id}`;
          const seq = await this.sequence.next('LD:global');
          try {
            const created = await this.prisma.lead.create({
              data: {
                organisationId,
                ref: `LD-${5000 + seq}`,
                storeId: conversation.storeId,
                partyId: conversation.partyId,
                customerName: party?.name ?? 'WhatsApp customer',
                // The number the person actually messaged from. A lead nobody
                // can call is not a lead, which is what the anonymous version
                // produced.
                phone: party?.phone ?? party?.whatsapp ?? null,
                source: this.leadSourceFor(platformFromSourceUrl(ref.sourceUrl ?? null)),
                interest: ref.headline ?? null,
                originKey,
              },
              select: { id: true, partyId: true, source: true },
            });
            leadId = created.id;
            // Tagged where it came from as it is created, so a broadcast built
            // on tags keeps seeing new enquiries without a backfill.
            await this.provenanceTags.tagNewLead({
              organisationId,
              leadId: created.id,
              partyId: created.partyId,
              source: created.source,
            });
          } catch (err) {
            // Lost the race. The other delivery created this lead; returning
            // theirs IS the correct outcome, not an error.
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
              const winner = await this.prisma.lead.findFirst({
                where: { organisationId, originKey },
                select: { id: true },
              });
              if (!winner) throw err;
              leadId = winner.id;
            } else {
              throw err;
            }
          }
        }
      }

      const subject = leadId ? { leadId, partyId: null } : { leadId: null, partyId: conversation.partyId };
      if (!subject.leadId && !subject.partyId) return null;

      await this.attribution.recordTouch(organisationId, {
        ...subject,
        channel: 'ad',
        source: ref.sourceType ?? 'ad',
        medium: 'click_to_message',
        externalCampaignId: ref.campaignId,
        externalAdSetId: ref.adSetId,
        externalAdId: ref.adId,
        clickId: ref.clickId,
        evidence: 'measured',
        dedupeKey: adTouchDedupeKey(ref, conversation.id, providerMessageId, subject),
        metadata: {
          conversationId: conversation.id,
          headline: ref.headline,
          sourceUrl: ref.sourceUrl,
          providerReferral: ref.raw,
        } as Prisma.InputJsonValue,
      });

      return leadId;
    } catch (err) {
      // Never fatal: the customer's message is already saved and visible.
      this.logger.error(
        `Ad origin not recorded for conversation ${conversation.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /**
   * Turn an ordinary conversation into a sales lead, because a person said so.
   *
   * Inbound WhatsApp traffic deliberately creates no lead. Most of it is not a
   * sales enquiry — it is a delivery question, a wrong number, someone asking
   * the closing time — and opening a lead for each would fill the pipeline with
   * work nobody should chase and make every conversion rate meaningless.
   *
   * So the judgement stays with the human who read the message, and this is the
   * command they issue. It is idempotent on the conversation: pressing the
   * button twice, or two people pressing it at once, yields one lead and the
   * second caller is told it already exists.
   *
   * Everything after the decision is the SAME pipeline every other door uses —
   * identity, routing, follow-ups, audit, fair queue — so a converted
   * conversation is indistinguishable downstream from a lead that arrived any
   * other way.
   */
  async convertToLead(
    user: AuthUser,
    conversationId: string,
    input: { storeId?: string | null; interest: string; customerName?: string },
  ) {
    const conversation = await this.load(user, conversationId);

    // The branch: the thread's own, or one the caller names and is allowed to
    // use. Never guessed — an unrouted thread converted with no branch would
    // produce a lead no branch owns.
    const storeId = input.storeId ?? conversation.storeId;
    if (!storeId) {
      throw new BadRequestException(
        'Route this conversation to a branch before converting it, or choose one here.',
      );
    }
    this.scope.assertStoreAllowed(user, storeId);
    const target = await this.prisma.store.findFirst({
      where: {
        id: storeId,
        organisationId: user.organisationId,
        isAggregate: false,
        isHolding: false,
        attendanceOnly: false,
        status: { not: 'closed' },
      },
      select: { id: true },
    });
    if (!target) throw new BadRequestException('Choose an active physical store in this organisation.');

    const interest = input.interest.trim();
    if (!interest) throw new BadRequestException('Say what this customer is interested in.');

    /*
     * Identify the customer if the thread never did.
     *
     * An organic thread stays anonymous until someone attaches it — that is what
     * stops every wrong number becoming a customer record. Converting IS that
     * attachment: a person has read the messages and decided this is a real
     * enquiry, so resolving the sender to a Party is now correct.
     */
    let partyId = conversation.partyId;
    let phone: string | null = null;
    if (conversation.externalThreadId) {
      const resolved = await this.identity.resolveInbound(user.organisationId, {
        kind: 'whatsapp',
        value: conversation.externalThreadId,
        name: input.customerName ?? undefined,
        storeId,
        source: 'conversation_conversion',
      });
      if (resolved.partyId) partyId = resolved.partyId;
    }
    if (partyId) {
      const party = await this.prisma.party.findFirst({
        where: { id: partyId, organisationId: user.organisationId },
        select: { name: true, phone: true, whatsapp: true },
      });
      phone = party?.phone ?? party?.whatsapp ?? null;
      if (!input.customerName && party?.name) input.customerName = party.name;
    }

    const result = await this.intake.capture({
      organisationId: user.organisationId,
      storeId,
      // Keyed on the conversation, so the button is idempotent for the life of
      // the thread rather than per click.
      originKey: `convo_convert:${conversationId}`,
      customerName: input.customerName?.trim() || 'WhatsApp customer',
      phone: phone ?? conversation.externalThreadId ?? null,
      interest,
      // A person converting the thread by hand does not change where the
      // customer clicked, so this is filed the same way the automatic paths
      // file it. Converting an Instagram enquiry used to relabel it WhatsApp.
      source: this.leadSourceFor(conversation.sourcePlatform ?? null),
      identitySource: 'conversation_conversion',
      summary: 'A conversation was converted into a lead.',
      auditAction: 'crm.lead_converted_from_conversation',
      systemActor: 'conversation_conversion',
      followUpNote: 'Converted conversation follow-up',
      metadata: { conversationId, convertedByUserId: user.id },
    });

    // Link the thread to the lead it produced, so the inbox can show it and a
    // second conversion attempt has something to find.
    if (!result.duplicate && partyId && !conversation.partyId) {
      await this.prisma.conversation.update({
        where: { id: conversationId },
        data: { partyId },
      });
    }

    // The human who made the call is named here, separately from the system
    // actor that intake records for the mechanical write.
    await this.audit.record(user, {
      action: 'crm.conversation_converted',
      entityType: 'Conversation',
      entityId: conversationId,
      storeId,
      summary: result.duplicate
        ? 'Conversation was already converted; the existing lead was returned.'
        : 'Converted this conversation into a lead.',
      metadata: { leadId: result.leadId, reference: result.reference, duplicate: result.duplicate },
    });

    return result;
  }

  /**
   * Open the lead an ad click could not open, once someone supplies the branch.
   *
   * `recordAdOrigin` refuses to guess a store, so an ad-originated thread that
   * matched no routing rule stays a visible, unassigned conversation with its
   * `sourceAdId`/`sourceClickId` intact. That was the right call. What was
   * missing is the other half: when a human later routes that thread to a
   * branch, nothing opened the lead, so the click stayed attached to a
   * conversation forever and never reached the pipeline or ROAS. The enquiry was
   * visible and the marketing spend behind it was not.
   *
   * Exactly-once across BOTH paths, because it reuses the same `originKey` that
   * `recordAdOrigin` would have used — `click:<ctwa_clid>` when the provider gave
   * a click id, else `convo:<conversationId>`. The unique index on
   * (organisationId, originKey) is what enforces it; the lookups here are
   * optimisations. A thread routed, un-routed and routed again therefore yields
   * one lead, not three.
   *
   * The attribution touch is RELINKED, never re-recorded. `adTouchDedupeKey`
   * embeds the subject, so recording it again against the lead would mint a
   * different key, survive the unique index and count the same click twice in
   * ROAS. Moving the row keeps one touch per click and hands it to the lead.
   */
  private async backfillAdLeadOnAssign(
    organisationId: string,
    conversationId: string,
  ): Promise<string | null> {
    try {
      const convo = await this.prisma.conversation.findFirst({
        where: { id: conversationId, organisationId },
        select: {
          id: true,
          partyId: true,
          storeId: true,
          sourceAdId: true,
          sourceClickId: true,
          // Stamped on the row when the referral arrived, so the lead this
          // backfill opens is filed under the same platform as the inbound
          // path would have filed it.
          sourcePlatform: true,
        },
      });
      // Not routed yet, or never came from an ad: nothing to open.
      if (!convo?.storeId) return null;
      if (!convo.sourceAdId && !convo.sourceClickId) return null;

      const originKey = convo.sourceClickId
        ? `click:${convo.sourceClickId}`
        : `convo:${convo.id}`;

      const already = await this.prisma.lead.findFirst({
        where: { organisationId, originKey },
        select: { id: true },
      });
      if (already) return already.id;

      // Same reuse rule as the inbound path: an open lead for this customer AT
      // THIS BRANCH is the lead this click belongs to. Scoped to the store so a
      // Hyderabad click never lands on an open Mumbai enquiry.
      if (convo.partyId) {
        const open = await this.prisma.lead.findFirst({
          where: {
            organisationId,
            partyId: convo.partyId,
            storeId: convo.storeId,
            outcome: 'open',
          },
          select: { id: true },
          orderBy: { createdAt: 'desc' },
        });
        if (open) {
          await this.relinkAdTouch(organisationId, convo.partyId, open.id);
          return open.id;
        }
      }

      const party = convo.partyId
        ? await this.prisma.party.findFirst({
            where: { id: convo.partyId, organisationId },
            select: { name: true, phone: true, whatsapp: true },
          })
        : null;

      const seq = await this.sequence.next('LD:global');
      let leadId: string;
      try {
        const created = await this.prisma.lead.create({
          data: {
            organisationId,
            ref: `LD-${5000 + seq}`,
            storeId: convo.storeId,
            partyId: convo.partyId,
            customerName: party?.name ?? 'WhatsApp customer',
            phone: party?.phone ?? party?.whatsapp ?? null,
            source: this.leadSourceFor(convo.sourcePlatform),
            originKey,
          },
          select: { id: true, partyId: true, source: true },
        });
        leadId = created.id;
        await this.provenanceTags.tagNewLead({
          organisationId,
          leadId: created.id,
          partyId: created.partyId,
          source: created.source,
        });
      } catch (err) {
        // A concurrent assignment, or the inbound path finally routing, won the
        // race. Returning theirs IS the correct outcome.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          const winner = await this.prisma.lead.findFirst({
            where: { organisationId, originKey },
            select: { id: true },
          });
          return winner?.id ?? null;
        }
        throw err;
      }

      if (convo.partyId) await this.relinkAdTouch(organisationId, convo.partyId, leadId);

      await this.activity.record({
        organisationId,
        type: 'lead.created',
        summary: 'An ad enquiry became a lead when its branch was set.',
        partyId: convo.partyId,
        leadId,
        storeId: convo.storeId,
        entityType: 'Lead',
        entityId: leadId,
        channel: 'whatsapp',
        dedupeKey: `ad-lead-backfill:${originKey}`,
      });

      return leadId;
    } catch (err) {
      // Advisory, like every other automation on this path. The routing change
      // the user asked for has already been committed and audited; failing to
      // open the lead must not undo it.
      this.logger.error(
        `Ad lead not backfilled for conversation ${conversationId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /** Move this customer's measured ad touches onto the lead they opened. */
  private async relinkAdTouch(organisationId: string, partyId: string, leadId: string) {
    await this.prisma.attributionTouch.updateMany({
      where: { organisationId, partyId, leadId: null, channel: 'ad' },
      // `dedupeKey` deliberately keeps its original value. It is a uniqueness
      // token for "this click, recorded once", not a description of where the
      // row currently points, and rewriting it would let the inbound path mint
      // the row a second time under the old key.
      data: { partyId: null, leadId },
    });
  }

  private async normalizeSender(organisationId: string, msg: InboundMessage): Promise<string | null> {
    const org = await this.prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { country: true },
    });
    /*
     * A SENDER'S NUMBER ARRIVES ALREADY INTERNATIONAL.
     *
     * The provider tells us who wrote in; it does not hand us something a
     * person typed. WhatsApp's `from` is the full international number with
     * the '+' stripped, so the country code is already in those digits and
     * applying the tenant's default country on top of it invents an address.
     *
     * A customer wrote in from +65 9383 5143. Stored as `916593835143`, two
     * replies went to a number that does not exist, and the thread showed
     * "This number cannot receive WhatsApp messages" — on a conversation the
     * customer had started. The tenant's country still applies to numbers
     * somebody TYPES, which is every other caller of normalize().
     */
    return this.identity.normalize(msg.senderKind, msg.senderValue, org?.country ?? 'IN', {
      alreadyInternational: msg.senderKind === 'whatsapp' || msg.senderKind === 'phone',
    });
  }

  /**
   * 1E - the explicit assignment command.
   *
   * `update()` validated only that an assignee belonged to the ORGANISATION, so
   * a Mumbai salesperson could be given a Hyderabad thread. Routing a
   * conversation is one decision about three coupled things - where it lives,
   * who owns it, and who answers it - so it is one atomic command with one
   * validation pass, not three independent field writes.
   */
  async assign(
    user: AuthUser,
    conversationId: string,
    input: { storeId?: string | null; assignedUserId?: string | null; handling?: string; reason?: string },
  ) {
    const conversation = await this.load(user, conversationId);

    if (input.handling && !HANDLING.includes(input.handling)) {
      throw new BadRequestException(`handling must be one of: ${HANDLING.join(', ')}.`);
    }

    /*
     * A TRANSFER GOES OUTWARD. A manager may give a conversation to another
     * branch without being able to read that branch.
     *
     * The destination used to be restricted to the caller's own stores, which
     * made the common case impossible: an enquiry arrives at Borivali, plainly
     * belongs to Bandra, and the Borivali manager is the only person who
     * handles messages — area managers do not open the inbox. The client's
     * words: "can we allow them to transfer but not see each other's messages".
     *
     * Widening the DESTINATION is safe because nothing else widens:
     *   - `load()` above already limits WHICH conversations they may touch, so
     *     they can only give away a thread they already hold. They cannot pull
     *     one toward themselves from a branch they cannot see.
     *   - Visibility is store-scoped on read, so the moment it lands at the
     *     destination it leaves their inbox. Giving is not a way to keep.
     *   - The destination must still be an active trading branch of THEIR OWN
     *     organisation, and the new owner must still work there.
     *
     * A salesperson is not a router: they work one branch and hand upward, so
     * for them the destination stays inside their own scope.
     */
    const targetStoreId = input.storeId !== undefined ? input.storeId : conversation.storeId;
    if (targetStoreId && targetStoreId !== conversation.storeId) {
      if (isSalesScoped(user)) {
        this.scope.assertStoreAllowed(user, targetStoreId);
      } else {
        const sameOrg = await this.prisma.store.findFirst({
          where: { id: targetStoreId, organisationId: user.organisationId },
          select: { id: true },
        });
        // A 404-shaped refusal: an id from another tenant must not be
        // distinguishable from one that does not exist.
        if (!sameOrg) throw new ForbiddenException('Store not in your scope');
      }
    } else if (targetStoreId) {
      this.scope.assertStoreAllowed(user, targetStoreId);
    }
    if (targetStoreId) {
      const physicalStore = await this.prisma.store.findFirst({
        where: {
          id: targetStoreId,
          organisationId: user.organisationId,
          isAggregate: false,
          isHolding: false,
          attendanceOnly: false,
          status: { not: 'closed' },
        },
        select: { id: true },
      });
      if (!physicalStore) {
        throw new BadRequestException('Choose an active physical store for this conversation.');
      }
    }

    if (input.assignedUserId) {
      const assignee = await this.prisma.user.findFirst({
        where: { id: input.assignedUserId, organisationId: user.organisationId, isActive: true },
        select: { id: true, name: true, role: true, accessOverrides: true, organisationId: true },
      });
      if (!assignee) throw new NotFoundException('Assignee not found, or not active, in your organisation');

      // The gap this method exists to close: an owner must actually work at the
      // branch the conversation is being routed to.
      if (!targetStoreId) {
        throw new BadRequestException(
          'Choose a location before assigning a person - an owner has to belong to the destination.',
        );
      }
      const member = await this.prisma.userStore.findFirst({
        where: { userId: input.assignedUserId, storeId: targetStoreId },
        select: { userId: true },
      });
      if (!member) throw new BadRequestException('That person does not work at the destination location.');
      // An owner who cannot open the inbox would never see the customer's messages.
      if (!canOpen(assignee, 'conversations')) {
        throw new BadRequestException(
          `${assignee.name} cannot open Conversations, so this conversation cannot be given to them.`,
        );
      }
    }

    const before = {
      storeId: conversation.storeId,
      assignedUserId: conversation.assignedUserId,
      handling: conversation.handling,
    };

    /*
     * Handing a thread back to nobody must also forget the rule that placed it.
     *
     * `ingestInbound` only applies routing when the thread is OPERATIONALLY
     * UNASSIGNED — no store, no assignee, handling 'unassigned', and no matched
     * rule. Clearing the first three but keeping `matchedRuleId` left threads in
     * a state that can never be routed again: a later ad click would arrive,
     * find a rule id still set, decline to apply its own decision, and the
     * conversation would sit with no branch for ever.
     *
     * That is exactly what happened to a thread released for testing — the next
     * ad click landed with the correct rule matching and no store applied,
     * looking like the routing had broken.
     *
     * The rule id is a record of a decision the store field carries. Undoing the
     * decision has to undo both, or the pair disagree.
     */
    const clearingStore = input.storeId !== undefined && !input.storeId;

    // One write: store, owner and handling move together or not at all.
    const updated = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
        ...(input.assignedUserId !== undefined ? { assignedUserId: input.assignedUserId } : {}),
        ...(input.handling ? { handling: input.handling } : {}),
        ...(input.reason !== undefined ? { handoffReason: input.reason || null } : {}),
        ...(clearingStore ? { matchedRuleId: null } : {}),
      },
    });

    await this.audit.record(user, {
      action: 'conversation.assigned',
      entityType: 'Conversation',
      entityId: conversationId,
      // Stamp the branch the thread now belongs to. Audit reads only surface
      // null-store rows to head office, so leaving this unset made every routing
      // change invisible to the store manager whose branch it concerned — the
      // person most likely to need it. Falls back to where it came from when the
      // thread has been returned to the central queue.
      storeId: updated.storeId ?? before.storeId ?? undefined,
      summary:
        `Routing changed: store ${before.storeId ?? 'none'} -> ${updated.storeId ?? 'none'}, ` +
        `owner ${before.assignedUserId ?? 'none'} -> ${updated.assignedUserId ?? 'none'}, ` +
        `handling ${before.handling} -> ${updated.handling}`,
      metadata: {
        before,
        after: { storeId: updated.storeId, assignedUserId: updated.assignedUserId, handling: updated.handling },
      },
    });

    await this.activity.record({
      organisationId: user.organisationId,
      type: 'conversation.assigned',
      summary: 'Conversation routing was changed.',
      partyId: updated.partyId,
      storeId: updated.storeId,
      entityType: 'Conversation',
      entityId: conversationId,
    });

    /*
     * A branch has just been supplied, which may be the first time this
     * ad-originated thread has had one. Opening the lead here is what stops a
     * click that arrived before any routing rule existed from staying invisible
     * to the pipeline for good. Runs only when the conversation now HAS a store;
     * a thread returned to the central queue opens nothing.
     */
    const backfilledLeadId = updated.storeId
      ? await this.backfillAdLeadOnAssign(user.organisationId, conversationId)
      : null;

    /*
     * Tell the new owner — or the destination's managers — that this lead is
     * theirs now. An admin moving a lead between branches is the case the
     * notification matters most: the receiving manager has no other reason to
     * look, because the thread was somebody else's a moment ago.
     *
     * Only when the destination or the owner actually MOVED. Saving the dialog
     * with the handling unchanged, or re-picking the same two values, is not
     * news and must not re-ring a bell somebody already cleared.
     */
    const routingMoved =
      updated.storeId !== before.storeId || updated.assignedUserId !== before.assignedUserId;
    if (updated.storeId && routingMoved) {
      await this.notifyLeadRouted({
        organisationId: user.organisationId,
        conversationId,
        storeId: updated.storeId,
        // Phrased for both audiences: the named owner, and a branch's managers
        // when the lead arrived without one.
        reason: `${user.name} routed this lead here.`,
        actor: user,
      });
    }

    return { ...updated, backfilledLeadId };
  }

  /**
   * Routing conflicts the caller is allowed to see.
   *
   * `state` is tri-state on purpose. The queue wants OPEN ones; a conversation's
   * detail panel wants ALL of them, because a resolved conflict is the record of
   * a decision somebody made about this customer and hiding it once it is
   * answered would delete the only trace of why the thread sits where it does.
   *
   * The row stores opaque ids. A screen that renders "store_p1b_mum" is useless
   * to the person who has to decide, so the names are resolved here — batched,
   * organisation-bounded, and left null when the store, person or rule has since
   * been deleted rather than being back-filled with a guess.
   */
  async routingConflicts(
    user: AuthUser,
    opts: { state?: 'open' | 'resolved' | 'all'; conversationId?: string } = {},
  ) {
    const state = opts.state ?? 'open';
    const rows = await this.prisma.conversationRoutingConflict.findMany({
      where: {
        organisationId: user.organisationId,
        ...(state === 'open' ? { resolution: null } : {}),
        ...(state === 'resolved' ? { NOT: { resolution: null } } : {}),
        ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
        // The conflict is only visible if its CONVERSATION is. This is what stops
        // a conflict row from becoming a side channel onto a thread the caller
        // may not open — including the head-office-only central queue.
        conversation: this.visibility(user),
      },
      orderBy: { detectedAt: 'desc' },
      take: 100,
      include: {
        conversation: {
          select: {
            id: true,
            channel: true,
            storeId: true,
            assignedUserId: true,
            handling: true,
            routingReviewRequired: true,
            party: { select: { id: true, name: true } },
          },
        },
        resolvedBy: { select: { id: true, name: true } },
      },
    });
    if (!rows.length) return [];

    return this.withRoutingNames(user, rows);
  }

  /**
   * Attach human-readable names to a batch of conflict rows.
   *
   * Two queries for the whole page, both bounded to the caller's organisation —
   * an id that belongs to another tenant simply resolves to null instead of
   * leaking a name.
   */
  private async withRoutingNames<
    T extends {
      originalStoreId: string | null;
      originalAssignedUserId: string | null;
      originalRuleId: string | null;
      proposedStoreId: string | null;
      proposedAssignedUserId: string | null;
      proposedRuleId: string | null;
      proposedRuleName: string | null;
    },
  >(user: AuthUser, rows: T[]) {
    const storeIds = new Set<string>();
    const userIds = new Set<string>();
    for (const r of rows) {
      if (r.originalStoreId) storeIds.add(r.originalStoreId);
      if (r.proposedStoreId) storeIds.add(r.proposedStoreId);
      if (r.originalAssignedUserId) userIds.add(r.originalAssignedUserId);
      if (r.proposedAssignedUserId) userIds.add(r.proposedAssignedUserId);
    }

    const [stores, users] = await Promise.all([
      storeIds.size
        ? this.prisma.store.findMany({
            where: { id: { in: [...storeIds] }, organisationId: user.organisationId },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      userIds.size
        ? this.prisma.user.findMany({
            where: { id: { in: [...userIds] }, organisationId: user.organisationId },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
    ]);
    const storeName = new Map(stores.map((s) => [s.id, s.name] as const));
    const userName = new Map(users.map((u) => [u.id, u.name] as const));

    // Rule names live in organisation settings, so this is one read for the page.
    const ruleName = new Map<string, string>();
    if (rows.some((r) => r.originalRuleId)) {
      for (const rule of await this.adSetRules.list(user.organisationId)) {
        ruleName.set(rule.id, rule.name);
      }
    }

    return rows.map((r) => ({
      ...r,
      original: {
        storeId: r.originalStoreId,
        storeName: r.originalStoreId ? storeName.get(r.originalStoreId) ?? null : null,
        assignedUserId: r.originalAssignedUserId,
        assignedUserName: r.originalAssignedUserId ? userName.get(r.originalAssignedUserId) ?? null : null,
        ruleId: r.originalRuleId,
        ruleName: r.originalRuleId ? ruleName.get(r.originalRuleId) ?? null : null,
      },
      proposed: {
        storeId: r.proposedStoreId,
        storeName: r.proposedStoreId ? storeName.get(r.proposedStoreId) ?? null : null,
        assignedUserId: r.proposedAssignedUserId,
        assignedUserName: r.proposedAssignedUserId ? userName.get(r.proposedAssignedUserId) ?? null : null,
        ruleId: r.proposedRuleId,
        ruleName: r.proposedRuleName ?? (r.proposedRuleId ? ruleName.get(r.proposedRuleId) ?? null : null),
      },
    }));
  }

  /**
   * 1B - resolve a routing conflict.
   *
   * Three honest outcomes, all of which record the decision. The review flag is
   * cleared only once NOTHING else is open on the thread — answering one of two
   * questions does not make the thread reviewed. The conflict row is never
   * deleted: it is the evidence of what was proposed and what a person decided
   * instead, and there is no endpoint that could remove it.
   */
  async resolveRoutingConflict(
    user: AuthUser,
    conflictId: string,
    input: {
      decision: 'kept_original' | 'accepted_proposed' | 'manual';
      storeId?: string | null;
      assignedUserId?: string | null;
      /** Only meaningful for 'manual'; validated by `assign` like any other. */
      handling?: string;
      note?: string;
    },
  ) {
    const conflict = await this.prisma.conversationRoutingConflict.findFirst({
      where: { id: conflictId, organisationId: user.organisationId },
    });
    if (!conflict) throw new NotFoundException('Routing conflict not found');
    if (conflict.resolution) throw new BadRequestException('This conflict has already been resolved.');

    // The caller must be able to open the conversation before deciding anything
    // about it. Without this a conflict id — which is guessable in no useful
    // sense but is still just a string — would be a way to route a thread the
    // caller cannot see.
    await this.load(user, conflict.conversationId);

    /*
     * CLAIM THE CONFLICT FIRST, as a compare-and-set.
     *
     * The read-then-check above is not enough on its own: two managers pressing
     * "Accept" in the same second both read `resolution: null`, both pass, and
     * both run the assignment. `UPDATE … WHERE resolution IS NULL` is the only
     * thing that can settle which one won, and it is the database that settles
     * it — `updateMany` reports 0 rows to the loser.
     */
    const claimed = await this.prisma.conversationRoutingConflict.updateMany({
      where: { id: conflictId, organisationId: user.organisationId, resolution: null },
      data: {
        resolution: input.decision,
        resolutionNote: input.note?.trim() || null,
        resolvedById: user.id,
        resolvedAt: new Date(),
      },
    });
    if (claimed.count === 0) throw new BadRequestException('This conflict has already been resolved.');

    try {
      // Every branch goes through `assign`, so store scope and store membership
      // are validated once, in one place, for all three decisions.
      if (input.decision === 'accepted_proposed') {
        await this.assign(user, conflict.conversationId, {
          // Only the fields the rule actually had an opinion about. A rule with
          // no store is a rule that does not route by store — passing its null
          // through as `storeId: null` would EVICT a routed thread into the
          // central queue (visible to head office alone), so a manager pressing
          // "accept" on a handling-only proposal would watch the conversation
          // disappear. An absent field means "leave it", exactly as in `assign`.
          ...(conflict.proposedStoreId ? { storeId: conflict.proposedStoreId } : {}),
          ...(conflict.proposedAssignedUserId
            ? { assignedUserId: conflict.proposedAssignedUserId }
            : {}),
          handling: conflict.proposedHandling ?? undefined,
          reason: `Accepted routing proposed by rule "${conflict.proposedRuleName ?? conflict.proposedRuleId}".`,
        });
      } else if (input.decision === 'manual') {
        await this.assign(user, conflict.conversationId, {
          // `?? null` here used to turn "the caller did not mention the store"
          // into "clear the store", quietly returning a routed thread to the
          // central queue when somebody only wanted to change its owner. An
          // omitted field means leave it alone, exactly as it does in `assign`.
          ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
          ...(input.assignedUserId !== undefined ? { assignedUserId: input.assignedUserId } : {}),
          ...(input.handling ? { handling: input.handling } : {}),
          reason: input.note || 'Routing set manually after a conflict.',
        });
      }
      // 'kept_original' deliberately changes nothing about the conversation.
    } catch (err) {
      // The routing did not move, so the conflict is NOT resolved. Release the
      // claim rather than leaving a decision recorded against something that
      // never happened — a conflict marked "accepted" over a conversation still
      // sitting in the original branch is worse than an error.
      await this.prisma.conversationRoutingConflict.updateMany({
        where: { id: conflictId, organisationId: user.organisationId, resolvedById: user.id, resolution: input.decision },
        data: { resolution: null, resolutionNote: null, resolvedById: null, resolvedAt: null },
      });
      throw err;
    }

    const resolved = await this.prisma.conversationRoutingConflict.findUniqueOrThrow({
      where: { id: conflictId },
    });

    // Clear the flag only when nothing else is still open on this thread.
    const stillOpen = await this.prisma.conversationRoutingConflict.count({
      where: { conversationId: conflict.conversationId, resolution: null },
    });
    if (stillOpen === 0) {
      await this.prisma.conversation.update({
        where: { id: conflict.conversationId },
        data: { routingReviewRequired: false },
      });
    }

    // Read the branch AFTER the decision: 'accepted_proposed' may just have
    // moved the thread, and the audit row belongs where the thread now is.
    const current = await this.prisma.conversation.findUnique({
      where: { id: conflict.conversationId },
      select: { storeId: true },
    });

    await this.audit.record(user, {
      action: 'conversation.routing_conflict_resolved',
      entityType: 'Conversation',
      entityId: conflict.conversationId,
      // Same reason as `assign`: without a store this row is head-office-only.
      storeId: current?.storeId ?? conflict.originalStoreId ?? undefined,
      summary: `Routing conflict resolved as "${input.decision}".`,
      metadata: { conflictId, decision: input.decision },
    });

    return resolved;
  }

  /**
   * 1F - who may see the CENTRAL (storeless) queue.
   *
   * A conversation with no store belongs to nobody yet. Previously every user
   * saw all of them, which meant a salesperson at one branch could read every
   * unrouted customer message in the tenant.
   *
   * This FAILS CLOSED to head office, deliberately. Expressing "the unassigned
   * queue for my region" needs a user-to-region link, and there is none: `User`
   * has no `regionId` and reaches stores only through `UserStore`. `area_manager`
   * still exists in the Role enum but was collapsed into `store_manager`
   * operationally, so treating it as regional here would invent an ownership
   * boundary the data cannot back.
   *
   * The trade-off is real and is the safe direction: unrouted inbound is visible
   * to head office rather than to everyone. Routed traffic is unaffected, and
   * routing rules exist precisely so that traffic reaches a branch. Give this
   * back to regional managers once a real region link exists on User.
   */
  private visibility(user: AuthUser, recordAuthorised = false): Prisma.ConversationWhereInput {
    const storeScope = this.scope.storeFilter(user);
    // Staff notice threads (the morning digest) are the business talking to its
    // own people. They are in the outbox, never in the customer inbox.
    /*
     * A SALESPERSON SEES THEIR BRANCH'S INBOX (client, 20 November).
     *
     * It used to be the threads assigned to them and nothing else. On a floor
     * where almost nothing is ever assigned, that is an empty inbox beside a
     * branch full of waiting customers: a salesperson could see a thread only
     * after somebody else had already noticed it and handed it over, which is
     * the work the inbox exists to prevent.
     *
     * `storeScope` is doing the containing here, and it is the same boundary
     * as before — a Mumbai salesperson still cannot see a Hyderabad thread.
     * What changed is only that their own branch is no longer filtered down to
     * their own name. The `mine` and `assignedToMe` filters below still narrow
     * it for somebody who wants just their own.
     */
    if (isSalesScoped(user) && !recordAuthorised) {
      return { audience: 'customer', ...storeScope };
    }
    return user.role === 'head_office'
      ? { audience: 'customer', OR: [storeScope, { storeId: null }] }
      : { audience: 'customer', ...storeScope };
  }

  /**
   * The branch the store switcher is pointed at, as an extra `AND` term.
   *
   * Separate from `visibility()` because the two answer different questions.
   * `visibility()` is what this person is ALLOWED to read and is never relaxed;
   * this is what they have ASKED to look at, and it can only ever remove rows
   * from that. `assertStoreAllowed` is what keeps it that way — a branch
   * outside the caller's scope is refused rather than silently honoured.
   *
   * A BRANCH MEANS THAT BRANCH (client, 28 Nov): "when she clicks on Mumbai
   * Bandra only the Mumbai Bandra chats should be there."
   *
   * This used to admit `storeId: null` alongside the chosen branch — the
   * StoreScopeService.storeOrUnbranchedFilter rule, which exists so a branch
   * picker never hides a row that is not AT another branch. That rule is right
   * for a list somebody must not be locked out of, and wrong here: picking
   * Bandra put every unrouted thread in the Bandra inbox, so the one screen
   * that is supposed to answer "what is waiting at my shop" answered with other
   * people's unplaced enquiries, labelled "No store yet". Eleven branches each
   * saw the same unrouted threads and each could have replied to them.
   *
   * Nothing becomes invisible by losing the widening. An unbranched thread is
   * still in the inbox on All Stores (this adds nothing there), and head office
   * can list exactly those with `unbranched` below — the same pair the customer
   * directory uses, where `directoryScope` narrows and the "No branch yet"
   * queue is how you find what it narrowed away. Neither half is safe alone.
   *
   * `unbranched` is head office's own triage queue and ignores the branch
   * deliberately: a thread at NO branch cannot also be at Bandra, so ANDing the
   * picker onto it would count and list nothing. The role refusal lives here
   * rather than in the callers so the list and the badge cannot disagree about
   * who may see it.
   *
   * Returns an array so an absent branch adds nothing at all rather than a
   * clause that matches everything.
   */
  private async branchClause(
    user: AuthUser,
    requestedStoreId?: string,
    unbranched = false,
  ): Promise<Prisma.ConversationWhereInput[]> {
    if (unbranched) {
      if (user.role !== 'head_office') {
        throw new ForbiddenException(
          'Only head office can read conversations that have no branch yet.',
        );
      }
      return [{ storeId: null }];
    }
    if (!requestedStoreId || requestedStoreId === 'all') return [];
    this.scope.assertStoreAllowed(user, requestedStoreId);

    /*
     * HEAD OFFICE IS NOT A SHOP, SO ITS INBOX IS THE ONES NO SHOP OWNS.
     *
     * "Head Office" is an ordinary row in the store switcher sitting beside the
     * thirteen branches, and `attendanceOnly` is what separates it from them:
     * staff clock in there, nobody sells there. So no customer conversation is
     * ever filed AT it, and reading this as a plain branch filter returns an
     * empty inbox — which is exactly what happened the day a branch filter
     * started meaning strictly that branch (client, 28 Nov: "in head office I
     * cannot see anything").
     *
     * Before that it worked by accident: every branch admitted `storeId: null`
     * alongside itself, so head office picked up the unrouted threads the same
     * way Bandra wrongly did.
     *
     * The client's own rule is the right one and it is narrower than the
     * accident: "if some customer has no store, or is not identified for any
     * store, it should come to head office directly." So a non-trading location
     * is the home of the threads that belong to no branch, and a shop is only
     * ever itself.
     *
     * Still an OR rather than just `null`, because a thread CAN be assigned to
     * head office deliberately — a transfer, or an import — and hiding those
     * from the only screen that can act on them would be the previous bug
     * pointed the other way.
     *
     * No leak downward: `visibility()` for everyone below head office is a
     * positive `storeId IN (...)`, which never matches null, so the OR collapses
     * to their own store before it reaches the database.
     */
    const store = await this.prisma.store.findFirst({
      where: { id: requestedStoreId, organisationId: user.organisationId },
      select: { attendanceOnly: true },
    });
    if (store?.attendanceOnly) {
      return [{ OR: [{ storeId: null }, { storeId: requestedStoreId }] }];
    }
    return [{ storeId: requestedStoreId }];
  }

  /**
   * How many threads sit in each queue, for the caller.
   *
   * Counted BY THE SERVER, under exactly the same `visibility()` predicate AND
   * the same branch as the list. Counting on the client would mean counting the
   * page it happens to have fetched — a badge reading "50" on a capped list, and
   * a store manager being told how many threads exist in a queue they are not
   * allowed to read. Counting every branch while the list below shows one is the
   * same lie told the other way round.
   *
   * The keys match the queue tabs one-for-one. Labels are deliberately NOT here:
   * what a tenant calls a location or a customer is a product decision that
   * belongs to the screen, not to a counting query.
   */
  /**
   * Where a conversation may be TRANSFERRED to, and who there may take it.
   *
   * Deliberately NOT the general stores and users lists. Those are scoped to
   * what the caller may act in, which is right for them and wrong here: a
   * manager handing an enquiry to another branch has to be able to name that
   * branch and a person at it, while still being unable to read a word of that
   * branch's inbox.
   *
   * So this returns the minimum a handover needs — a branch name, a person's
   * name and their role — and nothing else. No customers, no counts, no
   * contact details. The widened permission is "I can give you this", not
   * "I can see your shop".
   *
   * A salesperson sees only their own branches: they work one floor and hand
   * upward, and the routing decisions above them are not theirs to make.
   */
  async transferTargets(user: AuthUser, storeId?: string, conversationId?: string) {
    const mayRouteAnywhere = !isSalesScoped(user);
    const stores = await this.prisma.store.findMany({
      where: {
        organisationId: user.organisationId,
        isAggregate: false,
        isHolding: false,
        attendanceOnly: false,
        status: { not: 'closed' },
        ...(mayRouteAnywhere ? {} : { id: { in: user.storeIds } }),
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });

    /*
     * What this thread's own campaign says about where it belongs.
     *
     * Not a restriction — a sentence for the person doing the moving. A
     * Borivali enquiry was moved to Bandra and nobody was told, and the
     * complaint that followed looked like a routing fault for two days.
     */
    let ruleBranch: { campaignName: string; storeId: string; storeName: string } | null = null;
    if (conversationId) {
      const convo = await this.prisma.conversation.findFirst({
        where: { id: conversationId, organisationId: user.organisationId },
        select: { matchedRuleId: true },
      });
      if (convo?.matchedRuleId) {
        const rule = (await this.adSetRules.list(user.organisationId)).find(
          (r) => r.id === convo.matchedRuleId,
        );
        if (rule?.storeId) {
          const home = await this.prisma.store.findFirst({
            where: { id: rule.storeId, organisationId: user.organisationId },
            select: { id: true, name: true },
          });
          if (home) ruleBranch = { campaignName: rule.name, storeId: home.id, storeName: home.name };
        }
      }
    }

    if (!storeId) return { stores, people: [], ruleBranch };

    // Asked for a branch that is not a destination at all: answer with the
    // list and no people, rather than an error the dialog cannot act on.
    if (!stores.some((s) => s.id === storeId)) return { stores, people: [], ruleBranch };

    const staff = await this.prisma.user.findMany({
      where: {
        organisationId: user.organisationId,
        isActive: true,
        userStores: { some: { storeId } },
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, role: true, accessOverrides: true, organisationId: true },
    });
    return {
      stores,
      ruleBranch,
      // Somebody who cannot open Conversations would never see the thread they
      // were just given, so they are not an option.
      people: staff
        .filter((u) => canOpen(u, 'conversations'))
        .map((u) => ({ id: u.id, name: u.name, role: u.role })),
    };
  }

  async queueCounts(user: AuthUser, requestedStoreId?: string): Promise<Record<string, number>> {
    const branch = await this.branchClause(user, requestedStoreId);
    const scoped = (
      extra: Prisma.ConversationWhereInput,
      terms: Prisma.ConversationWhereInput[] = branch,
    ): Prisma.ConversationWhereInput => ({
      organisationId: user.organisationId,
      AND: [this.visibility(user), ...terms, extra],
    });

    // `[key, extra]`, or `[key, extra, branch terms]` for the one queue that is
    // not counted inside the branch the top bar is pointed at.
    const queues: [string, Prisma.ConversationWhereInput, Prisma.ConversationWhereInput[]?][] = [
      ['open', { status: 'open' }],
      ['mine', { assignedUserId: user.id }],
      ['unassigned', { handling: 'unassigned' }],
      ['human', { handling: 'human' }],
      ['ai', { handling: 'ai' }],
      ['review', { routingReviewRequired: true }],
      ['unknown', { partyId: null }],
      ['closed', { status: 'closed' }],
      /*
       * Traffic no ad paid for.
       *
       * Head office only, and simply ABSENT for everyone else rather than
       * present as a number they cannot act on — a store manager must not be
       * told how many conversations sit in a queue they may not open. That is
       * the rule the storeless central queue already follows.
       */
      /*
       * The threads no branch owns, which is where an unrouted enquiry waits.
       *
       * Counted OUTSIDE the branch filter (the empty override), because the
       * branch filter now means that branch alone — see `branchClause`. A
       * thread at no branch is not at Bandra, so ANDing Bandra onto this would
       * read zero and the one way head office has of finding these would say
       * there are none.
       */
      ...(user.role === 'head_office'
        ? ([
            ['non_ad', { sourceAdId: null }],
            ['unbranched', { storeId: null }, []],
          ] as [string, Prisma.ConversationWhereInput, Prisma.ConversationWhereInput[]?][])
        : []),
    ];

    // One round trip for the whole tab bar rather than eight.
    const counts = await this.prisma.$transaction(
      queues.map(([, where, terms]) =>
        this.prisma.conversation.count({ where: scoped(where, terms) }),
      ),
    );
    return Object.fromEntries(queues.map(([key], i) => [key, counts[i]]));
  }

  /** The inbox list, newest activity first. */
  async list(
    user: AuthUser,
    opts: {
      status?: string; handling?: string; assignedToMe?: boolean; channel?: string; limit?: number;
      /**
       * Which Meta surface the ad was tapped on: 'instagram' | 'facebook' |
       * 'messenger', or the literal 'unknown' for ad leads whose referral
       * carried no readable source.
       *
       * Distinct from `channel`, and the difference matters: one advert runs on
       * Instagram and Facebook at once and BOTH send the customer to WhatsApp,
       * so every lead here has `channel: 'whatsapp'` while coming from two
       * different places. Filtering by channel cannot separate them; this can.
       */
      sourcePlatform?: string;
      /** Queue: threads a later ad tried to reroute. */
      routingReview?: boolean;
      /** Queue: inbound traffic not yet linked to a customer. */
      unidentified?: boolean;
      /**
       * The branch the store switcher is pointed at — `X-Store-Id`, or the
       * literal 'all'. Still intersected with the caller's own scope.
       */
      storeId?: string;
      /**
       * One customer's threads. Narrowing, like every other filter here: the
       * caller's own visibility clause still applies, so asking for a party
       * whose threads belong to a branch they cannot read returns nothing
       * rather than that branch's inbox.
       */
      partyId?: string;
      /**
       * Queue: conversations no ad brought in. HEAD OFFICE ONLY.
       *
       * These are the threads the routing rules could not place with a branch,
       * so no store manager owns them and none should be reading them. The
       * restriction is enforced here rather than by hiding the tab, because a
       * hidden tab is a suggestion and a query parameter is a request.
       */
      nonAd?: boolean;
      /**
       * Queue: the threads that belong to NO branch. HEAD OFFICE ONLY.
       *
       * The other half of narrowing the branch filter to the branch. Picking
       * Bandra no longer shows the unrouted threads, so there has to be one
       * place they can be looked at deliberately — otherwise they are only ever
       * seen by somebody scrolling All Stores, which is how an enquiry sits for
       * a week. The branch in the top bar is ignored for this queue; see
       * `branchClause`, which is also where the refusal lives.
       */
      unbranched?: boolean;
      /**
       * Threads a BROADCAST started.
       *
       * `true` is any broadcast; a campaign id narrows it to one. Matched on
       * the message's own stored instruction rather than through
       * `CampaignRecipient`, which holds `messageId` as a plain column with no
       * relation behind it — filtering through that would mean listing every
       * message id a campaign produced and passing them all back as an `IN`.
       */
      broadcast?: boolean;
      campaignId?: string;
      /**
       * The last row the caller already has. Everything OLDER than it follows.
       *
       * Keyset, not an offset. The inbox reorders itself constantly — a reply
       * arriving between two pages moves that thread to the top and shifts
       * every row down one, so `skip: 50` would hand back a row the reader has
       * already seen and silently drop the one behind it. An id anchors the
       * page to a thread instead of to a position, and the `id` tiebreak in
       * the ordering below is what makes the anchor unambiguous when two
       * threads share a `lastMessageAt` to the millisecond.
       */
      cursor?: string;
    } = {},
  ) {
    const take = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    // A requested store is INTERSECTED with the caller's own scope, never
    // substituted for it — a filter must not become a way to read another
    // store's inbox.
    const branch = await this.branchClause(user, opts.storeId, opts.unbranched);
    if (opts.nonAd && user.role !== 'head_office') {
      throw new ForbiddenException('Only head office can read conversations no ad brought in.');
    }
    const rows = await this.prisma.conversation.findMany({
      where: {
        organisationId: user.organisationId,
        ...(opts.status ? { status: opts.status } : {}),
        ...(opts.handling ? { handling: opts.handling } : {}),
        ...(opts.channel ? { channel: opts.channel } : {}),
        ...(opts.assignedToMe ? { assignedUserId: user.id } : {}),
        ...(opts.routingReview ? { routingReviewRequired: true } : {}),
        ...(opts.unidentified ? { partyId: null } : {}),
        ...(opts.partyId ? { partyId: opts.partyId } : {}),
        /*
         * The thread holds a message this broadcast sent. `some` and not the
         * conversation's own column deliberately: a customer who was sent a
         * broadcast and then wrote in has ONE thread, which is theirs and not
         * the campaign's, and tagging the conversation itself would rewrite
         * what that thread is every time a new broadcast touched it.
         */
        ...(opts.campaignId
          ? {
              messages: {
                some: {
                  direction: 'outbound',
                  payload: {
                    path: ['omnichannel', 'campaignId'],
                    equals: opts.campaignId,
                  },
                },
              },
            }
          : opts.broadcast
            ? {
                messages: {
                  some: {
                    direction: 'outbound',
                    NOT: {
                      payload: {
                        path: ['omnichannel', 'campaignId'],
                        equals: Prisma.DbNull,
                      },
                    },
                  },
                },
              }
            : {}),
        // "No ad told us where this came from" — never inferred from a missing
        // store, which can also mean a rule simply has not been written yet.
        ...(opts.nonAd ? { sourceAdId: null } : {}),
        /*
         * 'unknown' means an AD lead we could not place, not "no ad". Meta does
         * not send `publisher_platform` on a referral, so some ad clicks
         * genuinely arrive with no readable source — and those are exactly the
         * ones somebody auditing attribution needs to be able to list.
         */
        ...(opts.sourcePlatform === 'unknown'
          ? { sourceAdId: { not: null }, sourcePlatform: null }
          : opts.sourcePlatform
            ? { sourcePlatform: opts.sourcePlatform }
            : {}),
        // AND, not a sibling OR: a top-level `storeId` alongside an `OR` that
        // admits `storeId: null` is contradictory, and Prisma would AND them
        // into something nobody intended.
        AND: [this.visibility(user), ...branch],
      },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take,
      // `skip: 1` because the cursor row is the last one the caller already
      // rendered; without it every page would repeat its own first thread.
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      include: {
        /*
         * The customer, plus whatever the branch has tagged them.
         *
         * Tags hang off a LEAD, not a conversation, so the path is
         * party -> leads -> assignments -> tag. That is deliberate in the data
         * model — a tag describes an enquiry the business is working, and one
         * customer can have several — but it means the inbox cannot read a tag
         * off the conversation row without this hop.
         *
         * Scoped to OPEN leads: a tag from a purchase closed last year says
         * nothing useful about the message that just arrived, and showing it
         * would make the chip row grow forever.
         */
        party: {
          select: {
            id: true,
            name: true,
            phone: true,
            leads: {
              // `closedAt` is the open/closed fact — `stage` is where in the
              // funnel it sits, which is a different question.
              where: { closedAt: null },
              select: {
                tagAssignments: {
                  select: {
                    tag: { select: { id: true, name: true, colour: true, isActive: true } },
                  },
                },
              },
            },
          },
        },
        assignedUser: { select: { id: true, name: true } },
        /*
         * `timezone` because the inbox has to say WHICH DAY a message belongs
         * to, and that is a question only the branch's own clock can answer.
         * A message sent at 00:30 in Surat is 19:00 the previous day in UTC, so
         * a stamp rendered from the server's clock — or from a browser roaming
         * in another zone — dates the last interaction wrongly for an hour or
         * more every single day. Same `Store.timezone` the attendance and
         * reporting code anchors its business days to (common/tz.util.ts).
         */
        store: { select: { id: true, name: true, timezone: true } },
        _count: { select: { messages: true } },
        /*
         * The newest message, for the list preview.
         *
         * The inbox used to print a hardcoded sentence here, so every thread
         * showed the same words and the preview told the reader nothing about
         * the thread they were about to open.
         *
         * One nested read per row rather than a second query: `take: 1` on an
         * ordered relation is what `(conversationId, sentAt)` — already indexed
         * — exists for, and the page caps at 200 rows.
         */
        messages: {
          orderBy: { sentAt: 'desc' },
          take: 1,
          select: {
            body: true,
            direction: true,
            authorType: true,
            mediaType: true,
            // Which template this named, for the preview below. Read off
            // the row rather than stored a second time; see templateCardFrom.
            payload: true,
            authorUser: { select: { name: true } },
          },
        },
      },
    });

    // Attach the human-readable rule name. Rules live in organisation settings,
    // so this is one read for the whole page rather than a join per row.
    const ruleIds = new Set(rows.map((r) => r.matchedRuleId).filter(Boolean) as string[]);
    const names = new Map<string, string>();
    if (ruleIds.size) {
      for (const rule of await this.adSetRules.list(user.organisationId)) {
        if (ruleIds.has(rule.id)) names.set(rule.id, rule.name);
      }
    }

    /*
     * The templates named by the newest message of each thread, in one read.
     *
     * A broadcast is the same template on every thread it touched, so this is
     * typically one row serving two hundred previews; a lookup per thread
     * would be two hundred round trips for it.
     */
    const previewTemplateIds = [
      ...new Set(
        rows
          .map((r) => (r.messages[0] ? templateAssetIdFrom(r.messages[0].payload) : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const previewTemplates = previewTemplateIds.length
      ? await this.prisma.integrationAsset.findMany({
          where: { id: { in: previewTemplateIds }, organisationId: user.organisationId },
          select: { id: true, name: true, metadata: true },
        })
      : [];
    const previewTemplateById = new Map(previewTemplates.map((t) => [t.id, t]));

    const templateBodyFor = (message: { payload: unknown } | undefined) => {
      if (!message) return null;
      const assetId = templateAssetIdFrom(message.payload);
      const asset = assetId ? previewTemplateById.get(assetId) : undefined;
      if (!asset) return null;
      return (
        templateCardFrom(
          asset.name,
          asset.metadata,
          bodyParametersFrom(templateComponentsFrom(message.payload)),
        )?.body ?? null
      );
    };

    /*
     * Resolved once for the whole page, not per row: every preview strips the
     * same signature, and asking per thread would be one query per line of the
     * inbox.
     *
     * And only when a preview could actually carry one. A signature always
     * begins the body with `*`, so a page whose newest messages are all inbound
     * — the usual state of a busy inbox — costs no extra query at all.
     */
    const mayCarrySignature = rows.some(
      (row) => row.messages[0]?.authorType === 'agent' && row.messages[0]?.body?.startsWith('*'),
    );
    const senderName = mayCarrySignature
      ? await this.businessSenderName(user.organisationId)
      : null;

    return rows.map(({ messages, party, ...row }) => ({
      ...row,
      /*
       * The customer, with the nested lead/tag hop flattened away.
       *
       * The raw shape carries `leads[].tagAssignments[].tag`, which is a
       * three-level walk no caller should have to repeat. Deduplicated by tag
       * id because two open leads can carry the same tag and the inbox must
       * show it once; retired tags are dropped so a tag somebody stopped using
       * does not keep appearing on old threads.
       */
      party: party
        ? {
            id: party.id,
            name: party.name,
            phone: party.phone,
            tags: [
              ...new Map(
                party.leads
                  .flatMap((lead) => lead.tagAssignments)
                  .map((a) => a.tag)
                  .filter((tag) => tag.isActive)
                  .map((tag) => [tag.id, { id: tag.id, name: tag.name, colour: tag.colour }]),
              ).values(),
            ],
          }
        : null,
      /**
       * The newest message, flattened for the list. Null on a thread with no
       * messages yet — which the UI must render as such, not as a placeholder
       * sentence.
       */
      lastMessage: messages[0]
        ? {
            preview: previewOf(messages[0], templateBodyFor(messages[0]), senderName),
            direction: messages[0].direction,
            authorType: messages[0].authorType,
            authorName: messages[0].authorUser?.name ?? null,
          }
        : null,
      /** The rule that routed this, by name. Null when the rule was since deleted. */
      matchedRuleName: row.matchedRuleId ? names.get(row.matchedRuleId) ?? null : null,
      /**
       * What we can HONESTLY say about where this came from. `null` for a field
       * the provider did not supply — the UI renders that as "not provided by
       * Meta" rather than inventing a campaign.
       */
      source: {
        adId: row.sourceAdId,
        adSetId: row.sourceAdSetId,
        campaignId: row.sourceCampaignId,
        clickId: row.sourceClickId ? true : false, // presence only; never the value
        /** 'instagram' | 'facebook' | 'messenger', or null for genuinely unknown. */
        platform: row.sourcePlatform,
        evidence: row.sourceAdId || row.sourceClickId ? ('measured' as const) : null,
      },
    }));
  }

  async thread(user: AuthUser, conversationId: string, limit = 100) {
    const conversation = await this.load(user, conversationId);
    const rows = await this.prisma.message.findMany({
      where: { conversationId, organisationId: user.organisationId },
      orderBy: { sentAt: 'asc' },
      take: Math.min(Math.max(limit, 1), 500),
      include: { authorUser: { select: { id: true, name: true } } },
    });

    /*
     * THE ADVERT TRAVELS WITH THE MESSAGE IT ARRIVED ON.
     *
     * WhatsApp shows the customer a card above their own first message —
     * thumbnail, headline, a link back to the advert. Reading the same thread in
     * the CRM, a manager saw none of it, and had to work out which advert this
     * was from a 17-digit id in a side panel.
     *
     * Deliberately per MESSAGE, not per conversation. `Conversation.sourceAdId`
     * holds FIRST touch and is never rewritten — a customer who clicks a second
     * advert months later must not silently re-attribute the thread that an
     * earlier one opened. So a later click is invisible on the conversation row
     * by design, and this is where it becomes visible instead: every ad click
     * shows up on the exact message it brought in, in order, the way the
     * customer experienced it.
     *
     * Derived on read rather than stored. The raw referral is already on
     * `payload`; a stored second copy could drift from it, and this costs a
     * field read.
     */
    /*
     * THE TEMPLATE'S OWN WORDS AND PICTURE, for the bubbles that have none.
     *
     * A template send names a shape the provider holds; the text and the header
     * image never pass through our message row, so the row is blank and the
     * bubble was blank with it. The client watched 104 customers receive the
     * nails-event invitation and saw an empty message against every one.
     *
     * Loaded ONCE for the whole thread, keyed by asset id — a broadcast thread
     * is the same template repeated, and a lookup per bubble would be a hundred
     * round trips to read one row a hundred times.
     */
    const templateIds = [
      ...new Set(
        rows
          .map((row) => templateAssetIdFrom(row.payload))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const templates = templateIds.length
      ? await this.prisma.integrationAsset.findMany({
          where: { id: { in: templateIds }, organisationId: user.organisationId },
          select: { id: true, name: true, metadata: true },
        })
      : [];
    const templateById = new Map(templates.map((t) => [t.id, t]));

    /*
     * THE BLUE TICKS ON THE CUSTOMER'S PHONE.
     *
     * Fire-and-forget on purpose, twice over. Opening a thread is a read and
     * must not 500 because Meta was briefly unavailable, and it must not wait a
     * Graph round trip to render either — so the receipt goes out beside the
     * response. `markThreadRead` returns its own refusals; the `catch` is for
     * the thing it cannot return, a database error on the way to Graph.
     *
     * This is the ONLY place it is called from, and the caller is a signed-in
     * person opening the conversation. Marking read on webhook arrival would
     * tick every message the instant it landed, including the ones nobody opens
     * until the next morning, and the bot answering a thread is not a person
     * reading it — a tick with nobody behind it is the same deception the
     * business signature was just removed for.
     */
    void this.omnichannel
      .markThreadRead({ organisationId: user.organisationId, conversationId })
      .catch((err: unknown) =>
        this.logger.warn(
          `read receipt not sent for ${conversationId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );

    // Only when a bubble could actually carry a signature — a signed body always
    // begins with `*`. A thread of inbound messages costs no extra query.
    const senderName = rows.some(
      (row) => row.authorType === 'agent' && row.body?.startsWith('*'),
    )
      ? await this.businessSenderName(user.organisationId)
      : null;

    const messages = rows.map(({ payload, ...message }) => {
      const assetId = templateAssetIdFrom(payload);
      const asset = assetId ? templateById.get(assetId) : undefined;
      return {
        ...message,
        /*
         * The words, without the signature line the customer's phone needs.
         *
         * Stripped HERE rather than in the browser because the dashboard cannot
         * know which name was prepended: the business signs with its branding
         * name now and signed with each sender's own name before November 2026,
         * and both shapes are in every thread. The stored row is untouched — the
         * transcript is still exactly what was sent — and the sender is still
         * shown beside the bubble from `authorUser`.
         */
        body:
          message.authorType === 'agent' && message.body
            ? stripOutboundSignature(message.body, [senderName, message.authorUser?.name])
            : message.body,
        // The same sentence the broadcast report gives, for the same reason: a
        // colleague looking at a failed message needs to know whether to try
        // again or to stop.
        error: explainDeliveryError(message.error),
        // The raw provider payload stays on the server. It carries the sender's
        // WhatsApp profile name and the full envelope, none of which the inbox
        // needs, and shipping it to every browser that opens a thread is a wider
        // surface than the feature requires.
        ad: adCardFrom(extractMetaReferral(payload)),
        template: asset
          ? templateCardFrom(
              asset.name,
              asset.metadata,
              bodyParametersFrom(templateComponentsFrom(payload)),
            )
          : null,
      };
    });

    return { conversation, messages };
  }

  /**
   * Read one attachment from a thread, for somebody entitled to see it.
   *
   * `load()` first, deliberately: it applies the same visibility rule as
   * opening the conversation, so a salesperson cannot reach a photograph from
   * a thread the list correctly refuses to show them. The message is then
   * matched to THAT conversation, so a valid message id from another thread
   * does not resolve.
   *
   * `readPrivate` is scoped to the organisation as well, which makes this safe
   * twice over: even a mismatched key cannot read another tenant's file.
   */
  async mediaFor(
    user: AuthUser,
    conversationId: string,
    messageId: string,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    await this.load(user, conversationId);

    const message = await this.prisma.message.findFirst({
      where: { id: messageId, conversationId, organisationId: user.organisationId },
      select: { mediaUrl: true, mediaType: true },
    });
    if (!message?.mediaUrl) {
      throw new NotFoundException('That message has no attachment.');
    }

    const buffer = await this.storage.readPrivate(user.organisationId, message.mediaUrl);
    if (!buffer) {
      // Distinguished from "no attachment" on purpose: this one means the row
      // promises a file that is not on disk, which is a fault worth seeing
      // rather than a 404 that reads like the customer never sent anything.
      this.logger.warn(`attachment missing from storage for message ${messageId}`);
      throw new NotFoundException('That attachment is no longer available.');
    }

    return { buffer, contentType: message.mediaType || 'application/octet-stream' };
  }

  /**
   * Record an outbound reply AND send it.
   *
   * It used to only record. The doc here said "nothing in this repository can
   * deliver a message ... reporting a message as sent when no provider was
   * contacted would be a lie the UI then shows to a salesperson who believes
   * the customer got it" — correct then, and the reason the copy promised
   * nothing. Once a number was connected the same copy became the lie it was
   * written to avoid: the reply was saved, the screen said so, and the waiting
   * customer got silence.
   *
   * Delivery goes through `OmnichannelService.queueAgentReply`, which is the
   * single chokepoint for consent, the 24-hour window and the outbox. What
   * comes back is reported verbatim rather than summarised, because "outside
   * the 24-hour window" and "this customer opted out" need different actions
   * from the person who just typed.
   */
  /**
   * Store a photograph for this conversation and hand back the key to attach.
   *
   * Images only, and the type is taken from the bytes rather than from what
   * the caller said they were: WhatsApp rejects a mislabelled image, and a
   * .jpg that is really something else should not reach a customer either way.
   */
  async storeAttachment(
    user: AuthUser,
    conversationId: string,
    file?: { buffer?: Buffer; originalname?: string; mimetype?: string },
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Choose a photo to attach.');
    }
    // Proves the caller may act on this thread before anything is written.
    await this.load(user, conversationId);

    /*
     * Checked against what WhatsApp actually delivers as a photo, not merely
     * against "is this an image": the sniffer also recognises GIF and BMP, and
     * WhatsApp takes neither as an image message. Letting one through would
     * fail at the provider, after the salesperson had pressed send.
     */
    const sniffed = sniffImageMime(file.buffer);
    if (!sniffed || !(ATTACHABLE_IMAGE_MIMES as readonly string[]).includes(sniffed)) {
      throw new BadRequestException(
        `WhatsApp sends photos as JPEG, PNG or WebP. ${
          sniffed ? `This one is ${sniffed.replace('image/', '').toUpperCase()}` : 'This is not an image'
        } — save it as a JPEG and attach it again.`,
      );
    }

    const extension = sniffed === 'image/png' ? 'png' : sniffed === 'image/webp' ? 'webp' : 'jpg';
    const key = await this.storage.savePrivate(
      user.organisationId,
      `outbound/${conversationId}`,
      // Unique per upload: two photos attached to one thread must not collide,
      // and the customer never sees this name on an image anyway.
      `${randomUUID()}.${extension}`,
      file.buffer,
    );

    return {
      mediaUrl: key,
      mediaType: sniffed,
      mediaFilename: (file.originalname ?? `photo.${extension}`).slice(0, 120),
      bytes: file.buffer.length,
    };
  }

  async queueOutbound(
    user: AuthUser,
    conversationId: string,
    input: { body?: string; mediaUrl?: string; mediaType?: string; mediaFilename?: string },
  ) {
    if (!input.body?.trim() && !input.mediaUrl) {
      throw new BadRequestException('A reply needs a message or an attachment.');
    }
    const conversation = await this.load(user, conversationId);

    /*
     * An attachment may only be one this conversation uploaded.
     *
     * `storeAttachment` namespaces the key to the conversation, and the check
     * here is what gives that namespacing teeth: without it, a caller could
     * send any key inside their own organisation — another thread's inbound
     * photo, or a different customer's quote PDF — and we would dutifully
     * deliver it. The org prefix alone does not prevent that, because every
     * one of those keys carries the same org prefix.
     */
    if (
      input.mediaUrl &&
      !isOwnAttachmentKey(input.mediaUrl, user.organisationId, conversationId)
    ) {
      throw new BadRequestException(
        'That attachment does not belong to this conversation. Upload it here first.',
      );
    }

    const outcome = await this.omnichannel.queueAgentReply({
      organisationId: user.organisationId,
      conversationId,
      authorUserId: user.id,
      /*
       * Signed as the BUSINESS, not as the person who typed it. The staff name
       * stays on the row as `authorUserId` and is shown beside the bubble in
       * the CRM; it simply stops being something the customer is shown.
       */
      body: signAsBusiness(
        input.body?.trim() ?? null,
        await this.businessSenderName(user.organisationId),
        conversation.channel,
      ),
      mediaUrl: input.mediaUrl ?? null,
      mediaType: input.mediaType ?? null,
      mediaFilename: input.mediaFilename ?? null,
    });
    const message = outcome.message;

    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        lastMessageAt: new Date(),
        // Replying takes the thread off the AI. Doing it here rather than
        // expecting the caller to remember means an agent can never end up
        // talking over the bot.
        handling: 'human',
        assignedUserId: conversation.assignedUserId ?? user.id,
      },
    });

    await this.activity.recordFor(user, {
      type: 'message.queued',
      summary: `${user.name} replied on ${conversation.channel}`,
      partyId: conversation.partyId,
      storeId: conversation.storeId,
      channel: conversation.channel,
      entityType: 'Conversation',
      entityId: conversationId,
    });

    return {
      message,
      delivery: {
        // 'queued' still means queued: the outbox worker carries it from here,
        // so claiming 'sent' would overstate what has happened by one hop.
        state: outcome.queued ? ('queued' as const) : ('saved' as const),
        note: outcome.reason,
        jobId: outcome.jobId,
      },
    };
  }

  /** Assign, hand off between AI and a person, or close a thread. */
  async update(
    user: AuthUser,
    conversationId: string,
    input: { status?: string; handling?: string; handoffReason?: string; partyId?: string },
  ) {
    const conversation = await this.load(user, conversationId);
    if (input.status && !STATUSES.includes(input.status)) {
      throw new BadRequestException(`status must be one of: ${STATUSES.join(', ')}.`);
    }
    if (input.handling && !HANDLING.includes(input.handling)) {
      throw new BadRequestException(`handling must be one of: ${HANDLING.join(', ')}.`);
    }
    if (input.partyId) {
      const party = await this.prisma.party.findFirst({
        where: { id: input.partyId, organisationId: user.organisationId },
        select: { id: true },
      });
      if (!party) throw new NotFoundException('Customer not found');
    }

    const updated = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        ...(input.status ? { status: input.status } : {}),
        ...(input.handling ? { handling: input.handling } : {}),
        ...(input.handoffReason !== undefined ? { handoffReason: input.handoffReason } : {}),
        ...(input.partyId ? { partyId: input.partyId } : {}),
      },
    });

    if (input.handling && input.handling !== conversation.handling) {
      await this.activity.recordFor(user, {
        type: 'conversation.handoff',
        summary:
          input.handling === 'human'
            ? `Handed to a person${input.handoffReason ? ` — ${input.handoffReason}` : ''}`
            : `Handling set to ${input.handling}`,
        partyId: updated.partyId,
        storeId: updated.storeId,
        channel: updated.channel,
        entityType: 'Conversation',
        entityId: conversationId,
      });
    }

    /*
     * Closing takes a thread out of everybody's working queue, so it belongs on
     * the timeline exactly as a handoff does. Without this, a customer's history
     * shows a conversation that simply stops, with nothing to say that a person
     * decided it was finished, or when.
     *
     * A reopen is recorded too, and deliberately reads differently from the
     * automatic one: a closed thread also reopens on its own when the customer
     * writes again (see the `update` branch of `ingestInbound`), and "somebody
     * reopened this" is a different fact from "they came back".
     */
    if (input.status && input.status !== conversation.status) {
      await this.activity.recordFor(user, {
        type: 'conversation.status',
        summary:
          input.status === 'closed'
            ? 'Closed by a person'
            : input.status === 'open' && conversation.status === 'closed'
              ? 'Reopened by a person'
              : `Marked ${input.status}`,
        partyId: updated.partyId,
        storeId: updated.storeId,
        channel: updated.channel,
        entityType: 'Conversation',
        entityId: conversationId,
      });
    }
    return updated;
  }

  /**
   * Can this caller act on this conversation at all?
   *
   * A thin public door onto `load`, so anything outside this service (the AI
   * draft review, for one) enforces visibility through the SAME predicate rather
   * than reimplementing it — a second copy is how the central-queue rule ends up
   * enforced in one place and forgotten in another. Throws 404 when not.
   */
  /**
   * `recordAuthorised`: the caller reached this thread through a record they
   * own (their quote), so it is held to branch scope only. The thread's content
   * is not returned to them by that path.
   */
  async assertCanAccess(user: AuthUser, conversationId: string, recordAuthorised = false) {
    return this.load(user, conversationId, recordAuthorised);
  }

  /**
   * The name THIS tenant's outbound messages are signed with.
   *
   * Read per call rather than cached: a tenant who corrects their display name
   * should see the next reply go out under it, and this is one indexed row read
   * beside the several a reply already does.
   *
   * An organisation that cannot be read signs with nothing, which sends the
   * reply unsigned. A missing branding row must not cost a waiting customer
   * their answer.
   */
  private async businessSenderName(organisationId: string): Promise<string> {
    const organisation = await this.prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { name: true, settings: true },
    });
    return businessSenderNameFrom(organisation?.settings, organisation?.name ?? '');
  }

  /**
   * Load a conversation, bounded to the caller's organisation AND store scope.
   * The single choke-point every mutation above goes through, so a cross-tenant
   * id is a 404 exactly once rather than in five places that each had to
   * remember.
   */
  private async load(user: AuthUser, conversationId: string, recordAuthorised = false) {
    const conversation = await this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        organisationId: user.organisationId,
        // Same central-queue policy as the list. Without this a salesperson
        // could open by id exactly what the list correctly refuses to show.
        ...this.visibility(user, recordAuthorised),
      },
      // The same three relations the list resolves. Without them the detail
      // header rendered "Unknown sender" for every thread, including ones with a
      // customer attached, because `party` simply was not on the object — and
      // the routing panel had no current location or owner to show against a
      // proposed one.
      include: {
        party: { select: { id: true, name: true, phone: true } },
        assignedUser: { select: { id: true, name: true } },
        // `timezone` for the same reason the list selects it: the thread's day
        // separators and its "last wrote" line are read in the BRANCH's clock.
        store: { select: { id: true, name: true, timezone: true } },
      },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return conversation;
  }
}

function truncate(s: string, n = 120): string {
  const v = s.trim().replace(/\s+/g, ' ');
  return v.length <= n ? v : `${v.slice(0, n - 1)}…`;
}

/**
 * A stable identity for one ad interaction, so it is counted exactly once.
 *
 * Preference order, strongest evidence first:
 *
 *  1. CLICK ID — Meta's own per-click identifier. Two messages carrying the same
 *     `ctwa_clid` are the same click, however many times the webhook redelivers
 *     them, so this is the correct key whenever it exists.
 *  2. AD ID + CONVERSATION — no click id, but we know which ad opened which
 *     thread. Collapses repeats within one conversation while still letting the
 *     same ad be counted once per customer.
 *  3. PROVIDER MESSAGE ID — last resort. Weakest, because two different messages
 *     from one genuine click would each get their own touch; still better than
 *     no key at all.
 *
 * The subject is part of the key so the same click credited to a lead and to a
 * party cannot silently collapse into one row.
 *
 * Returns null when none of the three exist, which leaves the touch undeduped —
 * the honest outcome, since there is nothing stable to deduplicate ON. The
 * organisation is NOT included here: it is the first column of the unique index,
 * which is what keeps one tenant's click id from colliding with another's.
 */
export function adTouchDedupeKey(
  ref: { clickId: string | null; adId: string | null },
  conversationId: string,
  providerMessageId: string | null,
  subject: { leadId: string | null; partyId: string | null },
): string | null {
  const on = subject.leadId ? `lead:${subject.leadId}` : subject.partyId ? `party:${subject.partyId}` : null;
  if (!on) return null;
  if (ref.clickId) return `click:${ref.clickId}|${on}`;
  if (ref.adId) return `ad:${ref.adId}|convo:${conversationId}|${on}`;
  if (providerMessageId) return `msg:${providerMessageId}|${on}`;
  return null;
}
