import { describe, expect, it } from "vitest";
import { facetRows } from "./facetRows";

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
