// The merchandising campaign: a fixed set of brands whose products a merchandiser promotes.
// Shared by the proxy (which builds the boost filter) and the UI (which tags Sale products),
// so the browser sends only a weight and can never inject a filter of its own.
//
// Modelled on the "Be mindful of merchandisers!" slide: campaign products get their search
// score multiplied by the weight, and the business picks the weight off the trade-off curve.
// All 31 brands exist in amazon_reviews_v3 (6,715 products, ~6.9% of the catalogue; checked
// with a grouped count on 2026-11-26). Sony is deliberately absent, so a boost has to lift
// other brands past it to be visible.
import { esc } from "./filter";

export const CAMPAIGN: { name: string; brands: readonly string[] } = {
  name: "Black Friday sale",
  brands: [
    "HP", "SAMSUNG", "Logitech", "Nikon", "Dell", "Canon", "Panasonic", "OLYMPUS",
    "Western Digital", "ASUS", "Belkin", "StarTech", "PHILIPS", "Toshiba", "Seagate",
    "Monoprice", "Tripp Lite", "Anker", "JBL", "Amazon Basics", "Soundcore", "Bose",
    "Sennheiser", "Apple", "Kingston", "SanDisk", "TP-Link", "NETGEAR", "Microsoft",
    "Lenovo", "Garmin",
  ],
};

/** The only weights the proxy will send. 1 tags campaign products without boosting them. */
export const CAMPAIGN_WEIGHTS: readonly number[] = [1, 1.1, 1.2, 1.5];

export const CAMPAIGN_OPTIONS: { value: number | null; label: string }[] = [
  { value: null, label: "Sales campaign" }, // Off: the closed select names the control
  { value: 1, label: "Campaign ×1.0 (tag only)" },
  { value: 1.1, label: "Campaign ×1.1" },
  { value: 1.2, label: "Campaign ×1.2" },
  { value: 1.5, label: "Campaign ×1.5" },
];

/** A request's campaign weight, or null (Off) for anything not in CAMPAIGN_WEIGHTS. */
export function normalizeCampaign(raw: unknown): number | null {
  return typeof raw === "number" && CAMPAIGN_WEIGHTS.includes(raw) ? raw : null;
}

/** Whether a weight actually re-scores results (×1.0 only tags). */
export const campaignBoosts = (w: number | null): boolean => w != null && w > 1;

const BRANDS = new Set(CAMPAIGN.brands);
export const isCampaignProduct = (p: { store?: string }): boolean => !!p.store && BRANDS.has(p.store);

/** The boost function's filter: `store in ["HP", "SAMSUNG", …]`, escaped, in list order. */
export function campaignFilter(): string {
  return `store in [${CAMPAIGN.brands.map((b) => `"${esc(b)}"`).join(", ")}]`;
}

/**
 * The server refuses a boost together with group_by ("segment scorer with group_by",
 * CAPS.boostWithGroupBy), so the two controls are mutually exclusive: a boosting campaign
 * disables One-per-brand, and One-per-brand disables the boosting weights (×1.0 stays usable).
 */
export function exclusivity(
  groupByBrand: boolean,
  campaign: number | null,
): { groupDisabledReason?: string; boostDisabledReason?: string } {
  if (campaignBoosts(campaign)) {
    return { groupDisabledReason: "One per brand is off while the campaign boosts: Milvus refuses a boost with group_by" };
  }
  if (groupByBrand) {
    return { boostDisabledReason: "Campaign boosts are off while One per brand is on: Milvus refuses a boost with group_by" };
  }
  return {};
}
