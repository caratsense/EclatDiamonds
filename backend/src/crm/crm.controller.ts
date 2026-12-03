import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

import { AuthUser, CurrentUser } from '../common/auth-user';
import { StoreHeader } from '../common/store-header.decorator';
import { Roles } from '../auth/roles.decorator';
import { ActivityService } from './activity.service';
import { ConversationsService } from './conversations.service';
import { Customer360Service } from './customer360.service';
import { IdentityService, ContactKind } from './identity.service';
import { PipelinesService } from './pipelines.service';
import {
  BackfillIdentityDto,
  CreateCustomerNoteDto,
  CreatePipelineDto,
  LinkContactDto,
  LookupCustomerDto,
  RecordInteractionDto,
  RejectMergeDto,
  ReplyDto,
  ResolveCustomerDto,
  UpdateConversationDto,
  UpdateCustomerNoteDto,
  UpsertStageDto,
} from './dto/crm.dto';

/**
 * Customer 360 + identity (Phase A3).
 *
 * `/crm/customers/lookup` is the showroom entry point: a salesperson types a
 * phone number and finds out who walked in, before anything is created.
 */
@Controller('crm/customers')
export class CrmCustomersController {
  constructor(
    private readonly customers: Customer360Service,
    private readonly identity: IdentityService,
    private readonly activity: ActivityService,
  ) {}

  /** Read-only "who is this?" — never creates a customer. */
  @Post('lookup')
  lookup(@CurrentUser() user: AuthUser, @Body() body: LookupCustomerDto) {
    return this.customers.lookup(user, body.kind, body.value);
  }

  /** Find or (optionally) create. `createIfMissing` must be asked for explicitly. */
  @Post('resolve')
  resolve(@CurrentUser() user: AuthUser, @Body() body: ResolveCustomerDto) {
    return this.identity.resolve(
      user,
      { kind: body.kind as ContactKind, value: body.value, name: body.name, storeId: body.storeId },
      { createIfMissing: body.createIfMissing ?? false },
    );
  }

  @Get(':id')
  profile(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.customers.profile(user, id);
  }

  @Get(':id/timeline')
  timeline(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
    @Query('types') types?: string,
  ) {
    return this.activity.timelineForParty(user, id, {
      limit: limit ? Number(limit) : undefined,
      cursor,
      types: types ? types.split(',').filter(Boolean) : undefined,
    });
  }

  /**
   * What the branch makes of this customer.
   *
   * Includes notes left on any of their leads, so this is the whole picture and
   * not only the notes somebody happened to write from this screen.
   *
   * `kind=call` is how the Callings card asks for the calls and nothing else.
   * Filtered in the database rather than by the caller, because the page limit
   * has to apply to the rows that were asked for — see `notesFor` for the
   * "No calls logged" a customer with sixty newer notes used to get.
   */
  @Get(':id/notes')
  notes(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('limit') limit?: string,
    @Query('kind') kind?: string,
  ) {
    return this.customers.notesFor(user, id, limit ? Number(limit) : undefined, kind);
  }

  /**
   * Write a note, or — with `kind: 'call'` — log a call that has already
   * happened, on the date it happened.
   *
   * No `@Roles()`, deliberately. The client said "where manager can put date of
   * call", but a salesperson already logs a call on a lead through
   * `POST /leads/:id/activities` with no rank required, and narrowing this one
   * would make the same act legal on an opportunity and illegal on the person
   * it was made to. Scope comes from the customer instead: `readableParty` lets
   * a salesperson log against their own book of work and nobody else's.
   */
  @Post(':id/notes')
  addNote(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: CreateCustomerNoteDto,
  ) {
    return this.customers.addNote(user, id, {
      text: body.text,
      kind: body.kind ?? 'note',
      // Parsed here rather than in the DTO: the DTO's job is to refuse a date
      // that cannot be true, and it has already done it.
      occurredAt: body.occurredAt ? new Date(body.occurredAt) : null,
      callDirection: body.callDirection ?? null,
      callDisposition: body.callDisposition ?? null,
      // Absent means no next call was booked, and it has to keep meaning that —
      // the DTO's own comment says why nothing here may default it.
      nextCallOn: body.nextCallOn ? new Date(body.nextCallOn) : null,
    });
  }

  /**
   * Correct a mistyped call or note.
   *
   * Addressed through the customer, not by note id alone, so the same
   * reachability rule that governs reading one governs changing it. The author
   * may fix their own; a store manager and above may fix a colleague's.
   */
  @Patch(':id/notes/:noteId')
  updateNote(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('noteId') noteId: string,
    @Body() body: UpdateCustomerNoteDto,
  ) {
    return this.customers.updateNote(user, id, noteId, {
      text: body.text,
      // Three states, not two. `undefined` leaves the stated date alone, a date
      // sets it, and an explicit `null` CLEARS it — a date typed onto a note
      // that genuinely has none is otherwise permanent, and the note goes on
      // claiming a stated call date nobody ever stated. `body.occurredAt ? …`
      // collapsed null into "leave alone", which is the same mistake
      // `callDirection` below carries a comment about.
      occurredAt:
        body.occurredAt === undefined
          ? undefined
          : body.occurredAt === null
            ? null
            : new Date(body.occurredAt),
      // `null` is a real value here (clear the direction), so `?? undefined`
      // would be wrong: it would collapse "remove this" into "leave it alone".
      callDirection: body.callDirection,
      callDisposition: body.callDisposition,
    });
  }

  /** Remove a call or note that should never have been written. */
  @Delete(':id/notes/:noteId')
  deleteNote(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('noteId') noteId: string,
  ) {
    return this.customers.deleteNote(user, id, noteId);
  }

  @Get(':id/contacts')
  contacts(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.identity.contactPointsFor(user, id);
  }

  @Post(':id/contacts')
  link(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: LinkContactDto) {
    return this.identity.link(user, id, {
      kind: body.kind as ContactKind,
      value: body.value,
      isPrimary: body.isPrimary,
    });
  }

  @Delete('contacts/:contactPointId')
  unlink(@CurrentUser() user: AuthUser, @Param('contactPointId') contactPointId: string) {
    return this.identity.unlink(user, contactPointId);
  }

  /** Record product interest — the showroom "she tried this on". */
  @Post('interactions')
  interaction(@CurrentUser() user: AuthUser, @Body() body: RecordInteractionDto) {
    return this.customers.recordInteraction(user, body);
  }
}

/** Identity housekeeping — head office only, because it spans the whole tenant. */
@Roles('head_office')
@Controller('crm/identity')
export class CrmIdentityController {
  constructor(private readonly identity: IdentityService) {}

  /**
   * Build ContactPoints from the existing Party.phone/email snapshots. Safe to
   * re-run; never reassigns an identity that another customer already holds.
   */
  @Post('backfill')
  backfill(@CurrentUser() user: AuthUser, @Body() body: BackfillIdentityDto) {
    return this.identity.backfillFromParties(user, body.limit ?? 1000);
  }

  @Get('merge-candidates')
  mergeCandidates(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.identity.listMergeCandidates(user, status ?? 'open');
  }

  /** Dismiss a review. Actually merging two customers is not implemented. */
  @Post('merge-candidates/:id/reject')
  reject(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: RejectMergeDto) {
    return this.identity.rejectMergeCandidate(user, id, body.reason);
  }
}

/** The unified inbox (Phase A3). Channel-neutral. */

/*
 * `@IsNotEmpty` on both ids, because "" is not a way of saying "nobody".
 *
 * An empty string satisfied `@IsString()`, was then read as falsy by the
 * service's `if (input.assignedUserId)` guard — so it skipped the
 * store-membership check entirely — and was finally written to the column,
 * where the foreign key rejected it as a 500. Clearing an owner or a branch is
 * spelled `null`, which `@ValidateIf` still lets through; "" now fails at the
 * door with a 400 that says which field was wrong.
 */
export class AssignConversationDto {
  /** null clears the store (returns the thread to the central queue). */
  @IsOptional() @ValidateIf((o) => o.storeId !== null) @IsString() @IsNotEmpty()
  storeId?: string | null;

  /** null unassigns. Explicitly nullable - the old @IsString() made unassigning impossible. */
  @IsOptional() @ValidateIf((o) => o.assignedUserId !== null) @IsString() @IsNotEmpty()
  assignedUserId?: string | null;

  @IsOptional() @IsIn(['ai', 'human', 'unassigned'])
  handling?: string;

  @IsOptional() @IsString() @MaxLength(500)
  reason?: string;
}

export class ConvertConversationDto {
  /** Optional when the thread already has a branch; required when it does not. */
  @IsOptional() @IsString() @IsNotEmpty()
  storeId?: string;

  @IsString() @IsNotEmpty() @MaxLength(280)
  interest!: string;

  /** Lets the salesperson put a real name on a thread that only has a number. */
  @IsOptional() @IsString() @MaxLength(120)
  customerName?: string;
}

export class ResolveRoutingConflictDto {
  @IsIn(['kept_original', 'accepted_proposed', 'manual'])
  decision!: 'kept_original' | 'accepted_proposed' | 'manual';

  @IsOptional() @ValidateIf((o) => o.storeId !== null) @IsString()
  storeId?: string | null;

  @IsOptional() @ValidateIf((o) => o.assignedUserId !== null) @IsString()
  assignedUserId?: string | null;

  /** Only read for the 'manual' decision; validated by assign() like any other. */
  @IsOptional() @IsIn(['ai', 'human', 'unassigned'])
  handling?: string;

  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}

@Controller('crm/conversations')
export class CrmConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('handling') handling?: string,
    @Query('channel') channel?: string,
    @Query('mine') mine?: string,
    @Query('limit') limit?: string,
    @Query('routingReview') routingReview?: string,
    @Query('unidentified') unidentified?: string,
    @StoreHeader() store?: string,
    @Query('partyId') partyId?: string,
    @Query('nonAd') nonAd?: string,
    /** Head office's triage queue: the threads that belong to no branch. */
    @Query('unbranched') unbranched?: string,
    @Query('sourcePlatform') sourcePlatform?: string,
    /** Threads a broadcast started: any of them, or one campaign's. */
    @Query('broadcast') broadcast?: string,
    @Query('campaignId') campaignId?: string,
    /** Id of the last thread already shown; the next page starts below it. */
    @Query('cursor') cursor?: string,
  ) {
    /*
     * Every one of these narrows the caller's own scope; none widens it. The
     * store filter is asserted against their allowed stores in the service, and
     * `nonAd` and `unbranched` are refused there for anyone below head office.
     *
     * The branch comes from `@StoreHeader()`, not a bare `@Query('storeId')`.
     * The store switcher in the top bar sends `X-Store-Id` on every request and
     * this was the one list that only ever read the query string — so picking
     * Mumbai Bandra up there left head office looking at Borivali's inbox as
     * well. The decorator still accepts `?storeId` for callers that pass one.
     */
    return this.conversations.list(user, {
      status,
      handling,
      channel,
      assignedToMe: mine === 'true',
      routingReview: routingReview === 'true',
      unidentified: unidentified === 'true',
      nonAd: nonAd === 'true',
      unbranched: unbranched === 'true',
      storeId: store || undefined,
      partyId: partyId || undefined,
      sourcePlatform: sourcePlatform || undefined,
      broadcast: broadcast === 'true',
      campaignId: campaignId || undefined,
      limit: limit ? Number(limit) : undefined,
      cursor: cursor || undefined,
    });
  }

  /**
   * How many threads are in each queue, for this caller.
   *
   * Takes the same branch as the list does. A badge counting every branch above
   * a list showing one is a screen contradicting itself — the tab says 103 and
   * eight rows are there, and the salesperson believes the list is broken.
   *
   * Declared before `@Get(':id')` deliberately — Nest matches in declaration
   * order, so a route added below it would be swallowed by the id parameter.
   */
  @Get('queues')
  queues(@CurrentUser() user: AuthUser, @StoreHeader() store?: string) {
    return this.conversations.queueCounts(user, store || undefined);
  }

  /**
   * Where this conversation may be handed to, and who there may take it.
   *
   * Declared above `@Get(':id')` for the same reason `queues` is: Nest matches
   * in declaration order, so a route added below would be swallowed by the id
   * parameter and answer "conversation not found" for a word.
   *
   * Narrow by design — a branch name and a person's name, nothing else. A
   * manager transferring an enquiry has to name the destination without being
   * able to read it, which is the whole point of the widening behind it.
   */
  @Get('transfer-targets')
  transferTargets(
    @CurrentUser() user: AuthUser,
    @Query('storeId') storeId?: string,
    @Query('conversationId') conversationId?: string,
  ) {
    return this.conversations.transferTargets(user, storeId || undefined, conversationId || undefined);
  }

  /**
   * 1E - route/assign in one command.
   *
   * Store, owner and handling change together after ONE validation pass, so a
   * conversation can never end up owned by somebody who does not work at the
   * branch it now belongs to.
   *
   * Store manager and above. Reassigning work between branches and people is a
   * supervisory act; a salesperson takes a thread over by replying to it, which
   * is a different thing and stays open to them. The rank is enforced here, on
   * the server — the UI hides the button as a courtesy, not as a control.
   */
  @Roles('store_manager')
  @Post(':id/assign')
  assign(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AssignConversationDto,
  ) {
    return this.conversations.assign(user, id, dto);
  }

  /**
   * Turn an ordinary conversation into a lead, because a person decided it is
   * one. Salesperson and above: the rep reading the thread is exactly who should
   * make this call, unlike reassigning work between branches.
   */
  @Post(':id/convert-to-lead')
  convertToLead(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ConvertConversationDto,
  ) {
    return this.conversations.convertToLead(user, id, dto);
  }

  /**
   * Routing conflicts the caller may see.
   *
   * `state` is open | resolved | all (default open). A conversation's detail
   * panel asks for `all` on purpose: a resolved conflict is the record of a
   * decision a person made, and it stays readable after it is answered.
   */
  // Management information: store manager and above, never a salesperson.
  @Roles('store_manager')
  @Get('routing-conflicts')
  routingConflicts(
    @CurrentUser() user: AuthUser,
    @Query('state') state?: string,
    @Query('conversationId') conversationId?: string,
  ) {
    return this.conversations.routingConflicts(user, {
      state: state === 'resolved' || state === 'all' ? state : 'open',
      conversationId: conversationId || undefined,
    });
  }

  /** 1B - decide a routing conflict. Store managers and above. */
  @Roles('store_manager', 'head_office')
  @Post('routing-conflicts/:conflictId/resolve')
  resolveRoutingConflict(
    @CurrentUser() user: AuthUser,
    @Param('conflictId') conflictId: string,
    @Body() dto: ResolveRoutingConflictDto,
  ) {
    return this.conversations.resolveRoutingConflict(user, conflictId, dto);
  }

  @Get(':id')
  thread(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('limit') limit?: string) {
    return this.conversations.thread(user, id, limit ? Number(limit) : 100);
  }

  /**
   * An attachment a customer sent, read back for somebody allowed to see it.
   *
   * Served through the API rather than from a public URL because the bytes are
   * the customer's: usually a photograph of a ring they own, sometimes of
   * themselves wearing it. `mediaFor` re-checks the caller against the same
   * visibility rule that governs opening the thread, so a link pasted into a
   * group chat is worth nothing to anyone outside the business.
   */
  @Get(':id/media/:messageId')
  @Header('Cache-Control', 'private, max-age=300')
  async media(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('messageId') messageId: string,
    @Res() res: Response,
  ) {
    const found = await this.conversations.mediaFor(user, id, messageId);
    res.setHeader('Content-Type', found.contentType);
    // Never an attachment download, and never sniffed into something else.
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(found.buffer);
  }

  /**
   * Put a photograph into private storage so the next reply can carry it.
   *
   * Two steps rather than one multipart reply, because the bytes and the words
   * are written at different moments: a salesperson picks the photo, sees it,
   * then types the sentence that goes with it.
   *
   * The returned key is the ONLY key `queueOutbound` will attach — it is
   * namespaced to this conversation and checked there. The attachment
   * instruction was documented as never coming from a request body, precisely
   * so a caller could not name another record's document, and that holds: what
   * comes back names something they just uploaded here.
   */
  @Post(':id/attachments')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 2, parts: 3 },
    }),
  )
  attach(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @UploadedFile() file?: { buffer?: Buffer; originalname?: string; mimetype?: string },
  ) {
    return this.conversations.storeAttachment(user, id, file);
  }

  /** Saves the reply and marks it queued — see ConversationsService.queueOutbound. */
  @Post(':id/messages')
  reply(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: ReplyDto) {
    return this.conversations.queueOutbound(user, id, body);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: UpdateConversationDto,
  ) {
    return this.conversations.update(user, id, body);
  }
}

/** Configurable funnels. Reads open to all; writes head office only. */
@Controller('crm/pipelines')
export class CrmPipelinesController {
  constructor(private readonly pipelines: PipelinesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('entity') entity?: string) {
    return this.pipelines.list(user, entity ?? 'lead');
  }

  @Roles('head_office')
  @Post('ensure-default')
  ensureDefault(@CurrentUser() user: AuthUser) {
    return this.pipelines.ensureDefault(user);
  }

  @Roles('head_office')
  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: CreatePipelineDto) {
    return this.pipelines.createPipeline(user, body);
  }

  @Roles('head_office')
  @Post(':id/stages')
  upsertStage(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: UpsertStageDto,
  ) {
    return this.pipelines.upsertStage(user, id, body);
  }

  @Roles('head_office')
  @Delete('stages/:stageId')
  deactivateStage(@CurrentUser() user: AuthUser, @Param('stageId') stageId: string) {
    return this.pipelines.deactivateStage(user, stageId);
  }
}

/** The organisation-wide activity feed. */
@Controller('crm/activity')
export class CrmActivityController {
  constructor(private readonly activity: ActivityService) {}

  @Get()
  feed(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
    @Query('types') types?: string,
    @StoreHeader() store?: string,
    @Query('since') since?: string,
  ) {
    const parsedSince = since ? new Date(since) : undefined;
    return this.activity.feed(user, {
      limit: limit ? Number(limit) : undefined,
      types: types ? types.split(',').filter(Boolean) : undefined,
      storeId: store || undefined,
      since: parsedSince && !Number.isNaN(parsedSince.valueOf()) ? parsedSince : undefined,
    });
  }
}
