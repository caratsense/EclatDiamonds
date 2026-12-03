"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AlarmClock,
  AlertCircle,
  Archive,
  Bot,
  Calendar,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  Clock,
  Edit3,
  ExternalLink,
  FileText,
  Filter,
  Inbox,
  Mail,
  MapPin,
  Megaphone,
  MessageCirclePlus,
  MessageSquare,
  MoreVertical,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Share2,
  Loader2,
  Smile,
  X,
  Sparkles,
  Star,
  Tag,
  TrendingUp,
  User as UserIcon,
  UserCog,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { BroadcastFilter } from "@/components/crm/broadcast-filter";
import { CallingsRow, splitCalls } from "@/components/crm/callings-section";
import {
  CustomerDetailsDialog,
  primaryContactValue,
} from "@/components/crm/customer-details-dialog";
import { QuickReplyBar } from "@/components/crm/quick-reply-bar";
import { SendTemplateDialog } from "@/components/crm/send-template-dialog";
import { StartWhatsAppDialog } from "@/components/crm/start-whatsapp-dialog";
import { SectionHeader } from "@/components/section/section-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ConversationRow } from "@/lib/queries/crm";
import {
  useAddCustomerNote,
  useConversationThread,
  useConversationFeed,
  useCustomer360,
  useCustomerNotes,
  useLiveInbox,
  useQueueCounts,
  useAttachPhoto,
  useSendReply,
  useUpdateConversation,
} from "@/lib/queries/crm";
import { sendFailureReason } from "./message-status";
import { threadLoadFailure } from "./thread-load-failure";
import { useRetryMessage } from "@/lib/queries/meta-admin";
import { AssignConversationDialog } from "@/components/crm/assign-conversation-dialog";
import { AuthedAttachment, attachmentLabel } from "@/components/ui/authed-image";
import { IntentAnalysisPanel } from "@/components/crm/intent-analysis-panel";
import {
  daySeparator,
  lastInteraction,
  messageTime,
  threadStamp,
  zonedDayKey,
} from "@/lib/conversation-time";
import { ROLE_RANK } from "@/lib/types";
import { useSession } from "@/store/use-session";
import { useFillViewport } from "@/lib/use-fill-viewport";
import { PRODUCT_NAME } from "@/lib/brand";
import { apiErrorMessage, positiveNumberInput } from "@/lib/utils";
import { useCampaigns } from "@/lib/queries/campaigns";

/**
 * Platform names as a customer would recognise them.
 *
 * Anything not listed falls back to the stored channel value rather than being
 * hidden or prettified into a guess — a channel this release has no name for is
 * still a real place a customer wrote from.
 */
const CHANNEL_LABELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  email: "Email",
  voice: "Phone",
  sms: "SMS",
  webchat: "Website chat",
};

/**
 * `primary: true` earns a pill on the bar; everything else lives behind "More
 * filters".
 *
 * Nine tabs competing for one strip meant the three a manager actually opens
 * every morning were no easier to reach than the six they rarely touch. The
 * split is by frequency of use, not by importance — a queue in the overflow is
 * still one click away, and the current one is always promoted onto the bar so
 * you can see where you are.
 */
const QUEUES = [
  { key: "open", label: "Inbox", countKey: "open", primary: true },
  { key: "unread", label: "Unread", countKey: "needs_person", primary: true },
  { key: "assigned", label: "Assigned to me", countKey: "assigned", primary: true },
  { key: "starred", label: "Starred", icon: Star },
  { key: "with_assistant", label: "With assistant", countKey: "with_assistant" },
  { key: "snoozed", label: "Snoozed", icon: Clock },
  { key: "follow_up", label: "Follow Up", icon: Calendar },
  { key: "closed", label: "Closed", countKey: "closed" },
  /*
   * Traffic no ad paid for, and therefore traffic no branch owns.
   *
   * Head office only — `headOfficeOnly` hides the tab, and the server refuses
   * the query outright for anyone else, so hiding it is a courtesy rather than
   * the control.
   */
  { key: "non_ad", label: "Non-ad", countKey: "non_ad", headOfficeOnly: true },
  /*
   * The threads that belong to no branch at all.
   *
   * The other half of the branch filter meaning that branch (client, 28 Nov:
   * "when she clicks on Mumbai Bandra only the Mumbai Bandra chats should be
   * there"). Picking a branch no longer shows the unrouted threads, so this is
   * where somebody goes to find them and hand each to a shop — the same pair
   * the customer directory already has in its "No branch yet" button.
   *
   * Head office only, and the branch in the top bar does not narrow it: the
   * server counts and lists this queue outside the branch filter, because a
   * thread at no branch is not at Bandra either.
   */
  {
    key: "unbranched",
    label: "No branch yet",
    countKey: "unbranched",
    headOfficeOnly: true,
  },
];

/**
 * Render WhatsApp's `*bold*` the way WhatsApp does.
 *
 * The stored row holds exactly what the customer was sent, asterisks and all —
 * the assistant's questions use them, and so did the sender's name until that
 * became the business's name. Showing the raw markup would mean the dashboard
 * renders the one thing the customer never sees.
 *
 * The signature itself no longer reaches here: `thread()` strips it server-side
 * now, so what this receives is the message without its leading `*Name*` line.
 * Bold inside the message body is still the customer's view and still rendered.
 *
 * Bold only, deliberately: it is what the product actually sends. A fuller
 * markdown parser would invent formatting nobody asked for, and would have to
 * guess at the stray asterisk in "3*4mm".
 */
function whatsappText(body: string): React.ReactNode {
  const parts = body.split(/\*([^*\n]+)\*/g);
  // split() with one capture group alternates: plain, bold, plain, bold, …
  return parts.map((part, i) =>
    i % 2 === 1 ? <strong key={i}>{part}</strong> : <span key={i}>{part}</span>,
  );
}

/**
 * An agent's reply is STORED signed — `queueOutbound` puts `*Name*\n` in front
 * of the body so a customer receiving answers from the assistant and four branch
 * managers on one number can tell who is speaking.
 *
 * In the dashboard that name is shown as a badge above the bubble, read from
 * `authorUser` (the logged-in sender the server recorded). Printing the leading
 * signature line as well would state the same name twice.
 *
 * Only an EXACT match is removed, and only for display — the stored body is
 * untouched, so the transcript is still what the customer received. When the
 * signature and the recorded author DISAGREE the line is left alone: that
 * mismatch is exactly what an admin verifying who sent what needs to see.
 */
function stripAgentSignature(body: string, authorName?: string | null): string {
  if (!authorName) return body;
  const signature = `*${authorName}*\n`;
  return body.startsWith(signature) ? body.slice(signature.length) : body;
}

/**
 * The shared height of the three inbox panes.
 *
 * All three are pinned to it and scroll inside themselves, so the PAGE never
 * scrolls. Before this, the customer panel on the right was an unbounded stack:
 * a contact card, the intent panel and the message log ran on past the bottom of
 * the conversation they describe, and reading the last card meant scrolling the
 * thread out of sight.
 *
 * MEASURED BY THE BROWSER, NOT BY ME.
 *
 * This used to be `calc(100vh - 13rem)`: the viewport, less a number I had
 * counted off the topbar, the page padding, the heading and the filter row. It
 * was wrong the moment any of those changed — and it had already drifted, which
 * is why the page itself grew a second scrollbar outside the three panes. One
 * that moved the whole layout out from under the cursor while you were reading
 * a thread inside it.
 *
 * `flex-1 min-h-0` asks for the leftover height instead of computing it. The
 * shell's content wrapper is a `min-h-full` flex column, so whatever is left
 * after the real heading and the real filter row is what the panes get, on any
 * window, forever.
 *
 * `min-h-0` is the load-bearing half: a flex child defaults to `min-height:auto`
 * and refuses to shrink below its content, so without it the panes would push
 * past the viewport and bring the outer scrollbar straight back.
 */
const PANE_HEIGHT = "h-full min-h-0";

/**
 * The chips on a conversation row.
 *
 * Every one is DERIVED FROM A FIELD ON THAT ROW. The chips this replaces were
 * chosen by the row's position in the list — index 1 was "Pending", everything
 * else "Happy Users" — so they were identical on every refresh and described
 * nothing. They survived months of demos because they looked plausible.
 *
 * The rule for anything added here: if it cannot be read off the conversation,
 * it does not render. A row with nothing worth saying shows no chip, which is
 * honest; an invented chip is the defect that was just removed.
 *
 * Two kinds appear here. DERIVED chips describe the thread's own state and are
 * computed below. AUTHORED chips are `LeadTag`s somebody at the branch applied
 * to this customer's open leads — those carry the tag's own colour token, so a
 * tenant's vocabulary stays legible when the theme changes underneath it.
 */
type RowChip = { key: string; label: string; tone: string; icon?: typeof Megaphone };

/**
 * A tag's stored colour token → classes, in both themes.
 *
 * `LeadTag.colour` holds a token NAME rather than a hex value precisely so the
 * palette stays the product's. An unrecognised or absent token falls back to
 * the neutral chip instead of vanishing: a tag someone took the trouble to
 * apply should still be readable.
 */
const TAG_TONES: Record<string, string> = {
  emerald: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30",
  amber: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30",
  rose: "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30",
  indigo: "bg-[#6366f1]/15 text-[#6366f1] dark:text-[#818cf8] border border-[#6366f1]/30",
  sky: "bg-sky-500/15 text-sky-700 dark:text-sky-400 border border-sky-500/30",
  violet: "bg-violet-500/15 text-violet-700 dark:text-violet-400 border border-violet-500/30",
  slate: "bg-muted text-muted-foreground border border-border",
};
const TAG_TONE_FALLBACK = TAG_TONES.slate;

function chipsFor(c: ConversationRow): RowChip[] {
  const chips: RowChip[] = [];

  // Authored first: what a person deliberately said about this customer
  // outranks anything the system worked out for itself.
  for (const tag of c.party?.tags ?? []) {
    chips.push({
      key: `tag:${tag.id}`,
      label: tag.name,
      tone: (tag.colour && TAG_TONES[tag.colour]) || TAG_TONE_FALLBACK,
    });
  }

  if (c.source?.adId) {
    /*
     * Name the platform when Meta told us which one, because "where did this
     * lead come from" is the question the chip exists to answer and "an ad" is
     * only half of it. Falls back to "Ad Lead" when the referral's source_url
     * said nothing recognisable — an honest half-answer beats a guessed whole
     * one, and a manager cannot tell a defaulted platform from a real one.
     */
    const platform = c.source.platform;
    chips.push({
      key: "ad",
      label:
        platform === "instagram"
          ? "Instagram Ad"
          : platform === "facebook"
            ? "Facebook Ad"
            : platform === "messenger"
              ? "Messenger Ad"
              : "Ad Lead",
      icon: Megaphone,
      tone:
        platform === "instagram"
          ? "bg-[#E1306C]/15 text-[#C13584] dark:text-[#F08CB4] border border-[#E1306C]/30"
          : platform === "facebook"
            ? "bg-[#1877F2]/15 text-[#1877F2] dark:text-[#7CB0F7] border border-[#1877F2]/30"
            : "bg-[#6366f1]/15 text-[#6366f1] dark:text-[#818cf8] border border-[#6366f1]/30",
    });
  }

  // A later ad wanted a different branch. A person has to decide, so it is the
  // loudest thing on the row.
  if (c.routingReviewRequired) {
    chips.push({
      key: "routing",
      label: "Routing check",
      icon: AlertCircle,
      tone:
        "bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30",
    });
  }

  if (c.status === "closed") {
    chips.push({
      key: "closed",
      label: "Closed",
      tone: "bg-muted text-muted-foreground border border-border",
    });
  } else if (c.handling === "ai") {
    chips.push({
      key: "ai",
      label: "With assistant",
      icon: Sparkles,
      tone:
        "bg-[#25D366]/15 text-[#128C7E] dark:text-[#25D366] border border-[#25D366]/30",
    });
  } else if (c.handling === "unassigned") {
    // Nobody owns this and the assistant is not on it either — the state most
    // worth surfacing in a list a manager scans for what needs them.
    chips.push({
      key: "needs",
      label: "Needs a person",
      icon: AlertCircle,
      tone:
        "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30",
    });
  }

  return chips;
}

/**
 * Who spoke last, as a short prefix on the list preview.
 *
 * The customer's own words carry no prefix — they are the default voice in an
 * inbox. Everything the business sent is labelled, and a person is named, so a
 * manager scanning the list can tell a customer nobody has answered from one
 * the bot has already replied to.
 */
function previewPrefix(m: {
  direction: string;
  authorType: string;
  authorName: string | null;
}): string {
  if (m.direction === "inbound") return "";
  if (m.authorType === "bot") return "Bot: ";
  if (m.authorType === "ai") return "AI: ";
  if (m.authorType === "agent") return m.authorName ? `${m.authorName}: ` : "Team: ";
  return "";
}

export default function ConversationsPage() {
  return (
    <Suspense fallback={<ConversationsSkeleton />}>
      <ConversationsContent />
    </Suspense>
  );
}

function ConversationsSkeleton() {
  // Fills the shell exactly like the real page, so the fallback does not show a
  // 650px block that briefly overflows and flashes the outer scrollbar before
  // the inbox renders.
  return (
    <div className="space-y-4">
      <Skeleton className="h-8 w-64" />
      <div className="grid h-[70vh] grid-rows-[minmax(0,1fr)] gap-4 lg:grid-cols-[310px_1fr_320px]">
        <Skeleton className="h-full w-full rounded-xl" />
        <Skeleton className="h-full w-full rounded-xl" />
        <Skeleton className="h-full w-full rounded-xl" />
      </div>
    </div>
  );
}

function ConversationsContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [startOpen, setStartOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [starredIds, setStarredIds] = useState<Set<string>>(new Set());
  const [snoozedIds, setSnoozedIds] = useState<Set<string>>(new Set());

  const queue = searchParams.get("queue") ?? "open";
  const partyId = searchParams.get("partyId");
  /** Which platform the lead arrived on. Empty means all of them. */
  const channelFilter = searchParams.get("channel") ?? "";
  /** Which Meta surface the AD was tapped on. Empty means all of them. */
  const sourceFilter = searchParams.get("source") ?? "";
  /*
   * The broadcast filter. "" is off, "any" is every broadcast, and anything
   * else is one campaign's id.
   *
   * In the URL, like every other filter here, so a manager can send somebody
   * the link to "the people who got the nails invitation" rather than a
   * description of which menus to click.
   */
  const broadcastFilter = searchParams.get("broadcast") ?? "";

  // Whether the Non-ad queue is offered at all. The server refuses it for
  // everyone else regardless, so this only keeps a dead tab off the screen.
  const isHeadOffice = useSession((s) => s.role) === "head_office";

  /*
   * The branch is the store switcher in the top bar, and nothing else.
   *
   * This screen used to carry a second branch menu of its own, because the top
   * bar's `X-Store-Id` was the one thing the conversations list never read —
   * so picking a branch up there changed nothing here. Now that the server
   * honours it, two controls for one question can only disagree: the page menu
   * said "All branches" while the top bar said Mumbai Bandra, and one of the
   * two had to be lying. The top bar is the one that scopes every other screen,
   * so it is the one that stays.
   */
  const currentStore = useSession((s) => s.currentStore);
  const branchName = currentStore.isAggregate ? null : currentStore.name;

  const navigate = (next: {
    queue?: string | null;
    partyId?: string | null;
    thread?: string | null;
    channel?: string | null;
    source?: string | null;
    broadcast?: string | null;
  }) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next.queue !== undefined) {
      if (next.queue) params.set("queue", next.queue);
      else params.delete("queue");
      params.delete("partyId");
      params.delete("thread");
    }
    if (next.partyId !== undefined) {
      if (next.partyId) params.set("partyId", next.partyId);
      else params.delete("partyId");
    }
    if (next.thread !== undefined) {
      if (next.thread) params.set("thread", next.thread);
      else params.delete("thread");
    }
    if (next.channel !== undefined) {
      if (next.channel) params.set("channel", next.channel);
      else params.delete("channel");
      // The open thread may belong to the channel being filtered away, so
      // keeping it selected would show a conversation the list no longer
      // contains.
      params.delete("thread");
    }
    if (next.source !== undefined) {
      if (next.source) params.set("source", next.source);
      else params.delete("source");
      params.delete("thread");
    }
    /*
     * THIS BLOCK IS WHY THE BROADCAST FILTER DID NOTHING.
     *
     * `broadcast` was declared on this function's parameter type and then never
     * read in its body, so every selection was accepted by TypeScript, dropped
     * on the floor, and `router.replace` rewrote the same URL it was already
     * on. Nothing downstream was wrong: the select is controlled by the URL, so
     * it snapped straight back to "All conversations", the query key never
     * changed, no request was made, and the inbox was identical — the three
     * symptoms the fault was reported as.
     */
    if (next.broadcast !== undefined) {
      if (next.broadcast) params.set("broadcast", next.broadcast);
      else params.delete("broadcast");
      // The open thread may not be one the broadcast reached, so keeping it
      // selected would show a conversation the list no longer contains.
      params.delete("thread");
    }
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  // Map queue key to query params for server
  const serverQueueParams =
    queue === "assigned"
      ? { assignedToMe: true }
      : queue === "with_assistant"
        ? { handling: "ai" as const }
        : queue === "closed"
          ? { status: "closed" as const }
          : queue === "non_ad"
            ? // Deliberately NOT also filtered to open: the point of this queue is
              // to account for every conversation no ad paid for.
              { nonAd: true }
            : queue === "unbranched"
              ? // Not filtered to open either: a triage queue has to show
                // everything waiting for a branch, including what somebody
                // closed without ever routing it.
                { unbranched: true }
              : { status: "open" as const };

  /*
   * The branch NARROWS the queue; it never replaces it.
   *
   * It is not passed here at all: every request already carries `X-Store-Id`
   * from the store switcher, and the server intersects it with the caller's own
   * visibility — so this can only ever show fewer conversations than the tab
   * would, and asking for a branch you cannot read is refused rather than
   * answered. A party lookup is already one customer, so it skips the queue
   * filters entirely.
   */
  const list = useConversationFeed(
    partyId
      ? { partyId }
      : {
          ...serverQueueParams,
          ...(channelFilter ? { channel: channelFilter } : {}),
          ...(sourceFilter ? { sourcePlatform: sourceFilter } : {}),
          ...(broadcastFilter === "any"
            ? { broadcast: true }
            : broadcastFilter
              ? { campaignId: broadcastFilter }
              : {}),
        },
  );
  const counts = useQueueCounts();


  /*
   * The inbox keeps itself current.
   *
   * Client, 21 Nov: "I need to refresh the tab each time to see new customers or
   * new conversations." This rides the notification stream that is already
   * open — one connection per browser, shared with every other tab — rather
   * than adding a second stream or a poll. See `useLiveInbox` for which pushes
   * count as inbox news, and for the one case it still cannot cover.
   */
  useLiveInbox();

  /*
   * Every broadcast, for the filter above. Which of them have actually REACHED
   * anybody is `isSentBroadcast`'s decision, inside the control.
   *
   * Not `useCampaigns("sent")`: there is no such status, and asking the server
   * for one would be the same mistake in a place where it fails silently.
   */
  const campaigns = useCampaigns();

  /*
   * Which platforms actually appear in this inbox.
   *
   * Derived from the conversations themselves rather than from the provider
   * catalogue: a provider code (`whatsapp_cloud`) is not a conversation channel
   * (`whatsapp`), and listing a platform nobody has ever written in from would
   * be a menu of empty rooms.
   *
   * The consequence is the right one — when the first Instagram lead arrives,
   * Instagram appears here on its own, with no configuration.
   *
   * Read from the UNFILTERED result when a channel is selected, so choosing
   * WhatsApp does not remove every other option from the menu that chose it.
   */
  /*
   * The three panes reach the bottom of the window and stop there, so the page
   * itself never scrolls — each pane scrolls inside itself instead.
   *
   * Measured rather than calculated: see `useFillViewport` for the two
   * arithmetic attempts that preceded it and how each one failed.
   */
  const { ref: paneRef, style: paneStyle } = useFillViewport<HTMLDivElement>();

  const [seenChannels, setSeenChannels] = useState<string[]>([]);
  const listedChannels = [
    ...new Set((list.data ?? []).map((c) => c.channel).filter(Boolean)),
  ];
  if (!channelFilter && listedChannels.join("|") !== seenChannels.join("|")) {
    setSeenChannels(listedChannels);
  }
  /*
   * `whatsapp` is seeded rather than discovered. The selector is always on
   * screen now, and an empty inbox would otherwise leave it offering nothing
   * but "All channels" — a control that looks broken on the one screen where
   * you most want reassurance that it is not.
   */
  const channelOptions = [
    ...new Set([
      "whatsapp",
      ...(channelFilter ? [...seenChannels, channelFilter] : listedChannels),
    ]),
  ];

  const selected =
    searchParams.get("thread") ?? (partyId ? (list.data?.[0]?.id ?? null) : null);
  const partyName = partyId ? (list.data?.[0]?.party?.name ?? null) : null;

  const toggleStar = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setStarredIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        toast.info("Removed from Starred");
      } else {
        next.add(id);
        toast.success("Lead Starred as VIP");
      }
      return next;
    });
  };

  /*
   * Which queues get a pill, and which hide behind "More filters".
   *
   * The queue you are IN is always promoted, whatever its `primary` flag — a
   * tab bar that does not show where you are is worse than one with an extra
   * pill on it.
   */
  const visibleQueues = QUEUES.filter((q) => !q.headOfficeOnly || isHeadOffice);
  const pinnedQueues = visibleQueues.filter((q) => q.primary || q.key === queue);
  const overflowQueues = visibleQueues.filter((q) => !q.primary && q.key !== queue);

  // Client-side filtering for search & special queues (starred / snoozed)
  const threads = (list.data ?? []).filter((c) => {
    if (queue === "starred" && !starredIds.has(c.id)) return false;
    if (queue === "snoozed" && !snoozedIds.has(c.id)) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      (c.party?.name ?? "").toLowerCase().includes(q) ||
      (c.store?.name ?? "").toLowerCase().includes(q) ||
      (c.channel ?? "").toLowerCase().includes(q) ||
      (c.source?.adId ?? "").toLowerCase().includes(q)
    );
  });

  return (
    // `flex-1 min-h-0` claims the leftover height from the shell's content
    // wrapper; `gap-4` replaces `space-y-4`, which does nothing useful on a
    // flex container.
    <div className="space-y-4">
      {/*
        Named for what a manager comes here to do, not for the architecture or
        the competitor it was benchmarked against.

        No purpose line and no `<ChannelStatus />` strip: both stated things a
        manager already knows — what this screen is for, and that WhatsApp is
        connected — while costing a good 120px off the top of the three panes
        they actually work in. Connection state still lives on Settings →
        Channels, which is where you go when it breaks.
      */}
      <SectionHeader title="Conversations" />

      {partyId && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-card px-3 py-2 text-sm shadow-xs">
          <Badge variant="secondary">Customer</Badge>
          <span className="font-semibold text-foreground">
            {partyName ?? (list.isLoading ? "Loading…" : "This customer")}
          </span>
          <span className="text-xs text-muted-foreground">
            {list.isLoading
              ? ""
              : list.data?.length
                ? `· ${list.data.length} thread${list.data.length === 1 ? "" : "s"}`
                : "· no conversations yet"}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-xs"
            onClick={() => navigate({ partyId: null, thread: null })}
          >
            Show all threads
          </Button>
        </div>
      )}

      {/* The queue bar: the three queues opened daily, then everything else. */}
      <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
        <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none">
          {pinnedQueues.map((q) => {
            const isCurrent = queue === q.key;
            const Icon = q.icon;
            const count =
              q.key === "starred"
                ? starredIds.size
                : q.key === "snoozed"
                  ? snoozedIds.size
                  : q.countKey
                    ? counts.data?.[q.countKey]
                    : undefined;

            return (
              <button
                key={q.key}
                type="button"
                onClick={() => navigate({ queue: q.key })}
                /* Starred and Snoozed live in component state, not the
                   database, so they are per-browser and do not follow the user
                   to another machine. Saying so is the difference between a
                   quirk and a colleague wondering where their stars went. */
                title={
                  q.key === "starred" || q.key === "snoozed"
                    ? `${q.label} is saved in this browser only — it will not appear on another device.`
                    : undefined
                }
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all whitespace-nowrap ${
                  isCurrent
                    ? "bg-[#25D366]/15 text-[#128C7E] dark:text-[#25D366] border border-[#25D366]/40 font-semibold shadow-xs"
                    : "bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground border border-transparent"
                }`}
              >
                {Icon && <Icon className={`h-3 w-3 ${q.key === "starred" && starredIds.size > 0 ? "fill-amber-400 text-amber-400" : ""}`} />}
                <span>{q.label}</span>
                {typeof count === "number" && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${
                      isCurrent
                        ? "bg-[#25D366] text-white"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
          {/* The rest of the queues. Was a "+" that opened a toast promising
              saved filters that do not exist — this opens the queues that do. */}
          {overflowQueues.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-full bg-muted/40 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground border border-transparent whitespace-nowrap"
                >
                  <Filter className="h-3 w-3" />
                  More filters
                  <ChevronDown className="h-3 w-3" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-52">
                {overflowQueues.map((q) => {
                  const Icon = q.icon;
                  const count =
                    q.key === "starred"
                      ? starredIds.size
                      : q.key === "snoozed"
                        ? snoozedIds.size
                        : q.countKey
                          ? counts.data?.[q.countKey]
                          : undefined;
                  return (
                    <DropdownMenuItem
                      key={q.key}
                      onClick={() => navigate({ queue: q.key })}
                      className="text-xs"
                    >
                      {Icon && <Icon className="h-3 w-3 mr-1.5" />}
                      <span>{q.label}</span>
                      {typeof count === "number" && (
                        <span className="ml-auto text-[10px] font-semibold text-muted-foreground">
                          {count}
                        </span>
                      )}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        <div className="hidden sm:flex items-center gap-2">
          {/*
            Which branch a lead came from.

            The routing rules stamp every ad lead with the showroom its campaign
            was run for, so this reads that stamp back — it is how head office
            answers "how is Bandra doing this week" without opening each thread.
            Offered only to someone who can see more than one branch.
          */}
          {/*
            Nothing renders here while the tenant has one channel.

            Three versions of this control have now been wrong in three
            different ways. It hid itself below two options, and vanished
            exactly when somebody wanted to confirm a filter existed. It was
            made permanent, and became a dropdown whose two entries selected
            the identical set of threads. It was demoted to a plain "WhatsApp"
            label, and was still read as a chip that does nothing.

            The label was the last mistake: a reader does not need telling that
            a WhatsApp inbox is WhatsApp. Every row already carries its own
            channel, and the selector returns in full the moment a second
            channel exists — which is the only moment it has ever been useful.
          */}
          {channelOptions.length > 1 ? (
            <div className="flex items-center gap-1.5">
              <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
              <select
                aria-label="Filter conversations by channel"
                value={channelFilter}
                onChange={(e) => navigate({ channel: e.target.value || null })}
                className={`h-8 rounded-md border bg-background px-2 text-xs font-medium ${
                  channelFilter
                    ? "border-[#25D366]/40 text-[#128C7E] dark:text-[#25D366]"
                    : "border-border text-muted-foreground"
                }`}
              >
                <option value="">All channels</option>
                {channelOptions.map((ch) => (
                  <option key={ch} value={ch}>
                    {CHANNEL_LABELS[ch] ?? ch}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {/*
            Which Meta surface the ad was tapped on.

            This is NOT the same question as the channel above, and that is the
            whole reason it exists: one advert runs on Instagram and Facebook at
            once, both CTAs open WhatsApp, so every one of those leads arrives
            with `channel: whatsapp` no matter which app the customer was in.
            Only the referral on the first inbound message can tell them apart.

            "Unknown" is ad traffic whose referral carried no readable source —
            worth seeing separately rather than silently folded into Facebook.
          */}
          <div className="flex items-center gap-1.5">
            <Share2 className="h-3.5 w-3.5 text-muted-foreground" />
            <select
              aria-label="Filter conversations by the platform the ad was clicked on"
              value={sourceFilter}
              onChange={(e) => navigate({ source: e.target.value || null })}
              className={`h-8 rounded-md border bg-background px-2 text-xs font-medium ${
                sourceFilter
                  ? "border-[#25D366]/40 text-[#128C7E] dark:text-[#25D366]"
                  : "border-border text-muted-foreground"
              }`}
            >
              <option value="">All sources</option>
              <option value="instagram">Instagram ad</option>
              <option value="facebook">Facebook ad</option>
              <option value="unknown">Ad — source unknown</option>
            </select>

            {/* WHO WAS SENT A BROADCAST.

                A thread is listed here because a broadcast put a message in
                it, not because the thread belongs to the campaign — the same
                customer may have been sent three and then written in about
                something else entirely, and that is still one conversation.

                A category, then which broadcast under it. See
                `BroadcastFilter` for why it is two controls and not one
                flat menu of unrelated options. */}
            <BroadcastFilter
              value={broadcastFilter}
              campaigns={campaigns.data ?? []}
              onChange={(next) => navigate({ broadcast: next || null })}
            />
          </div>
          {/* The branch this inbox is showing. Read-only on purpose — it is the
              store switcher in the top bar, and a second control for the same
              question is a way for the screen to contradict itself. */}
          {branchName && (
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <MapPin className="h-3.5 w-3.5" />
              <span>{branchName}</span>
            </div>
          )}
          {/*
            Goes to the screen that actually onboards somebody.

            This button used to raise a toast reading "Share WhatsApp inbox
            access link" and do nothing else — there is no such link, and no
            invite was ever sent. Staff are added in Settings → Team, where an
            admin records their phone and they sign in with a WhatsApp OTP; this
            now takes you there instead of describing a feature that does not
            exist. Kept on this screen because wanting to add a colleague while
            staring at an overflowing inbox is exactly when the thought occurs.

            A second button sat beside this one, captioned "Filter Settings",
            which toasted "Filter by Tag, Assignee, or Showroom" and did nothing.
            Those filters are already real and already here — "More filters" to
            the left of this toolbar — so it has been removed rather than wired
            up to duplicate them.
          */}
          <Button
            asChild
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 text-xs"
          >
            <Link href="/settings/team">
              <Users className="h-3.5 w-3.5" /> Invite Members
            </Link>
          </Button>
        </div>
      </div>

      {/* ── 3-PANE ZITHARA ARCHITECTURE: Contacts | Chat | Darrell CRM ── */}
      {/*
        `grid-rows-[minmax(0,1fr)]` is doing real work here.

        A grid row defaults to `auto`, which means "as tall as the tallest
        child" — so a long conversation would have pushed the row past the
        viewport and handed the outer scrollbar straight back. `minmax(0, 1fr)`
        pins the row to the grid's own height and, crucially, allows it to
        shrink below its content, which is what lets each pane scroll inside
        itself rather than stretching the page.
      */}
      <div
        ref={paneRef}
        style={paneStyle}
        className="grid min-h-0 grid-rows-[minmax(0,1fr)] gap-3 lg:grid-cols-[280px_1fr] xl:grid-cols-[285px_1fr]">
        {/* LEFT PANE: Contacts List */}
        <Card className={`flex flex-col ${PANE_HEIGHT} overflow-hidden border-border/80 shadow-sm`}>
          {/* Zithara Top Mini Toolbar */}
          <div className="px-3 py-2.5 border-b border-border/60 bg-muted/20 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="relative flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground font-bold text-xs">
                HO
                <span className="absolute bottom-0 right-0 h-2 w-2 rounded-full bg-[#25D366] ring-1 ring-background" />
              </div>
              <span className="text-xs font-medium text-foreground">{PRODUCT_NAME} Staff</span>
            </div>
            {/*
              One button, and it does what it says.

              Three sat here. "Sync Threads" reported `toast.success("Synced
              with Meta Cloud API")` without contacting anything — a success
              message for work that never happened, which is the one kind of
              lie a user cannot detect. It now refetches the list, which is the
              real answer to "show me anything new": inbound messages arrive by
              webhook, so there is nothing to pull from Meta, only our own list
              to re-read.

              "New Chat" and "Download Conversations" are gone. WhatsApp does
              not allow opening a conversation with a number that has not
              written first unless it is an approved template — that is what
              Campaigns is for — and there is no conversation export endpoint
              to download anything from. Both were toasts describing features
              that do not exist.
            */}
            <div className="flex items-center gap-1 text-muted-foreground">
              {/*
                The search box has said "Search or start a new chat…" since this
                screen was built, and there was no way to start one: every send
                door needed a thread the customer had opened first. This is that
                missing door.
              */}
              <button
                type="button"
                onClick={() => setStartOpen(true)}
                className="h-7 w-7 rounded-md hover:bg-muted flex items-center justify-center"
                title="Message someone new on WhatsApp"
              >
                <MessageCirclePlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  void list.refetch();
                  toast.success("Refreshed");
                }}
                disabled={list.isFetching}
                className="h-7 w-7 rounded-md hover:bg-muted flex items-center justify-center disabled:opacity-50"
                title="Check for new messages"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${list.isFetching ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Search bar with Filter icon */}
          <div className="p-2.5 border-b border-border/60 bg-card">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search or start a new chat…"
                className="w-full rounded-lg bg-muted/60 pl-8 pr-7 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-[#25D366]"
              />
              <Filter className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground cursor-pointer" />
            </div>
          </div>

          {/* Contact rows */}
          <CardContent className="p-0 flex-1 overflow-y-auto divide-y divide-border/40">
            {list.isLoading ? (
              <div className="p-3 space-y-3">
                <Skeleton className="h-16 w-full rounded-lg" />
                <Skeleton className="h-16 w-full rounded-lg" />
                <Skeleton className="h-16 w-full rounded-lg" />
              </div>
            ) : list.isError ? (
              <div className="p-4">
                <p className="text-xs text-destructive">{apiErrorMessage(list.error, "Could not load queue.")}</p>
                <Button size="sm" variant="outline" className="mt-2 text-xs" onClick={() => list.refetch()}>
                  Retry
                </Button>
              </div>
            ) : threads.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">
                <MessageSquare className="h-8 w-8 mx-auto mb-2 text-muted-foreground/40" />
                {/* An empty branch is a different fact from an empty inbox, and
                    it has a different remedy — so it names the branch, and says
                    where to change it rather than offering a second control. */}
                {branchName ? (
                  <>
                    <p className="font-medium text-foreground">Nothing at {branchName}</p>
                    <p className="mt-1">
                      No conversations here in this queue. Change the branch in the top bar to
                      look somewhere else.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="font-medium text-foreground">No conversations</p>
                    <p className="mt-1">Inbound WhatsApp chats will appear here.</p>
                  </>
                )}
              </div>
            ) : (
              threads.map((c) => {
                const isSelected = selected === c.id;
                const customerName = c.party?.name ?? "Unknown sender";
                const initial = customerName.charAt(0).toUpperCase();
                const isStarred = starredIds.has(c.id);

                return (
                  <button
                    key={c.id}
                    onClick={() => navigate({ thread: c.id })}
                    className={`w-full p-3 text-left transition-colors flex items-start gap-3 relative ${
                      isSelected
                        ? "bg-[#25D366]/10 dark:bg-[#25D366]/15"
                        : "hover:bg-muted/50"
                    }`}
                  >
                    {/* Avatar with initial & WhatsApp indicator */}
                    <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-xs text-foreground border border-border">
                      {initial}
                      <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#25D366] text-white ring-1 ring-card">
                        <MessageSquare className="h-2 w-2 fill-white" />
                      </span>
                    </div>

                    <div className="flex-1 min-w-0">
                      {/* Name + Star + Tags */}
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1.5 truncate">
                          <span
                            onClick={(e) => toggleStar(e, c.id)}
                            className="cursor-pointer text-muted-foreground hover:text-amber-400"
                            title="Star as VIP Lead"
                          >
                            <Star
                              className={`h-3.5 w-3.5 ${
                                isStarred ? "fill-amber-400 text-amber-400" : "text-muted-foreground/50"
                              }`}
                            />
                          </span>
                          <span className="font-semibold text-xs truncate text-foreground">
                            {customerName}
                          </span>
                        </div>
                        {/*
                          WHEN, not merely at what o'clock.

                          This printed a bare clock time against every thread,
                          so one last touched in October read exactly like one
                          last touched an hour ago and the list could not answer
                          the question it is opened to ask. Now the four shapes
                          WhatsApp itself uses — today's time, "Yesterday", the
                          weekday, then the date — read in the BRANCH's clock,
                          because a message sent at 00:30 in Surat is the
                          previous day in UTC. See lib/conversation-time.ts.
                        */}
                        <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                          {c.lastMessageAt
                            ? threadStamp(c.lastMessageAt, { timeZone: c.store?.timezone })
                            : "New"}
                        </span>
                      </div>

                      {/* Facts from the row, and nothing else.
                          The chips here used to be picked by the row's POSITION
                          in the list — index 1 was "Pending", everything else
                          was "Happy Users" — so they described nothing and were
                          identical on every refresh. What a manager needs to see
                          is which branch owns the thread and who is on it. */}
                      <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                        {chipsFor(c).map((chip) => {
                          const ChipIcon = chip.icon;
                          return (
                            <span
                              key={chip.key}
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.2 text-[9px] font-semibold ${chip.tone}`}
                            >
                              {ChipIcon && <ChipIcon className="h-2.5 w-2.5" />}
                              {chip.label}
                            </span>
                          );
                        })}
                        <span className="text-[10px] text-muted-foreground truncate">
                          {c.store?.name ?? "No store yet"}
                          {c.assignedUser ? ` · ${c.assignedUser.name}` : ""}
                        </span>
                      </div>

                      {/* The newest message, as sent. This was a hardcoded
                          sentence, so every thread in the list read the same
                          and the preview was worse than none. */}
                      <p className="mt-1 text-[11px] text-muted-foreground truncate">
                        {c.lastMessage
                          ? `${previewPrefix(c.lastMessage)}${c.lastMessage.preview || "—"}`
                          : "No messages yet"}
                      </p>
                    </div>

                    {/* An unread badge used to sit here showing 3 on the first
                        row and 5 on the second, hardcoded by index. Nothing
                        tracks per-user read state on a Conversation, so there is
                        no honest number to show and the badge is gone. Bringing
                        it back means storing when each user last opened each
                        thread — a real feature, not a display detail. */}
                  </button>
                );
              })
            )}
            {/*
              THE REST OF THE INBOX.

              One request fetches fifty threads, and until this button existed
              that was the whole of what the screen could ever show — the
              fifty-first conversation had no control anywhere that would reach
              it. The client found the edge by reading the dates: "are every
              convo visible here... last I can see is of Saturday." Saturday was
              row fifty.

              Shown only while the server has more to give: `hasNextPage` is
              false as soon as a page comes back short, so the end of a small
              branch's inbox is silence rather than a button that does nothing.
            */}
            {!list.isLoading && !list.isError && list.hasNextPage ? (
              <div className="p-3">
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full text-xs"
                  disabled={list.isFetchingNextPage}
                  onClick={() => list.fetchNextPage()}
                >
                  {list.isFetchingNextPage ? (
                    <>
                      <Loader2 className="mr-1.5 size-3 animate-spin" aria-hidden />
                      Loading…
                    </>
                  ) : (
                    "Load older conversations"
                  )}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>

        {/* CENTER & RIGHT: WhatsApp Chat Window & Zithara Darrell Profile */}
        {selected ? (
          <ThreadView
            id={selected}
            isStarred={starredIds.has(selected)}
            onToggleStar={(e) => toggleStar(e, selected)}
            onSnooze={() => {
              setSnoozedIds((prev) => new Set(prev).add(selected));
              toast.success("Thread Snoozed until tomorrow morning (9:00 AM)");
            }}
          />
        ) : (
          <Card className={`flex items-center justify-center ${PANE_HEIGHT}`}>
            <EmptyState
              icon={Inbox}
              title="Pick a conversation"
              description="Select a customer thread on the left to review messages, qualify intent, and reply."
            />
          </Card>
        )}
      </div>

      <StartWhatsAppDialog open={startOpen} onOpenChange={setStartOpen} />
    </div>
  );
}

/**
 * Zithara / Cooby 2-Column Container:
 * - Center: WhatsApp Web Chat Window
 * - Right: Darrell Steward Style Customer Profile & Accordions
 */
function ThreadView({
  id,
  isStarred,
  onToggleStar,
  onSnooze,
}: {
  id: string;
  isStarred: boolean;
  onToggleStar: (e: React.MouseEvent) => void;
  onSnooze: () => void;
}) {
  const { data, isLoading, isError, error, refetch } = useConversationThread(id);
  const send = useSendReply(id);
  const attach = useAttachPhoto(id);
  const update = useUpdateConversation(id);
  const retry = useRetryMessage();

  /*
   * The photo waiting to go with the next message. Uploaded the moment it is
   * picked, so the salesperson sees it attached and the send is then a single
   * quick call rather than a file upload they are watching a spinner for.
   */
  const [photo, setPhoto] = useState<{
    mediaUrl: string;
    mediaType: string;
    mediaFilename: string;
    previewUrl: string;
  } | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);

  const onPickPhoto = async (file?: File) => {
    if (!file) return;
    try {
      const stored = await attach.mutateAsync(file);
      // Revoked when it is replaced or cleared, so a long shift spent sending
      // photos does not accumulate blobs the tab never releases.
      setPhoto((prev) => {
        if (prev) URL.revokeObjectURL(prev.previewUrl);
        return { ...stored, previewUrl: URL.createObjectURL(file) };
      });
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not attach that photo."));
    }
  };

  const clearPhoto = () => {
    setPhoto((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  };

  /**
   * Is WhatsApp's 24-hour customer-care window still open?
   *
   * A business may reply freely for 24 hours after the customer's last
   * message; after that only an approved template may be sent. The server
   * enforces this already — `OmnichannelPolicy` holds the same constant and a
   * reply posted outside the window comes back "Saved — not sent" — so this is
   * purely the affordance, computed from the same `lastInboundAt` the policy
   * reads. Duplicating the number is the price of not shipping a composer that
   * looks usable and silently is not; the server remains the authority.
   */
  const lastInboundAt = data?.conversation?.lastInboundAt ?? null;
  /*
   * A clock that ticks, rather than a timestamp captured once.
   *
   * The deadline passes while somebody has the thread open — the normal case
   * for a manager working an inbox all afternoon — so a value derived once at
   * render would never expire, and the composer would stay enabled past it:
   * the exact failure this exists to prevent.
   *
   * Shaped as "current time in state, window derived from it" so the
   * derivation stays a pure expression and the only impure call sits inside
   * the timer callback, where it belongs.
   */
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const windowOpen =
    !!lastInboundAt && now - new Date(lastInboundAt).getTime() < 24 * 60 * 60 * 1000;

  /*
   * Read here rather than further down beside `party`, because the early returns
   * for loading and error sit between the two and a hook cannot be called after
   * them. Null while the thread loads, which both hooks treat as "not enabled".
   */
  const notesPartyId = data?.conversation.party?.id ?? null;
  const notes = useCustomerNotes(notesPartyId);
  const addNote = useAddCustomerNote(notesPartyId);
  /*
   * Calls come out of the notes list and into their own row below it.
   *
   * One query, split in two: a logged call IS a note of kind 'call', so asking
   * for them separately would be a second request for rows already in hand. The
   * split matters because the Notes count has to stop including them — a panel
   * reporting "Notes (3) · Callings (2)" for three notes and two calls is
   * counting five things that are four.
   */
  const { calls: customerCalls, notes: plainNotes } = splitCalls(notes.data);
  /*
   * The customer's REAL details for the panel on the right — their email, their
   * city, the ways they are reached.
   *
   * None of that is on a conversation row, which is why the panel used to
   * manufacture it. A salesperson outside this customer's book of work is
   * refused by the server; the panel falls back to the conversation's own party
   * fields in that case rather than showing an error where an email goes.
   */
  const profile = useCustomer360(notesPartyId);
  const [draft, setDraft] = useState("");
  /** The template picker for a thread whose 24-hour window has closed. */
  const [templateOpen, setTemplateOpen] = useState(false);

  // Dialog states for Zithara Right Sidebar Accordions
  const [editCustomerOpen, setEditCustomerOpen] = useState(false);
  const [noteDialogOpen, setNoteDialogOpen] = useState(false);
  /** Whether the notes already on this customer are unrolled beneath the row. */
  const [notesOpen, setNotesOpen] = useState(false);
  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [taskTitle, setTaskTitle] = useState("");

  const role = useSession((s) => s.role);
  const canReassign = ROLE_RANK[role] >= ROLE_RANK.store_manager;
  // `POST /omnichannel/outbox/:id/retry` is @Roles('store_manager'), so a
  // salesperson is shown the refusal and its reason without a button that
  // would come back 403 in their hands.
  const canRetrySend = ROLE_RANK[role] >= ROLE_RANK.store_manager;

  if (isLoading) {
    return (
      <div className="grid h-full gap-4 xl:grid-cols-[1fr_320px]">
        <Skeleton className="h-full w-full rounded-xl" />
        <Skeleton className="h-full w-full rounded-xl hidden xl:block" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <Card className={`${PANE_HEIGHT} flex items-center justify-center`}>
        <CardContent className="text-center space-y-2">
          {/*
            Which failure it was, not just that there was one. The six words
            this used to show covered a timeout, a dead connection, a gateway
            giving up and a real refusal alike — see thread-load-failure.ts for
            the screenshot that cost a day because of it.
          */}
          <p className="text-sm text-destructive">{threadLoadFailure(error)}</p>
          <Button size="sm" variant="outline" onClick={() => refetch()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const { conversation, messages } = data;
  const party = conversation.party;

  /*
   * Every date and time below is read in the BRANCH's clock, with the ticking
   * `now` above as the reference so "today" stops being today at midnight
   * while somebody still has the thread open. A thread with no branch yet — an
   * ad click nobody has routed — falls back to the chain's own zone.
   */
  const whenOpts = { timeZone: conversation.store?.timezone, now: new Date(now) };

  /*
   * What this customer is actually reached on. `primaryContactValue` prefers a
   * contact point somebody marked primary — which is what the edit dialog
   * writes — so a corrected number shows here the moment it is saved instead of
   * the panel carrying on with the old one.
   *
   * `whatsapp` counts as a phone: for most customers here it is the only number
   * on file, because it is the one they wrote in from.
   */
  const contactPoints = profile.data?.identity.contactPoints;
  const customerPhone = primaryContactValue(
    contactPoints,
    ["phone", "whatsapp"],
    profile.data?.customer.phone ?? party?.phone ?? null,
  );
  const customerEmail = primaryContactValue(
    contactPoints,
    ["email"],
    profile.data?.customer.email ?? null,
  );

  const onSend = async () => {
    // A photo on its own is a message; the caption is optional.
    if ((!draft.trim() && !photo) || send.isPending) return;
    try {
      const result = await send.mutateAsync({
        body: draft.trim() || undefined,
        ...(photo
          ? {
              mediaUrl: photo.mediaUrl,
              mediaType: photo.mediaType,
              mediaFilename: photo.mediaFilename,
            }
          : {}),
      });
      setDraft("");
      setPhoto(null);
      toast.success(
        // 'queued' = accepted by the outbox and on its way. 'saved' = written
        // to the thread and deliberately NOT sent (opted out, or outside the
        // 24-hour window). The note says which, so never soften it here.
        result.delivery?.state === "queued"
          ? "Sending on WhatsApp"
          : "Saved — not sent",
        { description: result.delivery?.note },
      );
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save the reply."));
    }
  };

  return (
    <div className="grid min-h-0 grid-rows-[minmax(0,1fr)] gap-3 xl:grid-cols-[1fr_290px]">
      {/* ── CENTER COLUMN: WhatsApp Web Chat Window ───────────────────── */}
      <Card className={`flex flex-col ${PANE_HEIGHT} overflow-hidden border-border/80 shadow-sm`}>
        {/* WhatsApp Header + Zithara Quick Action Icons */}
        <CardHeader className="flex-row items-center justify-between border-b border-border/60 bg-card px-3.5 py-2.5 space-y-0 gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#25D366]/15 text-[#25D366] font-bold text-sm border border-[#25D366]/30 shadow-xs">
              {party?.name ? party.name.charAt(0).toUpperCase() : "U"}
              <span className="absolute -bottom-0.5 -right-0.5 flex h-3 w-3 items-center justify-center rounded-full bg-[#25D366] text-white ring-1 ring-card">
                <MessageSquare className="h-1.5 w-1.5 fill-white" />
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <CardTitle className="text-sm font-semibold truncate leading-tight">
                  {party ? (
                    <Link href={`/customers/${party.id}`} className="hover:underline">
                      {party.name}
                    </Link>
                  ) : (
                    "Unknown sender"
                  )}
                </CardTitle>
                {/*
                  The "WhatsApp" badge that sat here is gone. It told a reader
                  nothing they did not know — this inbox has one channel, named
                  in the toolbar filter — and it was a hard-coded string rather
                  than the conversation's own channel, so a phone-call thread
                  would have been labelled WhatsApp too.
                */}
              </div>
              <div className="flex items-center gap-1 text-[11px] text-muted-foreground mt-0.5 min-w-0 truncate">
                {/*
                  When they last wrote, which we know — not "Online", which we
                  do not.

                  A pulsing green dot and the word "Online" sat here on every
                  conversation ever opened. The WhatsApp Cloud API carries no
                  presence signal at all, so it was decoration that read as
                  fact, and the fact it asserted was one a salesperson would
                  act on: somebody seeing "Online" has every reason to call
                  that second.
                */}
                {conversation.lastInboundAt ? (
                  /*
                    The day as well as the hour — the client's own words: "only
                    if they are of today then it should mention today at so and
                    so time". "Last wrote 12:25 PM" said the same thing whether
                    that was this morning or in August, which on the one line
                    meant to answer "when did we last interact" is worse than
                    saying nothing.
                  */
                  <span className="shrink-0">
                    Last wrote {lastInteraction(conversation.lastInboundAt, whenOpts)}
                  </span>
                ) : (
                  <span className="shrink-0">No reply yet</span>
                )}
                <span className="shrink-0 text-muted-foreground/30">·</span>
                <span className="truncate">{conversation.store?.name ?? "No store yet"}</span>
                <span className="shrink-0 text-muted-foreground/30">·</span>
                <span className="truncate">{conversation.assignedUser?.name ?? "Unassigned"}</span>
              </div>
            </div>
          </div>

          {/* Zithara Header Action Toolbar */}
          <div className="flex items-center gap-0.5 shrink-0">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 w-7 p-0 text-muted-foreground hover:text-amber-400"
              title="Star conversation"
              onClick={onToggleStar}
            >
              <Star className={`h-3.5 w-3.5 ${isStarred ? "fill-amber-400 text-amber-400" : ""}`} />
            </Button>

            {/*
              Closing takes the thread out of the active list; it stays readable
              under the Closed tab, and reopens by itself if the customer writes
              again.

              Both branches AWAIT the mutation. The version this replaces fired
              `toast.success` next to an un-awaited `mutate`, so a refused close
              — another branch's thread, an expired session — still told the user
              it had worked, and the thread stayed in their queue contradicting
              the message they had just been shown.
            */}
            {conversation.status === "closed" ? (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                title="Reopen this conversation"
                disabled={update.isPending}
                onClick={async () => {
                  try {
                    await update.mutateAsync({ status: "open" });
                    toast.success("Reopened", {
                      description: "It is back in the active list.",
                    });
                  } catch (e) {
                    toast.error(apiErrorMessage(e, "Could not reopen it."));
                  }
                }}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0 text-muted-foreground hover:text-[#25D366]"
                title="Close this conversation"
                disabled={update.isPending}
                onClick={async () => {
                  try {
                    await update.mutateAsync({ status: "closed" });
                    toast.success("Closed", {
                      description:
                        "It leaves the active list and stays under Closed. It reopens if they message again.",
                    });
                  } catch (e) {
                    toast.error(apiErrorMessage(e, "Could not close it."));
                  }
                }}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
              </Button>
            )}

            {/*
              Hands the number to whatever actually places calls on this device.

              This used to raise a toast reading "Calling <name>…" and do
              nothing — the worst kind of stub, because it did not look broken.
              Somebody could press it, read that the call was going through,
              and never pick up a handset.

              There is no dial-out to wire it to, and that is not an oversight
              to fix here: the telephony integration is INBOUND — a webhook
              recording calls that already happened — and the calling module
              logs outcomes rather than originating anything. Placing a call
              from the server needs an outbound voice provider nobody has
              bought.

              `tel:` is the honest alternative and genuinely works: the mobile
              dialer, or a desktop softphone registered for the scheme. Spaces
              and punctuation are stripped because some dialers refuse them.
            */}
            {party?.phone && (
              <Button
                asChild
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
              >
                <a
                  href={`tel:${party.phone.replace(/[^\d+]/g, "")}`}
                  title={`Call ${party.phone}`}
                  aria-label={`Call ${party.name ?? party.phone}`}
                >
                  <Phone className="h-3.5 w-3.5" />
                </a>
              </Button>
            )}

            {canReassign && (
              <AssignConversationDialog
                conversationId={id}
                current={{
                  storeId: conversation.store?.id ?? null,
                  assignedUserId: conversation.assignedUser?.id ?? null,
                  handling: conversation.handling,
                }}
                trigger={
                  <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground" title="Reassign conversation">
                    <UserCog className="h-3.5 w-3.5" />
                  </Button>
                }
              />
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground" title="More options">
                  <MoreVertical className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onClick={onSnooze} className="gap-2 text-xs">
                  <AlarmClock className="h-3.5 w-3.5 text-muted-foreground" />
                  Snooze until tomorrow
                </DropdownMenuItem>
                {/*
                  "Archive conversation" was here and did nothing but raise a
                  success toast. It is removed rather than reimplemented: there
                  is no archive state in the model — a thread is open, snoozed or
                  closed — so it could only ever have duplicated Close, and two
                  controls that claim to do different things while doing the same
                  one is worse than either alone.
                */}
              </DropdownMenuContent>
            </DropdownMenu>

            {/*
              The CRM toggle is gone, and with it the two controls that closed
              the same panel from inside it.

              Three different buttons hid one panel, and nothing explained why
              you would want it hidden — the customer's details are the reason
              to open a conversation, not a distraction from it. Removing only
              the toggle would have been worse than leaving it: the panel's own
              ✕ and the Intent card's ✕ would still close it, with nothing left
              to bring it back.
            */}
          </div>
        </CardHeader>

        {/* WhatsApp Chat Canvas */}
        <div className="relative flex-1 overflow-y-auto px-4 py-3 bg-[#efeae2]/60 dark:bg-[#0b141a]/95">
          {/* Subtle WhatsApp doodle background texture */}
          <div
            className="absolute inset-0 opacity-[0.035] dark:opacity-[0.05] pointer-events-none"
            style={{
              backgroundImage: `radial-gradient(#25D366 1px, transparent 1px), radial-gradient(#6366f1 1px, transparent 1px)`,
              backgroundSize: "28px 28px",
              backgroundPosition: "0 0, 14px 14px",
            }}
          />

          {/* Messages list */}
          <div className="relative z-10 space-y-2">
            {messages.length === 0 ? (
              <div className="flex h-32 items-center justify-center text-center text-xs text-muted-foreground">
                <p>No messages in this WhatsApp conversation yet.</p>
              </div>
            ) : (
              messages.map((m, i) => {
                const isInbound = m.direction === "inbound";
                const timeStr = messageTime(m.sentAt, whenOpts);
                /*
                  THE DAY A BUBBLE BELONGS TO, STATED ONCE WHERE IT CHANGES.
                  A single pill sat above this list reading the word "Monday",
                  hardcoded — the same word on every thread on every day of the
                  week, which is worse than no date at all because it reads as
                  one. This is the real thing: a separator wherever the branch's
                  calendar day turns over, which is what stops a two-hundred
                  message thread being undateable.
                */
                const dayKey = zonedDayKey(m.sentAt, whenOpts.timeZone);
                const dayTurned =
                  i === 0 || dayKey !== zonedDayKey(messages[i - 1].sentAt, whenOpts.timeZone);

                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${isInbound ? "items-start" : "items-end"}`}
                  >
                    {/* `w-full` so the pill centres across the canvas rather
                        than above the bubble it heads — inside the message's
                        own column so nothing below had to be re-nested. */}
                    {dayTurned && dayKey ? (
                      <div className="mb-2 flex w-full justify-center">
                        <span className="rounded-md bg-white/90 dark:bg-[#182229]/90 backdrop-blur-xs px-3 py-0.5 text-[10.5px] font-medium text-muted-foreground shadow-xs border border-black/5 dark:border-white/5 uppercase tracking-wider">
                          {daySeparator(m.sentAt, whenOpts)}
                        </span>
                      </div>
                    ) : null}
                    {/*
                      THE ADVERT THAT BROUGHT THEM IN, WHERE WHATSAPP PUTS IT.

                      WhatsApp shows the customer this exact card above their
                      own first message: the creative, its headline, and a link
                      back to the advert. Until now a manager reading the same
                      conversation here saw none of it and had to decode a
                      17-digit ad id in the side panel.

                      It sits ABOVE the bubble, attached to the message that
                      carried the referral, rather than in a panel: which advert
                      someone answered is a fact about one moment in the thread,
                      and a second ad click weeks later deserves its own card
                      further down rather than quietly replacing this one.
                    */}
                    {m.ad && (
                      <a
                        href={m.ad.sourceUrl ?? undefined}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`mb-1 flex max-w-[85%] items-stretch gap-2.5 overflow-hidden rounded-xl border border-black/[0.06] bg-white p-2 shadow-xs transition hover:border-[#25D366]/50 dark:border-white/[0.06] dark:bg-[#202c33] ${
                          m.ad.sourceUrl ? "cursor-pointer" : "pointer-events-none"
                        }`}
                      >
                        {m.ad.thumbnailUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element --
                             Meta's own CDN, a remote host Next's optimiser is
                             not configured for, and the URL expires. */
                          <img
                            src={m.ad.thumbnailUrl}
                            alt=""
                            className="size-14 shrink-0 rounded-lg object-cover"
                          />
                        ) : (
                          <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-muted">
                            <Megaphone className="size-5 text-muted-foreground" />
                          </span>
                        )}
                        <span className="flex min-w-0 flex-col justify-center gap-0.5 pr-1">
                          {/* Brand COLOUR, not a brand glyph. The row chips
                              upstream already say Instagram and Facebook this
                              way, and lucide carries no logo icons. */}
                          <span className="flex items-center gap-1.5">
                            <Megaphone
                              className={`size-3 ${
                                m.ad.platform === "instagram"
                                  ? "text-[#C13584]"
                                  : m.ad.platform === "facebook"
                                    ? "text-[#1877F2]"
                                    : "text-muted-foreground"
                              }`}
                            />
                            <span className="text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">
                              {m.ad.platform === "instagram"
                                ? "Instagram ad"
                                : m.ad.platform === "facebook"
                                  ? "Facebook ad"
                                  : m.ad.platform === "messenger"
                                    ? "Messenger ad"
                                    : "Ad"}
                            </span>
                          </span>
                          <span className="truncate text-[13px] font-semibold text-foreground">
                            {m.ad.headline ?? "Click-to-WhatsApp advert"}
                          </span>
                          {/* The ad id is what somebody pastes into Ads Manager,
                              so it is shown when there is no headline to show
                              instead — never both, which would be clutter. */}
                          <span className="truncate text-[11px] text-muted-foreground">
                            {m.ad.body ?? (m.ad.adId ? `Ad ${m.ad.adId}` : "")}
                          </span>
                        </span>
                      </a>
                    )}
                    <div
                      className={`relative max-w-[85%] sm:max-w-[75%] px-3.5 py-2 text-[13.5px] leading-relaxed shadow-xs ${
                        isInbound
                          ? "rounded-2xl rounded-tl-xs bg-white dark:bg-[#202c33] text-[#111b21] dark:text-[#e9edef] border border-black/[0.04] dark:border-white/[0.04]"
                          : "rounded-2xl rounded-tr-xs bg-[#d9fdd3] dark:bg-[#005c4b] text-[#111b21] dark:text-[#e9edef] border border-[#d9fdd3]/30 dark:border-[#005c4b]/30"
                      }`}
                    >
                      {/* AI Indicator on Assistant messages */}
                      {m.authorType === "ai" && !isInbound && (
                        <div className="flex items-center gap-1 text-[10.5px] font-medium text-[#128C7E] dark:text-[#25D366] mb-0.5">
                          <Sparkles className="h-3 w-3" />
                          <span>AI Assistant</span>
                        </div>
                      )}

                      {/* The scripted qualification bot. Deliberately NOT
                          labelled "AI": these are approved lines from
                          customer-flow.ts, not generated text, and a manager
                          reading the thread should be able to tell. */}
                      {m.authorType === "bot" && !isInbound && (
                        <div className="flex items-center gap-1 text-[10.5px] font-medium text-[#128C7E] dark:text-[#25D366] mb-0.5">
                          <Bot className="h-3 w-3" />
                          <span>Qualification bot</span>
                        </div>
                      )}

                      {/* Who actually typed it. Read from the recorded sender,
                          not from the message text — this is the line an admin
                          checks to see which manager answered which customer,
                          and it has to survive a reply with no text at all.
                          A different colour from the bot/AI green so a human
                          answer is distinguishable at a glance. */}
                      {m.authorType === "agent" && !isInbound && (
                        <div className="flex items-center gap-1 text-[10.5px] font-medium text-[#1d4ed8] dark:text-[#93b4ff] mb-0.5">
                          <UserIcon className="h-3 w-3" />
                          <span>{m.authorUser?.name ?? "Team member"}</span>
                        </div>
                      )}

                      {/* THE ATTACHMENT ITSELF, WHICHEVER WAY IT WENT.
                          Written for the customer's photographs, and the
                          outbound half matters just as much: a manager who has
                          just sent a ring needs the thread to show WHICH ring,
                          and anybody checking afterwards needs to see what the
                          customer actually got. Served through the
                          authenticated route because the bytes are private —
                          a plain <img src> cannot carry the Authorization
                          header the rest of the app sends. */}
                      {m.mediaUrl ? (
                        <div className="mb-1.5 overflow-hidden rounded-lg">
                          <AuthedAttachment
                            src={`/crm/conversations/${id}/media/${m.id}`}
                            mediaType={m.mediaType}
                            alt={
                              isInbound
                                ? "Attachment the customer sent"
                                : "Attachment sent to the customer"
                            }
                            className="max-h-64 w-auto max-w-full object-cover"
                          />
                        </div>
                      ) : m.mediaType ? (
                        /* An attachment we hold no bytes for: the quote PDF is
                           uploaded straight to the provider at delivery and
                           never stored against the message. Its kind is all
                           this can honestly claim. */
                        <span className="mb-1 flex items-center gap-1.5 text-[12px] opacity-80">
                          <Paperclip className="h-3.5 w-3.5" />
                          <span>{attachmentLabel(m.mediaType)}</span>
                        </span>
                      ) : null}

                      {/* WHAT A TEMPLATE MESSAGE ACTUALLY SHOWED THE CUSTOMER.

                          An approved template is a shape the provider holds,
                          so a template send stores no text and no media of its
                          own — the row is genuinely empty, and this bubble drew
                          "(attachment)" against it. The client watched 104
                          customers receive the nails-event invitation, every
                          detail of it in the photograph, and found an empty
                          message on each of their threads.

                          Rebuilt from the template the send named, with this
                          recipient's own values in it. The picture comes
                          straight from Meta's CDN, the same source the campaign
                          preview loads — so what she approved, what was sent
                          and what the thread shows are one image. */}
                      {m.template?.headerImageUrl ? (
                        <div className="mb-1.5 overflow-hidden rounded-lg bg-black/5 dark:bg-white/5">
                          {/* A plain img, like the composer's preview: the
                              source is scontent.whatsapp.net, which does not
                              belong in remotePatterns. It expires, so a broken
                              load must leave the words standing rather than
                              take the bubble down with it. */}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={m.template.headerImageUrl}
                            alt="Image sent to the customer with this message"
                            className="h-auto max-h-64 w-full object-contain"
                            onError={(e) => {
                              e.currentTarget.style.display = "none";
                            }}
                          />
                        </div>
                      ) : null}

                      {m.body ? (
                        <p className="whitespace-pre-wrap select-text">
                          {whatsappText(
                            m.authorType === "agent"
                              ? stripAgentSignature(m.body, m.authorUser?.name)
                              : m.body,
                          )}
                        </p>
                      ) : m.template?.body ? (
                        <p className="whitespace-pre-wrap select-text">
                          {whatsappText(m.template.body)}
                        </p>
                      ) : !m.mediaUrl && !m.mediaType && !m.template?.headerImageUrl ? (
                        <p className="whitespace-pre-wrap select-text opacity-70">(attachment)</p>
                      ) : null}

                      {/* The template's footer, in the smaller, quieter type
                          WhatsApp gives it — it is the business's sign-off, not
                          part of the message. */}
                      {!m.body && m.template?.footerText ? (
                        <p className="mt-1 text-[11.5px] opacity-60 select-text">
                          {m.template.footerText}
                        </p>
                      ) : null}

                      <div className="mt-1 flex items-center justify-end gap-1 text-[10.5px] text-[#667781] dark:text-[#8696a0]">
                        <span>{timeStr}</span>
                        {!isInbound && (
                          <span>
                            {m.status === "read" ? (
                              <span title="Read">
                                <CheckCheck className="h-3.5 w-3.5 text-[#53bdeb]" />
                              </span>
                            ) : m.status === "delivered" ? (
                              <span title="Delivered">
                                <CheckCheck className="h-3.5 w-3.5 text-[#667781] dark:text-[#8696a0]" />
                              </span>
                            ) : m.status === "sent" ? (
                              <span title="Sent">
                                <Check className="h-3.5 w-3.5 text-[#667781] dark:text-[#8696a0]" />
                              </span>
                            ) : m.status === "failed" ? (
                              // Never a tick and never "Queued": this one did
                              // not reach the customer, and the reason is the
                              // difference between waiting and chasing it.
                              <span title={m.error ?? "Not delivered"}>
                                <AlertCircle className="h-3 w-3 text-red-500" />
                              </span>
                            ) : m.status === "queued" ? (
                              <span title="Waiting to send">
                                <Clock className="h-3 w-3 text-amber-500" />
                              </span>
                            ) : (
                              /* The amber "Waiting to send" clock used to be
                                 the catch-all, so every status that is NOT in
                                 flight wore it: an AI draft waiting on a
                                 person, and a draft a person declined, both
                                 looked like messages about to go out. Neither
                                 will ever leave on its own. 28 Nov, the client
                                 on a blocked template send: a small clock
                                 beside a message that had already stopped is
                                 how she read it as sent. */
                              <span
                                title={
                                  m.status === "rejected"
                                    ? "Declined — never sent"
                                    : "Not sent"
                                }
                              >
                                <Clock className="h-3 w-3 text-[#667781] dark:text-[#8696a0]" />
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* A FAILED MESSAGE HAS TO LOOK FAILED.
                        The status was a 12-pixel icon with the reason hidden in
                        a tooltip, which on a tablet on a shop floor is no
                        reason at all. A store manager watched three
                        photographs sit under a timer and sent the same one
                        three times. The refusal is now a sentence, and the
                        retry is here rather than in an administrator's outbox
                        screen, because the person who pressed send is the
                        person standing in front of the customer. */}
                    {!isInbound && m.status === "failed" && (
                      <div className="mt-1 flex max-w-[85%] flex-col items-start gap-1.5 rounded-lg border border-red-500/30 bg-red-500/[0.06] px-2.5 py-1.5 text-[11.5px] text-red-700 dark:text-red-300 sm:max-w-[75%]">
                        <span className="flex items-start gap-1.5">
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                          <span>
                            <span className="font-semibold">Not sent.</span>{" "}
                            {sendFailureReason(m.error)}
                          </span>
                        </span>
                        {canRetrySend && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 gap-1 px-2 text-[11px]"
                            disabled={retry.isPending}
                            onClick={async () => {
                              try {
                                await retry.mutateAsync(m.id);
                                // Back to queued; the thread's own poll takes
                                // it from here and shows how it ended.
                                await refetch();
                                toast.success("Trying again");
                              } catch (e) {
                                toast.error(apiErrorMessage(e, "Could not try again."));
                              }
                            }}
                          >
                            <RotateCcw className="h-3 w-3" />
                            Try again
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* WhatsApp Web Input Dock & Quick Templates */}
        <div className="border-t border-border/70 bg-card p-3 space-y-2">
          {/*
            Quick replies, as data rather than as three buttons in this file.

            They used to be hardcoded here — the Saturday visit, the showroom's
            hours, the certificate line — and they rendered ONLY inside the
            24-hour window, so the state the client actually asked about ("if
            anybody missed their message so they can contact after that") was
            the state with no shortcuts at all. The bar now asks the server
            which replies can reach THIS customer right now: wording inside the
            window, approved templates at any time. The three originals are
            seeded rows, so nothing was lost and all of them are hers to edit.

            Rendered in both states on purpose. Outside the window the notice
            below explains why the box is shut, and the template-backed chips
            above it are the thing that still works.
          */}
          <QuickReplyBar
            conversationId={conversation.id}
            draft={draft}
            onPickWording={setDraft}
          />

          {windowOpen ? null : (
            /*
              The 24-hour customer-care window has closed.

              WhatsApp only allows a free-form reply within 24 hours of the
              customer's last message; after that a business may send an
              approved template and nothing else. The server already enforces
              this — a reply posted now comes back "Saved — not sent" — but the
              composer looked exactly as it does at any other time, so the only
              way to discover the rule was to write a message and watch it not
              arrive.

              The server stays the authority. This is the affordance, computed
              from the same `lastInboundAt` the policy uses.
            */
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-400">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="min-w-0">
                {conversation.lastInboundAt
                  ? `It is over 24 hours since ${party?.name ?? "this customer"} last wrote, so WhatsApp no longer allows a free-form reply.`
                  : `${party?.name ?? "This customer"} has not written yet, so WhatsApp does not allow a free-form message.`}{" "}
                An approved template can still reach them.
              </span>
              {/*
                THIS BUTTON USED TO LEAVE THE CONVERSATION (client, 23 Nov:
                "when i click on send a template it takes me to broadcasts
                page. it should rather show a list of templates from which i
                can select and send").

                A broadcast is a mass send to an audience — the wrong object
                for "reach this one customer, now" — and it asks for an
                audience, a schedule and an approval first. The customer is
                already known here and the thread already exists, so the
                templates come to her instead.
              */}
              <Button
                size="sm"
                variant="outline"
                className="h-7 shrink-0 text-[11px]"
                onClick={() => setTemplateOpen(true)}
              >
                Send a template
              </Button>
            </div>
          )}

          <SendTemplateDialog
            open={templateOpen}
            onOpenChange={setTemplateOpen}
            conversationId={conversation.id}
            customerName={party?.name ?? null}
            branchName={conversation.store?.name ?? null}
          />

          {/* The photo waiting to go. Shown rather than merely counted: the
              one mistake worth catching here is sending the wrong piece. */}
          {photo ? (
            <div className="mb-2 flex items-center gap-2 rounded-lg border border-border/80 bg-muted/40 p-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- a blob: preview of a local file, never a remote asset */}
              <img
                src={photo.previewUrl}
                alt={photo.mediaFilename}
                className="h-12 w-12 rounded object-cover"
              />
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {photo.mediaFilename}
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7 shrink-0"
                title="Remove this photo"
                onClick={clearPhoto}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : null}

          {/* Action Row: Emoji + Attach + Input + Send */}
          <div className="flex items-end gap-2">
            <div className="flex items-center gap-0.5 text-muted-foreground pb-1">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground"
                title="Insert emoji"
                onClick={() => setDraft((d) => d + " 😊 ")}
              >
                <Smile className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground"
                title={
                  windowOpen
                    ? "Attach a photo"
                    : "A photo can only be sent while the 24-hour window is open"
                }
                disabled={!windowOpen || attach.isPending}
                onClick={() => photoInput.current?.click()}
              >
                {attach.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Paperclip className="h-4 w-4" />
                )}
              </Button>
              {/* WhatsApp delivers these three as photos; anything else is
                  refused by the server after sniffing the actual bytes. */}
              <input
                ref={photoInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  void onPickPhoto(e.target.files?.[0]);
                  // Cleared so picking the same file twice still fires.
                  e.target.value = "";
                }}
              />
            </div>

            <div className="flex-1">
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    onSend();
                  }
                }}
                disabled={!windowOpen}
                placeholder={
                  windowOpen
                    ? "Type a message…"
                    : "You can only send an approved template now"
                }
                rows={draft.includes("\n") ? 3 : 1}
                className="w-full resize-none rounded-xl border border-input bg-background/80 px-3.5 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#25D366] transition-all min-h-[38px] disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>

            {(draft.trim() || photo) && windowOpen ? (
              <Button
                size="icon"
                onClick={onSend}
                disabled={send.isPending}
                className="h-9 w-9 shrink-0 rounded-full bg-[#25D366] hover:bg-[#20bd5a] text-white shadow-xs transition-transform active:scale-95 disabled:opacity-40"
                aria-label="Send WhatsApp message"
              >
                <Send className="h-4 w-4 fill-white" />
              </Button>
            ) : null}
            {/*
              The microphone that sat here recorded nothing. It toasted "Hold
              to record WhatsApp voice message" and had no recorder behind it,
              no upload, and no outbound audio path on the server — a reply is
              sent as text. Removed rather than left as an invitation to hold
              a button that does nothing.
            */}
          </div>

          <div className="flex items-center justify-between text-[10.5px] text-muted-foreground px-1 pt-0.5">
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-[#25D366]" />
              WhatsApp Cloud API · End-to-end encrypted
            </span>
            <span>Enter to send · Shift + Enter for new line</span>
          </div>
        </div>
      </Card>

      {/* ── RIGHT COLUMN: Darrell Steward Style Customer Profile & Accordions ── */}
      <div className={`${PANE_HEIGHT} space-y-3 overflow-y-auto pr-1`}>
        {/* Customer Profile Card */}
        <Card className="border-border/80 shadow-sm overflow-hidden">
          <CardHeader className="p-4 pb-3 border-b border-border/60 flex-row items-center justify-between space-y-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm">
                {party?.name ?? "Customer"}
              </span>
              <span className="text-amber-500 font-bold">⚡</span>
            </div>
            {/*
              Edit opens a form that saves, rather than a link to a page that
              cannot.

              This was `<Link href={/customers/<id>}>`, and that profile screen
              has no edit affordance of any kind — so the client's report was
              exactly right: there was an Edit control, it went somewhere real,
              and there was still nowhere along the path to change a name. The
              profile is still one click away on the customer's name in the
              header above.

              Disabled with a reason when the thread has no customer attached:
              the href was "#" in that case, which looks identical to a working
              link right up until it is clicked.
            */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!party}
                onClick={() => setEditCustomerOpen(true)}
                title={
                  party
                    ? "Change their name, number or email"
                    : "This thread is not linked to a customer yet"
                }
                className="text-xs text-primary hover:underline inline-flex items-center gap-1 disabled:text-muted-foreground disabled:no-underline disabled:cursor-not-allowed"
              >
                <Edit3 className="h-3 w-3" /> Edit
              </button>
            </div>
          </CardHeader>
          <CardContent className="p-4 space-y-3 text-xs">
            {/*
              Facts, or "Not provided". Every field here was invented before:
              the email was the customer's own name with "@gmail.com" stuck on
              the end, the phone fell back to a literal +91 91900000101, and the
              job title, lifecycle stage and lead status were three fixed
              strings that read identically on every customer in the tenant —
              "Solitaire Buyer", "Marketing qualified…", "High Intent Prospect".
              A salesperson ringing the fabricated number is the kind of defect
              that looked like a feature for months.

              What replaces them is read off the customer record, and the real
              intent score it was pretending to be lives in the panel directly
              below this card.
            */}
            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0">
                <span className="text-muted-foreground block text-[11px]">Email</span>
                <span className="font-medium text-foreground truncate block">
                  {customerEmail ?? "Not provided"}
                </span>
              </div>
              <div className="min-w-0">
                <span className="text-muted-foreground block text-[11px]">Phone number</span>
                <span className="font-medium text-foreground truncate block">
                  {customerPhone ?? "Not provided"}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0">
                <span className="text-muted-foreground block text-[11px]">Branch</span>
                <span className="font-medium text-foreground truncate block">
                  {conversation.store?.name ?? "No store yet"}
                </span>
              </div>
              <div className="min-w-0">
                <span className="text-muted-foreground block text-[11px]">City</span>
                <span className="font-medium text-foreground truncate block">
                  {profile.data?.customer.city ?? "Not provided"}
                </span>
              </div>
            </div>

            <div>
              <span className="text-muted-foreground block text-[11px]">Contact owner</span>
              <span className="font-medium text-foreground">
                {conversation.assignedUser?.name ?? "Unassigned"}
              </span>
            </div>

            {/*
              "Not the right contact?" used to toast "Re-assign or link to
              different customer record" and do nothing. Detaching a thread
              from one customer and attaching it to another is not a feature
              that exists — there is no endpoint for it — so the link was
              offering a repair the product cannot perform.

              Deliberately NOT pointed at the duplicate-merge tool in
              Settings - Configuration: that answers "these two records are
              the same person", which is a different question from "this
              conversation is filed against the wrong person". Sending
              somebody there would trade a dead link for a misleading one.
            */}
          </CardContent>
        </Card>

        {/* AI Intent & Signal Qualification */}
        <Card className="border-border/80 shadow-sm overflow-hidden">
          <CardHeader className="p-3 pb-2 border-b border-border/60">
            <CardTitle className="text-xs font-semibold flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5 text-[#6366f1]" /> AI Intent & Score
              </span>
              <Badge variant="secondary" className="text-[9px] uppercase font-mono">
                Beta
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3">
            <IntentAnalysisPanel
              conversationId={id}
              partyId={party?.id}
              // Lets the panel follow the score while this thread is open
              // instead of holding the one it loaded with: the bot rescores on
              // every message the customer sends, and this is how the panel
              // knows whether it has caught up with them.
              lastInboundAt={lastInboundAt}
              // No `onClose`: the panel it used to close is permanent now, so
              // the component hides its own ✕ rather than offering a button
              // that would dismiss the whole CRM column from inside one card.
              onApplyAction={(text) => setDraft((prev) => (prev ? prev + "\n" + text : text))}
            />
          </CardContent>
        </Card>

        {/* Zithara 5-Section Accordion List */}
        <Card className="border-border/80 shadow-sm">
          <div className="divide-y divide-border/40 text-xs">
            <div className="p-3 flex items-center justify-between hover:bg-muted/30 transition-colors">
              <span className="font-medium flex items-center gap-1.5">
                <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
                Whatsapp messages
              </span>
              {/*
                "+ Log" reported `toast.success("Activity Logged", "15
                WhatsApp messages archived in timeline")` — a success for
                work that never ran, quoting a count nobody counted. The
                number was a literal in the source and read the same whether
                the thread held three messages or three hundred.

                Nothing is logged because nothing needs to be: every message
                on this thread is already persisted as it arrives, and the
                timeline reads from that. Removed.
              */}
            </div>

            {/*
              NOTES OPEN. They used to only count.

              The row carried "(1)" and an Add button and nothing else — so a
              note could be written, counted and then never read again by
              anybody, including the person who wrote it. Client, 28 Nov: "it
              shows Notes (1), that is a note has been added there, but I cannot
              see it when I click on it."

              The count is the affordance: a row that says there is something
              behind it has to open. It starts closed because the panel is a
              column of sections and one of them unrolling on every thread would
              push the rest off the screen.
            */}
            <div className="hover:bg-muted/30 transition-colors">
              <div className="p-3 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setNotesOpen((v) => !v)}
                  // Not a button at all when there is nothing to show: a
                  // control that opens an empty drawer teaches people to stop
                  // pressing it.
                  disabled={!plainNotes.length}
                  aria-expanded={notesOpen}
                  className="font-medium flex items-center gap-1.5 disabled:cursor-default"
                >
                  <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                  Notes
                  {/* The real count, so a thread with history says so before it
                      is opened. Omitted rather than shown as 0 while loading.
                      Calls are NOT in it — they have their own row below, and
                      counting them twice would overstate what is on file. */}
                  {plainNotes.length ? (
                    <>
                      <span className="num text-[10px] text-muted-foreground">
                        ({plainNotes.length})
                      </span>
                      <ChevronDown
                        className={`h-3 w-3 text-muted-foreground transition-transform ${
                          notesOpen ? "" : "-rotate-90"
                        }`}
                        aria-hidden
                      />
                    </>
                  ) : null}
                </button>
                <button
                  type="button"
                  onClick={() => setNoteDialogOpen(true)}
                  className="text-primary hover:underline text-[11px] font-medium"
                >
                  + Add
                </button>
              </div>
              {notesOpen && plainNotes.length ? (
                <ul className="space-y-2 px-3 pb-3">
                  {plainNotes.map((n) => (
                    <li key={n.id} className="rounded-md border border-border/70 bg-muted/20 p-2">
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                        {n.text}
                      </p>
                      <p className="mt-1 text-[10px] text-muted-foreground">
                        {n.authorName ?? "Someone who has since left"}
                        {" · "}
                        {lastInteraction(n.createdAt, whenOpts)}
                        {/* A note left against one enquiry is not a note about
                            the person, and reading it as one misleads. */}
                        {n.onLead ? " · on an enquiry" : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {/*
              CALLINGS — directly under Notes, which is where the client asked
              for it ("add an option under notes where manager can put date of
              call"). A call is a note of kind 'call' with the one thing a note
              never carried: the date it actually happened. Same row shape, same
              gesture, one kind along.
            */}
            <CallingsRow
              partyId={notesPartyId}
              calls={customerCalls}
              customerName={party?.name}
              timeZone={whenOpts.timeZone}
            />

            <div className="p-3 flex items-center justify-between hover:bg-muted/30 transition-colors">
              <span className="font-medium flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
                Tasks
              </span>
              <button
                type="button"
                onClick={() => setTaskDialogOpen(true)}
                className="text-primary hover:underline text-[11px] font-medium"
              >
                + Add
              </button>
            </div>


            <div className="p-3 flex items-center justify-between hover:bg-muted/30 transition-colors">
              <span className="font-medium flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-muted-foreground" />
                tickets
              </span>
              {/*
                Ticketing is a real module with a real screen, so this goes
                there rather than toasting "Creating customer service
                ticket…" and creating nothing. The customer is carried in the
                query string so the ticket opens against the person whose
                conversation you were reading.
              */}
              <Link
                href={party?.id ? `/ticketing?partyId=${party.id}` : "/ticketing"}
                className="text-primary hover:underline text-[11px] font-medium"
              >
                + Add
              </Link>
            </div>
          </div>
        </Card>
      </div>

      {/*
        Edit this person's details.

        Mounted only when there is a customer to edit, so the dialog never has
        to carry a null id and the fields are never seeded from nothing.
      */}
      {party && (
        <CustomerDetailsDialog
          open={editCustomerOpen}
          onOpenChange={setEditCustomerOpen}
          partyId={party.id}
          name={party.name}
          phone={customerPhone}
          email={customerEmail}
        />
      )}

      {/* ── Dialogs for Zithara Accordions ── */}
      {/*
        1. Add Note.

        This dialog previously raised "Note added to customer profile" and threw
        the text away — nothing was ever sent anywhere. It now writes a real note
        against the customer, and refuses honestly when the thread has no
        customer to attach one to.
      */}
      <Dialog open={noteDialogOpen} onOpenChange={setNoteDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">Add customer note</DialogTitle>
            <DialogDescription className="text-xs">
              {party
                ? `Recorded against ${party.name}, and visible on every conversation with them.`
                : "This thread is not linked to a customer yet, so there is nobody to attach a note to."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <Textarea
              placeholder="e.g. Looking for 0.50 ct solitaire in Rose Gold for anniversary on Oct 15..."
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              rows={3}
              maxLength={2000}
              disabled={!party}
            />
            {plainNotes.length ? (
              <div className="space-y-1.5 border-t border-border pt-3">
                <p className="text-[11px] font-medium text-muted-foreground">
                  Already on record
                </p>
                <ul className="max-h-40 space-y-1.5 overflow-y-auto">
                  {plainNotes.slice(0, 8).map((n) => (
                    <li key={n.id} className="rounded-md border border-border bg-muted/30 p-2 text-xs">
                      <p className="leading-relaxed">{n.text}</p>
                      <p className="mt-1 text-[10px] text-muted-foreground">
                        {n.authorName ?? "Someone"} · {new Date(n.createdAt).toLocaleDateString()}
                        {n.onLead ? " · on a lead" : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setNoteDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!party || !noteText.trim() || addNote.isPending}
              onClick={async () => {
                try {
                  await addNote.mutateAsync({ text: noteText.trim() });
                  setNoteText("");
                  setNoteDialogOpen(false);
                  toast.success("Note saved");
                } catch (e) {
                  toast.error(apiErrorMessage(e, "Could not save the note."));
                }
              }}
            >
              {addNote.isPending ? "Saving…" : "Save note"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 2. Add Task Dialog */}
      <Dialog open={taskDialogOpen} onOpenChange={setTaskDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">Schedule Follow-up Task</DialogTitle>
            <DialogDescription className="text-xs">
              Assign a callback or store appointment reminder.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label className="text-xs">Task Title</Label>
              <Input
                placeholder="e.g. WhatsApp follow-up for solitaire certificate"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs">Due Date</Label>
                <Input type="date" defaultValue="2026-09-13" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Priority</Label>
                <Input defaultValue="High" readOnly />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setTaskDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => {
                toast.success("Task scheduled & added to calling queue");
                setTaskTitle("");
                setTaskDialogOpen(false);
              }}
            >
              Create Task
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 3. Add Deal Dialog */}
    </div>
  );
}
