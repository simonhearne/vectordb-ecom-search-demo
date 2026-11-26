import { describe, expect, it } from "vitest";
import { searchWindow } from "./window";

const base = { mode: "search" as const, sorted: false, campaignBoost: false };

describe("searchWindow", () => {
  it("search page 0 fetches the top 100 and slices (facet depth, 100 per arm)", () => {
    expect(searchWindow({ ...base, offset: 0, limit: 24 })).toEqual({
      fetchLimit: 100, fetchOffset: 0, subLimit: 100, sliced: true, facets: true,
    });
  });
  it("a boosting campaign fetches 200 so pages are slices of one boosted ordering", () => {
    expect(searchWindow({ ...base, campaignBoost: true, offset: 0, limit: 24 })).toEqual({
      fetchLimit: 200, fetchOffset: 0, subLimit: 200, sliced: true, facets: true,
    });
  });
  it("a page past the depth fetches through offset+limit from 0", () => {
    expect(searchWindow({ ...base, offset: 96, limit: 24 })).toEqual({
      fetchLimit: 120, fetchOffset: 0, subLimit: 120, sliced: true, facets: true,
    });
  });
  it("a deep page past MAX_LIMIT falls back to native offset paging, with no facets", () => {
    expect(searchWindow({ ...base, offset: 1008, limit: 24 })).toEqual({
      fetchLimit: 24, fetchOffset: 1008, subLimit: 1024, sliced: false, facets: false,
    });
  });
  it("a sorted search keeps the 250 pool", () => {
    expect(searchWindow({ ...base, sorted: true, offset: 24, limit: 24 })).toEqual({
      fetchLimit: 250, fetchOffset: 0, subLimit: 250, sliced: true, facets: true,
    });
  });
  it("browse pages natively", () => {
    expect(searchWindow({ ...base, mode: "browse", offset: 48, limit: 24 })).toEqual({
      fetchLimit: 24, fetchOffset: 48, subLimit: 72, sliced: false, facets: false,
    });
  });
  it("a sorted browse keeps the pool but never returns facets", () => {
    expect(searchWindow({ ...base, mode: "browse", sorted: true, offset: 0, limit: 24 })).toEqual({
      fetchLimit: 250, fetchOffset: 0, subLimit: 250, sliced: true, facets: false,
    });
  });
  it("similar is unchanged", () => {
    expect(searchWindow({ ...base, mode: "similar", offset: 0, limit: 24 })).toEqual({
      fetchLimit: 24, fetchOffset: 0, subLimit: 24, sliced: false, facets: false,
    });
  });
});
