import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  registerDecorator,
  ValidateIf,
  ValidationOptions,
} from 'class-validator';
import { IsRealName } from '../../common/contact.util';
import {
  CALL_DATE_FLOOR,
  CALL_DIRECTIONS,
  CALL_NOTE_KIND,
  NEXT_CALL_HORIZON_DAYS,
  isNextCallDateAllowed,
  isStatedCallDateAllowed,
} from '../call-note';

/**
 * CRM DTOs (Phase A3). No class here accepts an `organisationId` — the tenant is
 * always the authenticated caller's.
 */

const CONTACT_KINDS = ['phone', 'email', 'whatsapp', 'instagram', 'external'];
const INTERACTION_KINDS = [
  'viewed',
  'shown',
  'shortlisted',
  'tried',
  'quoted',
  'rejected',
  'purchased',
];
const SLUG = /^[a-z0-9][a-z0-9_]*$/;

export class LookupCustomerDto {
  @IsString()
  @IsIn(CONTACT_KINDS)
  kind!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  value!: string;
}

export class ResolveCustomerDto {
  @IsString()
  @IsIn(CONTACT_KINDS)
  kind!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  value!: string;

  /**
   * Required when a new customer is to be created. Validated as a real name so a
   * phone number can never end up as a customer's name — the failure mode that
   * fills a CRM with customers called "9876543210".
   */
  @IsOptional()
  @IsString()
  @IsRealName()
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @IsString()
  storeId?: string;

  @IsOptional()
  @IsBoolean()
  createIfMissing?: boolean;
}

export class LinkContactDto {
  @IsString()
  @IsIn(CONTACT_KINDS)
  kind!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  value!: string;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class RecordInteractionDto {
  @IsString()
  @IsIn(INTERACTION_KINDS)
  kind!: string;

  @IsOptional()
  @IsString()
  partyId?: string;

  @IsOptional()
  @IsString()
  leadId?: string;

  @IsOptional()
  @IsString()
  productId?: string;

  /** Free text so an item not yet in the catalogue is still recorded, not lost. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  sku?: string;

  @IsOptional()
  @IsString()
  storeId?: string;

  @IsOptional()
  @IsString()
  @IsIn(['store', 'web', 'whatsapp', 'instagram', 'phone'])
  channel?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  quantity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class ReplyDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  body?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  mediaUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  mediaType?: string;

  /** As returned by POST :id/attachments. The customer never sees it on an image. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  mediaFilename?: string;
}

export class UpdateConversationDto {
  @IsOptional()
  @IsString()
  @IsIn(['open', 'snoozed', 'closed'])
  status?: string;

  @IsOptional()
  @IsString()
  @IsIn(['ai', 'human', 'unassigned'])
  handling?: string;

  /*
   * `assignedUserId` is DELIBERATELY not here.
   *
   * This route accepted it while validating only that the person belonged to the
   * organisation — no store-membership check and no role gate — which is exactly
   * the hole `POST :id/assign` exists to close. Leaving both doors open made the
   * rank required on `assign` decorative: anyone could hand a Hyderabad thread to
   * a Mumbai salesperson through here instead.
   *
   * Ownership changes go through `assign()`, which is the only place that checks
   * the destination and the assignee together. With `forbidNonWhitelisted`, a
   * client that still sends it gets a 400 rather than a silent no-op.
   */

  @IsOptional()
  @IsString()
  @MaxLength(500)
  handoffReason?: string;

  @IsOptional()
  @IsString()
  partyId?: string;
}

export class CreatePipelineDto {
  @IsString()
  @Matches(SLUG, { message: 'code must be lowercase letters, digits and underscores' })
  @MaxLength(50)
  code!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @IsIn(['lead'])
  entity?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpsertStageDto {
  @IsString()
  @Matches(SLUG, { message: 'code must be lowercase letters, digits and underscores' })
  @MaxLength(50)
  code!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;

  @IsOptional()
  @IsString()
  @IsIn(['open', 'won', 'lost'])
  outcome?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  systemValue?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  probability?: number;
}

export class RejectMergeDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class BackfillIdentityDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5000)
  limit?: number;
}

/**
 * The kinds a note about a customer may be.
 *
 * Exported because `notesFor` validates the `kind` query filter against it:
 * one vocabulary, or the filter and the writes could disagree about what a
 * 'call' is spelled like.
 */
export const NOTE_KINDS = ['note', 'call', 'visit', 'whatsapp'];

/**
 * The stated date of the event is one somebody could actually have lived
 * through — neither in the future nor before this business kept records.
 *
 * Server-side and not only in the form, because the form is the one layer a
 * client can skip: the date is what makes a logged call auditable, and a call
 * dated next Tuesday is not a record of anything. Nor is one dated 1899 —
 * that was accepted, and it writes an `ActivityEvent` at that instant, which
 * then sits at the bottom of the customer's timeline for ever and drags any
 * "earliest contact" answer back a century. The rule itself lives in
 * call-note.ts — see `isStatedCallDateAllowed` for why the upper bound is
 * stated in calendar days rather than as `> Date.now()`, and for where the
 * floor comes from.
 */
function IsNotFutureDate(options?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isNotFutureDate',
      target: object.constructor,
      propertyName,
      options: {
        message: `must be a real date between ${CALL_DATE_FLOOR} and today`,
        ...options,
      },
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string') return false;
          return isStatedCallDateAllowed(new Date(value), new Date());
        },
      },
    });
  };
}

/**
 * The day a NEXT call is booked for is one somebody could still make it on.
 *
 * The mirror of `IsNotFutureDate` above, and it has to be its own decorator
 * rather than a reuse: a call that has happened may not be dated tomorrow, and
 * a call that is owed may not be dated yesterday. Booking one into the past
 * creates a task born overdue — it arrives in the Calls Due queue already red,
 * under a heading the caller never asked for — and booking one two centuries
 * out (`2206` for `2026`, one keystroke) creates a task no queue will ever
 * surface and nobody will ever find. See `isNextCallDateAllowed`.
 */
function IsBookableDate(options?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isBookableDate',
      target: object.constructor,
      propertyName,
      options: {
        message: `must be today or a day within the next ${NEXT_CALL_HORIZON_DAYS} days`,
        ...options,
      },
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string') return false;
          return isNextCallDateAllowed(new Date(value), new Date());
        },
      },
    });
  };
}

/**
 * Call fields belong to a call.
 *
 * A direction on a WhatsApp note or a disposition on a visit would be a column
 * nothing can read back meaningfully, and `party-history` and any later call
 * report would have to guess which kinds to trust. Refused at the door with a
 * 400 that names the field, rather than written and quietly ignored.
 */
function OnlyOnCallKind(options?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'onlyOnCallKind',
      target: object.constructor,
      propertyName,
      options: { message: `only applies to a note of kind '${CALL_NOTE_KIND}'`, ...options },
      validator: {
        validate(value: unknown, args) {
          if (value === undefined || value === null) return true;
          return (args?.object as { kind?: string })?.kind === CALL_NOTE_KIND;
        },
      },
    });
  };
}

/**
 * A note about a customer — and, with `kind: 'call'`, a logged phone call.
 *
 * `kind` reuses the lead note's own vocabulary rather than introducing a second
 * one: a visit logged against a person and a visit logged against a lead are the
 * same event, and two spellings of it would split every later report.
 *
 * `occurredAt` is what the client asked for ("a manager can put date of call").
 * Optional on every kind, because a note typed about today needs no date and the
 * thousands already written carry none — see LeadNote.occurredAt.
 */
export class CreateCustomerNoteDto {
  /*
   * `@Matches(/\S/)` beside `@MinLength(1)`, because a remark is REQUIRED and a
   * space satisfies a length check. A call row whose text is "   " is a call
   * nobody can read back, which is worse than no row at all — the manager
   * believes it was written up.
   */
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Matches(/\S/, { message: 'text must say something' })
  text!: string;

  @IsOptional()
  @IsIn(NOTE_KINDS)
  kind?: string;

  /**
   * When the call (or visit) actually happened. ISO 8601; the form sends a plain
   * `YYYY-MM-DD` and defaults it to today.
   */
  @IsOptional()
  @IsISO8601()
  @IsNotFutureDate()
  occurredAt?: string;

  @IsOptional()
  @IsIn(CALL_DIRECTIONS)
  @OnlyOnCallKind()
  callDirection?: string;

  /**
   * What the call came to, in the tenant's own words. Free text for the reason
   * `LogCallDto.disposition` gives: the vocabulary is a tenant decision, and an
   * enum would need a migration per customer.
   */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  @OnlyOnCallKind()
  callDisposition?: string;

  /**
   * Book the next call, in the same gesture. `YYYY-MM-DD`, and opt-in.
   *
   * ## Why this is on the note and not a second request
   *
   * "I rang her, she asked me to try again Thursday" is ONE decision. Split
   * across two requests it is a decision an agent can make and then fail to
   * record — which is exactly how a follow-up queue rots, and is the reason
   * `CallingService.logCall` already takes the task's own next step in the same
   * body. The customer screen had no equivalent at all: a call logged there
   * created nothing, so the loop ended at the record.
   *
   * ## Why it may never be inferred
   *
   * Absent means "no next call was booked", and it has to keep meaning that. A
   * default date applied server-side would put a task into somebody's Calls Due
   * queue that nobody asked for, and the agent who logged the call would never
   * see it. The server books only what it was sent.
   *
   * The form is the "Book the next call" block at the foot of the Callings
   * dialog (`frontend/src/components/crm/callings-section.tsx`). Its tick starts
   * ON for the outcomes that usually owe one — the client-side mirror of
   * `outcomeBooksNextCall`, which exists because the tick has to move the
   * instant a chip is tapped — and the person can untick it. The DATE box opens
   * EMPTY and Save waits with a reason until she picks a day: a default of
   * "tomorrow" would be an interval, and an outcome-to-interval table is
   * per-tenant configuration (see `CallOutcome.booksNextCall`). So the tick is a
   * question and this field only ever carries her answer.
   */
  @IsOptional()
  @IsISO8601()
  @IsBookableDate()
  @OnlyOnCallKind()
  nextCallOn?: string;
}

/**
 * Fix a mistyped call or note.
 *
 * Only the three things a person can get wrong when writing one up: what was
 * said, when it happened, and how it went. The kind is NOT editable — a note
 * turning into a call afterwards would move an event onto the timeline under a
 * type no report counted it under, and re-logging it is one click.
 *
 * Because `kind` cannot be sent here, `OnlyOnCallKind` has nothing to read; the
 * service refuses a call field on a note that is not a call instead.
 */
export class UpdateCustomerNoteDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Matches(/\S/, { message: 'text must say something' })
  text?: string;

  /*
   * Explicitly nullable, like the direction below and for the same reason: a
   * correction that cannot REMOVE a wrong value is only half an edit. A date
   * typed by mistake onto a note that genuinely has none was permanent, and the
   * note then claimed a stated call date nobody ever stated — the `dateStated`
   * distinction defeated from the other side. `null` clears it; omitting the
   * field leaves it alone.
   */
  @IsOptional()
  @ValidateIf((o) => o.occurredAt !== null)
  @IsISO8601()
  @IsNotFutureDate()
  occurredAt?: string | null;

  /*
   * Explicitly nullable, unlike on the create: a correction that cannot REMOVE
   * a wrong direction is only half an edit, and "we called them" left standing
   * on a call they made to us is the kind of small untruth a report later adds
   * up. `null` clears it; omitting the field leaves it alone.
   */
  @IsOptional()
  @ValidateIf((o) => o.callDirection !== null)
  @IsIn(CALL_DIRECTIONS)
  callDirection?: string | null;

  /** An empty string clears it, which is why there is no `@MinLength` here. */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  callDisposition?: string;
}
