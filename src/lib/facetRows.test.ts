import { describe, expect, it } from "vitest";
import { facetRows, mergeRankedFacets } from "./facetRows";

describe("facetRows", () => {
  it("ranked lists win over live counts, and carry no counts", () => {
    expect(
      facetRows({ ranked: ["Sony", "JBL"], live: [{ value: "Bose", count: 9 }], fallback: ["HP"] }, []),
    ).toEqual([{ value: "Sony", count: null }, { value: "JBL", count: null }]);
  });
  it("live buckets carry counts; a selected value missing from them is kept at 0", () => {
    expect(facetRows({ live: [{ value: "Bose", count: 9 }], fallback: [] }, ["Koss"])).toEqual([
      { value: "Bose", count: 9 },
      { value: "Koss", count: 0 },
    ]);
  });
  it("a selected value outside the top-100 ranked list stays listed, without a count", () => {
    expect(facetRows({ ranked: ["Sony"], fallback: [] }, ["Koss", "Sony"])).toEqual([
      { value: "Sony", count: null },
      { value: "Koss", count: null },
    ]);
  });
  it("falls back to the static list with no counts", () => {
    expect(facetRows({ fallback: ["HP", "Dell"] }, [])).toEqual([
      { value: "HP", count: null },
      { value: "Dell", count: null },
    ]);
  });
});

describe("mergeRankedFacets (standard faceting in search mode)", () => {
  const prev = { brands: ["Sony", "JBL", "Anker"], categories: ["Headphones", "Audio"] };
  const next = { brands: ["Anker"], categories: ["Headphones"] };
  it("keeps the brand list from before a brand was ticked, so a second brand can be ticked", () => {
    expect(mergeRankedFacets(prev, next, { brands: ["Anker"] }).brands).toEqual(["Sony", "JBL", "Anker"]);
  });
  it("still takes the fresh category list when only a brand is filtered", () => {
    expect(mergeRankedFacets(prev, next, { brands: ["Anker"] }).categories).toEqual(["Headphones"]);
  });
  it("keeps the category list while a category is set", () => {
    expect(mergeRankedFacets(prev, next, { category: "Headphones" }).categories).toEqual(["Headphones", "Audio"]);
  });
  it("takes the fresh lists when neither dimension is filtered", () => {
    expect(mergeRankedFacets(prev, next, {})).toEqual(next);
  });
  it("with nothing remembered (first response of a query), uses the fresh lists", () => {
    expect(mergeRankedFacets(null, next, { brands: ["Anker"] })).toEqual(next);
  });
});
