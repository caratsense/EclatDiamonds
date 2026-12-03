import { branchZone, zonedDayKey, type BranchTimeOptions } from "@/lib/conversation-time";
import type { AdEnquiryAdvert, AdEnquiryCampaign } from "@/lib/queries/ad-enquiries";

import type { AdvertCreative } from "./use-advert-detail";

/**
 * What to call an advert, what share of its campaign it brought, and which rows
 * the chart can hold.
 *
 * Pure and separate from the page because every answer here has a rule behind
 * it worth reading on its own: NOTHING IS EVER RENDERED BLANK, no share is
 * stated out of nothing, no surface is named that Meta did not name, and the
 * chart never shows a cut-down ranking without saying it is cut down. The
 * screen exists so the client can see which advert is working — so a nameless
 * row, a guessed platform and a quietly truncated list are the three ways it
 * could mislead.
 */

/** How many bars one card can hold before the names stop being readable. */
export const CHART_ROWS = 10;

/**
 * Everything the screen needs to put a name on an advert row.
 *
 * `Pick`ed off the wire type rather than hand-written, so the three fields
 * cannot drift from what the server sends. It was declared by hand for one
 * change, with `adName` OPTIONAL, because `AdEnquiryAdvert` did not yet carry
 * the field — which left the contract type not describing the payload and the
 * next reader with no way to know the field existed. `AdEnquiryAdvert.adName`
 * is now declared, so the optionality is gone: `adName` is always present and
 * always nullable, exactly as it arrives.
 */
export type AdvertNaming = Pick<AdEnquiryAdvert, "adId" | "adSetName" | "adName">;

/**
 * The name to show for an advert.
 *
 * META'S OWN AD NAME COMES FIRST, and that is the fix rather than a preference.
 * `adSetName` is the AD SET's name, which the marketing team sets per showroom
 * — so every creative in one ad set carries the same one, and a campaign
 * running three videos rendered three rows all reading "Lead Campaign Kala
 * Ghoda". The drill-down exists precisely to tell those three apart, and it
 * could not. The advert's own name ("blue diamond 24/11 broad") arrives on the
 * same cached Graph request as the rest, so it costs nothing to prefer it.
 *
 * The ad set is not lost: `advertAdSetNote` puts it under the name, because it
 * is where the BRANCH is encoded and that is worth reading.
 *
 * NEVER a blank. A deleted ad, an expired token, a Graph outage or an advert
 * past the server's lookup cap all leave it unnamed, and those are exactly the
 * moments the client most needs to see that clicks are still arriving — so the
 * advert id stands in for the name it could not be given. The same choice the
 * unconfigured-campaigns panel makes, for the same reason.
 */
export function advertLabel(advert: AdvertNaming): string {
  const adName = advert.adName?.trim();
  if (adName) return adName;
  const adSet = advert.adSetName?.trim();
  if (adSet) return adSet;
  return `Advert ${advert.adId}`;
}

/**
 * The ad set, to show under the advert's name — or null when it IS the name.
 *
 * The ad-set name answers "which showroom was this for", which the advert's own
 * name usually does not, so both belong on the row. Returning null when
 * `advertLabel` already rendered it is what stops the row reading "Lead
 * Campaign Kala Ghoda / Lead Campaign Kala Ghoda", and returning null for a
 * missing ad set stops an empty line appearing under the name.
 */
export function advertAdSetNote(advert: AdvertNaming): string | null {
  const adSet = advert.adSetName?.trim();
  if (!adSet) return null;
  return advertLabel(advert) === adSet ? null : adSet;
}

/**
 * The name to show for a campaign, falling back to the advert beneath it.
 *
 * ## Why the AD SET comes first here, the opposite way round from `advertLabel`
 *
 * A campaign row and a campaign bar name a GROUP — the campaign may hold three
 * adverts, and whatever stands in for its name is read as covering all three.
 * The ad set is itself a grouping ("Lead Campaign Kala Ghoda"), shared by every
 * advert under it, so borrowing it says something that is true of the group.
 * One creative's own name ("blue diamond 24/11 broad") does not: it names one
 * of the three and reads as though the campaign were that single video.
 *
 * This is written down because it already went wrong once. `advertLabel` was
 * changed to prefer `adName`, and because the fallback simply delegated to it,
 * every unnamed campaign's table row and chart bar silently stopped reading
 * "Lead Campaign Kala Ghoda" and started reading one creative's name. The
 * ranking's own labels moved and nothing said so. So the substitution is spelt
 * out here rather than inherited: a campaign's stand-in stays a grouping name,
 * and `advertLabel` is reached only when there is no grouping name to borrow.
 *
 * NEVER a blank, for the same reason as `advertLabel`: a campaign Meta would
 * not resolve is the moment the client most needs to see that enquiries are
 * still arriving, so the advert's bare id stands in before nothing does.
 */
export function campaignLabel(
  campaign: Pick<AdEnquiryCampaign, "campaignName" | "adverts">,
): string {
  const name = campaign.campaignName?.trim();
  if (name) return name;
  const [first] = campaign.adverts;
  if (!first) return "An advert we could not identify";
  const adSet = first.adSetName?.trim();
  if (adSet) return adSet;
  return advertLabel(first);
}

/**
 * What share of its campaign's arrivals one advert brought.
 *
 * The question the drill-down exists for: a campaign brought 208 enquiries and
 * she wants to know which of its three videos brought them. The share is what
 * makes two creatives comparable at a glance — 80% and 5% of one campaign says
 * something that "167" and "11" beside each other does not.
 *
 * NULL rather than 0 when the campaign brought nobody. A campaign with no
 * arrivals has no shares to divide, and "0% of the campaign" on a row sitting
 * under a campaign row that also reads zero suggests the advert is the reason.
 *
 * Rounded to a whole percent, like every other share on this screen, and never
 * clamped: if the per-advert rows ever stopped adding up to the campaign total
 * the shares would exceed 100% and say so, which is better than hiding it.
 */
export function advertShare(advertEnquiries: number, campaignEnquiries: number): number | null {
  if (campaignEnquiries <= 0) return null;
  return Math.round((advertEnquiries / campaignEnquiries) * 100);
}

/**
 * The name of the Meta surface an advert was tapped on.
 *
 * "Unknown source" rather than "Facebook", "Other" or a blank. Meta does not
 * send `publisher_platform` on a Click-to-WhatsApp referral — the surface is
 * read from the host of the `source_url` the referral carries — so a thread
 * whose host is unreadable genuinely is of unknown origin. Naming it Facebook
 * because most ads are would put a fact on the row that nobody established,
 * and a manager reading it would have no way to tell it was a guess.
 */
export function platformLabel(platform: string | null | undefined): string {
  switch (platform?.trim().toLowerCase()) {
    case "instagram":
      return "Instagram";
    case "facebook":
      return "Facebook";
    case "messenger":
      return "Messenger";
    default:
      return "Unknown source";
  }
}

export interface ChartRow {
  label: string;
  enquiries: number;
  replied: number;
}

/**
 * The bars, best first, and whether anything was left off.
 *
 * Trimmed to `CHART_ROWS` because eleven branch names already crowd a
 * horizontal bar chart and a quarter's worth of campaigns would turn the card
 * into a wall. `hidden` is returned rather than swallowed so the card can say
 * how many campaigns are not drawn — the table below holds all of them, and a
 * chart that silently shows nine of thirty is a chart that answers a different
 * question from the one on its title.
 */
export function chartRows(campaigns: AdEnquiryCampaign[]): {
  rows: ChartRow[];
  hidden: number;
} {
  const rows = campaigns.slice(0, CHART_ROWS).map((c) => ({
    label: campaignLabel(c),
    enquiries: c.enquiries,
    replied: c.replied,
  }));
  return { rows, hidden: Math.max(campaigns.length - rows.length, 0) };
}

/**
 * What the creative box can actually show, decided once, in one place.
 *
 * ## Why this is a function and not a chain of `&&` in the JSX
 *
 * There are six honest answers and five of them are not a picture. A dead play
 * button is the single worst outcome on this screen — it reads as a broken
 * product, and the product's whole job is to be believed about counts — so
 * which answer applies has to be decided from the data before anything is
 * rendered, and it has to be testable without a browser.
 *
 * ## The two failures a grey box would merge
 *
 * Meta's CDN links are signed and expire about FOUR DAYS after the enquiry
 * arrives (measured across the live ad account on 3 Dec 2026), while the window
 * on this screen goes up to a year. So an old thread's video and poster frame
 * are routinely both dead — and "the link expired" and "this advert never had a
 * video" look identical in an empty frame. One of them is worth telling the ads
 * team about and the other is not, so they are separate kinds here.
 *
 * Nothing can re-mint an expired link: the referral is sent once, with the
 * customer's first message, and Meta's video node refuses the creative outright
 * (`(#10) Application does not have permission for this action`, on all 2,417
 * of this account's video creatives — every one is Page-owned). What DOES help
 * is a newer enquiry from the same advert, which brings its own fresh link, and
 * that is what the copy offers instead of a reload that cannot work.
 */
export type CreativePreview =
  /** Playable now. `posterUrl` is the still to show until they press play. */
  | { kind: "video"; videoUrl: string; posterUrl: string | null }
  /** Meta's link to the video has run out. Not a counting problem. */
  | { kind: "video-expired"; posterUrl: string | null; expiredAt: string }
  /** Meta called it a video advert and sent no video with the enquiry. */
  | { kind: "video-absent"; posterUrl: string | null }
  /** An image advert, or a video whose poster is all we were sent. */
  | { kind: "picture"; posterUrl: string }
  /** We had a picture and its link has run out. */
  | { kind: "picture-expired"; expiredAt: string }
  /** A text-only advert: the headline is the whole answer. */
  | { kind: "no-picture" };

/**
 * Which of the six the panel is looking at.
 *
 * The VIDEO URL, not `mediaType`, decides whether there is something to play.
 * Meta only started sending `media_type` at some point and our oldest stored
 * referrals have no such key — gating the player on it would hide a perfectly
 * good video behind a field nobody filled in. `mediaType` is used for the one
 * thing the URL cannot say: that Meta considered this a video advert and sent
 * no link, which is a gap in the payload rather than an image ad.
 *
 * An expiry of null means "could not be read", never "expired": a video that
 * might play is offered, and the `<video>` element's own error event is the
 * backstop. Erring the other way would invent a failure.
 */
export function creativePreview(
  creative: Pick<
    AdvertCreative,
    "mediaType" | "videoUrl" | "videoExpiresAt" | "thumbnailUrl" | "thumbnailExpiresAt"
  >,
  now: Date = new Date(),
): CreativePreview {
  const posterLive = !hasPassed(creative.thumbnailExpiresAt, now);
  // A poster whose own link has expired is not offered as a `poster`: it would
  // draw the browser's broken-image frame behind the controls.
  const posterUrl = creative.thumbnailUrl && posterLive ? creative.thumbnailUrl : null;

  if (creative.videoUrl) {
    const expiredAt = creative.videoExpiresAt;
    if (hasPassed(expiredAt, now)) {
      return { kind: "video-expired", posterUrl, expiredAt: expiredAt as string };
    }
    return { kind: "video", videoUrl: creative.videoUrl, posterUrl };
  }

  if (creative.mediaType === "video") return { kind: "video-absent", posterUrl };

  if (creative.thumbnailUrl) {
    if (!posterLive) {
      return { kind: "picture-expired", expiredAt: creative.thumbnailExpiresAt as string };
    }
    return { kind: "picture", posterUrl: creative.thumbnailUrl };
  }

  return { kind: "no-picture" };
}

/**
 * The DAY a signed link ran out: "7 Dec", or "14 Oct 2026" in another year.
 *
 * ## Why this is not `threadStamp`
 *
 * It was, and it produced "Meta's link to this video ran out on 4:38 PM".
 * `threadStamp` is built for a thread list, where the one bucket with no date
 * on it is today — because the thing being asked of a thread touched in the
 * last few hours is the hour. This sentence asks the opposite question. The
 * expiry is only ever rendered once it is already in the PAST, and on a
 * four-day signature "it expired earlier today" is an everyday case, so the
 * today bucket is common rather than rare and a bare clock time reads as a
 * malformed date. A reader who distrusts that sentence distrusts the counts
 * beside it, which is the single thing this panel's copy exists to prevent.
 *
 * So the date is always written out — the same shape `threadStamp` falls
 * through to for every bucket but today, down to the conditional year: "22 Nov"
 * on last week's expiry is readable where "22 Nov 2026" is noise, and "14 Oct"
 * on one from last year would be a lie.
 *
 * No time of day at all. The hour a CDN signature lapsed is not actionable —
 * what the ads team does about it is wait for a newer enquiry from the same
 * advert — and a time would invite the reader to work out how narrowly they
 * missed it, which is arithmetic over a fact that cannot be changed.
 *
 * Empty string for a stamp that will not parse, like every helper in
 * `conversation-time`: the caller then writes "an earlier date" rather than
 * rendering the words around a hole.
 */
export function expiryDate(
  iso: string | null | undefined,
  opts: BranchTimeOptions = {},
): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const tz = branchZone(opts.timeZone);
  // The year is compared in the BRANCH's zone, not the browser's: 1 Jan 00:30
  // in Kolkata is still 31 Dec in UTC, and the two answers disagree about
  // whether the year needs writing.
  const sameYear =
    zonedDayKey(iso, tz).slice(0, 4) ===
    zonedDayKey((opts.now ?? new Date()).toISOString(), tz).slice(0, 4);
  return new Intl.DateTimeFormat(opts.locale, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: tz,
  }).format(at);
}

/** Has a signed link's expiry already gone by? An unreadable one has not. */
function hasPassed(expiresAt: string | null, now: Date): boolean {
  if (!expiresAt) return false;
  const at = new Date(expiresAt).getTime();
  if (Number.isNaN(at)) return false;
  return at <= now.getTime();
}
