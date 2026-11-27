// The rows a facet list renders, from whichever source is current:
//  - `ranked`: search mode, values tallied from the search's own top 100 — no counts, because
//    a count of 100 results is not how many products match;
//  - `live`: browse mode, exact `/api/facets` counts;
//  - `fallback`: the static `public/facets.json` lists, before anything has answered.
// A value the shopper has selected always stays listed so it can be unselected.
import type { FacetBucket } from "./types";

export type FacetRowView = { value: string; count: number | null };

export function facetRows(
  src: { ranked?: string[] | null; live?: FacetBucket[] | null; fallback: string[] },
  selected: string[],
): FacetRowView[] {
  const rows: FacetRowView[] = src.ranked
    ? src.ranked.map((value) => ({ value, count: null }))
    : src.live
      ? src.live.map(({ value, count }) => ({ value, count }))
      : src.fallback.map((value) => ({ value, count: null }));
  const missingCount = !src.ranked && src.live ? 0 : null;
  const seen = new Set(rows.map((r) => r.value));
  return [...rows, ...selected.filter((v) => !seen.has(v)).map((value) => ({ value, count: missingCount }))];
}

type Ranked = { brands: string[]; categories: string[] };

/**
 * Standard faceting for the search-mode top-100 lists, with no extra Milvus call. A response
 * filtered by brand only ever ranks that brand, so while a brand is ticked keep the brand list
 * from before (likewise categories while a category is set) — otherwise ticking one brand
 * hides every other. The caller resets `prev` to null when the committed query changes.
 */
export function mergeRankedFacets(
  prev: Ranked | null,
  next: Ranked,
  filters: { brands?: string[]; category?: string | null },
): Ranked {
  if (!prev) return next;
  return {
    brands: filters.brands?.length ? prev.brands : next.brands,
    categories: filters.category ? prev.categories : next.categories,
  };
}
