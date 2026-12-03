"use client";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

/**
 * One advert out of the campaign ranking, opened up.
 *
 * Colocated with the screen rather than in `@/lib/queries` because nothing else
 * asks this question: the campaign ranking is read by the chart, the tiles and
 * the table, and this is the panel behind one row of one of them.
 *
 * ## It is lazy, and that is the point
 *
 * The per-advert COUNTS already arrive with the ranking — `campaigns[].adverts[]`
 * is in every response — so expanding a campaign fetches nothing at all. This
 * hook is only for what the ranking does not carry: the creative the customer
 * actually saw, which the server has to read off the first inbound message of a
 * thread. Putting that in the ranking would make every load of a cheap screen
 * pay for a question nobody has opened yet.
 *
 * ## IT DOES NOT ANSWER THE ADVERT'S OWN COUNTS, AND IT USED TO
 *
 * ARRIVED, "wrote again" and its share came back on this payload, and the panel
 * rendered them under a row carrying the same three facts from the ranking. The
 * two could disagree. `since` pins the window's LOWER bound only; both the
 * ranking's query and this one are `createdAt >= since` with no upper bound,
 * and the ranking is held below for five minutes — so a thread that landed in
 * between was counted here and not there, and the panel read "13 of 41" under a
 * row reading "12 of 40". The panel's own comment claimed that could not
 * happen, which made it unexplainable rather than merely wrong.
 *
 * Those three facts now come from the `AdEnquiryAdvert` the row was rendered
 * from — one source, no second measurement. What is left on this payload is the
 * creative, the surface split and the first and last arrival.
 *
 * ## It still reads over the ranking's window
 *
 * `since` is the instant the report answered with, handed straight back, so the
 * timestamps and the surface split cover the stretch of time the row covers.
 * The split is counted when the panel opens, so on a busy advert its badges can
 * add up to a thread or two more than the row says — the panel says so beneath
 * them rather than leaving a reader to do the arithmetic and distrust both.
 */

/**
 * Which Meta surface the people who arrived from this advert tapped it on.
 *
 * A breakdown of the row's arrivals rather than a second count of them: it is
 * counted when the panel opens, while the row was counted when the ranking
 * loaded.
 */
export interface AdvertPlatformSplit {
  /**
   * 'instagram' | 'facebook' | 'messenger', or null when the referral's source
   * host said nothing recognisable. NULL IS NOT FACEBOOK — Meta sends no
   * publisher platform on a referral, so unknown genuinely means unknown.
   */
  platform: string | null;
  enquiries: number;
  replied: number;
}

/** What Meta said the advert's media was. Null means Meta did not say. */
export type CreativeMediaType = "image" | "video" | null;

/** The advert as the customer saw it, read back off their own first message. */
export interface AdvertCreative {
  headline: string | null;
  body: string | null;
  /** Where the advert lives. The same link WhatsApp shows above the thread. */
  sourceUrl: string | null;
  /**
   * Meta's CDN thumbnail of the creative — the poster frame of the video.
   * EXPIRES, and absent altogether for a text-only advert, so the panel has to
   * survive it failing to load.
   */
  thumbnailUrl: string | null;
  platform: string | null;

  /** Meta's own `media_type` on the referral: "image", "video", or unstated. */
  mediaType: CreativeMediaType;
  /**
   * THE VIDEO THE CUSTOMER WAS SHOWN, playable.
   *
   * It comes off the referral on their own first message and nowhere else.
   * Meta's Graph refuses every one of this account's creative videos — they are
   * all Page-owned, which answers `(#10) Application does not have permission
   * for this action` — the ad-preview iframe needs the VIEWER logged into
   * Facebook, and Instagram's embed sends `X-Frame-Options: DENY`. So this URL
   * is the only route to a player, and it needs no token at all.
   *
   * Null for an image advert, a text advert, and for a video advert whose
   * referral carried no link. Those are different sentences on the screen.
   */
  videoUrl: string | null;
  /**
   * When `videoUrl` stops working, read server-side out of the URL's own `oe=`
   * signature — about four days after the enquiry arrived, measured.
   *
   * NULL IS NOT EXPIRED. It means the signature could not be read, and a video
   * that might play must be offered rather than refused.
   */
  videoExpiresAt: string | null;
  /** The same for the poster frame. The two expire independently. */
  thumbnailExpiresAt: string | null;
}

export interface AdvertDetail {
  adId: string;
  windowDays: number;
  since: string;
  storeIds: string[];
  includesUnrouted: boolean;

  /**
   * What Meta would say about the advert — and null when it was never asked,
   * which is the case for an advert with no enquiries this caller may see: the
   * server looks it up only once the rows are known to exist, so an ad id typed
   * into the URL cannot buy a Graph call.
   */
  campaignId: string | null;
  campaignName: string | null;
  adSetName: string | null;
  /**
   * The ADVERT's own name in Ads Manager. The ranking row carries it too, which
   * is where it is rendered — every creative in one ad set shares `adSetName`,
   * so three videos were rendering as three identical rows.
   */
  adName: string | null;
  /** False when Meta told us nothing, or was not asked. The panel still opens. */
  named: boolean;

  /*
   * ARRIVED, "wrote again" and the no-branch count are deliberately NOT here —
   * they are the ranking row this panel opens from. See the header.
   */

  firstEnquiryAt: string | null;
  lastEnquiryAt: string | null;

  platforms: AdvertPlatformSplit[];
  creative: AdvertCreative | null;
  /** How many threads were read to recover the creative, so the panel can say. */
  creativeThreadsRead: number;
}

export function useAdvertDetail(
  adId: string | null,
  window: { days: number; since: string | undefined },
) {
  return useQuery({
    queryKey: ["attribution", "ad-enquiries", "advert", adId, window.days, window.since],
    // Only once somebody opens the advert. Nothing on this screen pre-fetches a
    // panel: the server reads one message per thread to answer it.
    enabled: !!adId,
    // The same five minutes the ranking holds, so opening and closing the same
    // advert while reading the row above it does not re-ask the server.
    staleTime: 5 * 60 * 1000,
    queryFn: async () =>
      (
        await api.get<AdvertDetail>(
          `/attribution/meta-ads/enquiries/adverts/${encodeURIComponent(adId as string)}`,
          { params: { days: window.days, since: window.since } },
        )
      ).data,
  });
}
