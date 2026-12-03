import { BadRequestException } from '@nestjs/common';

/**
 * Per-tenant column formats for the exports the client named (21 Nov): the
 * Leads sheet, the NPS sheet, and — since 3 Dec — the Customers sheet.
 *
 * ## Why the tenant chooses at all
 *
 * The client does not read our workbook. She reads her own Master Leads
 * workbook, one tab per store, and reconciles ours against it by eye. Our
 * headings were ours — "Customer", "Created", "Value" — so every download needed
 * re-ordering and re-titling by hand before it could sit beside hers. The format
 * is therefore hers to declare, down to the spelling: her sheet says
 * "Product Catergory" and "Purchase Ocassion", and a column titled
 * "Product Category" is a column she has to go and rename.
 *
 * ## Why the catalogue is a constant and not free text
 *
 * A chooser that offers a column the export cannot fill produces a workbook with
 * a heading and nothing under it — and nobody finds out until the file is on
 * somebody else's desk. Every entry below is a field the builder genuinely
 * writes, and `sanitiseExportFormat` refuses anything that is not in the list.
 * Adding a column to a chooser means adding it to the builder first.
 */

/** The key this lives under in `Organisation.settings`. */
export const EXPORT_FORMATS_SETTINGS_KEY = 'exportFormats';

/** The exports a tenant may re-shape. Each one the client asked for by name. */
export const EXPORT_FORMAT_KINDS = ['leads', 'nps', 'customers'] as const;
export type ExportFormatKind = (typeof EXPORT_FORMAT_KINDS)[number];

/** One column: which field fills it, and what the tenant calls it. */
export interface ExportColumnFormat {
  field: string;
  header: string;
}

/**
 * A whole shape offered in one click, as an alternative to the shipped default.
 *
 * It exists because the Customers sheet has two honest answers to "what should
 * be in it" and they are far apart: a phone list, and the twenty-six columns of
 * the client's Daily Walkin Reporting workbook. Making the second one the
 * default would re-shape what every other tenant downloads tomorrow; making it
 * reachable only by ticking twenty-six boxes in order is the hand work this
 * whole feature exists to remove.
 *
 * A preset is NOT a second stored format. Applying one writes it through the
 * ordinary save path, so there is still exactly one format per kind per tenant
 * and `isDefault` still means what it says. If named formats are ever genuinely
 * wanted, the cheap version is a map under the same settings key — not this.
 */
export interface ExportFormatPreset {
  /** What to call the button. */
  name: string;
  /** Which of their sheets this matches, so nobody applies it blind. */
  note: string;
  columns: readonly ExportColumnFormat[];
}

/** One column the export can produce, as offered in the chooser. */
export interface ExportFieldSpec {
  field: string;
  /** Our own name for it, so the chooser is readable before anything is renamed. */
  label: string;
  /** What actually fills it. Shown in the chooser; prevents a wrong pick. */
  note: string;
  /** Column width, so the common case needs no resizing in Excel. */
  width: number;
}

/** Longest header we will write. Excel itself has no limit; a person does. */
const HEADER_MAX = 120;
/** A sheet past this many columns is not a sheet anybody reads. */
const COLUMNS_MAX = 60;

// ===================================================================== leads

/**
 * Every column the lead export can fill.
 *
 * The walk-in ones were added for the client's format: her sheet asks for the
 * customer type, product category and occasion that the WALK-IN REGISTER
 * records, so those read through the lead's most recent visit rather than off
 * the lead itself. A lead with no visit leaves them blank, which is the honest
 * answer — not "N/A", which reads as an answer somebody gave.
 */
export const LEAD_EXPORT_FIELDS: readonly ExportFieldSpec[] = [
  { field: 'serial', label: 'Row number', note: 'Counts 1, 2, 3 down the sheet.', width: 7 },
  { field: 'customerName', label: 'Customer', note: 'The name on the lead.', width: 26 },
  { field: 'phone', label: 'Phone', note: 'Blank if nobody captured a number.', width: 16 },
  { field: 'ref', label: 'Lead ref', note: 'Our reference for the lead.', width: 14 },
  { field: 'store', label: 'Store', note: 'The branch the lead belongs to.', width: 20 },
  {
    field: 'storeVisited',
    label: 'Store visited',
    note: 'The branch of their most recent walk-in. Blank if they never came in.',
    width: 20,
  },
  { field: 'owner', label: 'Salesperson', note: 'Who owns the lead.', width: 20 },
  {
    field: 'source',
    label: 'Source',
    note: 'Where the lead came from — walk-in, website, Meta ads.',
    width: 14,
  },
  {
    field: 'campaign',
    label: 'Campaign',
    note: 'The ad campaign. Blank for a lead that did not come from an ad.',
    width: 26,
  },
  { field: 'adId', label: 'Ad ID', note: 'Meta’s id for the ad. Blank for a walk-in.', width: 20 },
  {
    field: 'channel',
    label: 'Transaction channel',
    note: 'Website or Store, read from the source. Blank when the source does not say where the sale happened.',
    width: 20,
  },
  { field: 'location', label: 'Location (city)', note: 'The city on the lead.', width: 18 },
  {
    field: 'customerType',
    label: 'Customer type',
    note: 'New or repeat, as recorded on their most recent walk-in.',
    width: 14,
  },
  {
    field: 'productCategory',
    label: 'Product category',
    note: 'The category recorded on their most recent walk-in.',
    width: 18,
  },
  {
    field: 'interest',
    label: 'Product interested in',
    note: 'What the lead asked about.',
    width: 24,
  },
  {
    field: 'occasion',
    label: 'Occasion',
    note: 'The occasion recorded on their most recent walk-in.',
    width: 18,
  },
  { field: 'tags', label: 'Tags', note: 'Every tag on the lead, comma separated.', width: 28 },
  { field: 'stage', label: 'Stage', note: 'Where the lead sits on the board.', width: 14 },
  { field: 'outcome', label: 'Outcome', note: 'open, won or lost.', width: 12 },
  {
    field: 'purchaseStatus',
    label: 'Purchase / Non purchase',
    note: 'Purchase when won, Non-purchase when lost, blank while still open.',
    width: 22,
  },
  { field: 'value', label: 'Value', note: 'The value on the lead, whatever its outcome.', width: 14 },
  {
    field: 'salesValue',
    label: 'Sales value',
    note: 'The same amount, but only on a lead that was WON — so a column of these sums to real sales.',
    width: 14,
  },
  { field: 'createdAt', label: 'Date in', note: 'The day the lead arrived.', width: 12 },
  {
    field: 'saleDate',
    label: 'Sale date',
    note: 'The day a won lead closed. Blank unless it was won.',
    width: 12,
  },
  {
    field: 'lastActivity',
    label: 'Last activity',
    note: 'The last time anything happened on the lead.',
    width: 12,
  },
  {
    field: 'nextFollowUp',
    label: 'Next follow-up',
    note: 'The next follow-up still outstanding.',
    width: 14,
  },
  { field: 'visitCount', label: 'Visits', note: 'How many times they have walked in.', width: 8 },
  { field: 'remarks', label: 'Remarks', note: 'The most recent note on the lead.', width: 34 },
];

/**
 * The client's own Master Leads shape — her 20 columns, her order, her spelling.
 *
 * "Catergory" and "Ocassion" are typed exactly as her workbook has them. They
 * are not typos to fix: a heading that does not match hers is a heading somebody
 * renames by hand on every download, which is the work this feature removes.
 */
export const DEFAULT_LEAD_FORMAT: readonly ExportColumnFormat[] = [
  { field: 'serial', header: 'No.' },
  { field: 'createdAt', header: 'Date' },
  { field: 'customerName', header: 'Customer Name' },
  { field: 'phone', header: 'Contact No (Lead)' },
  { field: 'location', header: 'Location (City)' },
  { field: 'customerType', header: 'Customer Type' },
  { field: 'productCategory', header: 'Product Catergory' },
  { field: 'interest', header: 'Product Interested in' },
  { field: 'storeVisited', header: 'Store Visited' },
  { field: 'purchaseStatus', header: 'Status (Purchase / Non purchase)' },
  { field: 'value', header: 'Value of Purchase Made' },
  { field: 'source', header: 'Lead Source 1' },
  { field: 'campaign', header: 'Lead Source 2' },
  { field: 'store', header: 'Store Name' },
  { field: 'owner', header: 'Salesperson Name' },
  { field: 'salesValue', header: 'Sales Rs' },
  { field: 'saleDate', header: 'Sale Date' },
  { field: 'channel', header: 'Transaction channel (Website, Store)' },
  { field: 'remarks', header: 'Remarks' },
  { field: 'occasion', header: 'Purchase Ocassion' },
];

// ======================================================================= nps

/**
 * Every column the NPS Responses sheet can fill.
 *
 * The first twelve are the client's form, stored one-to-one in `NpsResponse` —
 * which is why the default below can be her tab exactly. The rest are ours:
 * whether we managed to tie the submission to a customer, and the visit it
 * belongs to.
 */
export const NPS_EXPORT_FIELDS: readonly ExportFieldSpec[] = [
  { field: 'submittedAt', label: 'Submitted', note: 'When the customer sent the form.', width: 18 },
  { field: 'rawName', label: 'Name', note: 'The name the customer typed, untouched.', width: 22 },
  {
    field: 'rawNumber',
    label: 'Number',
    note: 'The number the customer typed, untouched.',
    width: 15,
  },
  { field: 'firstPurchase', label: 'First purchase?', note: 'Their answer, in their words.', width: 30 },
  {
    field: 'recommendAnswer',
    label: 'Would recommend',
    note: 'Their answer, in their words.',
    width: 34,
  },
  { field: 'visitPurpose', label: 'Purpose of visit', note: 'Their answer, in their words.', width: 30 },
  { field: 'likedMost', label: 'Liked most', note: 'Their answer, in their words.', width: 34 },
  { field: 'couldImprove', label: 'Could improve', note: 'Their answer, in their words.', width: 34 },
  { field: 'notFound', label: 'Not found in store', note: 'Their answer, in their words.', width: 34 },
  { field: 'heardAboutUs', label: 'Heard about us', note: 'Their answer, in their words.', width: 28 },
  {
    field: 'followsSocial',
    label: 'Follows on social',
    note: 'Their answer, in their words.',
    width: 28,
  },
  { field: 'concerns', label: 'Concerns', note: 'Their answer, in their words.', width: 34 },
  {
    field: 'score',
    label: 'Score',
    note: 'The 0-10 score read out of their recommend answer. Blank when it did not read as a number.',
    width: 8,
  },
  {
    field: 'matchState',
    label: 'Match',
    note: 'Whether we tied the submission to a customer.',
    width: 12,
  },
  { field: 'matchNote', label: 'Match note', note: 'Why it matched, or why it could not.', width: 40 },
  {
    field: 'customer',
    label: 'Customer',
    note: 'The customer it was tied to. Blank when unmatched.',
    width: 24,
  },
  {
    field: 'store',
    label: 'Store',
    note: 'The branch of the visit it was tied to. Blank when unmatched.',
    width: 20,
  },
  {
    field: 'visitAt',
    label: 'Visit date',
    note: 'The visit it was tied to. Blank when unmatched.',
    width: 16,
  },
];

/**
 * The client's NPS Responses tab, question for question.
 *
 * Her headings ARE the questions — the full sentence, not a short label — because
 * her sheet is the Google Form's own output. Shortening them would make our file
 * stop lining up with hers.
 *
 * Match and Match note are ours and are kept on the end: they are the only
 * columns that explain a blank customer, and they have shipped since the sheet
 * existed, so dropping them from the default would quietly remove a column
 * people already read.
 */
export const DEFAULT_NPS_FORMAT: readonly ExportColumnFormat[] = [
  { field: 'submittedAt', header: 'Timestamp' },
  { field: 'rawName', header: 'Name' },
  { field: 'rawNumber', header: 'Number' },
  { field: 'firstPurchase', header: 'Is this your first purchase with Nibhana?' },
  {
    field: 'recommendAnswer',
    header: 'How likely are you to recommend Nibhana to your friends and family?',
  },
  { field: 'visitPurpose', header: 'What was the purpose of your visit?' },
  { field: 'likedMost', header: 'What is the one thing you liked about our products and services?' },
  {
    field: 'couldImprove',
    header: 'What is the one thing we could improve to serve you better next time?',
  },
  {
    field: 'notFound',
    header: 'Was there any product you were searching for but didn’t find in our store?',
  },
  { field: 'heardAboutUs', header: 'How did you come to know about us?' },
  { field: 'followsSocial', header: 'Do you follow our brand on social media?' },
  { field: 'concerns', header: 'Kindly share your concerns or suggestions, if any' },
  { field: 'matchState', header: 'Match' },
  { field: 'matchNote', header: 'Match note' },
];

// ================================================================= customers

/**
 * Every column the Customers sheet can fill.
 *
 * ## What was wrong with it
 *
 * The customer download carried seven columns — Name, Phone, Email, City,
 * Birthday, Anniversary, Added — and on the live database Email and City are
 * almost entirely empty, so in practice it was a phone list with two birthdays
 * on it. The client's complaint (2 Dec) was not that it was wrong but that it
 * was thin: she reconciles it against her Daily Walkin Reporting workbook,
 * whose "Walkin Register Answers" tab asks twenty-seven questions about each
 * person, and ours answered four of them.
 *
 * ## Where each column comes from, and why that matters
 *
 * A customer is not a visit, a thread or a bill — they are the person all three
 * hang off, and a column that collapses several of those into one number would
 * be the easiest thing here to get quietly wrong. So:
 *
 * - The register's answers (type, source, occasion, category, budget, the
 *   scheme and referral columns, both NPS dates) are read off their MOST RECENT
 *   walk-in, the same rule the leads sheet already uses. Blank when they have
 *   never been in, because the register is the only place those are asked.
 * - Google review taken is folded across EVERY visit, not just the latest: a
 *   review given on their first visit has not stopped having happened. It keeps
 *   the register's three states — blank is "nobody recorded an answer", which
 *   is not NO.
 * - The conversation columns are WhatsApp and the inbox. "Last contact" is the
 *   later of that and their last logged call, and says so, because a column
 *   named for contact in general that ignored the phone would overstate silence.
 * - The sales columns count only uncancelled `sale` documents — not proformas,
 *   not returns — so a value column adds up to money that came in.
 * - "Purchased a product" is asked in two places and answered in two columns.
 *   `visitOutcomePurchased` is the REGISTER's answer, read off the outcome of
 *   their most recent walk-in; `purchased` is "Bill on record", read off linked
 *   bills of any age. They disagree in both directions — a cash sale under an
 *   unmatched name has no bill, and a bill from May is not a sale on last
 *   week's visit — so neither is allowed to wear the other's heading.
 * - Stage, source and campaign belong to a LEAD, and a customer can have
 *   several. The rule is their most recent OPEN enquiry, else their most recent
 *   enquiry of any kind, and each note says so.
 *
 * Nothing here is inferred. Where there is no record the cell is empty, which is
 * the honest answer — never "N/A", and never a 0 that reads as a measurement
 * somebody took.
 */
export const CUSTOMER_EXPORT_FIELDS: readonly ExportFieldSpec[] = [
  // ── who they are ──────────────────────────────────────────────────────────
  { field: 'name', label: 'Customer', note: 'The name on the customer record.', width: 26 },
  { field: 'phone', label: 'Mobile number', note: 'Blank if nobody captured a number.', width: 16 },
  {
    field: 'email',
    label: 'Email',
    note: 'Blank for most customers — almost nobody gives one at the counter.',
    width: 26,
  },
  { field: 'city', label: 'City', note: 'The city on the customer record.', width: 16 },
  {
    field: 'customerType',
    label: 'Customer type',
    note: 'New or repeat, as recorded on their most recent walk-in. Blank if they never came in.',
    width: 14,
  },
  { field: 'birthday', label: 'Birthday', note: 'Blank unless somebody asked for it.', width: 12 },
  {
    field: 'anniversary',
    label: 'Anniversary',
    note: 'Blank unless somebody asked for it.',
    width: 12,
  },
  {
    field: 'createdAt',
    label: 'Added',
    note: 'The day they entered the directory — the date this download’s range filters on.',
    width: 12,
  },

  // ── which branch, and whose customer ──────────────────────────────────────
  {
    field: 'store',
    label: 'Branch',
    note: 'The branch the customer belongs to. Blank for a customer head office has not yet handed to a shop.',
    width: 20,
  },
  {
    field: 'storeVisited',
    label: 'Store visited',
    note: 'The branch of their most recent walk-in. Blank if they never came in.',
    width: 20,
  },
  {
    field: 'salesperson',
    label: 'Salesperson',
    note: 'Who attended their most recent walk-in. Blank if they never came in.',
    width: 20,
  },

  // ── the enquiry they came in on ───────────────────────────────────────────
  {
    field: 'leadStage',
    label: 'Lead stage',
    note: 'Where their most recent open enquiry sits on the board, or their most recent enquiry if none is open. Blank if they have no enquiry.',
    width: 14,
  },
  {
    field: 'leadSource',
    label: 'Lead source',
    note: 'Where that same enquiry came from — walk-in, website, Meta ads.',
    width: 16,
  },
  {
    field: 'campaign',
    label: 'Campaign',
    note: 'The ad campaign on that enquiry. Blank for a customer who did not come from an ad — never "Organic", which we cannot prove.',
    width: 26,
  },
  {
    field: 'tags',
    label: 'Tags',
    note: 'Every tag on the customer, comma separated.',
    width: 28,
  },

  // ── the conversation ──────────────────────────────────────────────────────
  {
    field: 'lastContactAt',
    label: 'Last contact',
    note: 'The later of their last WhatsApp message and their last logged call. Blank if neither exists.',
    width: 14,
  },
  {
    field: 'lastMessageAt',
    label: 'Last conversation (WhatsApp)',
    note: 'The last message either way in their inbox threads. WhatsApp and the inbox only — a phone call is the next column but one.',
    width: 18,
  },
  {
    field: 'lastInboundAt',
    label: 'Last message from them',
    note: 'The last time THEY wrote, as opposed to us. Blank if they never have.',
    width: 18,
  },
  {
    field: 'lastCallAt',
    label: 'Last call',
    note: 'Their most recent call, including ones a salesperson dialled from their own handset and logged afterwards.',
    width: 14,
  },
  {
    field: 'lastCallDateStated',
    label: 'Last call date stated',
    /*
     * The column the note above needed to be true.
     *
     * "Last call" was read off `CallLog.startedAt`, which `logCall` hardcodes to
     * the moment of the write-up for a manual row — and a call note whose
     * `occurredAt` nobody filled in is dated by when it was typed too. So the
     * sheet has always been able to present a write-up date as a call date, and
     * that is the ONE distinction the whole call-logging feature was built on.
     * YES means somebody stated the day of the call; NO means the date beside it
     * is when it was written up. Blank means there is no call to date.
     */
    note: 'YES when somebody stated the day of that call. NO means the Last call date is only the day it was written up. Blank if they have no logged call.',
    width: 14,
  },
  {
    field: 'lastCallOutcome',
    label: 'Last call outcome',
    /*
     * The commonest result of a call is that nobody answered, and until this
     * column existed the sheet could not tell that from a conversation: both
     * were a date in "Last call". In the tenant's own words where they used
     * their own words, and blank — never "Unknown" — where nobody filled the
     * outcome box in.
     */
    note: 'How their most recent call went, in the words whoever logged it chose. Blank when nobody recorded an outcome.',
    width: 18,
  },
  {
    field: 'callAttempts',
    label: 'Call attempts',
    /*
     * The lead-quality question in one cell: three attempts and never connected
     * is a different lead from spoke twice and still deciding. Blank and NEVER
     * 0 — a 0 reads as a count somebody took of a customer nobody has rung, and
     * `customer-export-rows.spec.ts` walks the whole catalogue to catch one.
     */
    note: 'How many calls have been logged against them, by hand or through a provider. Blank when nobody has rung them — never 0.',
    width: 12,
  },
  {
    field: 'callsConnected',
    label: 'Calls connected',
    /*
     * Counted off the OUTCOME, so it only ever counts calls whose outcome says
     * a person spoke. Its own column rather than folded into the attempt count,
     * because "3" and "3 of which 0 connected" are two facts and one number
     * cannot carry both — and a caller who logs the call but skips the outcome
     * box must not turn into a lead marked unreachable.
     */
    note: 'How many of those calls an outcome says somebody actually spoke on. Blank when nobody has rung them; 0 is a real answer here — the calls happened and none of them connected.',
    width: 12,
  },
  {
    field: 'messageCount',
    label: 'Messages',
    note: 'How many messages their threads hold, both directions. Blank when they have no thread at all.',
    width: 10,
  },
  {
    field: 'wroteAgain',
    label: 'Wrote again',
    note: 'Yes once they have sent a SECOND message — one is the arrival, a second is a person choosing to continue. Blank when they have no thread, so No always means we have one and they stopped.',
    width: 12,
  },

  // ── follow-ups ────────────────────────────────────────────────────────────
  {
    field: 'nextFollowUp',
    label: 'Next follow-up',
    note: 'The earliest follow-up still outstanding on any of their enquiries.',
    width: 14,
  },
  {
    field: 'lastFollowUpDoneAt',
    label: 'Last follow-up done',
    note: 'When a follow-up was last marked done. Blank if none ever was.',
    width: 16,
  },
  {
    field: 'followUpNote',
    label: 'Follow-up outcome',
    note: 'What was written when that follow-up was marked done. Blank when it was closed without a note.',
    width: 34,
  },

  // ── did they buy ──────────────────────────────────────────────────────────
  {
    field: 'purchased',
    label: 'Bill on record',
    /*
     * Named for the BILL, not for the purchase.
     *
     * It was labelled "Purchased a product" — her register's own heading — and
     * filled from linked `Sale` rows, which is a different fact arrived at a
     * different way. Her register answers the question on the VISIT; this
     * answers whether a bill ever reached us from Gati and was matched to this
     * person by their party number. The two disagree in both directions, so
     * they are two columns with two names: `visitOutcomePurchased` is her
     * answer.
     */
    note: 'Yes when at least one bill is linked to them, whenever it was. Blank otherwise — that is "no sale on record", not proof they never bought, and not the register’s answer either (that is "Purchased a product (register)").',
    width: 16,
  },
  {
    field: 'salesCount',
    label: 'Sales',
    note: 'How many bills, excluding cancelled ones, proformas and returns. Blank when there are none.',
    width: 9,
  },
  {
    field: 'salesValue',
    label: 'Value of purchase',
    note: 'Those same bills added up, so a column of these sums to money that came in — every bill ever, not the one visit. The register captures no amount, so this can sit beside a register answer of NO. Blank when there are no bills.',
    width: 16,
  },
  {
    field: 'lastSaleAt',
    label: 'Last sale',
    note: 'The date of their most recent bill.',
    width: 12,
  },

  // ── their most recent walk-in ─────────────────────────────────────────────
  {
    field: 'lastVisitAt',
    label: 'Last walk-in',
    note: 'The day of their most recent visit. Blank if they never came in.',
    width: 12,
  },
  {
    field: 'visitPurpose',
    label: 'Purpose of visit',
    note: 'The purpose recorded on that visit — the branch’s own wording where it has one.',
    width: 16,
  },
  {
    field: 'visitSource',
    label: 'How they heard of us',
    note: 'The register’s own answer on that visit. Blank when the floor app opened the visit instead of the register form.',
    width: 24,
  },
  {
    field: 'occasion',
    label: 'Purchase occasion',
    note: 'The occasion recorded on that visit.',
    width: 18,
  },
  {
    field: 'productCategory',
    label: 'Product category',
    note: 'The category recorded on that visit.',
    width: 18,
  },
  {
    field: 'budgetRange',
    label: 'Budget range',
    note: 'The budget recorded on that visit.',
    width: 14,
  },
  {
    field: 'visitOutcomePurchased',
    label: 'Purchased a product (register)',
    /*
     * Her heading, filled from her own answer.
     *
     * This column exists because the register preset used to point "Purchased a
     * product" at the linked bills instead. A bill from May then wrote YES
     * beside a "Reason for Non-Purchase" read off last week's visit: two
     * contradictory facts on one row, both under her headings. `CheckIn.outcome`
     * records what was decided when the customer left, which is the fact her
     * column is asking about.
     */
    note: 'YES when their most recent walk-in was closed as a direct sale or a custom order, NO when it was closed as a quote, a follow-up or left — the register’s own answer on that visit. Blank when no outcome was recorded, or when they never came in.',
    width: 16,
  },
  {
    field: 'nonPurchaseReason',
    label: 'Reason for non-purchase',
    note: 'Why they left without buying, as recorded on that visit.',
    width: 28,
  },
  {
    field: 'recommendedAction',
    label: 'Recommended action (HQ)',
    note: 'What the salesperson asked head office for on that visit — not a follow-up the branch will do itself.',
    width: 30,
  },

  // ── feedback ──────────────────────────────────────────────────────────────
  {
    field: 'npsMessageSentAt',
    label: 'NPS message sent',
    note: 'As recorded on their most recent walk-in. Blank when nothing was sent against that visit.',
    width: 18,
  },
  {
    field: 'npsResponseReceivedAt',
    label: 'NPS response received',
    note: 'As recorded on their most recent walk-in. Not the same as a WhatsApp reply, which is not an answer to the ten questions.',
    width: 20,
  },
  {
    field: 'npsScore',
    label: 'NPS score',
    note: 'The 0-10 score read out of their most recent form answer. Blank when it did not read as a number — a zero here is a detractor.',
    width: 9,
  },
  {
    field: 'googleReviewTaken',
    label: 'Google review taken',
    note: 'YES if any visit recorded one, NO only if every visit answered no, blank when no visit recorded an answer. A staff answer at the counter — nothing here checks Google.',
    width: 18,
  },

  // ── scheme and referral ───────────────────────────────────────────────────
  {
    field: 'savingScheme',
    label: 'Saving scheme (register)',
    note: 'What the salesperson ticked on their most recent walk-in — the register’s answer, not the enrolment itself.',
    width: 20,
  },
  {
    field: 'savingSchemeReason',
    label: 'Reason not enrolled',
    note: 'The register’s answer on that same visit.',
    width: 24,
  },
  {
    field: 'schemeStatus',
    label: 'Scheme membership',
    note: 'Their most recent REAL scheme membership and its state — active, matured, defaulted or closed. This and the register’s answer can disagree; that is worth seeing, not hiding.',
    width: 18,
  },
  {
    field: 'referralName',
    label: 'Referral name',
    note: 'Who they named on their most recent walk-in.',
    width: 20,
  },
  {
    field: 'referralPhone',
    label: 'Referral number',
    note: 'The number they gave for that referral.',
    width: 16,
  },

  // ── the follow-up form's own answers ──────────────────────────────────────
  {
    field: 'followup1',
    label: 'Followup',
    note: 'Their most recent answer to the follow-up form, in their words.',
    width: 34,
  },
  {
    field: 'followup2',
    label: 'Followup 2',
    note: 'The answer before that. Blank when they have only answered once.',
    width: 34,
  },
];

/**
 * What a customer download carries unless the tenant says otherwise.
 *
 * The first seven are the seven columns this export has always had, in the same
 * order and under the same headings. That is deliberate: whatever else changes,
 * a tenant who opens tomorrow's file must find columns A to G where they were,
 * because somebody somewhere has a formula pointing at them.
 *
 * The five after them are the thinness complaint answered at the narrowest
 * width that answers it — which branch, when we last spoke, whether they
 * bought, for how much, and what we owe them next. Everything richer is one
 * click away in `CUSTOMER_REGISTER_FORMAT` below, because a default twenty-six
 * columns wide would re-shape every other tenant's download with nobody having
 * asked for it.
 */
export const DEFAULT_CUSTOMER_FORMAT: readonly ExportColumnFormat[] = [
  { field: 'name', header: 'Name' },
  { field: 'phone', header: 'Phone' },
  { field: 'email', header: 'Email' },
  { field: 'city', header: 'City' },
  { field: 'birthday', header: 'Birthday' },
  { field: 'anniversary', header: 'Anniversary' },
  { field: 'createdAt', header: 'Added' },
  { field: 'store', header: 'Branch' },
  { field: 'lastContactAt', header: 'Last contact' },
  // "Bill on record", not "Purchased a product": the heading says what the
  // column can prove. A cash sale under a name Gati never matched has no bill
  // against the customer, and this sheet does not carry the register's own
  // answer to put beside it — `CUSTOMER_REGISTER_FORMAT` does.
  { field: 'purchased', header: 'Bill on record' },
  { field: 'salesValue', header: 'Value of purchase' },
  { field: 'nextFollowUp', header: 'Next follow-up' },
  /*
   * THE CALLING COLUMNS, APPENDED.
   *
   * Appended and not slotted in beside "Last contact", for the reason the first
   * seven carry their own test: a tenant with a formula pointing at column J
   * must still find "Bill on record" there tomorrow. Everything new goes on the
   * end, where nothing can have a reference to it yet.
   *
   * Five columns rather than the three asked for, because three of them would
   * have been dishonest on their own:
   *
   *   - "Last call" is a date, and for a manually logged call it may be the day
   *     it was WRITTEN UP rather than the day of the call. So the stated flag
   *     comes with it or neither comes at all — that distinction is the whole
   *     basis of call logging, and a sheet that silently drops it presents an
   *     inferred date as a measured one on somebody else's desk.
   *   - "Call attempts" on its own cannot answer the question it is here for.
   *     "3" is both "three attempts, never connected" and "spoke three times",
   *     which are the two opposite leads head office is trying to tell apart.
   *     "Calls connected" is the second number that makes the first one mean
   *     something, and it is a second column rather than a cleverer single one
   *     for the same reason `CallAttempts` keeps three numbers: a derived score
   *     would be a figure nobody could reconcile against either screen.
   */
  { field: 'lastCallAt', header: 'Last call' },
  { field: 'lastCallDateStated', header: 'Last call date stated' },
  { field: 'lastCallOutcome', header: 'Last call outcome' },
  { field: 'callAttempts', header: 'Call attempts' },
  { field: 'callsConnected', header: 'Calls connected' },
];

/**
 * The client's "Walkin Register Answers" tab, column for column.
 *
 * Her spellings and her capitals, exactly as her workbook has them:
 * "REFFERAL NUMBER" is hers, so is the double space in "Sales Person
 * Recommended Action  (needed from HQ)", and so are the shouted referral and
 * review headings. None of them are typos to tidy — a heading that does not
 * match hers is a heading somebody renames by hand on every download.
 *
 * Her tab has twenty-seven headings and twenty-six of them are below. The one
 * deliberately absent is "Timestamp", because her tab is one row per VISIT and
 * this sheet is one row per PERSON: a timestamp is when a visit was written up,
 * which a customer does not have one of. Her "Date" IS here, as column A — the
 * visit's date, which for a person is their most recent walk-in.
 *
 * "Purchased a product" points at the REGISTER's own answer
 * (`visitOutcomePurchased`), not at linked bills. It used to point at the bills,
 * which put a YES from a May bill beside a "Reason for Non-Purchase" read off
 * last week's visit. "Bill on record" is still offered in the chooser, under its
 * own name.
 */
export const CUSTOMER_REGISTER_FORMAT: readonly ExportColumnFormat[] = [
  { field: 'lastVisitAt', header: 'Date' },
  { field: 'storeVisited', header: 'Store Location' },
  { field: 'name', header: 'Customer Name' },
  { field: 'phone', header: 'Mobile Number' },
  { field: 'customerType', header: 'Type of Customer' },
  { field: 'birthday', header: 'Birthday' },
  { field: 'anniversary', header: 'Anniversary' },
  { field: 'salesperson', header: 'Sales Person Name' },
  { field: 'visitSource', header: 'Source (How did they come to know about us?)' },
  { field: 'visitPurpose', header: 'Purpose of Visit' },
  { field: 'occasion', header: 'Purchase Occasion' },
  { field: 'productCategory', header: 'Product Category' },
  { field: 'budgetRange', header: 'Budget Range' },
  { field: 'visitOutcomePurchased', header: 'Purchased a product' },
  { field: 'nonPurchaseReason', header: 'Reason for Non-Purchase' },
  { field: 'recommendedAction', header: 'Sales Person Recommended Action  (needed from HQ)' },
  { field: 'savingScheme', header: 'Saving Scheme Enrolled' },
  { field: 'savingSchemeReason', header: 'Reason if not Enrolled' },
  { field: 'googleReviewTaken', header: 'GOOGLE REVIEW TAKEN' },
  { field: 'referralName', header: 'REFERRAL NAME' },
  { field: 'referralPhone', header: 'REFFERAL NUMBER' },
  { field: 'salesValue', header: 'Value of purchase' },
  { field: 'npsMessageSentAt', header: 'NPS Message Sent' },
  { field: 'npsResponseReceivedAt', header: 'NPS Response Received' },
  { field: 'followup1', header: 'Followup' },
  { field: 'followup2', header: 'Followup 2' },
];

// ================================================================== plumbing

/*
 * A record, not a ternary.
 *
 * These three read `kind === 'leads' ? LEAD : NPS` until the Customers sheet
 * arrived, at which point a third kind would silently have been handed the NPS
 * catalogue — and the symptom would have been `sanitiseExportFormat` refusing
 * every real customer column while cheerfully accepting `concerns`. Keyed
 * lookups cannot have that failure: a kind with no entry does not compile.
 */
const FIELD_CATALOGUES: Record<ExportFormatKind, readonly ExportFieldSpec[]> = {
  leads: LEAD_EXPORT_FIELDS,
  nps: NPS_EXPORT_FIELDS,
  customers: CUSTOMER_EXPORT_FIELDS,
};

const DEFAULT_FORMATS: Record<ExportFormatKind, readonly ExportColumnFormat[]> = {
  leads: DEFAULT_LEAD_FORMAT,
  nps: DEFAULT_NPS_FORMAT,
  customers: DEFAULT_CUSTOMER_FORMAT,
};

const FORMAT_PRESETS: Record<ExportFormatKind, readonly ExportFormatPreset[]> = {
  leads: [],
  nps: [],
  customers: [
    {
      name: 'Walkin Register Answers',
      note: '26 of the 27 columns of that tab in the Daily Walkin Reporting workbook, in its order and under its own headings. Only Timestamp is left out: that tab is one row per visit, this sheet is one row per person.',
      columns: CUSTOMER_REGISTER_FORMAT,
    },
  ],
};

export function exportFieldCatalogue(kind: ExportFormatKind): readonly ExportFieldSpec[] {
  return FIELD_CATALOGUES[kind];
}

export function defaultExportFormat(kind: ExportFormatKind): readonly ExportColumnFormat[] {
  return DEFAULT_FORMATS[kind];
}

/** Whole shapes offered in one click. Empty for a kind that has only a default. */
export function exportFormatPresets(kind: ExportFormatKind): readonly ExportFormatPreset[] {
  return FORMAT_PRESETS[kind];
}

export function exportFieldWidth(kind: ExportFormatKind, field: string): number {
  return exportFieldCatalogue(kind).find((f) => f.field === field)?.width ?? 18;
}

/**
 * The format this tenant has configured, or the default.
 *
 * Tolerant on read and strict on write. A stored format is replayed through the
 * catalogue and anything unrecognised is DROPPED rather than throwing: a field
 * retired in a later release must not make a tenant's every export fail — it
 * must make that one column disappear. If dropping leaves nothing, the default
 * comes back, because a workbook with no columns is not a smaller workbook.
 */
export function readExportFormat(
  settings: unknown,
  kind: ExportFormatKind,
): readonly ExportColumnFormat[] {
  const bag = asObject(asObject(settings)[EXPORT_FORMATS_SETTINGS_KEY]);
  const stored = bag[kind];
  if (!Array.isArray(stored)) return defaultExportFormat(kind);

  const catalogue = exportFieldCatalogue(kind);
  const known = new Set(catalogue.map((f) => f.field));
  const kept: ExportColumnFormat[] = [];
  const seen = new Set<string>();
  for (const entry of stored) {
    const { field, header } = asObject(entry);
    if (typeof field !== 'string' || !known.has(field) || seen.has(field)) continue;
    seen.add(field);
    kept.push({
      field,
      header:
        typeof header === 'string' && header.trim()
          ? header.trim().slice(0, HEADER_MAX)
          : (catalogue.find((f) => f.field === field)?.label ?? field),
    });
  }
  return kept.length ? kept : defaultExportFormat(kind);
}

/**
 * Validate a format on its way in.
 *
 * Refuses rather than repairs. A tenant arranging their own sheet gets told
 * which column is the problem; silently dropping it would have them discover the
 * gap in the next download, by which time they no longer know what they changed.
 */
export function sanitiseExportFormat(kind: ExportFormatKind, input: unknown): ExportColumnFormat[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new BadRequestException('Choose at least one column.');
  }
  if (input.length > COLUMNS_MAX) {
    throw new BadRequestException(`A sheet takes at most ${COLUMNS_MAX} columns.`);
  }

  const catalogue = exportFieldCatalogue(kind);
  const out: ExportColumnFormat[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    const obj = asObject(entry);
    const field = typeof obj.field === 'string' ? obj.field.trim() : '';
    const spec = catalogue.find((f) => f.field === field);
    if (!spec) {
      throw new BadRequestException(
        `"${field || 'blank'}" is not a column this export can fill.`,
      );
    }
    if (seen.has(field)) throw new BadRequestException(`"${spec.label}" is in the sheet twice.`);
    seen.add(field);

    const header = typeof obj.header === 'string' ? obj.header.trim() : '';
    if (header.length > HEADER_MAX) {
      throw new BadRequestException(
        `The heading for "${spec.label}" is over ${HEADER_MAX} characters.`,
      );
    }
    out.push({ field, header: header || spec.label });
  }
  return out;
}

/** Merge one kind's format into the settings bag, leaving every other key alone. */
export function withExportFormat(
  current: Record<string, unknown>,
  kind: ExportFormatKind,
  columns: ExportColumnFormat[] | null,
): Record<string, unknown> {
  const bag = { ...asObject(current[EXPORT_FORMATS_SETTINGS_KEY]) };
  // null is "go back to the default", which is an ABSENT key — not an empty
  // array, whose meaning `readExportFormat` would then have to guess.
  if (columns === null) delete bag[kind];
  else bag[kind] = columns;
  return { ...current, [EXPORT_FORMATS_SETTINGS_KEY]: bag };
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
