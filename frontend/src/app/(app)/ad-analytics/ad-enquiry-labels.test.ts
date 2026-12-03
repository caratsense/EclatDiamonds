import { describe, expect, it } from "vitest";

import type { AdEnquiryCampaign } from "@/lib/queries/ad-enquiries";

import {
  advertLabel,
  advertShare,
  campaignLabel,
  chartRows,
  CHART_ROWS,
  platformLabel,
} from "./ad-enquiry-labels";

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

describe("what to call an advert", () => {
  it("uses the ad set name, which is how the branch is named", () => {
    // "Lead Campaign Kala Ghoda" — the marketing team names ad sets after the
    // showroom, so it is the most useful thing on the row.
    expect(advertLabel({ adSetName: "Lead Campaign Kala Ghoda", adId: "1202567956" })).toBe(
      "Lead Campaign Kala Ghoda",
    );
  });

  it("falls back to the advert id rather than rendering nothing", () => {
    // A deleted ad, an expired token or a Graph outage all leave it unnamed,
    // and those are the moments the client most needs to see the clicks
    // arriving. The id is also what she pastes into a routing rule to fix it.
    expect(advertLabel({ adSetName: null, adId: "120256795604450226" })).toBe(
      "Advert 120256795604450226",
    );
    expect(advertLabel({ adSetName: "   ", adId: "120256795604450226" })).toBe(
      "Advert 120256795604450226",
    );
  });

  it("names a campaign by its busiest advert when Meta named neither", () => {
    expect(
      campaignLabel(
        campaign({
          campaignName: null,
          adverts: [
            {
              adId: "120256795604450226",
              adSetName: null,
              enquiries: 9,
              replied: 2,
              repliedPct: 22,
              unrouted: 9,
              branches: [],
              named: false,
            },
          ],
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
