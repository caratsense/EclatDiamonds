"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight, Megaphone } from "lucide-react";

import { BarChart, horizontalBarHeight, type ChartSeries } from "@/components/chart/echart";
import { SectionHeader } from "@/components/section/section-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpNote } from "@/components/ui/help-note";
import { Skeleton } from "@/components/ui/skeleton";
import { STAT_LABEL, STAT_VALUE_SM } from "@/components/ui/stat";
import { StatusPill } from "@/components/ui/status-pill";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { threadStamp } from "@/lib/conversation-time";
import { formatNumber, formatPercent } from "@/lib/format";
import { getNavItem } from "@/lib/navigation";
import {
  AD_ENQUIRY_WINDOWS,
  useAdEnquiries,
  type AdEnquiryAdvert,
  type AdEnquiryBranch,
  type AdEnquiryCampaign,
} from "@/lib/queries/ad-enquiries";
import { apiErrorMessage, cn } from "@/lib/utils";
import { useSession } from "@/store/use-session";

import {
  advertAdSetNote,
  advertLabel,
  advertShare,
  campaignLabel,
  chartRows,
  creativePreview,
  expiryDate,
  platformLabel,
  type CreativePreview,
} from "./ad-enquiry-labels";
import { useAdvertDetail, type AdvertCreative, type AdvertDetail } from "./use-advert-detail";

/**
 * Which advert is bringing the most enquiries (client, 28 Nov).
 *
 * In her words: "kaun se ad pe mujhe sabse zyada number of messages aa rahe
 * hain? Because I can see hum teen chaar ads run kar rahe hain, aur usme se sab
 * pe replies aa rahe hain. So I want like a count."
 *
 * ## Five things the screen is careful about
 *
 * **Arrived and wrote again are separate columns.** A Click-to-WhatsApp tap
 * sends the customer's first message for them, so every tap looks like a
 * conversation. The column is labelled "wrote again" rather than "replied" so
 * nobody reads it as OUR reply rate, which is a different measure with its own
 * screen (Response time).
 *
 * **The window and the branch scope are written on the page.** A manager
 * reading their own branch's figures must not take them for the chain's.
 *
 * **An advert Meta would not name is still listed**, by its id, with the
 * reason beside it. Dropping it would under-count the very thing being
 * measured, and would do so hardest when the Meta connection is broken.
 *
 * **A campaign opens onto its adverts, and an advert onto its creative.** She
 * runs two or three videos per campaign and the campaign row cannot tell them
 * apart. The per-advert counts arrive with the ranking, so expanding a campaign
 * costs nothing; opening one advert fetches the creative WhatsApp showed the
 * customer — headline, body, Meta's picture of it, and THE VIDEO ITSELF where
 * Meta sent one — read back off their own first message, with no Graph call and
 * no ad account involved. The rows are told apart by Meta's name for the
 * ADVERT, which now rides along on the Graph request the screen already made;
 * the ad set's name sits under it, because that is where the showroom is
 * encoded and three creatives of one ad set all carry it. Both halves are
 * collapsed by default: a quarter of campaigns at three creatives each was a
 * wall of rows, and the ranking is the answer while the adverts are the
 * follow-up question.
 *
 * **No money anywhere.** Spend, cost-per-enquiry and ROAS live on the measured
 * performance view, which knows which days were actually fetched from Meta. A
 * cost figure assembled here would be a guess about real money — and per-advert
 * spend in particular answers only for an account-local calendar window, while
 * this window is rolling, so the two could not be divided honestly even with
 * the numbers in hand.
 */
export default function AdEnquiriesPage() {
  const item = getNavItem("ad-analytics");
  const role = useSession((s) => s.role);
  const currentStore = useSession((s) => s.currentStore);
  const [days, setDays] = useState<number>(30);

  /*
   * WHICH ROWS ARE OPEN, held here rather than inside the rows.
   *
   * Campaigns are a Set because comparing two of them side by side is the
   * point. Adverts are ONE id, because opening an advert is the only thing on
   * this screen that costs the server a query — it reads the first inbound
   * message of each sampled thread — and a page of open panels would fire one
   * per advert on a single click of the window chip.
   */
  const [openCampaigns, setOpenCampaigns] = useState<ReadonlySet<string>>(new Set());
  const [openAdvertId, setOpenAdvertId] = useState<string | null>(null);

  const query = useAdEnquiries(days);
  const data = query.data;
  const campaigns = data?.campaigns ?? [];
  const { rows, hidden } = chartRows(campaigns);

  const series: ChartSeries[] = [
    { name: "Enquiries", data: rows.map((r) => r.enquiries) },
    { name: "Wrote again", data: rows.map((r) => r.replied) },
  ];

  /** The window the server answered with, handed to every panel unchanged. */
  const period = { days, since: data?.since };

  function toggleCampaign(key: string) {
    setOpenCampaigns((open) => {
      const next = new Set(open);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  return (
    <div>
      <SectionHeader
        title={item?.title ?? "Ad Analytics"}
        purpose={item?.purpose}
        actions={
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {AD_ENQUIRY_WINDOWS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => {
                  setDays(d);
                  // A panel left open across a window change would re-fetch for
                  // the new window the moment the ranking re-renders, which is
                  // a query nobody asked for behind a row nobody is reading.
                  setOpenAdvertId(null);
                }}
                className={
                  days === d
                    ? "font-semibold text-foreground underline underline-offset-4"
                    : "hover:text-foreground"
                }
              >
                {d}d
              </button>
            ))}
          </div>
        }
      />

      <div className="space-y-5">
        {/*
          The scope, stated rather than implied. Written from the server's own
          answer — the window it actually used and the branches it actually
          counted — so it cannot drift from the figures beneath it.
        */}
        {data ? (
          <HelpNote
            label="What is counted"
            more={
              <span>
                An <strong>enquiry</strong> is one customer thread that a Meta advert opened in
                this window. <strong>Wrote again</strong> counts the threads where the customer
                sent a second message of their own — tapping the advert sends the first one for
                them, so arriving and having a conversation are not the same thing. This is not
                our reply rate; for that, see{" "}
                <Link href="/conversations/sla" className="underline">
                  Response time
                </Link>
                . Open a campaign to see each of its adverts and what share of the campaign it
                brought, and open an advert to see the creative WhatsApp showed the customer —
                including the video, where Meta sent one with the enquiry. No
                spend, cost-per-enquiry or return figure appears here: those come from measured
                Meta spend for a named ad account and date range, and are read on the campaign
                performance view.
              </span>
            }
          >
            Last {data.windowDays} days ·{" "}
            {scopeLine(role, currentStore?.name, data.storeIds.length)} ·{" "}
            {data.includesUnrouted
              ? "includes enquiries that reached no branch"
              : "enquiries that reached no branch are not yours to see and are not counted here"}
          </HelpNote>
        ) : null}

        {query.isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        ) : query.isError ? (
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
              <p className="text-sm text-destructive">
                {apiErrorMessage(query.error, "Could not count enquiries by advert.")}
              </p>
              <Button size="sm" variant="outline" onClick={() => query.refetch()}>
                Retry
              </Button>
            </CardContent>
          </Card>
        ) : !data || data.totals.enquiries === 0 ? (
          <EmptyState
            icon={Megaphone}
            title="No advert brought anybody in this window"
            description={
              `Nothing tapped through from a Meta advert in the last ${data?.windowDays ?? days} days. ` +
              "Try a longer window, or check that the adverts you are running send people to WhatsApp."
            }
          />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <Tile label="Enquiries" value={formatNumber(data.totals.enquiries)} />
              <Tile label="Wrote again" value={formatNumber(data.totals.replied)} />
              <Tile
                label="Wrote again (share)"
                /* Null, not zero, when nothing arrived — "0%" on a ranking screen
                   reads as a failing advert rather than an empty window. */
                value={formatPercent(data.totals.repliedPct, 0)}
              />
              <Tile label="Campaigns" value={formatNumber(data.totals.campaigns)} />
              <Tile
                label="No branch"
                value={formatNumber(data.totals.unrouted)}
                tone={
                  data.totals.unrouted > 0 ? "text-rose-600 dark:text-rose-400" : undefined
                }
              />
            </div>

            {data.totals.unrouted > 0 ? (
              <Card className="border-amber-300/60">
                <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
                  <p className="text-sm">
                    <strong className="num">{formatNumber(data.totals.unrouted)}</strong> of these
                    enquiries reached no branch, so nobody at a shop is answering them. That means
                    the advert has no routing rule.
                  </p>
                  <Button asChild size="sm" variant="outline">
                    <Link href="/bot-script">Set up routing</Link>
                  </Button>
                </CardContent>
              </Card>
            ) : null}

            <Card>
              <CardHeader>
                <CardTitle>Enquiries by campaign</CardTitle>
                <CardDescription>
                  Ranked by how many people arrived, over the last {data.windowDays} days.
                  {hidden > 0
                    ? ` The ${hidden} smallest campaign${hidden === 1 ? "" : "s"} ${
                        hidden === 1 ? "is" : "are"
                      } in the table below rather than on the chart.`
                    : ""}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {/* A row per campaign: campaign names are long and of uneven
                    length, which is what `horizontal` is for. */}
                <BarChart
                  categories={rows.map((r) => r.label)}
                  series={series}
                  horizontal
                  showLegend
                  height={horizontalBarHeight(rows.length, series.length)}
                  valueFormatter={(v) => formatNumber(v)}
                  emptyMessage="No advert brought anybody in this window"
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Every campaign, with its adverts</CardTitle>
                <CardDescription>
                  One campaign usually runs several adverts, and a WhatsApp referral only ever
                  carries the advert&rsquo;s id — so the adverts are listed beneath the campaign
                  they belong to. Open a campaign to see its adverts ranked, each with its share
                  of the campaign; open an advert to see which creative it was, and to play the
                  video the customer tapped when Meta sent one.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="rounded-lg border">
                  <Table maxHeight="70vh">
                    <TableHeader>
                      <TableRow>
                        <TableHead>Campaign / advert</TableHead>
                        <TableHead className="text-right">Enquiries</TableHead>
                        <TableHead className="text-right">Wrote again</TableHead>
                        <TableHead className="text-right">No branch</TableHead>
                        <TableHead>Branches</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {campaigns.map((c) => (
                        <CampaignRows
                          key={c.key}
                          campaign={c}
                          open={openCampaigns.has(c.key)}
                          onToggle={() => toggleCampaign(c.key)}
                          openAdvertId={openAdvertId}
                          onToggleAdvert={(adId) =>
                            setOpenAdvertId((current) => (current === adId ? null : adId))
                          }
                          period={period}
                        />
                      ))}
                    </TableBody>
                  </Table>
                </div>
                {data.advertsNotLookedUp > 0 ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    {data.advertsNotLookedUp} advert
                    {data.advertsNotLookedUp === 1 ? "" : "s"} further down the list
                    {data.advertsNotLookedUp === 1 ? " was" : " were"} counted but not looked up
                    against Meta, so {data.advertsNotLookedUp === 1 ? "it carries" : "they carry"}{" "}
                    an id instead of a name. Narrow the window to see{" "}
                    {data.advertsNotLookedUp === 1 ? "it" : "them"} named.
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}

/** The window the ranking answered over, passed down unchanged. */
interface Period {
  days: number;
  since: string | undefined;
}

/** A campaign, and — once opened — each of its adverts indented beneath it. */
function CampaignRows({
  campaign,
  open,
  onToggle,
  openAdvertId,
  onToggleAdvert,
  period,
}: {
  campaign: AdEnquiryCampaign;
  open: boolean;
  onToggle: () => void;
  openAdvertId: string | null;
  onToggleAdvert: (adId: string) => void;
  period: Period;
}) {
  return (
    <>
      <TableRow className="bg-muted/30">
        <TableCell className="font-medium">
          {/*
            The whole name is the control, not a separate chevron to hit: on a
            375px screen the first column is the only one with room, and a 16px
            target beside a wrapped campaign name is a target nobody hits.
            There is no Collapsible primitive in the kit — the attendance
            register's hand-rolled chevron is the precedent.
          */}
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="flex w-full items-start gap-2 text-left"
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-90",
              )}
            />
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              {campaignLabel(campaign)}
              {campaign.campaignName ? null : (
                /*
                  Said out loud, never left blank. Meta answers "no campaign" for
                  a deleted ad, an expired token and a Graph outage alike, and
                  those are the moments the client most needs to see the clicks
                  still arriving.
                */
                <StatusPill tone="wait" title="Meta did not name this advert's campaign">
                  Not named by Meta
                </StatusPill>
              )}
              <Badge variant="secondary">
                {campaign.adverts.length === 1 ? "1 advert" : `${campaign.adverts.length} adverts`}
              </Badge>
            </span>
          </button>
        </TableCell>
        <TableCell className="num text-right font-semibold">
          {formatNumber(campaign.enquiries)}
        </TableCell>
        <TableCell className="num text-right">
          {formatNumber(campaign.replied)}{" "}
          <span className="text-muted-foreground">({formatPercent(campaign.repliedPct, 0)})</span>
        </TableCell>
        <TableCell className="num text-right">
          {campaign.unrouted > 0 ? (
            <span className="text-rose-600 dark:text-rose-400">
              {formatNumber(campaign.unrouted)}
            </span>
          ) : (
            "—"
          )}
        </TableCell>
        <TableCell>
          <BranchList branches={campaign.branches} />
        </TableCell>
      </TableRow>

      {open
        ? campaign.adverts.map((advert) => (
            <AdvertRows
              key={advert.adId}
              advert={advert}
              campaignEnquiries={campaign.enquiries}
              open={openAdvertId === advert.adId}
              onToggle={() => onToggleAdvert(advert.adId)}
              period={period}
            />
          ))
        : null}

      {open && campaign.adverts.length === 1 ? (
        /* Said rather than left to be inferred: one row under a campaign row
           carrying the same number looks like a rendering fault otherwise. */
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={5} className="pl-8 pt-0 text-xs text-muted-foreground">
            This campaign runs one advert, so the numbers above are this advert&rsquo;s.
          </TableCell>
        </TableRow>
      ) : null}

      {open && campaign.adverts.length === 0 ? (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={5} className="pl-8 text-xs text-muted-foreground">
            No advert detail available for this campaign.
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

/** One advert of a campaign, and — once opened — the creative behind it. */
function AdvertRows({
  advert,
  campaignEnquiries,
  open,
  onToggle,
  period,
}: {
  advert: AdEnquiryAdvert;
  campaignEnquiries: number;
  open: boolean;
  onToggle: () => void;
  period: Period;
}) {
  const share = advertShare(advert.enquiries, campaignEnquiries);
  // The ad SET, under the advert's own name, when the two differ. The name
  // above is now Meta's name for the ADVERT — before that it was the ad set's,
  // which every creative in the set shares, so a campaign running three videos
  // rendered three rows all reading "Lead Campaign Kala Ghoda". The ad set is
  // still worth a line: it is where the showroom is encoded.
  const adSetNote = advertAdSetNote(advert);
  return (
    <>
      <TableRow className={open ? "bg-muted/20" : undefined}>
        <TableCell className="pl-8 align-top">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="flex w-full items-start gap-2 text-left"
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-90",
              )}
            />
            <span className="min-w-0">
              <span className="block text-sm">{advertLabel(advert)}</span>
              {/* Null rather than an empty line when the ad set is already the
                  name above, or when Meta named no ad set at all. */}
              {adSetNote ? (
                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                  {adSetNote}
                </span>
              ) : null}
              {/* The advert id, because an unnamed advert has nothing else — and
                  because it is what somebody pastes into a routing rule. */}
              <span className="mt-0.5 block break-all font-mono text-[11px] text-muted-foreground">
                {advert.adId}
                {advert.named ? "" : " · nothing known about this advert from Meta"}
              </span>
            </span>
          </button>
        </TableCell>
        <TableCell className="num text-right align-top">
          {formatNumber(advert.enquiries)}
          {/* Its share of the campaign above it: 14% beside 80% says something
              that 30 beside 167 does not. Null when the campaign brought
              nobody — there is then nothing to take a share of. */}
          <span className="mt-0.5 block whitespace-nowrap text-[11px] font-normal text-muted-foreground">
            {share === null ? "—" : `${formatPercent(share, 0)} of campaign`}
          </span>
        </TableCell>
        <TableCell className="num text-right align-top">
          {formatNumber(advert.replied)}{" "}
          <span className="text-muted-foreground">({formatPercent(advert.repliedPct, 0)})</span>
        </TableCell>
        <TableCell className="num text-right align-top">
          {advert.unrouted > 0 ? formatNumber(advert.unrouted) : "—"}
        </TableCell>
        <TableCell className="align-top">
          <BranchList branches={advert.branches} />
        </TableCell>
      </TableRow>

      {open ? (
        <TableRow className="bg-muted/20 hover:bg-muted/20">
          {/* A sub-table would be the other option; `Table` has no support for
              one, and the panel is prose and a picture rather than more
              columns, so a full-width cell is the honest shape. */}
          <TableCell colSpan={5} className="pl-8">
            {/*
              STICKY AND CAPPED TO THE VIEWPORT, which is what makes this work
              on a phone. Five columns of campaign names and branch badges are
              wider than 375px, so `Table` is already a horizontal scroll
              region — and a panel sized to the full row would put its headline
              and its picture off the right-hand edge, reachable only by
              scrolling sideways through a block of prose. Pinned to the left of
              the scroll viewport and no wider than it, the panel stays whole
              wherever the row has been scrolled to. No effect on a desktop wide
              enough not to overflow.

              The cap is the scroll viewport's own width, which on a phone is
              the viewport less the page gutter (`px-4`, 1rem a side) and the
              card's padding (`p-6`, 1.5rem a side) — 5rem in total, not the
              4rem this read before, which sized the panel to the page gutters
              alone and let it hang over the card's right-hand padding.
            */}
            <div className="sticky left-0 w-[min(100%,calc(100vw-5rem))]">
              <AdvertDetailPanel advert={advert} period={period} />
            </div>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

/**
 * The creative behind one advert, plus where and when the people arrived.
 *
 * Fetched only when the row is open.
 *
 * ## THE ADVERT'S OWN COUNTS COME FROM THE ROW, NOT FROM THIS FETCH
 *
 * `advert` is the `AdEnquiryAdvert` the row above was rendered from, and
 * "wrote again" below is written from it. It used to be written from this
 * fetch, under a comment asserting the panel could not disagree with the row.
 * It could: `since` pins only the window's lower bound, both queries are
 * `createdAt >= since`, and the ranking is held for five minutes — so a tap
 * landing between the two fetches is counted by the panel and not by the row,
 * and the panel read "13 of 41 who arrived" directly beneath a row reading "40"
 * and "12 (30%)". That is the same failure as 39 under a row saying 40, in the
 * other direction, and the denial made it unexplainable.
 *
 * What this fetch answers is what the row does not carry: the creative, the
 * surface split, and the first and last arrival. The split is counted when the
 * panel opens, so its badges can add up past the row by a thread or two on a
 * live advert — said out loud beneath them, because a reader who adds them up
 * and lands on 41 would otherwise have to decide which number is broken.
 */
function AdvertDetailPanel({
  advert,
  period,
}: {
  advert: AdEnquiryAdvert;
  period: Period;
}) {
  const query = useAdvertDetail(advert.adId, period);

  if (query.isLoading) {
    return (
      <div className="flex flex-col gap-3 py-1 sm:flex-row">
        <Skeleton className="h-28 w-full sm:w-56" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-4 w-32" />
        </div>
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="flex flex-wrap items-center gap-3 py-1">
        <p className="text-sm text-destructive">
          {apiErrorMessage(query.error, "Could not open this advert.")}
        </p>
        <Button size="sm" variant="outline" onClick={() => query.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const detail = query.data;
  /*
   * Gated on what this panel actually holds, never on a count.
   *
   * It read `detail.enquiries === 0` and so printed "No advert detail available
   * for this window" under a row that said 30 — the advert's arrivals are the
   * row's and are no longer on this payload at all. The test is now neither a
   * surface nor a creative, which is the only case where there is genuinely
   * nothing to render. A card the referral did not carry is `CreativeCard`'s
   * own message, shown beside the surfaces.
   *
   * The wording says what could not be READ and never asserts a count of its
   * own, because a count here is the one thing that could contradict the row.
   */
  if (!detail || (!detail.platforms.length && !detail.creative)) {
    return (
      <p className="py-1 text-xs text-muted-foreground">
        Nothing more could be read about this advert for this window: no advert card from
        WhatsApp and no readable source. The counts beside it are unaffected.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4 py-1 sm:flex-row sm:items-start">
      <CreativeCard
        /* Keyed on the media, so the "would not load" flags belong to the
           creative that failed: without it, opening a second advert inherits
           the first one's broken player and hides a video that works. The
           video first, because it is the thing that changes. */
        key={detail.creative?.videoUrl ?? detail.creative?.thumbnailUrl ?? "no-picture"}
        creative={detail.creative}
        threadsRead={detail.creativeThreadsRead}
      />
      <dl className="grid min-w-0 flex-1 grid-cols-1 gap-x-8 gap-y-3 text-xs sm:grid-cols-2">
        <Fact label="Where they tapped it">
          <PlatformSplit detail={detail} />
        </Fact>
        {/* Written from the row above, which is where these three facts are
            measured. See the panel's header for what happened when they were
            measured a second time here. */}
        <Fact label="Wrote again">
          {formatNumber(advert.replied)} of {formatNumber(advert.enquiries)} who arrived (
          {formatPercent(advert.repliedPct, 0)})
        </Fact>
        <Fact label="First enquiry">{threadStamp(detail.firstEnquiryAt) || "—"}</Fact>
        <Fact label="Latest enquiry">{threadStamp(detail.lastEnquiryAt) || "—"}</Fact>
      </dl>
    </div>
  );
}

/**
 * Which Meta surface the people tapped the advert on.
 *
 * "Unknown source" is a real row here, never folded into Facebook and never
 * hidden: Meta sends no publisher platform on a Click-to-WhatsApp referral, so
 * the surface is read from the link the referral carries and is genuinely
 * unknown when that link is unreadable.
 *
 * THE ONLY COUNT LEFT ON THIS PANEL, which is why the line beneath it says
 * when it was taken. The badges are counted as the panel opens while the row
 * above was counted when the ranking loaded, and the window is pinned at its
 * lower bound only — so on an advert still receiving taps the badges can total
 * a thread or two above the row's arrivals. Saying so costs one small line;
 * leaving a reader to add 31 and 10, find 41 under a row saying 40 and pick
 * which of the two is broken costs their confidence in both.
 */
function PlatformSplit({ detail }: { detail: AdvertDetail }) {
  if (!detail.platforms.length) return <>—</>;
  return (
    <>
      <span className="flex flex-wrap gap-1.5">
        {detail.platforms.map((p) => (
          <Badge key={p.platform ?? "unknown"} variant="outline" className="font-normal">
            {platformLabel(p.platform)}{" "}
            <span className="num ml-1">{formatNumber(p.enquiries)}</span>
          </Badge>
        ))}
      </span>
      <span className="mt-1 block text-[11px] text-muted-foreground">
        Counted as this panel opened, so a tap that has arrived since the ranking loaded is
        here and not yet in the row above.
      </span>
    </>
  );
}

/**
 * The advert as the customer saw it — and, when Meta sent one, PLAYABLE.
 *
 * Read off the referral WhatsApp attached to their own first message, so there
 * is no Graph call, no ad account and no token behind this card, and it keeps
 * working on the day the Meta connection breaks.
 *
 * ## Why the video comes from the referral and from nowhere else
 *
 * "Which video brought the messages" is the question this screen was asked for
 * (client, 28 Nov), and a poster frame only half answers it. Four other routes
 * to the video were measured against the live ad account on 3 Dec 2026 and all
 * four are dead ends:
 *
 *   - Meta's Graph video node: of 2,417 creatives in the account carrying a
 *     video, ZERO are readable. Every ad is built from an existing Instagram or
 *     Facebook post, so every creative's video is PAGE-owned, and a Page-owned
 *     video answers `(#10) Application does not have permission for this
 *     action` on every field. 70% of the account's Click-to-WhatsApp adverts
 *     are videos, so this is the common case, not the edge.
 *   - the official ad-preview iframe: the URL mints fine under `ads_read` and
 *     then refuses anybody who is not logged into Facebook with access to the
 *     ad account, which a store manager in Udaipur never will be. No
 *     permission fixes that.
 *   - Instagram's own embed and `fb.me`: both `X-Frame-Options: DENY`, so
 *     click-out only.
 *   - oEmbed: behind Meta App Review.
 *
 * Meta's webhook, meanwhile, puts `media_type` and `video_url` on the referral
 * itself — "Only included if ad is a video ad" — and we have been storing the
 * whole referral object verbatim since the webhook was first wired up. So the
 * player below is fed from our own rows.
 *
 * ## It must never show a dead play button
 *
 * Both of Meta's CDN links are signed and expire about four days after the
 * enquiry arrives, and nothing can refresh them: the referral is sent once,
 * with the customer's first message. So a thirty-day window holds threads whose
 * video is already gone — and a play control that does nothing reads as a
 * broken product on a screen whose whole job is to be believed about counts.
 * `creativePreview` therefore decides from the data what can be shown BEFORE
 * anything renders, the element's own `error` event is the backstop, and every
 * failure says which failure it is: an expired link, a video Meta did not send
 * and an advert that never had one are three different sentences.
 *
 * Video watch-through — thruplays, p25 to p100, average watch time — is not
 * here, and is a bigger ask: it needs ad-level insights for a named ad account
 * over an account-local CALENDAR window, while this screen's window rolls. It
 * would be a different population on a different clock, so it belongs in a
 * labelled group of Meta's own numbers and never divided into these.
 */
function CreativeCard({
  creative,
  threadsRead,
}: {
  creative: AdvertCreative | null;
  threadsRead: number;
}) {
  const [pictureBroken, setPictureBroken] = useState(false);
  // The player's own failure, kept apart from the picture's: the two URLs are
  // signed separately and expire separately, and a poster frame that still
  // loads is the right thing to fall back TO when the video does not.
  const [videoBroken, setVideoBroken] = useState(false);

  if (!creative) {
    return (
      <p className="max-w-sm text-xs text-muted-foreground sm:w-56 sm:shrink-0">
        {threadsRead > 0
          ? "WhatsApp sent no advert card with these enquiries, so there is no headline or picture to show. The advert is still named by its id above."
          : "No advert card available for this window."}
      </p>
    );
  }

  const preview = creativePreview(creative);
  const alt = creative.headline ?? "The advert's creative";
  // Narrowed to the one state that has a URL, rather than re-tested in the
  // JSX: the player and its poster must come from the same decision.
  const playing = preview.kind === "video" && !videoBroken ? preview : null;
  // Every other state still wants the poster frame when there is a live one —
  // a still of the creative answers "which advert is this" far better than a
  // grey box with an explanation in it. `picture-expired` and `no-picture`
  // carry none, which is why this is a property test and not a field read.
  const poster = "posterUrl" in preview ? preview.posterUrl : null;
  const showPoster = !playing && !!poster && !pictureBroken;

  return (
    <div className="w-full min-w-0 sm:w-56 sm:shrink-0">
      <div className="relative aspect-video w-full overflow-hidden rounded-md border bg-muted">
        {playing ? (
          /*
             `preload="metadata"` rather than "none": it is what lets the
             browser tell us the link is dead BEFORE anybody presses play, which
             is the difference between a soft fallback and a dead control. It
             fetches a few KB from Meta's CDN — the browser's own request to an
             already-signed URL, not a Graph call, so none of the ad account's
             rate limit is spent on it.

             NO autoplay, in any form. A showroom laptop that starts playing an
             advert's audio because somebody expanded a table row is how a
             screen gets switched off. `controls` and nothing else.

             `object-contain` on black because a vertical reel in a 16:9 frame
             would otherwise be cropped to its middle third — which is exactly
             the recognition this card exists to support.
          */
          <video
            src={playing.videoUrl}
            poster={playing.posterUrl ?? undefined}
            controls
            playsInline
            preload="metadata"
            aria-label={`Play the advert: ${alt}`}
            onError={() => setVideoBroken(true)}
            className="h-full w-full bg-black object-contain"
          >
            This browser cannot play the advert&rsquo;s video.
          </video>
        ) : showPoster ? (
          /* eslint-disable-next-line @next/next/no-img-element --
             Meta's CDN thumbnail is a remote, short-lived URL: next/image would
             need the host allow-listed and would cache a picture that expires. */
          <img
            src={poster as string}
            alt={alt}
            onError={() => setPictureBroken(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          /* WHICH failure it is, said out loud. A grey box that might mean an
             expired link, a video Meta never sent or a text-only advert is a
             bug report waiting to be filed against the counts beside it. */
          <span className="flex h-full w-full items-center justify-center px-3 text-center text-[11px] text-muted-foreground">
            {emptyMediaMessage(preview, { pictureBroken, videoBroken })}
          </span>
        )}
      </div>

      {/* The caveat under the frame rather than over the picture: overlaid prose
          on somebody's creative is unreadable at 375px. */}
      <MediaNote preview={preview} videoBroken={videoBroken} hasPoster={showPoster} />

      {creative.headline ? (
        <p className="mt-2 text-sm font-medium leading-snug">{creative.headline}</p>
      ) : null}
      {creative.body ? (
        <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">{creative.body}</p>
      ) : null}
      {creative.sourceUrl ? (
        <a
          href={creative.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1.5 inline-block text-xs underline underline-offset-2"
        >
          {/* Where the link GOES, from the referral's own source host — Meta
              cannot be embedded (every surface sends X-Frame-Options: DENY), so
              this leaves the product, and saying where is the least it can do.
              Never "Unknown source": an unreadable host falls back to the plain
              wording rather than labelling the destination with a guess. */}
          Open the advert{creative.platform ? ` on ${platformLabel(creative.platform)}` : ""}
        </a>
      ) : null}
    </div>
  );
}

/**
 * What to write inside an empty frame, when there is not even a poster to show.
 *
 * One sentence per failure. What they have in common is that none of them casts
 * doubt on the count beside it, because none of them is a counting problem —
 * which is exactly what a reader assumes when a picture is missing and nothing
 * says why.
 */
function emptyMediaMessage(
  preview: CreativePreview,
  broken: { pictureBroken: boolean; videoBroken: boolean },
): string {
  /*
   * The poster was offered and the browser refused it: the most specific thing
   * we know, whatever the payload said — and NO CAUSE IS NAMED.
   *
   * It used to end "— its link has run out", which was an inference dressed as
   * a measurement, and provably the wrong one. All that happened is that the
   * `img` fired `error`, and that looks identical for a transient network
   * failure, a blocked request and a CDN hiccup. Worse, the expiry cannot be
   * the explanation here: a poster is only ever handed to the browser when
   * `creativePreview` found its expiry unreadable or still in the FUTURE — an
   * expired one is withheld, and the frame then carries the `picture-expired`
   * sentence instead. So the one cause the copy asserted was the one cause
   * ruled out. Naming a cause this code refuses to infer in `creativePreview`,
   * on the screen built to be believed about counts, is the house rule broken
   * in its own showcase.
   *
   * `preview.kind === "picture"` rides along for the type checker rather than
   * for a second behaviour: an image advert reaches an empty frame ONLY through
   * `pictureBroken` (its poster is non-null and live by construction, so the
   * frame renders the `img`), and folding it in here is what lets the switch
   * below stay exhaustive without a dead arm of its own.
   */
  if (broken.pictureBroken || preview.kind === "picture") {
    return "Meta's picture of this advert would not load";
  }
  switch (preview.kind) {
    case "video":
      // Only reachable once the player has errored and there is no poster left.
      return "Meta's copy of this video would not load";
    case "video-expired":
      return "Meta's video of this advert has expired";
    case "video-absent":
      return "Meta sent no video with these enquiries";
    case "picture-expired":
      return "Meta's picture of this advert has expired";
    case "no-picture":
      return "This advert had no picture";
  }
}

/**
 * The line under the frame: what expired, when, and what would bring it back.
 *
 * "Reload the page" would be a LIE and is deliberately not offered. The
 * referral is sent once, with the customer's first message, and Meta's video
 * node refuses to re-mint a Page-owned creative's URL — so nothing on our side
 * can refresh a dead link. What genuinely helps is a NEWER enquiry from the
 * same advert, which arrives carrying its own fresh pair of URLs, and the
 * server samples the newest threads first precisely so that one gets used.
 */
function MediaNote({
  preview,
  videoBroken,
  hasPoster,
}: {
  preview: CreativePreview;
  videoBroken: boolean;
  hasPoster: boolean;
}) {
  const poster = hasPoster ? " — this is the poster frame" : "";
  const note = (() => {
    if (preview.kind === "video" && videoBroken) {
      return `Meta's copy of this video would not load${poster}. A newer enquiry from this advert will arrive with a fresh link.`;
    }
    switch (preview.kind) {
      case "video":
        // Said while it still plays, so the day it stops is not a mystery.
        return "Meta's own copy of the advert. The link expires a few days after the enquiry arrives.";
      case "video-expired":
        // `expiryDate` and NOT `threadStamp`: this only renders once the expiry
        // is in the past, and on a four-day signature "expired earlier today"
        // is an everyday case — which `threadStamp` would write as a bare
        // "4:38 PM". See `expiryDate`.
        return `Meta's link to this video ran out on ${
          expiryDate(preview.expiredAt) || "an earlier date"
        }, so it cannot be played${poster}. A newer enquiry from this advert will arrive with a fresh link.`;
      case "video-absent":
        return `Meta called this a video advert and sent no video with the enquiry${poster}.`;
      case "picture-expired":
        return `Meta's link to this picture ran out on ${
          expiryDate(preview.expiredAt) || "an earlier date"
        }. A newer enquiry from this advert will arrive with a fresh one.`;
      case "picture":
      case "no-picture":
        // An image advert that loaded, and a text-only advert, need no excuse.
        return null;
    }
  })();

  if (!note) return null;
  return <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">{note}</p>;
}

/** One labelled fact in the advert panel. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className={STAT_LABEL}>{label}</dt>
      <dd className="mt-0.5 text-foreground">{children}</dd>
    </div>
  );
}

function BranchList({ branches }: { branches: AdEnquiryBranch[] }) {
  if (!branches.length) {
    return <span className="text-xs text-muted-foreground">No branch</span>;
  }
  return (
    <span className="flex flex-wrap gap-1.5">
      {branches.map((b) => (
        <Badge key={b.storeId} variant="outline" className="font-normal">
          {/* The branch row can be gone; the id is then all there is to show. */}
          {b.storeName ?? b.storeId} <span className="num ml-1">{formatNumber(b.enquiries)}</span>
        </Badge>
      ))}
    </span>
  );
}

/**
 * Whose numbers these are.
 *
 * Head office reads the chain, a manager reads their own shops, and the two
 * must never look alike — a branch figure mistaken for the chain's is how a
 * campaign gets called a failure. Worded from the server's own store count so
 * it cannot claim a reach the query did not have.
 */
function scopeLine(role: string, storeName: string | undefined, storeCount: number): string {
  if (storeName && storeCount === 1) return storeName;
  if (role === "head_office") {
    return storeCount === 1 ? "1 branch" : `all ${storeCount} branches`;
  }
  return storeCount === 1 ? "your branch" : `your ${storeCount} branches`;
}

function Tile({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className={STAT_LABEL}>{label}</div>
      <div className={tone ? `${STAT_VALUE_SM} ${tone}` : STAT_VALUE_SM}>{value}</div>
    </div>
  );
}
