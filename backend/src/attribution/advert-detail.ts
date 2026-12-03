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
 * advert's own headline, its body copy, a deep link back to the post, and
 * Meta's CDN thumbnail of the creative — the poster frame of the video, which
 * is exactly the thing she is trying to recognise. It sits verbatim on
 * `Message.payload` and `adCardFrom` already projects it for the inbox. So the
 * creative is OURS: no Graph call, no ad account, no token, and it keeps
 * working on the day the token expires, which is when the whole module is built
 * to keep working.
 *
 * Two caveats, stated on the screen rather than hidden:
 *   - the thumbnail is a Meta CDN URL and EXPIRES, so an old window can show a
 *     broken image, and that is not a bug in the count;
 *   - a text-only advert sends no thumbnail at all, so `thumbnailUrl` is null
 *     and the headline is the whole answer.
 *
 * ## What Meta's own ad name would need, and why it is not here
 *
 * `MetaAdMetadataService` already asks the Graph about every advert on this
 * screen with `fields: 'id,adset{id,name},campaign{id,name}'`. Adding the
 * advert's own creative name ("blue diamond 24/11 broad") is ONE word in that
 * string — `'id,name,adset{id,name},campaign{id,name}'` — on the same request,
 * under the same six-hour cache, with no extra Graph call and NO EXTRA
 * PERMISSION: it reads under `ads_read`, which the campaign names already on
 * this screen are the proof is on the token. It is not done here only because
 * `integrations/meta-ad-metadata.service.ts` is outside this change. Nothing in
 * this file pretends to hold it — there is no `adName` field standing empty.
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
 * One creative card out of the sampled referrals, newest first.
 *
 * PICKED, NEVER MERGED. Stitching a thumbnail off one message onto a headline
 * off another would build a card no customer was ever shown — and on the day an
 * ad id somehow carried two creatives, the merged card would be the only
 * evidence of it and would hide it. A thumbnail beats a bare headline because
 * recognising the video is the question being asked; among the cards that have
 * one, the newest wins, because the URL expires.
 */
export function pickCreative(cards: (AdCard | null)[]): AdvertCreative | null {
  const usable = cards.filter((card): card is AdCard => !!card);
  const chosen =
    usable.find((card) => !!card.thumbnailUrl) ??
    usable.find((card) => !!(card.headline && card.headline.trim())) ??
    usable.find((card) => !!((card.body && card.body.trim()) || card.sourceUrl)) ??
    null;
  if (!chosen) return null;
  return {
    headline: chosen.headline,
    body: chosen.body,
    sourceUrl: chosen.sourceUrl,
    thumbnailUrl: chosen.thumbnailUrl,
    platform: chosen.platform,
  };
}

/*
 * `advertTotals` used to live here, folding the platform rows into the
 * advert's ARRIVED, "wrote again" and share. It is gone rather than unused:
 * the advert's own figures come from the ranking row the panel was opened
 * from, and a second function that could compute them differently is how the
 * two drift apart again.
 */
