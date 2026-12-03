import type { AdCard } from '../integrations/meta-referral';
import { MAX_WINDOW_DAYS, enquiryWindow } from './ad-enquiry-counts';

/**
 * One advert, opened up: which creative it was, where the people came from, and
 * when they arrived.
 *
 * ## The request
 *
 * The client, after reading the campaign ranking: a campaign runs two or three
 * videos and she wants to know WHICH video brought the messages, not just which
 * campaign. The ranking already carries every advert — `groupAdEnquiries` keeps
 * them and the screen already renders them — so the breakdown was never
 * missing. What was missing is anything that tells two creatives of one ad set
 * apart: a Click-to-WhatsApp referral carries only the ad id, and the only name
 * Meta is asked for today is the AD SET's, which two creatives share. Three
 * videos in "Lead Campaign Kala Ghoda" rendered as three identical rows.
 *
 * ## What identifies the creative, honestly and without Meta
 *
 * The referral WhatsApp attaches to the customer's first message carries the
 * advert's own headline, its body copy, a deep link back to the post, Meta's
 * CDN thumbnail of the creative — the poster frame of the video, which is
 * exactly the thing she is trying to recognise — and, for a video advert, THE
 * VIDEO ITSELF. It sits verbatim on `Message.payload` and `adCardFrom` already
 * projects part of it for the inbox. So the creative is OURS: no Graph call, no
 * ad account, no token, and it keeps working on the day the token expires,
 * which is when the whole module is built to keep working.
 *
 * ## Playing the video, and the four routes that cannot
 *
 * "Which video brought the messages" is answered properly only by playing it,
 * and the referral is the ONLY route to it. Meta's webhook reference for the
 * `referral` object lists, beside `image_url` and `thumbnail_url`:
 * `media_type` ("image" or "video") and `video_url` — "Click to WhatsApp ad
 * video URL. Only included if ad is a video ad". `AdReferral.raw` has stored
 * the complete referral object all along, so those two keys are already on
 * `Message.payload` in our own database; nothing had ever read them.
 *
 * Everything else was measured against the live account on 3 Dec 2026 and does
 * not work:
 *
 *   - `GET /{video_id}?fields=source` — the obvious route, and DEAD. Full
 *     enumeration of `act_1844495372664629`: 2,417 ad creatives carry a
 *     `video_id`, 234 videos are readable in the account's `advideos` edge, and
 *     the overlap is ZERO, including for an ad created that morning. Every ad
 *     is built from an existing Instagram or Facebook post, so every creative's
 *     video is PAGE-owned, and a Page-owned video answers `(#10) Application
 *     does not have permission for this action` on every field and on the bare
 *     node. 70% of this account's Click-to-WhatsApp adverts are videos, so the
 *     unreadable case is the common one, not the edge.
 *   - the ad-preview iframe (`/{ad-id}/previews`) — the URL mints fine under
 *     `ads_read` and then returns "Sorry, something went wrong" to anybody
 *     fetching it, because Meta's Ad Preview Plugin requires the VIEWER to be
 *     logged into Facebook with access to the ad account. No permission fixes
 *     that, and a store manager in Udaipur will never satisfy it.
 *   - Instagram's own embed (`/p/…/embed/`) and `fb.me` — both
 *     `X-Frame-Options: DENY`, so click-out only, never embedded.
 *   - oEmbed (`/instagram_oembed`, `/oembed_video`) — blocked pending App
 *     Review for "Meta oEmbed Read".
 *
 * So the player below is fed from our own rows, and what would unlock the Graph
 * route is written down on the screen rather than guessed at: the client's ads
 * team assigning Page `260523660468952` (and the Page behind each boosted post)
 * to our system user, then a Page token carrying `pages_read_engagement`, which
 * is reviewable and wants the business portfolio verified. It would buy nothing
 * the referral does not already give us, and it would stop working the day the
 * token did.
 *
 * ## The caveats, stated on the screen rather than hidden
 *
 *   - BOTH Meta CDN URLs EXPIRE, and fast: every asset measured carried an
 *     `oe=` signature about four days out. A thirty-day window therefore holds
 *     threads whose video and whose poster frame are both already dead. That is
 *     not a bug in the count, and the screen must say which of the two it is —
 *     an expired link and an advert that never had a video look identical in a
 *     grey box, and one of them is a bug report.
 *   - THERE IS NO REFRESH PATH. The referral is sent once, with the customer's
 *     first message, and is derived-never-stored by design; re-minting a URL
 *     would need the Graph video node, which is the route that returns #10. The
 *     one thing that does help is a NEWER enquiry from the same advert, which
 *     arrives with its own fresh link — which is why the sample is newest first.
 *   - a text-only advert sends no thumbnail and no video at all, so both are
 *     null and the headline is the whole answer.
 *
 * ## Meta's own name for the advert
 *
 * `MetaAdMetadataService` now asks for it: `fields: 'id,name,adset{id,name},
 * campaign{id,name}'`, one more word on the request it already made, inside the
 * same six-hour cache, under the same `ads_read` scope — verified live, it
 * answered `"name":"ECLAT DEMO AD"` on the first try. It is on `adName` below
 * and the ranking row carries it too, because the ad-SET name is shared by
 * every creative in the set and was rendering three videos as three identical
 * rows.
 *
 * Video PERFORMANCE — thruplays, p25/p50/p75/p100 watched, average watch time —
 * is a different matter. It needs ad-level insights (`MetaAdSpendService`, also
 * `ads_read`, also not yet reachable) against an explicit ad account and
 * CALENDAR window, and this screen's window is rolling. Putting a thruplay
 * beside an arrival count would be `3 leads vs 167 enquiries` again: two
 * populations on two clocks in one column. When it lands it belongs in a
 * labelled `meta` group of its own, never divided into these numbers.
 *
 * ## It does not restate the advert's own counts, and it used to
 *
 * ARRIVED and "wrote again" for the advert are NOT on this payload. They were,
 * and that was a measurement bug rather than a duplication: the ranking's
 * window is rolling and the browser holds its answer for five minutes, so a
 * thread that landed between the ranking and the panel was counted by the panel
 * and not by the row — "13 of 41" rendered directly beneath a row reading "12
 * of 40". `pinnedWindow` cannot prevent it, because it pins the LOWER bound
 * only and both queries are `createdAt >= since` with no upper bound. The
 * panel was even commented as being unable to disagree with the row above it,
 * which made the discrepancy look like arithmetic nobody could explain.
 *
 * So the advert's own figures have ONE source: the ranking row the panel was
 * opened from, which the screen already has in hand. This route answers only
 * what the ranking does not carry — the creative, the surfaces, and the first
 * and last arrival.
 *
 * The per-surface counts below are the one place a count still comes back from
 * here, and they are a BREAKDOWN rather than a restatement: nothing on the
 * screen puts their total beside the row's. They are still counted at the
 * instant the panel opens, so their sum can exceed the row by a thread or two
 * on a busy advert, and the panel says as much rather than leaving a reader to
 * add them up and find 41.
 *
 * ## And no money
 *
 * Per-advert spend IS fetched and normalised already, by `MetaAdSpendService`,
 * which asks the account for `ad_name` and `spend` broken down by advert. It is
 * deliberately not shown here. It answers only for an explicit ad account and
 * an account-local CALENDAR range, and `sameWindow` in `ad-cost-per-enquiry.ts`
 * refuses every cost whose two halves were counted over different instants — so
 * a spend figure put beside this rolling window would come back
 * `window_mismatch` by design, and one that did not would be a made-up number
 * about real money. Cost per enquiry stays on the performance view, which knows
 * which days were actually fetched.
 */

/**
 * Which Meta surface the people who arrived from this advert tapped it on.
 *
 * A breakdown of the row's arrivals, not a second count of them: it is counted
 * when the panel opens, while the row was counted when the ranking loaded, so
 * the surfaces can add up to one or two more than the row says on an advert
 * that is still receiving taps. That is stated on the screen beside the split
 * — see the header — because a reader who adds the badges up and lands one
 * above the row has no other way to tell a clock from a counting bug.
 */
export interface AdvertPlatformSplit {
  /**
   * 'instagram' | 'facebook' | 'messenger', or null for a thread whose
   * `source_url` host said nothing recognisable.
   *
   * NULL IS NOT FACEBOOK. Meta does not send `publisher_platform` on a
   * referral, so an unreadable source genuinely is of unknown origin, and a
   * manager shown a guess would have no way to tell it was one.
   */
  platform: string | null;
  enquiries: number;
  replied: number;
}

/**
 * What Meta said the advert's media was: its own `media_type`, verbatim.
 *
 * Null means Meta did not say — an older payload, or a text-only advert. It is
 * NOT a synonym for "image": the screen uses the presence of a video URL as the
 * stronger signal and keeps "Meta called this a video and sent no video" as its
 * own visible case, because that is a different sentence from "this advert has
 * no video" and only one of the two is worth telling the ads team about.
 */
export type CreativeMediaType = 'image' | 'video' | null;

/** The advert as the customer saw it, read back off their first message. */
export interface AdvertCreative {
  /** The advert's headline, as written in Ads Manager. */
  headline: string | null;
  body: string | null;
  /** Where the advert lives. The same link WhatsApp shows above the thread. */
  sourceUrl: string | null;
  /** Meta's CDN thumbnail of the creative. EXPIRES, and absent for text-only ads. */
  thumbnailUrl: string | null;
  /** Read from the referral's source host; null when unreadable. */
  platform: string | null;

  /** Meta's own `media_type` on the referral. See `CreativeMediaType`. */
  mediaType: CreativeMediaType;
  /**
   * The creative's video, playable, straight off the customer's own referral.
   *
   * The only route to the video that works — see the header for the four that
   * do not. EXPIRES like the thumbnail and cannot be refreshed, so a null here
   * and an expired one are different answers and the screen says which.
   */
  videoUrl: string | null;
  /**
   * When `videoUrl` stops working, read out of its own `oe=` signature, or null
   * when the URL carries no readable expiry.
   *
   * Server-side so there is ONE parser of Meta's signature rather than one per
   * reader, and so the browser only has to compare two instants. Null is
   * deliberately NOT "expired": an unreadable signature means we do not know,
   * and refusing to play a video that might work would be inventing a failure.
   */
  videoExpiresAt: string | null;
  /** The same, for the poster frame. The two expire independently. */
  thumbnailExpiresAt: string | null;
}

export interface AdvertDetail {
  adId: string;
  /** The window these facts cover — the ranking's own, see `pinnedWindow`. */
  windowDays: number;
  since: string;
  /** The branches read, so the panel can say whose advert detail it is showing. */
  storeIds: string[];
  includesUnrouted: boolean;

  /**
   * What Meta would say about the advert. Null throughout when it would not —
   * AND null when Meta was never asked, which is the case for an advert that
   * brought nobody this caller may see: the lookup happens only once the
   * enquiries are known to exist, so a path parameter cannot buy a Graph call.
   * `named: false` therefore means "nothing is known here from Meta", not
   * "Meta does not know this advert".
   */
  campaignId: string | null;
  campaignName: string | null;
  adSetName: string | null;
  /**
   * The advert's OWN name in Ads Manager, which is the one Meta-side fact that
   * tells two creatives of one ad set apart. Null when Meta omits it; the
   * screen then falls back to the ad-set name and then to the bare id.
   */
  adName: string | null;
  /** False when Meta told us nothing, or was not asked. See above. */
  named: boolean;

  /*
   * ARRIVED, "wrote again" and the no-branch count are deliberately NOT here.
   * They are the ranking row this panel was opened from, and counting them a
   * second time over a lower bound alone put "13 of 41" under a row reading
   * "12 of 40". See the header.
   */

  /** When the first and the last of them arrived, or null when none did. */
  firstEnquiryAt: string | null;
  lastEnquiryAt: string | null;

  platforms: AdvertPlatformSplit[];
  creative: AdvertCreative | null;
  /**
   * How many threads were read to recover the creative.
   *
   * Reported rather than implied: the creative is sampled from the NEWEST few
   * threads, not from all of them, so a reader can see the card rests on a
   * sample. One ad id is one creative in Meta — an ad cannot change its
   * creative, only be replaced by another ad — so the sample is the whole
   * answer rather than an approximation of it. Newest first because the
   * thumbnail URL expires and the freshest copy is likeliest to still load.
   */
  creativeThreadsRead: number;
}

/**
 * How many of the newest threads are read to recover the creative card.
 *
 * Small on purpose. The counts come from an aggregate that reads no rows into
 * the process; this is the one part that reads rows, and it exists only to find
 * a headline and a thumbnail that are identical on every one of them. Twenty
 * five covers an advert whose earliest arrivals pre-date the referral fields
 * without turning a drill-down into a scan of 167 payloads.
 */
export const CREATIVE_SAMPLE = 25;

/**
 * The window the panel reads over: the one the ranking already used.
 *
 * The ranking's window is ROLLING (`now - days`), so a panel that recomputed it
 * from `days` would read over a window a few seconds — or, against a cached
 * ranking, a few minutes — narrower than the row above it. The caller
 * therefore passes back the `since` the report answered with and it is used
 * verbatim, which keeps the first and last arrival and the surface split inside
 * the same stretch of time the row covers.
 *
 * IT PINS THE LOWER BOUND ONLY. There is no upper bound: both queries are
 * `createdAt >= since`, so a thread that arrives while the panel is being
 * opened is inside the panel and outside the cached row. That is precisely why
 * the advert's own ARRIVED and "wrote again" are no longer answered here — a
 * count cannot be restated over a different population and still agree — and
 * why the surface split says on screen that it was counted when the panel
 * opened. Pinning the upper bound as well would need the ranking to echo the
 * instant it counted at, which is a change to `AdEnquiryReport` and to the
 * query hook that reads it; nothing on the screen needs it while the only
 * figures here are a breakdown and two timestamps.
 *
 * This is a read, already gated by role and by branch, so an instant from the
 * browser cannot widen anything the caller may see — but it is still bounded,
 * because an unbounded `since` is a table scan somebody could type by accident:
 * anything in the future, unparseable, or further back than `MAX_WINDOW_DAYS`
 * falls back to the ordinary rolling window rather than being refused, exactly
 * as `enquiryWindow` clamps rather than 400s.
 */
export function pinnedWindow(
  since: string | undefined,
  days: number | undefined,
  now: Date = new Date(),
): { windowDays: number; since: Date } {
  const rolling = enquiryWindow(days, now);
  if (!since) return rolling;
  const asked = new Date(since);
  if (Number.isNaN(asked.getTime())) return rolling;
  const floor = now.getTime() - MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  if (asked.getTime() > now.getTime() || asked.getTime() < floor) return rolling;
  // `windowDays` stays the number she picked: it is what the screen says, and
  // the pinned instant is at most minutes away from the boundary it came from.
  return { windowDays: rolling.windowDays, since: asked };
}

/**
 * One row of the per-platform aggregate, already in JS numbers.
 *
 * `replied` rides along because the aggregate counts it in the same pass and a
 * surface's "wrote again" is the obvious next question about the split; the
 * panel shows arrivals per surface only, so nothing renders it yet.
 */
export interface PlatformTally {
  platform: string | null;
  enquiries: number;
  replied: number;
}

/**
 * The platform split, busiest surface first.
 *
 * Ranked the way everything else on this screen is, and tie-broken by the
 * platform name so two surfaces on equal counts never swap places between two
 * refreshes. UNKNOWN SORTS LAST whatever its count: it is not a surface, it is
 * the absence of one, and reading it at the top of a list of places would
 * suggest Meta had named it.
 */
export function summarisePlatforms(rows: PlatformTally[]): AdvertPlatformSplit[] {
  const byPlatform = new Map<string, AdvertPlatformSplit>();
  for (const row of rows) {
    const platform = row.platform && row.platform.trim() ? row.platform.trim() : null;
    const key = platform ?? '';
    const seen = byPlatform.get(key);
    if (seen) {
      seen.enquiries += row.enquiries;
      seen.replied += row.replied;
      continue;
    }
    byPlatform.set(key, { platform, enquiries: row.enquiries, replied: row.replied });
  }
  return [...byPlatform.values()].sort((a, b) => {
    const aKnown = a.platform !== null;
    const bKnown = b.platform !== null;
    if (aKnown !== bKnown) return aKnown ? -1 : 1;
    return b.enquiries - a.enquiries || (a.platform ?? '').localeCompare(b.platform ?? '');
  });
}

/**
 * One sampled thread's referral: the card the inbox already projects, plus the
 * referral object verbatim.
 *
 * Both halves travel together ON PURPOSE. The video lives on keys `adCardFrom`
 * does not project (`media_type`, `video_url`), and reading them from a second
 * list indexed in parallel is how a video gets stitched onto another message's
 * headline — the exact failure `pickCreative` refuses to commit. One candidate
 * is one customer's first message, and whichever candidate wins is shown whole.
 */
export interface CreativeCandidate {
  card: AdCard | null;
  /** The referral object exactly as Meta sent it (`AdReferral.raw`). */
  raw: Record<string, unknown> | null;
}

/**
 * The video Meta sent with the referral, and what it said the media was.
 *
 * ## Why this reads the raw referral rather than the card
 *
 * `adCardFrom` projects `thumbnail_url ?? image_url` and stops there. The video
 * keys were never read by anything in the repo — a grep for `video_url` found
 * zero hits — while `AdReferral.raw` had been storing the whole referral object
 * since the webhook was first wired up. So this is a read of data we already
 * had, not a new integration, which is why it needs no permission and survives
 * a dead token.
 *
 * ## Why only https, and only Meta's own hosts
 *
 * The result is handed to a browser as a media source, under a panel that calls
 * it "Meta's own copy of the advert". Meta's CDN serves these over https and
 * nothing else, and a referral is in principle attacker-shaped data — so
 * anything that is not an https URL on one of Meta's media hosts is dropped
 * rather than rendered. The scheme check came first and was not enough on its
 * own: it would have handed any https URL at all to a manager's browser. See
 * `httpsUrl`. It is the same reasoning that keeps a non-numeric ad id out of a
 * Graph path.
 */
export function creativeMediaFrom(raw: Record<string, unknown> | null | undefined): {
  mediaType: CreativeMediaType;
  videoUrl: string | null;
} {
  const media = typeof raw?.media_type === 'string' ? raw.media_type.trim().toLowerCase() : '';
  return {
    // Meta's documented values are exactly these two. An unrecognised value is
    // reported as "Meta did not say" rather than passed through, so nothing
    // downstream has to defend against a word nobody has seen.
    mediaType: media === 'video' || media === 'image' ? media : null,
    videoUrl: httpsUrl(raw?.video_url),
  };
}

/**
 * When a Meta CDN URL stops working, read out of its own signature.
 *
 * Every fbcdn link — poster frames and videos alike — carries `oe=`, the expiry
 * as HEX unix seconds, and `oh=`, its hash. Measured on 3 Dec 2026, every asset
 * on the live account expired on 7 Dec: roughly four days, against a window
 * this screen lets the client set to thirty or three hundred and sixty-five.
 * So a dead link is the normal case for an old thread, not an anomaly, and
 * reading the expiry is what lets the screen say "this expired on the 7th"
 * instead of showing a broken picture and leaving the count under suspicion.
 *
 * Returns null — "we do not know" — for a URL with no `oe`, an unparseable one,
 * or one absurdly far from now. NULL IS NOT EXPIRED: a URL whose signature we
 * cannot read may well play, and refusing to offer it would be inventing a
 * failure. The browser's own `error` event is the backstop for that case.
 */
export function signedUrlExpiry(url: string | null, now: Date = new Date()): string | null {
  if (!url) return null;
  let oe: string | null;
  try {
    oe = new URL(url).searchParams.get('oe');
  } catch {
    return null;
  }
  if (!oe || !/^[0-9a-fA-F]{1,12}$/.test(oe)) return null;
  const seconds = Number.parseInt(oe, 16);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const expiry = new Date(seconds * 1000);
  // A sanity window, because `oe` is only a convention: a value that lands in
  // 1974 or 2140 is a parameter that means something else, and mislabelling a
  // working video as expired is worse than admitting we cannot tell.
  const span = 2 * 365 * 24 * 60 * 60 * 1000;
  if (Math.abs(expiry.getTime() - now.getTime()) > span) return null;
  return expiry.toISOString();
}

/**
 * One creative card out of the sampled referrals, newest first.
 *
 * PICKED, NEVER MERGED. Stitching a thumbnail off one message onto a headline
 * off another would build a card no customer was ever shown — and on the day an
 * ad id somehow carried two creatives, the merged card would be the only
 * evidence of it and would hide it.
 *
 * THE VIDEO OUTRANKS THE POSTER FRAME, which outranks a bare headline. That is
 * the order of the question being asked: she is trying to recognise a video,
 * and playing it answers what a still only hints at. One ad id is one creative
 * in Meta, so every candidate describes the same advert and this is a choice
 * between COPIES rather than between creatives — and the candidates arrive
 * newest first, so the winner carries the freshest pair of signed URLs, which
 * on a four-day signature is the difference between a player and an apology.
 */
export function pickCreative(candidates: CreativeCandidate[]): AdvertCreative | null {
  const usable = candidates.filter(
    (c): c is CreativeCandidate & { card: AdCard } => !!c.card,
  );
  const chosen =
    usable.find((c) => !!creativeMediaFrom(c.raw).videoUrl) ??
    // Validated, like the video tier above it: ranking on the RAW thumbnail
    // would let a copy whose poster fails the host check outrank one whose
    // poster passes, and the panel would then show no picture while a usable
    // one sat in the next candidate.
    usable.find((c) => !!httpsUrl(c.card.thumbnailUrl)) ??
    usable.find((c) => !!(c.card.headline && c.card.headline.trim())) ??
    usable.find((c) => !!((c.card.body && c.card.body.trim()) || c.card.sourceUrl)) ??
    null;
  if (!chosen) return null;
  const { card, raw } = chosen;
  const media = creativeMediaFrom(raw);
  /*
   * The poster goes through the same gate as the video, and for the same
   * reason.
   *
   * `httpsUrl` was put on `video_url` because a referral is in principle
   * attacker-shaped data and a media source is the sharpest edge of it. The
   * thumbnail is the blunter edge of the identical problem: it is rendered as
   * an `<img src>` and a `<video poster>`, so a foreign host still collects an
   * IP, a user-agent and a timing from every manager who opens the panel — and
   * `signedUrlExpiry` would read an `oe=` parameter off that host just as
   * happily, dating a stranger's link in copy that says "Meta's picture of
   * this advert". Validating one and not the other left the argument for the
   * check intact while the case it covers was only half closed.
   */
  const thumbnailUrl = httpsUrl(card.thumbnailUrl);
  return {
    headline: card.headline,
    body: card.body,
    sourceUrl: card.sourceUrl,
    thumbnailUrl,
    platform: card.platform,
    mediaType: media.mediaType,
    videoUrl: media.videoUrl,
    videoExpiresAt: signedUrlExpiry(media.videoUrl),
    thumbnailExpiresAt: signedUrlExpiry(thumbnailUrl),
  };
}

/**
 * The hosts Meta serves creative media from, and the only ones accepted.
 *
 * Matched as a SUFFIX on the hostname, the way `platformFromSourceUrl` pattern-
 * matches a referral's source host: the subdomain is a shard that changes per
 * asset and per region (`video.xx.fbcdn.net`, `video-bom1-1.xx.fbcdn.net`,
 * `scontent-del1-2.xx.fbcdn.net`), so pinning anything more than the registered
 * domain would reject working videos. A leading dot is required on the suffix
 * so `notfbcdn.net` and `evil-facebook.com` cannot slip past as suffixes of
 * their own, and the bare domain is allowed separately.
 */
const META_MEDIA_HOSTS = ['fbcdn.net', 'fbsbx.com', 'facebook.com'] as const;

/**
 * An https URL on one of Meta's own media hosts, trimmed, or null.
 *
 * ## Why the host is checked and not only the scheme
 *
 * This value is handed to a manager's browser as a `<video src>`, under a panel
 * that presents it as "Meta's own copy of the advert". The scheme check alone
 * let ANY https URL through: a referral whose `video_url` pointed at a third
 * party would make every manager who opened that panel fetch from it — leaking
 * IP, user agent and the timing of the view — and `signedUrlExpiry` would read
 * an `oe=` parameter off that host just as happily, so the panel would even
 * date the stranger's link for them.
 *
 * Reachable only by somebody who can write `Message.payload`, so the webhook
 * signature check is the real gate and this is defence in depth. It is also
 * three lines, which is cheaper than the argument about whether the gate holds.
 *
 * A URL that fails this is dropped rather than rendered, and the card falls
 * back to its poster frame — the same reasoning that keeps a non-numeric ad id
 * out of a Graph path.
 */
function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  const metaOwned = META_MEDIA_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  return metaOwned ? trimmed : null;
}

/*
 * `advertTotals` used to live here, folding the platform rows into the
 * advert's ARRIVED, "wrote again" and share. It is gone rather than unused:
 * the advert's own figures come from the ranking row the panel was opened
 * from, and a second function that could compute them differently is how the
 * two drift apart again.
 */
