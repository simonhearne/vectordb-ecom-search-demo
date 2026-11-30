import { describe, expect, it } from "vitest";
import {
  CAMPAIGN,
  CAMPAIGN_OPTIONS,
  campaignBoosts,
  campaignFilter,
  exclusivity,
  isCampaignProduct,
  normalizeCampaign,
} from "./campaign";

describe("normalizeCampaign", () => {
  it("accepts only the listed weights", () => {
    expect(normalizeCampaign(1)).toBe(1);
    expect(normalizeCampaign(1.2)).toBe(1.2);
    expect(normalizeCampaign(1.5)).toBe(1.5);
  });
  it("treats anything else as Off — a crafted request can never boost by an arbitrary weight", () => {
    for (const bad of [3, -1, 0, 1.3, "1.2", NaN, Infinity, undefined, null, {}]) {
      expect(normalizeCampaign(bad)).toBeNull();
    }
  });
});

describe("campaignBoosts", () => {
  it("boosts only above 1 (×1.0 tags without boosting)", () => {
    expect(campaignBoosts(null)).toBe(false);
    expect(campaignBoosts(1)).toBe(false);
    expect(campaignBoosts(1.1)).toBe(true);
  });
});

describe("campaignFilter", () => {
  it("builds a stable store-in filter over all 31 brands", () => {
    const f = campaignFilter();
    expect(CAMPAIGN.brands).toHaveLength(31);
    expect(f.startsWith('store in ["HP", "SAMSUNG"')).toBe(true);
    expect(f.match(/", "/g)?.length).toBe(30);
    expect(campaignFilter()).toBe(f);
  });
});

describe("isCampaignProduct", () => {
  it("tags by exact store", () => {
    expect(isCampaignProduct({ store: "Anker" })).toBe(true);
    expect(isCampaignProduct({ store: "Sony" })).toBe(false);
    expect(isCampaignProduct({ store: "anker" })).toBe(false);
    expect(isCampaignProduct({})).toBe(false);
  });
});

describe("CAMPAIGN_OPTIONS", () => {
  it("offers Off plus the four weights, in order", () => {
    expect(CAMPAIGN_OPTIONS.map((o) => o.value)).toEqual([null, 1, 1.1, 1.2, 1.5]);
  });
  it("labels Off as the control's name, so the closed select says what it is", () => {
    expect(CAMPAIGN_OPTIONS[0]).toEqual({ value: null, label: "Sales campaign" });
  });
});

describe("exclusivity", () => {
  it("a boosting campaign disables One-per-brand (the server refuses boost + group_by)", () => {
    expect(exclusivity(false, 1.2).groupDisabledReason).toBeTruthy();
    expect(exclusivity(false, 1.2).boostDisabledReason).toBeUndefined();
  });
  it("One-per-brand disables the boosting weights", () => {
    expect(exclusivity(true, null).boostDisabledReason).toBeTruthy();
    expect(exclusivity(true, 1).boostDisabledReason).toBeTruthy();
  });
  it("a tag-only campaign blocks nothing", () => {
    expect(exclusivity(false, 1)).toEqual({});
    expect(exclusivity(false, null)).toEqual({});
  });
});
