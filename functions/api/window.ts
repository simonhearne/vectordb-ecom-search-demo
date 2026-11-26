// How deep each request fetches, and whether the proxy slices the page out of it.
//
// Search mode always fetches a fixed-depth window from offset 0, for three reasons that all
// come from the "Vector Search in Production" talk:
//  - facets are tallied from the search's own top FACET_DEPTH rows (no extra Milvus call);
//  - hybrid fusion sees HYBRID_ARM_DEPTH candidates per arm, so agreement below the page counts;
//  - a boost rescores only the candidates it is handed, so with the campaign on the window is
//    CAMPAIGN_DEPTH and every page is a slice of one boosted ordering.
// Browse and similar keep native offset paging; scalar sorts keep the POOL_SIZE pool.
import { POOL_SIZE } from "../../src/lib/config";
import type { QueryMode } from "./rest";

// The serverless per-call cap, kept deliberately on the dedicated cluster too (which accepts
// 16384) so the proxy behaves the same wherever it is pointed.
export const MAX_LIMIT = 1024;
export const HYBRID_ARM_DEPTH = 100;
export const FACET_DEPTH = 100;
export const CAMPAIGN_DEPTH = 200;

export interface SearchWindow {
  fetchLimit: number;
  fetchOffset: number;
  subLimit: number; // per-arm limit for hybrid sub-searches
  sliced: boolean; // the proxy slices [offset, offset+limit) out of the fetched rows
  facets: boolean; // the response carries top-FACET_DEPTH facet values
}

export function searchWindow(o: {
  mode: QueryMode;
  sorted: boolean;
  campaignBoost: boolean;
  offset: number;
  limit: number;
}): SearchWindow {
  const need = o.offset + o.limit;
  let fetchLimit: number;
  let fetchOffset: number;
  let sliced: boolean;
  if (o.sorted) {
    fetchLimit = Math.min(POOL_SIZE, MAX_LIMIT);
    fetchOffset = 0;
    sliced = true;
  } else if (o.mode === "search" && need <= MAX_LIMIT) {
    fetchLimit = Math.max(o.campaignBoost ? CAMPAIGN_DEPTH : FACET_DEPTH, need);
    fetchOffset = 0;
    sliced = true;
  } else {
    // Browse, similar, or a search page too deep to fetch from offset 0 in one call.
    fetchLimit = o.limit;
    fetchOffset = o.offset;
    sliced = false;
  }
  const armFloor = o.mode === "search" ? HYBRID_ARM_DEPTH : 0;
  const subLimit = Math.min(Math.max(armFloor, fetchOffset + fetchLimit), MAX_LIMIT);
  return { fetchLimit, fetchOffset, subLimit, sliced, facets: o.mode === "search" && sliced };
}
