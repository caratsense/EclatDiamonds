-- Manual call logging under notes (3 Dec).
--
-- The client: "add an option under notes where manager can put date of call,
-- and when I open customer data I can see it under past conversations." The
-- date she means is the date the CALL happened, which is almost never the
-- moment the row is typed — Monday's call gets written up on Wednesday.
--
-- Stored on LeadNote with kind='call' rather than as a CallLog, because a
-- CallLog is a telephony record: it carries a provider, a duration, a
-- disposition and the two numbers, and writing one from a free-text remark
-- would put a row shaped like measured evidence into the call reports with
-- nothing behind it. A manual remark is a note; `kind='call'` was already in
-- both DTOs' vocabulary, and this gives it the one field it was missing.
--
-- `occurredAt` is nullable and backfill-free: NULL means nobody stated a date,
-- which is true of every note written before this migration. Readers take
-- `occurredAt ?? createdAt`, so the existing notes list is unchanged. It is
-- deliberately NOT a rewrite of `createdAt` — that column must keep meaning
-- "when this was typed", which is the only part of the record the author
-- cannot move.
--
-- `callDirection` / `callDisposition` are NULL on every kind but 'call'. They
-- are prefixed where `CallLog.direction` / `CallLog.disposition` are not,
-- because this table is generic: a note, a visit and a WhatsApp message all
-- live here and none of them has a direction to state.
ALTER TABLE "LeadNote" ADD COLUMN "occurredAt" TIMESTAMP(3);
ALTER TABLE "LeadNote" ADD COLUMN "callDirection" TEXT;
ALTER TABLE "LeadNote" ADD COLUMN "callDisposition" TEXT;

-- "When did we last speak to them?" is now asked on every customer profile
-- open, so it is an indexed question rather than a scan of the person's notes.
CREATE INDEX "LeadNote_partyId_kind_occurredAt_idx" ON "LeadNote"("partyId", "kind", "occurredAt");
