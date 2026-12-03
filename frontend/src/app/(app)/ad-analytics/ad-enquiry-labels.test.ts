import { describe, expect, it } from "vitest";

import type { AdEnquiryAdvert, AdEnquiryCampaign } from "@/lib/queries/ad-enquiries";

import {
  advertAdSetNote,
  advertLabel,
  advertShare,
  campaignLabel,
  chartRows,
  CHART_ROWS,
  creativePreview,
  expiryDate,
  platformLabel,
} from "./ad-enquiry-labels";
import type { AdvertCreative } from "./use-advert-detail";

/**
 * Nothing on this screen may render blank, and no ranking may be quietly
 * shortened.
 *
 * The client asked for this screen (28 Nov) because she is running three or
 * four adverts and cannot tell which is working. A row with no name is a row
 * she cannot act on, and a chart showing nine of thirty campaigns without
 * saying so answers a different question from the one in its title.
 */
const campaign = (over: Partial<AdEnquiryCampaign>): AdEnquiryCampaign => ({
  key: "c1",
  campaignId: "c1",
  campaignName: "blue diamond 24/11",
  enquiries: 0,
  replied: 0,
  repliedPct: null,
  unrouted: 0,
  branches: [],
  adverts: [],
  ...over,
});

const advert = (over: Partial<AdEnquiryAdvert>): AdEnquiryAdvert => ({
  adId: "120256795604450226",
  adSetName: null,
  adName: null,
  enquiries: 9,
  replied: 2,
  repliedPct: 22,
  unrouted: 9,
  branches: [],
  named: false,
  ...over,
});

describe("what to call an advert", () => {
  it("uses the ad set name when Meta did not name the advert itself", () => {
    // "Lead Campaign Kala Ghoda" — the marketing team names ad sets after the
    // showroom, so it is the most useful thing left on the row.
    expect(
      advertLabel({ adName: null, adSetName: "Lead Campaign Kala Ghoda", adId: "1202567956" }),
    ).toBe("Lead Campaign Kala Ghoda");
  });

  it("falls back to the advert id rather than rendering nothing", () => {
    // A deleted ad, an expired token or a Graph outage all leave it unnamed,
    // and those are the moments the client most needs to see the clicks
    // arriving. The id is also what she pastes into a routing rule to fix it.
    expect(advertLabel({ adName: null, adSetName: null, adId: "120256795604450226" })).toBe(
      "Advert 120256795604450226",
    );
    expect(advertLabel({ adName: "  ", adSetName: "   ", adId: "120256795604450226" })).toBe(
      "Advert 120256795604450226",
    );
  });

  it("names a campaign by its busiest advert when Meta named neither", () => {
    expect(
      campaignLabel(
        campaign({
          campaignName: null,
          adverts: [advert({ adId: "120256795604450226" })],
        }),
      ),
    ).toBe("Advert 120256795604450226");
  });

  it("says so plainly when there is nothing at all to name it with", () => {
    expect(campaignLabel(campaign({ campaignName: null, adverts: [] }))).toBe(
      "An advert we could not identify",
    );
  });
});

/**
 * WHOSE NAME AN UNNAMED CAMPAIGN BORROWS.
 *
 * A regression, caught in review and worth a test of its own: `advertLabel` was
 * changed to prefer Meta's ADVERT name, and because `campaignLabel` simply
 * delegated to it, every unnamed campaign's table row and chart bar silently
 * stopped reading "Lead Campaign Kala Ghoda" and started reading one creative's
 * name. The ranking's own labels moved and nothing said so.
 *
 * A campaign row names a GROUP of adverts, so its stand-in has to be a grouping
 * name. The ad set is one; a single creative's name is not.
 */
describe("what an unnamed campaign borrows its name from", () => {
  const unnamed = (adverts: AdEnquiryAdvert[]) =>
    campaignLabel(campaign({ campaignName: null, adverts }));

  it("borrows the AD SET name, not one creative's, when Meta named no campaign", () => {
    expect(
      unnamed([
        advert({ adName: "blue diamond 24/11 broad", adSetName: "Lead Campaign Kala Ghoda" }),
        advert({ adId: "2", adName: "polki set 01/12", adSetName: "Lead Campaign Kala Ghoda" }),
        advert({ adId: "3", adName: "diwali teaser", adSetName: "Lead Campaign Kala Ghoda" }),
      ]),
    ).toBe("Lead Campaign Kala Ghoda");
  });

  it("borrows the advert's own name only when there is no ad set to borrow", () => {
    // The group has no grouping name left, so one creative's is better than the
    // bare id — but it is the LAST resort here and the first in `advertLabel`.
    expect(unnamed([advert({ adName: "blue diamond 24/11 broad", adSetName: null })])).toBe(
      "blue diamond 24/11 broad",
    );
    expect(unnamed([advert({ adName: "blue diamond 24/11 broad", adSetName: "  " })])).toBe(
      "blue diamond 24/11 broad",
    );
  });

  it("still names the advert row by the advert, which is the opposite order", () => {
    // The two functions answer two different questions off the same object, and
    // this is the assertion that stops one being folded back into the other.
    const row = advert({
      adName: "blue diamond 24/11 broad",
      adSetName: "Lead Campaign Kala Ghoda",
    });
    expect(advertLabel(row)).toBe("blue diamond 24/11 broad");
    expect(unnamed([row])).toBe("Lead Campaign Kala Ghoda");
  });
});

describe("an advert's share of its campaign", () => {
  it("is the advert's arrivals out of the campaign's, as a whole percent", () => {
    // The drill-down's whole purpose: one campaign, three videos, and a number
    // that makes them comparable. 30 of 208 is 14%, and 14% next to 80% says
    // something that "30" next to "167" does not.
    expect(advertShare(30, 208)).toBe(14);
    expect(advertShare(167, 208)).toBe(80);
    expect(advertShare(40, 40)).toBe(100);
  });

  it("states no share at all when the campaign brought nobody", () => {
    // "0% of the campaign" under a campaign row that also reads zero suggests
    // the advert is the reason. Nothing arrived, so there is nothing to divide.
    expect(advertShare(0, 0)).toBeNull();
    expect(advertShare(0, -1)).toBeNull();
  });

  it("reports an impossible share rather than hiding it", () => {
    // The per-advert rows are asserted to add up to the campaign total server
    // side. If that ever broke, a share over 100% is the symptom — and a
    // clamped 100% would conceal the one bug this screen cannot afford.
    expect(advertShare(50, 40)).toBe(125);
  });

  it("is zero, not null, for an advert nobody arrived from in a live campaign", () => {
    // A creative that brought nothing inside a campaign that brought 40 is a
    // real answer, and the one she most wants to see: turn that video off.
    expect(advertShare(0, 40)).toBe(0);
  });
});

describe("which Meta surface they tapped", () => {
  it("names the three surfaces a referral can be read as", () => {
    expect(platformLabel("instagram")).toBe("Instagram");
    expect(platformLabel("facebook")).toBe("Facebook");
    expect(platformLabel("messenger")).toBe("Messenger");
    expect(platformLabel("Instagram")).toBe("Instagram");
  });

  it("says unknown rather than guessing Facebook", () => {
    /*
     * Meta does not send `publisher_platform` on a Click-to-WhatsApp referral;
     * the surface is read from the host of the `source_url` it carries. A
     * thread whose host is unreadable genuinely is of unknown origin, and
     * naming it Facebook because most ads are would put a fact on the row that
     * nobody established.
     */
    expect(platformLabel(null)).toBe("Unknown source");
    expect(platformLabel(undefined)).toBe("Unknown source");
    expect(platformLabel("   ")).toBe("Unknown source");
    expect(platformLabel("threads")).toBe("Unknown source");
  });
});

describe("the bars", () => {
  it("draws the campaigns in the order the server ranked them", () => {
    // The server owns the ranking; re-sorting here is how two screens start
    // disagreeing about which advert is winning.
    const { rows, hidden } = chartRows([
      campaign({ key: "a", campaignName: "blue diamond 24/11", enquiries: 40, replied: 15 }),
      campaign({ key: "b", campaignName: "diwali teaser", enquiries: 4, replied: 1 }),
    ]);
    expect(rows.map((r) => r.label)).toEqual(["blue diamond 24/11", "diwali teaser"]);
    expect(rows[0]).toEqual({ label: "blue diamond 24/11", enquiries: 40, replied: 15 });
    expect(hidden).toBe(0);
  });

  it("reports how many campaigns it left off", () => {
    // The table below holds all of them; the chart has to admit it does not.
    const many = Array.from({ length: CHART_ROWS + 3 }, (_, i) =>
      campaign({ key: `c${i}`, campaignName: `campaign ${i}`, enquiries: 100 - i }),
    );
    const { rows, hidden } = chartRows(many);
    expect(rows).toHaveLength(CHART_ROWS);
    expect(hidden).toBe(3);
  });

  it("draws nothing for an empty window", () => {
    expect(chartRows([])).toEqual({ rows: [], hidden: 0 });
  });
});

describe("telling two creatives of one ad set apart", () => {
  /*
   * THE BUG: a campaign running three videos rendered three identical rows.
   *
   * `adSetName` is the AD SET's name and the marketing team sets it per
   * showroom ("Lead Campaign Kala Ghoda"), so every creative in the set carries
   * the same one — and the drill-down exists precisely to tell those creatives
   * apart. Meta's `name` on the ad itself is the only fact that separates them,
   * and it arrives on the Graph request the screen already makes.
   */
  it("prefers Meta's name for the ADVERT over the ad set's", () => {
    expect(
      advertLabel({
        adName: "blue diamond 24/11 broad",
        adSetName: "Lead Campaign Kala Ghoda",
        adId: "1202567956",
      }),
    ).toBe("blue diamond 24/11 broad");
  });

  it("keeps the ad set as a note underneath, because that is where the branch is", () => {
    const advert = {
      adName: "blue diamond 24/11 broad",
      adSetName: "Lead Campaign Kala Ghoda",
      adId: "1202567956",
    };
    expect(advertAdSetNote(advert)).toBe("Lead Campaign Kala Ghoda");
  });

  it("never writes the same name twice on one row", () => {
    // Meta lets an ad and its ad set share a name, and "Lead Campaign Kala
    // Ghoda / Lead Campaign Kala Ghoda" reads as a rendering fault.
    expect(
      advertAdSetNote({
        adName: "Lead Campaign Kala Ghoda",
        adSetName: "Lead Campaign Kala Ghoda",
        adId: "1202567956",
      }),
    ).toBeNull();
    // And no empty line under an advert Meta placed in no ad set.
    expect(advertAdSetNote({ adName: "blue diamond", adSetName: null, adId: "1" })).toBeNull();
    expect(advertAdSetNote({ adName: "blue diamond", adSetName: "  ", adId: "1" })).toBeNull();
  });

  it("falls back the whole way down rather than rendering a blank", () => {
    // Meta named the advert and nothing else; then nothing at all.
    expect(advertLabel({ adName: "polki set 01/12", adSetName: null, adId: "1" })).toBe(
      "polki set 01/12",
    );
    expect(advertLabel({ adName: "   ", adSetName: "Lead Campaign Udaipur", adId: "1" })).toBe(
      "Lead Campaign Udaipur",
    );
    expect(advertLabel({ adName: null, adSetName: null, adId: "120256795604450226" })).toBe(
      "Advert 120256795604450226",
    );
    // `adName` is declared on `AdEnquiryAdvert` and sent on every advert, so
    // "absent" is not a case the type allows any more — null and whitespace
    // are. With no advert name the ad set becomes the row's name, so there is
    // no note left to put under it.
    expect(
      advertAdSetNote({ adName: null, adSetName: "Lead Campaign Udaipur", adId: "1" }),
    ).toBeNull();
  });
});

/**
 * WHAT THE CREATIVE BOX IS ALLOWED TO SHOW.
 *
 * A dead play button is the worst outcome on this screen: it reads as a broken
 * product, on a page whose only job is to be believed about counts. So the
 * decision is made from the data before anything renders, and these tests are
 * the contract.
 *
 * The other half of the contract is that an EXPIRED link and an advert with NO
 * VIDEO never look the same. Meta's CDN links are signed and expire about four
 * days after the enquiry arrives (measured across the live ad account, 3 Dec
 * 2026) while this screen's window goes up to a year — so expired links are the
 * normal case for an old thread, and nothing on our side can refresh one: the
 * referral is sent once, with the customer's first message. Merging the two
 * into one grey box is a bug report waiting to be filed against the counts.
 */
describe("what the creative box can show", () => {
  const now = new Date("2026-12-03T12:00:00.000Z");
  const live = "2026-12-07T19:04:00.000Z";
  const gone = "2026-11-20T08:00:00.000Z";

  const creative = (over: Partial<AdvertCreative>): AdvertCreative => ({
    headline: "Diwali edit",
    body: null,
    sourceUrl: null,
    thumbnailUrl: null,
    platform: "instagram",
    mediaType: null,
    videoUrl: null,
    videoExpiresAt: null,
    thumbnailExpiresAt: null,
    ...over,
  });

  it("plays the video, with the poster frame off the same message", () => {
    expect(
      creativePreview(
        creative({
          mediaType: "video",
          videoUrl: "https://video.xx.fbcdn.net/reel.mp4",
          videoExpiresAt: live,
          thumbnailUrl: "https://scontent.example/poster.jpg",
          thumbnailExpiresAt: live,
        }),
        now,
      ),
    ).toEqual({
      kind: "video",
      videoUrl: "https://video.xx.fbcdn.net/reel.mp4",
      posterUrl: "https://scontent.example/poster.jpg",
    });
  });

  it("offers a video whose expiry cannot be read, rather than inventing a failure", () => {
    // NULL IS NOT EXPIRED. Some URLs carry no readable `oe=`; refusing to play
    // one that might work would be a failure we made up, and the element's own
    // error event is the backstop for one that does not.
    const preview = creativePreview(
      creative({ mediaType: "video", videoUrl: "https://video.xx.fbcdn.net/reel.mp4" }),
      now,
    );
    expect(preview.kind).toBe("video");
  });

  it("refuses to offer a player for a link that has already run out", () => {
    expect(
      creativePreview(
        creative({
          mediaType: "video",
          videoUrl: "https://video.xx.fbcdn.net/reel.mp4",
          videoExpiresAt: gone,
          thumbnailUrl: "https://scontent.example/poster.jpg",
          thumbnailExpiresAt: live,
        }),
        now,
      ),
    ).toEqual({
      kind: "video-expired",
      posterUrl: "https://scontent.example/poster.jpg",
      expiredAt: gone,
    });
  });

  it("keeps an expired video and an advert with no video as different answers", () => {
    /*
     * The whole point. One of these is "come back when a newer enquiry lands",
     * the other is "Meta sent nothing to play" — and a third, below, is an
     * ordinary image advert. One grey box for all three is how a reader decides
     * the screen is broken and stops trusting the numbers next to it.
     */
    const kinds = [
      creativePreview(
        creative({ mediaType: "video", videoUrl: "https://v/x.mp4", videoExpiresAt: gone }),
        now,
      ).kind,
      creativePreview(creative({ mediaType: "video" }), now).kind,
      creativePreview(
        creative({ mediaType: "image", thumbnailUrl: "https://s/x.jpg" }),
        now,
      ).kind,
      creativePreview(creative({}), now).kind,
    ];
    expect(kinds).toEqual(["video-expired", "video-absent", "picture", "no-picture"]);
  });

  it("plays a video Meta never labelled, because the URL is the stronger signal", () => {
    // Our oldest stored referrals have no `media_type` at all. Gating the
    // player on it would hide a perfectly good video behind a field nobody
    // filled in.
    expect(
      creativePreview(creative({ videoUrl: "https://video.xx.fbcdn.net/reel.mp4" }), now).kind,
    ).toBe("video");
  });

  it("never hands the player a poster frame that has itself expired", () => {
    // It would draw the browser's broken-image frame behind the controls, which
    // looks like the player is what failed.
    const preview = creativePreview(
      creative({
        mediaType: "video",
        videoUrl: "https://video.xx.fbcdn.net/reel.mp4",
        videoExpiresAt: live,
        thumbnailUrl: "https://scontent.example/poster.jpg",
        thumbnailExpiresAt: gone,
      }),
      now,
    );
    expect(preview).toEqual({
      kind: "video",
      videoUrl: "https://video.xx.fbcdn.net/reel.mp4",
      posterUrl: null,
    });
  });

  it("says the picture expired rather than that the advert had none", () => {
    expect(
      creativePreview(
        creative({
          mediaType: "image",
          thumbnailUrl: "https://scontent.example/poster.jpg",
          thumbnailExpiresAt: gone,
        }),
        now,
      ),
    ).toEqual({ kind: "picture-expired", expiredAt: gone });
  });

  it("treats a link expiring this very instant as expired", () => {
    expect(
      creativePreview(
        creative({ videoUrl: "https://v/x.mp4", videoExpiresAt: now.toISOString() }),
        now,
      ).kind,
    ).toBe("video-expired");
  });
});

/**
 * THE DAY A LINK RAN OUT, WRITTEN AS A DATE.
 *
 * The sentence under the frame used to be formatted with `threadStamp`, which
 * is built for a thread list and answers the today bucket with a CLOCK TIME —
 * so it rendered "Meta's link to this video ran out on 4:38 PM". The expiry is
 * only ever shown once it is already in the past, and on a four-day signature
 * "expired earlier today" is an everyday case rather than an edge one, so that
 * was not a rare glitch. A reader takes it for a malformed date and files it
 * against the counts beside it, which is the one outcome this panel's copy
 * exists to prevent.
 *
 * Everything is asserted in Asia/Kolkata, the branch default, and with `now`
 * injected: an expiry formatted in the server's zone or the reader's would name
 * a different day for anything in the evening.
 */
describe("the day a signed link ran out", () => {
  const kolkata = { timeZone: "Asia/Kolkata", locale: "en-GB" };

  it("writes a date for an expiry earlier TODAY, never a clock time", () => {
    // 4:38 PM in Kolkata on 3 Dec, read at 7 PM the same evening — the case
    // `threadStamp` answered with "4:38 pm" and nothing else.
    expect(
      expiryDate("2026-12-03T11:08:00.000Z", {
        ...kolkata,
        now: new Date("2026-12-03T13:30:00.000Z"),
      }),
    ).toBe("3 Dec");
  });

  it("writes the calendar date for an older expiry", () => {
    expect(
      expiryDate("2026-11-20T08:00:00.000Z", {
        ...kolkata,
        now: new Date("2026-12-03T12:00:00.000Z"),
      }),
    ).toBe("20 Nov");
  });

  it("adds the year only when the expiry is not from this year", () => {
    // "14 Oct" on a link from last year is a lie; "14 Oct 2026" on one from
    // last week is noise in a line this narrow.
    expect(
      expiryDate("2025-10-14T08:00:00.000Z", {
        ...kolkata,
        now: new Date("2026-12-03T12:00:00.000Z"),
      }),
    ).toBe("14 Oct 2025");
  });

  it("reads the date in the BRANCH's zone, not UTC", () => {
    // 31 Dec 20:00 UTC is already 1 Jan in Kolkata, and the two answers
    // disagree about the day AND about whether the year needs writing.
    expect(
      expiryDate("2026-12-31T20:00:00.000Z", {
        ...kolkata,
        now: new Date("2027-01-02T12:00:00.000Z"),
      }),
    ).toBe("1 Jan");
  });

  it("renders nothing rather than words around a hole", () => {
    // The caller writes "an earlier date" for an empty string. A stamp that
    // will not parse must not become "Invalid Date" in a sentence about trust.
    expect(expiryDate(null)).toBe("");
    expect(expiryDate(undefined)).toBe("");
    expect(expiryDate("")).toBe("");
    expect(expiryDate("not a date")).toBe("");
  });
});
