"use client";

import { useState } from "react";
import { ChevronDown, Pencil, Phone, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  useAddCustomerNote,
  useCustomerNotes,
  useDeleteCustomerNote,
  useUpdateCustomerNote,
  type CallAttempts,
  type CustomerNote,
  type LastCall,
} from "@/lib/queries/crm";
import { daySeparator, zonedDayKey, type BranchTimeOptions } from "@/lib/conversation-time";
import { apiErrorMessage, cn } from "@/lib/utils";

/**
 * Callings — manually logged phone calls, sitting with the notes.
 *
 * The client, on the customer screen: "add an option under notes where manager
 * can put date of call, and when I open customer data I can see it under past
 * conversations."
 *
 * ## Why this is the notes UI and not a second one
 *
 * A call IS a note of `kind: 'call'` — the same table, the same endpoint, the
 * same `kind` vocabulary the lead dialog has always used for "Log call". The
 * only thing it carries that a note does not is the DATE IT HAPPENED, which is
 * almost never the moment it is typed. So this is the Add Note gesture with a
 * date field, not a parallel form: one writer, one reader, one place a later
 * report has to look.
 *
 * ## Two homes, one component
 *
 * `CallingsRow` is the accordion row in the conversations panel, directly under
 * Notes. `CallingsCard` is the card on the customer's Conversations tab, which
 * is literally the "past conversations" the client went looking in. Both render
 * the same list and open the same dialog, because two copies of this would drift
 * the day somebody changes what a logged call records.
 */

/* ------------------------------------------------------------ pure decisions */

/** The `LeadNote.kind` a logged call is stored under. Mirrors the backend. */
export const CALL_KIND = "call";

/**
 * When this note's event happened, as far as anybody has said.
 *
 * `occurredAt` null means nobody stated a date — true of every note written
 * before the field existed — so the typed date is the best answer available.
 * It is not dressed up as a stated one: `callDateIsStated` says which it is.
 */
export function callDate(note: Pick<CustomerNote, "createdAt" | "occurredAt">): string {
  return note.occurredAt ?? note.createdAt;
}

export function callDateIsStated(note: Pick<CustomerNote, "occurredAt">): boolean {
  return note.occurredAt != null;
}

/**
 * The calls and the rest, split apart.
 *
 * The Notes row must stop counting calls once Callings counts them, or the
 * panel reports one event twice and the manager reads it as two.
 */
export function splitCalls(notes: readonly CustomerNote[] | undefined) {
  const all = notes ?? [];
  return {
    calls: all.filter((n) => n.kind === CALL_KIND),
    notes: all.filter((n) => n.kind !== CALL_KIND),
  };
}

/**
 * Calls newest first BY THE DATE OF THE CALL, not by when they were typed.
 *
 * This is the whole point of the feature. The server pages the notes list on
 * `createdAt`, because that is the immutable key a page boundary needs; a call
 * written up three days late would then sit at the top of the list and answer
 * "when did we last speak to them" with the wrong call. Ties fall back to the
 * typed date and then the id, so the order is total and a re-render never
 * reshuffles two calls dated the same day.
 */
export function sortByCallDate(calls: readonly CustomerNote[]): CustomerNote[] {
  return [...calls].sort((a, b) => {
    const delta = new Date(callDate(b)).getTime() - new Date(callDate(a)).getTime();
    if (delta !== 0) return delta;
    const typed = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    return typed !== 0 ? typed : b.id.localeCompare(a.id);
  });
}

/** Today at the branch, as the `<input type="date">` value the form opens on. */
export function todayForInput(opts: BranchTimeOptions = {}): string {
  return zonedDayKey((opts.now ?? new Date()).toISOString(), opts.timeZone);
}

/** An existing call's date, as the same input wants it back for an edit. */
export function dateForInput(
  note: Pick<CustomerNote, "createdAt" | "occurredAt">,
  opts: BranchTimeOptions = {},
): string {
  return zonedDayKey(callDate(note), opts.timeZone);
}

/**
 * The `occurredAt` a CORRECTION should send: nothing at all unless the user
 * actually touched the date field.
 *
 * A call with no stated date is shown — and reopened — on the date it was typed,
 * because that is the best answer available. Sending that inferred date back
 * would make it a stated one: somebody fixing a typo in the remark would set
 * `occurredAt`, flip `dateStated` to true, and both "date not stated" labels
 * would disappear from a call nobody ever dated. That is precisely the
 * distinction `callDateIsStated` and `LastCall.dateStated` exist to keep, lost
 * by a save the user did not think of as touching the date.
 *
 * The server reads an omitted field as "leave it alone", so an untouched date —
 * stated or inferred — stays exactly as it was, down to the time of day a
 * `YYYY-MM-DD` round trip would have flattened to midnight.
 */
export function occurredAtForEdit(picked: string, touched: boolean): string | undefined {
  return touched ? picked : undefined;
}

/**
 * Is this picked date one a person could already have called on?
 *
 * The same rule the server enforces, restated here only so the Save button can
 * be disabled with a reason instead of the form posting into a 400. Compared as
 * zero-padded day strings, which makes it exact and clock-free — no timezone
 * arithmetic, no 05:30 hole (see `isStatedCallDateAllowed` on the server).
 */
export function isFutureCallDate(ymd: string, opts: BranchTimeOptions = {}): boolean {
  if (!ymd) return false;
  return ymd > todayForInput(opts);
}

/** "we called" / "they called", or nothing when nobody said. */
export function describeDirection(direction: string | null | undefined): string | null {
  if (direction === "outbound") return "we called";
  if (direction === "inbound") return "they called";
  return null;
}

/**
 * The summary card's "when did we last speak to them" line.
 *
 * Says out loud when the date is only the date somebody typed the note, because
 * a logged-three-weeks-later call presented as "spoke to them on the 3rd" is a
 * number reported as measured when it was inferred.
 */
export function lastSpokeLine(
  lastCall: LastCall | null | undefined,
  opts: BranchTimeOptions = {},
): string {
  if (!lastCall) return "No call logged";
  const when = daySeparator(lastCall.at, opts) || new Date(lastCall.at).toLocaleDateString();
  return lastCall.dateStated ? when : `${when} (date not stated — when it was written up)`;
}

/**
 * "3 attempts, never connected" — the lead-quality line, as the server wrote it.
 *
 * ## Why this renders a sentence it did not compose
 *
 * The payload carries `attempts`, `connected` and `outcomeStated` beside the
 * sentence, and composing a second sentence out of them here is the one thing
 * this function exists to prevent. The wording is a MEASUREMENT with a rule
 * behind it: "never connected" may be claimed only when every attempt recorded
 * an outcome and none of them was a conversation, and "none recorded as
 * connected" is the longer, true thing to say when some outcomes are missing. A
 * client that re-derived it would be a second opinion about the same rows, and
 * the two would disagree on the same card the first time the rule was refined —
 * the "13 of 41 under 12 of 40" failure the Ad Analytics drill-down was stripped
 * back to avoid. One question, one number, one place the sentence is written:
 * `describeCallAttempts` in `backend/src/crm/call-note.ts`.
 *
 * Empty when nobody has ever rung them. A blank is the honest answer; "0
 * attempts" reads as a count somebody took of a customer nobody has tried.
 */
export function callAttemptsLine(attempts: CallAttempts | null | undefined): string {
  return attempts?.summary ?? "";
}

/**
 * The outcomes offered as one tap. Free text underneath — the words are the
 * tenant's.
 *
 * These are the CANONICAL LABELS from `CALL_OUTCOMES` in
 * `backend/src/crm/call-note.ts`, and that is the fix rather than the style.
 * This list used to read `["Connected", "No answer", "Switched off", "Call back
 * later"]`. The first three reconciled — each is a known outcome's value or
 * label — and the fourth, the commonest follow-up outcome on this screen, did
 * not: the server reduced it to the key `call back later`, which matched
 * neither `callback` nor `asked to call back`. A caller who rang somebody three
 * times, spoke every time and tapped it every time produced "3 attempts, outcome
 * not recorded", a 3 in the export's Call attempts column and a BLANK in Calls
 * connected.
 *
 * The server now carries `call back later` as an alias so the rows already typed
 * reconcile. Offering the label is what stops the next chip needing one.
 *
 * Exported so `callings-section.test.ts` can pin the chips against the
 * next-call default each one carries, chip by chip. A chip added here without a
 * decision in `BOOKS_NEXT_CALL` fails that test rather than shipping a tick
 * nobody chose — and the server's own spec asserts the other half, that every
 * canonical label still reconciles to a known outcome.
 */
export const SUGGESTED_DISPOSITIONS = [
  "Spoke to them",
  "No answer",
  "Switched off",
  "Asked to call back",
];

/** Whatever a person typed, reduced to the one key every spelling shares. */
function outcomeKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

/**
 * Which outcomes start the "book the next call" tick ON.
 *
 * ## Why a table here and not a parse of the backend's vocabulary
 *
 * `outcomeBooksNextCall` already exists on the server (`call-note.ts`) and is
 * the authority — but it is reached by a request, and this decision has to
 * happen the instant a chip is tapped. So this is a DEFAULT FOR A CHECKBOX
 * mirroring one boolean per outcome, deliberately kept to the handful of
 * spellings the two screens actually store. It is not a second copy of the
 * outcome vocabulary: there is no label, no `connected`, and nothing here is
 * ever stored. What gets stored is the text in the box, as typed.
 *
 * Anything absent from the table gets `false`, which matches the server exactly:
 * an outcome in the tenant's own words gets no default, because guessing a
 * follow-up off a word we cannot read would book a call nobody asked for.
 */
const BOOKS_NEXT_CALL: Record<string, boolean> = {
  // Spoke to them and the matter is closed — no next call implied.
  "spoke to them": false,
  connected: false,
  // Could not reach them: the attempt is owed again.
  "no answer": true,
  "switched off": true,
  busy: true,
  // They answered and asked to be rung again. "call back later" is the chip this
  // screen shipped for two months and people still type it.
  "asked to call back": true,
  callback: true,
  "call back later": true,
  "call back": true,
  // Nothing more is owed, and booking one would be worse than not.
  "not interested": false,
  "wrong number": false,
  "asked not to be contacted": false,
  "do not contact": false,
};

/**
 * Should the next-call tick start on for this outcome? A DEFAULT, never a rule.
 *
 * It only ever moves a checkbox the person can see and untick. Nothing is booked
 * unless they also pick a day, and the server books only what it is sent — an
 * outcome-to-interval table is per-tenant configuration, a module and not a
 * field, which is why no date is ever defaulted here.
 */
export function outcomeBooksNextCall(outcome: string | null | undefined): boolean {
  if (!outcome) return false;
  return BOOKS_NEXT_CALL[outcomeKey(outcome)] ?? false;
}

/**
 * The furthest ahead a next call may be booked. Two years — the server's
 * `NEXT_CALL_HORIZON_DAYS`, mirrored here so the picker does not offer a day
 * the server would reject.
 *
 * The server stays the authority and is not softened: it compares in the
 * tenant's own timezone, this compares in the branch's, and a tenant whose
 * branch sits a day off IST can still have an edge day refused. It arrives as a
 * 400 that names the rule rather than as a silent drop, which is the behaviour
 * worth keeping.
 */
export const NEXT_CALL_HORIZON_DAYS = 730;

/**
 * The window the next-call picker may offer: today at the branch, to two years
 * out.
 *
 * Whole calendar days as `YYYY-MM-DD` strings, like `isFutureCallDate` and for
 * the same reason — no clock arithmetic, so no 05:30 hole where "today" is
 * refused for anybody booking before half past five in Asia/Kolkata. Today is
 * allowed: "ring her again this evening" is a real instruction and a follow-up
 * due today is precisely what the Calls Due queue is for.
 *
 * The horizon exists for the mirror-image typo of the one `CALL_DATE_FLOOR`
 * catches: `2206` for `2026` in the year box books a follow-up a hundred and
 * eighty years out, which no queue will ever surface and nobody will ever find.
 */
export function nextCallWindow(opts: BranchTimeOptions = {}): { min: string; max: string } {
  const min = todayForInput(opts);
  const [y, m, d] = min.split("-").map(Number);
  // Date-only arithmetic in UTC on a value that is already the branch's own
  // calendar day: adding days to a plain date cannot drift across a timezone.
  const horizon = new Date(Date.UTC(y, m - 1, d + NEXT_CALL_HORIZON_DAYS));
  return { min, max: horizon.toISOString().slice(0, 10) };
}

/** Is this a day a next call could sensibly be owed on? The server's own rule. */
export function isNextCallDateAllowed(ymd: string, opts: BranchTimeOptions = {}): boolean {
  if (!ymd) return false;
  const { min, max } = nextCallWindow(opts);
  return ymd >= min && ymd <= max;
}

/* ----------------------------------------------------------------- the list */

function CallRow({
  call,
  partyId,
  timeZone,
}: {
  call: CustomerNote;
  partyId: string;
  timeZone?: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const remove = useDeleteCustomerNote(partyId);
  const qualifiers = [describeDirection(call.callDirection), call.callDisposition]
    .filter(Boolean)
    .join(" · ");

  return (
    <li className="rounded-md border border-border/70 bg-muted/20 p-2">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 flex-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground">
          {call.text}
        </p>
        {call.canEdit ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              aria-label="Correct this call"
              onClick={() => setEditing(true)}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Pencil className="h-3 w-3" />
            </button>
            <button
              type="button"
              aria-label="Delete this call"
              disabled={remove.isPending}
              onClick={async () => {
                /*
                 * A hard delete, so the confirmation is the browser's own rather
                 * than nothing: `party-history` reports how many calls are on a
                 * person, and a mis-tap here makes that count go down for good.
                 */
                if (!window.confirm("Delete this logged call? This cannot be undone.")) return;
                try {
                  await remove.mutateAsync(call.id);
                  toast.success("Call removed");
                } catch (e) {
                  toast.error(apiErrorMessage(e, "Could not remove the call."));
                }
              }}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        ) : null}
      </div>
      <p className="mt-1 text-[10px] text-muted-foreground">
        {/* The CALL's date leads, because that is what the row is about. */}
        {daySeparator(callDate(call), { timeZone })}
        {callDateIsStated(call) ? "" : " · date not stated"}
        {qualifiers ? ` · ${qualifiers}` : ""}
        {" · "}
        {call.authorName ?? "Someone who has since left"}
        {/* A call logged against one enquiry is not a call about the person in
            general, and reading it as one misleads. */}
        {call.onLead ? " · on an enquiry" : ""}
      </p>
      <LogCallDialog
        open={editing}
        onOpenChange={setEditing}
        partyId={partyId}
        timeZone={timeZone}
        editing={call}
      />
    </li>
  );
}

/** The calls on a customer, newest call first. Nothing when there are none. */
export function CallingsList({
  partyId,
  calls,
  timeZone,
}: {
  partyId: string;
  calls: readonly CustomerNote[];
  timeZone?: string | null;
}) {
  if (calls.length === 0) return null;
  return (
    <ul className="space-y-2">
      {sortByCallDate(calls).map((c) => (
        <CallRow key={c.id} call={c} partyId={partyId} timeZone={timeZone} />
      ))}
    </ul>
  );
}

/* --------------------------------------------------------------- the dialog */

interface LogCallDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Null when the thread has no customer yet — the dialog says so and refuses. */
  partyId: string | null;
  customerName?: string | null;
  timeZone?: string | null;
  /** The call being corrected. Null (the default) means a new one. */
  editing?: CustomerNote | null;
}

/**
 * Log a call, or correct one already logged.
 *
 * One dialog for both because the fields are identical and the second one is
 * only ever opened to fix the first.
 *
 * The form is MOUNTED ONLY WHILE OPEN, the same way `AssignConversationDialog`
 * does it, so every field starts from the current values rather than from
 * whatever was typed and abandoned last time. That is also what keeps the date
 * honest: a `useState` initialiser on a permanently mounted dialog freezes
 * "today" at page load, so a browser left open overnight logs the next
 * morning's calls to yesterday.
 */
export function LogCallDialog(props: LogCallDialogProps) {
  if (!props.open) return null;
  return <LogCallForm {...props} />;
}

function LogCallForm({
  onOpenChange,
  partyId,
  customerName,
  timeZone,
  editing = null,
}: LogCallDialogProps) {
  const [date, setDate] = useState(() =>
    editing ? dateForInput(editing, { timeZone }) : todayForInput({ timeZone }),
  );
  /*
   * Whether the date field was touched, not whether its value differs. An
   * inferred date reopened in the picker LOOKS like a stated one, so comparing
   * values could not tell "she chose this day" from "the form had to show
   * something" — and only the first of those may be saved as a stated date.
   */
  const [dateTouched, setDateTouched] = useState(false);
  const [text, setText] = useState(editing?.text ?? "");
  const [direction, setDirection] = useState<string | null>(editing?.callDirection ?? null);
  const [disposition, setDisposition] = useState(editing?.callDisposition ?? "");
  /*
   * The next call, and why BOTH a tick and a date.
   *
   * The tick answers "is another call owed", which the outcome usually implies;
   * the date answers "when", which it never does. Keeping them apart is what
   * lets the tick carry a default without anything being inferred: the outcome
   * moves the tick, the person moves the date, and nothing is booked until both
   * say so. A default date — "tomorrow", "in three days" — would be an INTERVAL,
   * and an interval is per-tenant configuration (a module, not a field: see
   * `CallOutcome.booksNextCall` on the server). So the box opens empty and Save
   * says why it is waiting.
   *
   * `nextTouched` is the same trick as `dateTouched` above: until she touches
   * the tick it follows the outcome she taps, and the moment she does it stops
   * arguing with her.
   */
  const [nextTouched, setNextTouched] = useState(false);
  const [nextChecked, setNextChecked] = useState(false);
  const [nextCallOn, setNextCallOn] = useState("");

  const add = useAddCustomerNote(partyId);
  const update = useUpdateCustomerNote(partyId);
  const saving = add.isPending || update.isPending;

  /*
   * A correction never books anything, which is why the whole next-call block is
   * absent when editing rather than disabled. Fixing the wording of a call from
   * last Tuesday is not a reason for a follow-up to appear in somebody's queue,
   * and the server's edit path has no `nextCallOn` to send it to.
   */
  const canBookNext = !editing;
  const bookNext =
    canBookNext && (nextTouched ? nextChecked : outcomeBooksNextCall(disposition));
  const nextWindow = nextCallWindow({ timeZone });
  /** Ticked, but no day picked yet (or one the server would refuse). */
  const nextCallIncomplete = bookNext && !isNextCallDateAllowed(nextCallOn, { timeZone });

  const future = isFutureCallDate(date, { timeZone });
  const blocked =
    !partyId || !text.trim() || !date || future || nextCallIncomplete || saving;

  async function save() {
    if (!partyId) return;
    try {
      if (editing) {
        await update.mutateAsync({
          noteId: editing.id,
          text: text.trim(),
          // Only when she actually touched it — see `occurredAtForEdit`.
          occurredAt: occurredAtForEdit(date, dateTouched),
          // Sent even when empty — `null` for the direction, "" for the
          // outcome, both of which the server reads as "clear it". Omitting them
          // would leave the old values standing, and a correction that cannot
          // remove a wrong word is only half an edit.
          callDirection: direction,
          callDisposition: disposition.trim(),
        });
        toast.success("Call corrected");
      } else {
        const saved = await add.mutateAsync({
          text: text.trim(),
          kind: CALL_KIND,
          occurredAt: date,
          ...(direction ? { callDirection: direction } : {}),
          ...(disposition.trim() ? { callDisposition: disposition.trim() } : {}),
          /*
           * Sent only when the tick is on AND a day the server will accept is in
           * the box. `blocked` already refuses the half-filled case, so this
           * cannot quietly drop a follow-up she asked for — and an omitted field
           * means "no next call was booked", which it has to keep meaning.
           */
          ...(bookNext && isNextCallDateAllowed(nextCallOn, { timeZone })
            ? { nextCallOn }
            : {}),
        });
        /*
         * The booking is reported back from the server's own row, not from what
         * was typed: it is the only proof the follow-up exists. And it says
         * "nobody is reminded" out loud, because `Task` has no reminder behind
         * it — a toast implying a bell that will never ring is worse than no
         * toast at all.
         */
        if (saved.nextCall) {
          const due =
            daySeparator(saved.nextCall.dueDate, { timeZone }) ||
            saved.nextCall.dueDate?.slice(0, 10) ||
            nextCallOn;
          toast.success(`Call logged. Next call in Calls Due on ${due}`, {
            description: "It appears in your queue that day. Nobody is reminded.",
          });
        } else {
          toast.success("Call logged");
        }
      }
      onOpenChange(false);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save the call."));
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base">
            {editing ? "Correct this call" : "Log a call"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {partyId
              ? `A call that has already happened${
                  customerName ? ` with ${customerName}` : ""
                }. The date is the date of the CALL, not of writing it up.`
              : "This thread is not linked to a customer yet, so there is nobody to log a call against."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="space-y-1">
            <Label className="text-xs" htmlFor="call-date">
              Date of call
            </Label>
            <Input
              id="call-date"
              type="date"
              value={date}
              max={todayForInput({ timeZone })}
              onChange={(e) => {
                setDateTouched(true);
                setDate(e.target.value);
              }}
              disabled={!partyId}
            />
            {/* Stated, not just blocked: a disabled Save with no reason beside it
                is a form that has stopped working as far as the user can tell. */}
            {future ? (
              <p className="text-[11px] text-destructive">
                A call cannot be dated to a day that has not happened yet.
              </p>
            ) : null}
            {/* Said out loud, because the field looks filled in either way — and
                leaving it alone keeps it that way rather than quietly turning
                the day it was typed into the day of the call. */}
            {editing && !callDateIsStated(editing) && !dateTouched ? (
              <p className="text-[11px] text-muted-foreground">
                Nobody stated a date for this call; this is the day it was written up. Pick a date to
                state one.
              </p>
            ) : null}
          </div>

          <div className="space-y-1">
            <Label className="text-xs">Who called?</Label>
            <div className="flex gap-2">
              {[
                { id: "outbound", label: "We called them" },
                { id: "inbound", label: "They called us" },
              ].map((o) => (
                <button
                  key={o.id}
                  type="button"
                  disabled={!partyId}
                  onClick={() => setDirection(direction === o.id ? null : o.id)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50",
                    direction === o.id
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-muted/50 text-muted-foreground hover:bg-muted",
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {/* Optional, and left blank rather than guessed. */}
            <p className="text-[10px] text-muted-foreground">
              Optional. Left blank if nobody said.
            </p>
          </div>

          <div className="space-y-1">
            <Label className="text-xs" htmlFor="call-outcome">
              How did it go?
            </Label>
            <Input
              id="call-outcome"
              placeholder="e.g. connected, no answer, switched off"
              value={disposition}
              maxLength={60}
              onChange={(e) => setDisposition(e.target.value)}
              disabled={!partyId}
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {/* Suggestions, not a list of permitted answers: the outcome is
                  free text because the vocabulary is the tenant's own. */}
              {SUGGESTED_DISPOSITIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  disabled={!partyId}
                  onClick={() => setDisposition(d)}
                  className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-muted disabled:opacity-50"
                >
                  {d}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <Label className="text-xs" htmlFor="call-remark">
              What was said
            </Label>
            <Textarea
              id="call-remark"
              placeholder="e.g. Asked us to hold the 0.70ct solitaire until Saturday; will bring her mother."
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              maxLength={2000}
              disabled={!partyId}
            />
            <p className="text-[10px] text-muted-foreground">
              Required — a logged call with nothing said on it is a row nobody can act on.
            </p>
          </div>

          {/*
            THE NEXT CALL — in this dialog and not a second one.
            "I rang her, she asked me to try again Thursday" is ONE decision.
            Split across two gestures it is a decision somebody makes and then
            forgets to record, which is precisely how a follow-up queue rots —
            and the calling queue's own dialog has always taken the next step in
            the same body. This screen had no equivalent at all: a call logged
            here created nothing, so the loop ended at the record.

            Absent entirely on a correction (`canBookNext`): fixing last
            Tuesday's wording is not a reason for a task to appear in a queue.
          */}
          {canBookNext ? (
            <div className="space-y-1 rounded-md border border-dashed border-border/70 p-2.5">
              <label className="flex items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={bookNext}
                  disabled={!partyId}
                  onChange={(e) => {
                    setNextTouched(true);
                    setNextChecked(e.target.checked);
                  }}
                />
                Book the next call
              </label>
              {/* Said whether or not it is ticked, because the tick MOVES on its
                  own when an outcome is tapped and an unexplained change is
                  read as the form doing something behind her. */}
              <p className="text-[10px] text-muted-foreground">
                {outcomeBooksNextCall(disposition) && !nextTouched
                  ? "Ticked because this outcome usually means another call is owed. Untick it if none is."
                  : "Optional. Nothing is booked unless you tick this and pick a day."}
              </p>
              {bookNext ? (
                <div className="space-y-1 pt-1">
                  <Label className="text-xs" htmlFor="next-call-date">
                    Day the next call is owed
                  </Label>
                  <Input
                    id="next-call-date"
                    type="date"
                    value={nextCallOn}
                    min={nextWindow.min}
                    max={nextWindow.max}
                    onChange={(e) => setNextCallOn(e.target.value)}
                    disabled={!partyId}
                  />
                  {/*
                    Empty on purpose, and Save waits rather than filling it in.
                    A default of "tomorrow" is an INTERVAL, and an outcome-to-
                    interval table is per-tenant configuration — so the form
                    asks the question instead of answering it for her.
                  */}
                  {nextCallIncomplete ? (
                    <p className="text-[11px] text-destructive">
                      {nextCallOn
                        ? "Pick a day from today onwards, within the next two years."
                        : "Pick the day the next call is owed, or untick the box."}
                    </p>
                  ) : (
                    <p className="text-[10px] text-muted-foreground">
                      It appears in Calls Due on that day, assigned to you. Nobody is reminded —
                      this is a queue entry, not a notification.
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={blocked} onClick={save}>
            {saving ? "Saving…" : editing ? "Save correction" : "Log call"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------ the two homes */

/**
 * The accordion row for the conversations panel, directly under Notes.
 *
 * Shaped exactly like the Notes row above it — a count that opens, an "+ Add"
 * on the right — because logging a call is the same gesture as adding a note,
 * one kind along. Closed by default for the reason the Notes row is: the panel
 * is a column of sections and one unrolling on every thread pushes the rest off
 * the screen.
 */
export function CallingsRow({
  partyId,
  calls,
  customerName,
  timeZone,
}: {
  partyId: string | null;
  calls: readonly CustomerNote[];
  customerName?: string | null;
  timeZone?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <div className="hover:bg-muted/30 transition-colors">
      <div className="p-3 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          // Not a button at all when there is nothing behind it, like Notes: a
          // control that opens an empty drawer teaches people to stop pressing.
          disabled={calls.length === 0}
          aria-expanded={open}
          className="font-medium flex items-center gap-1.5 disabled:cursor-default"
        >
          <Phone className="h-3.5 w-3.5 text-muted-foreground" />
          Callings
          {calls.length ? (
            <>
              <span className="num text-[10px] text-muted-foreground">({calls.length})</span>
              <ChevronDown
                className={`h-3 w-3 text-muted-foreground transition-transform ${
                  open ? "" : "-rotate-90"
                }`}
                aria-hidden
              />
            </>
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => setDialogOpen(true)}
          className="text-primary hover:underline text-[11px] font-medium"
        >
          + Add
        </button>
      </div>
      {open && partyId && calls.length ? (
        <div className="px-3 pb-3">
          <CallingsList partyId={partyId} calls={calls} timeZone={timeZone} />
        </div>
      ) : null}
      <LogCallDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        partyId={partyId}
        customerName={customerName}
        timeZone={timeZone}
      />
    </div>
  );
}

/**
 * The card on the customer's Conversations tab — the "past conversations" the
 * client went looking in.
 *
 * Fetches its own notes rather than taking them as a prop: the 360 payload does
 * not carry them, and a second request for one small list is cheaper than
 * widening that payload for every tab that does not want it.
 *
 * It asks for `kind=call`, and that matters more than it looks. The request
 * returns ONE PAGE of fifty rows, newest first; asking for every kind and
 * keeping the calls meant a customer with sixty plain notes typed since her
 * last call got a page with no calls in it — so this card said "No calls
 * logged" directly below a summary card reading "Last call — 14 Nov", which is
 * read straight from the database. One screen, two contradictory answers to the
 * question the feature was built for. The limit has to apply to the rows that
 * were asked for.
 */
export function CallingsCard({
  partyId,
  customerName,
  timeZone,
}: {
  partyId: string;
  customerName?: string | null;
  timeZone?: string | null;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const notes = useCustomerNotes(partyId, { kind: CALL_KIND });
  // Belt and braces over the server's own filter: if this list ever arrives
  // unfiltered again, the card shows no calls rather than every note under a
  // heading that says Calls.
  const { calls } = splitCalls(notes.data);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <Phone className="h-3.5 w-3.5 text-muted-foreground" />
            Calls
            {calls.length ? (
              <span className="num text-xs text-muted-foreground">({calls.length})</span>
            ) : null}
          </p>
          <p className="text-xs text-muted-foreground">
            Calls made and taken, dated when they happened.
          </p>
        </div>
        <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => setDialogOpen(true)}>
          <Phone className="h-3.5 w-3.5" />
          Log a call
        </Button>
      </div>
      {notes.isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : calls.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-xs text-muted-foreground">
          No calls logged. A call logged here shows on the timeline at the date it happened.
        </p>
      ) : (
        <CallingsList partyId={partyId} calls={calls} timeZone={timeZone} />
      )}
      <LogCallDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        partyId={partyId}
        customerName={customerName}
        timeZone={timeZone}
      />
    </div>
  );
}
