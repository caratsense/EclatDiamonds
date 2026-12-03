import type {
  AdEnquiryAdvert,
  AdEnquiryCampaign,
} from "@/lib/queries/ad-enquiries";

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
 * The name to show for an advert.
 *
 * NEVER a blank. A deleted ad, an expired token, a Graph outage or an advert
 * past the server's lookup cap all leave it unnamed, and those are exactly the
 * moments the client most needs to see that clicks are still arriving — so the
 * advert id stands in for the name it could not be given. The same choice the
 * unconfigured-campaigns panel makes, for the same reason.
 */
export function advertLabel(advert: Pick<AdEnquiryAdvert, "adSetName" | "adId">): string {
  const adSet = advert.adSetName?.trim();
  if (adSet) return adSet;
  return `Advert ${advert.adId}`;
}

/** The name to show for a campaign, falling back to the advert beneath it. */
export function campaignLabel(
  campaign: Pick<AdEnquiryCampaign, "campaignName" | "adverts">,
): string {
  const name = campaign.campaignName?.trim();
  if (name) return name;
  const [first] = campaign.adverts;
  return first ? advertLabel(first) : "An advert we could not identify";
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
