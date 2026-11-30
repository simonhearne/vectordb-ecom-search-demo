// Single source of truth for Milvus 3.0 REST v2 parameter names and instance capabilities,
// as verified by `npm run probe:v3` against the `amazon_reviews_v3` collection. Last
// re-verified 2026-11-26 against the build reporting build_time 2026-11-23 — Milvus 3.0.6 by
// the upgrade record (gRPC GetVersion reports only "Compatible with Milvus 3.0"; REST v2 has
// no version endpoint). Change here, nowhere else.
//
// History: a v3.0.1-class build (probed 2026-09-15) turned three earlier `false`s true —
// query-path GROUP BY, search-side `orderByFields`, descending order_by (milvus-io/milvus#52071
// / #52118, released in v3.0.1 on 2026-09-09). The 3.0.6 build (probed 2026-11-26) fixed
// prefix-ordered grouped counts (#54393, 3.0.4) and confirmed a boost composes with fusion
// inside `functionScore` (probe 7b).
//
// Method note: the REST v2 decoder is strict about types on fields it knows and *silently
// drops* fields it does not. Every name below was confirmed by an observable effect, and
// every `false` below by a wrong-typed value being accepted (i.e. the field is absent from
// the request struct), not merely by a call "succeeding".

import type { Fusion, SortKey } from "../../src/lib/types";
import { campaignBoosts, campaignFilter } from "../../src/lib/campaign";

export const REST_NAMES = {
  /**
   * probe 2 — on `entities/query` AND `entities/search` (not hybrid_search, where the
   * field is absent from the request struct and silently dropped). Value is a plain
   * `string[]`, each item `"field"` or `"field:asc"` / `"field:desc"` — NOT
   * `[{field, order}]`. On query it sorts the whole filtered set; on search only the
   * returned window (see CAPS.orderBy*Semantics).
   */
  orderBy: "orderByFields",
  /**
   * probe 3 — `entities/query` only, a plain `string[]` of scalar field names, used
   * together with aggregate expressions (`count(*)`, `min(price)`, …) in `outputFields`.
   * The response is one row per bucket carrying the key columns and the aggregates.
   */
  groupByFields: "groupByFields" as string | null,
  /**
   * probe 3b — the search-side bucket aggregation on `entities/search`. Named here for
   * completeness only: its bucket `count` tracks `topHits.size` rather than the whole
   * match set (CAPS.searchAggregationFacetCounts), so it is a top-groups retrieval, not a
   * facet counter, and `/api/facets` uses the query-path GROUP BY above instead.
   */
  searchAggregation: "searchAggregation",
  /** probe 4 — no highlighter field exists on the search request at all (see CAPS). */
  highlighterStyle: "camel" as "camel" | "snake",
  /**
   * probe 7 — `functionScore: { functions: [{ name, type: "Rerank", inputFieldNames,
   * params }] }`. `type` must be exactly `"Rerank"` (case-sensitive). `rerank.strategy`
   * = "decay" is rejected; `function_score` (snake) is silently dropped.
   */
  decayStyle: "functionScore" as "rerank" | "functionScore" | "function_score",
  /** probe 11 — every candidate path returns HTTP 404; the route does not exist. */
  runAnalyzerPath: null as string | null,
  /**
   * probe 7 row "params.reranker values accepted" — verbatim
   * `weighted|rrf|decay|model|boost`. The server does not enumerate these, so the probe
   * sends each name on its own: `unsupported reranker <x>` means unknown, any other error
   * means known, with `__bogus__` as the control.
   */
  rerankers: ["weighted", "rrf", "decay", "model", "boost"] as const,
  /**
   * probe 7 row "decay `function` values accepted" — verbatim `gauss|exp|linear`, taken
   * from the server's own error text (`must be one of [gauss, exp, linear]`).
   */
  decayFunctions: ["gauss", "exp", "linear"] as const,
  /** probe 12 — the field on an `indexes/describe` row that names the index type. */
  describeIndexTypeField: "indexType",
};

export const CAPS = {
  orderBySearch: true,        // probe 2: orderByFields sorts entities/search (v3.0.1)
  orderByHybrid: false,       // probe 2: absent from the hybrid_search struct — silently dropped
  orderByQuery: true,         // probe 2: works on entities/query (browse)
  orderByQuerySemantics: "whole-set" as "window" | "whole-set",  // probe 2 INFO (query)
  orderBySearchSemantics: "window" as "window" | "whole-set",    // probe 2 INFO (search)
  orderByDescending: true,    // probe 2: "field:desc" in the field string, on query and search
  orderByTimestamptz: false,  // probe 8: "order_by field 'first_seen' has unsortable type Timestamptz"
  orderByWithFunctionScore: false, // probe 2: "order_by and function rerank cannot be used together"
  aggregation: true,          // probe 3: count(*) / min() / max() / avg() / sum() in outputFields
  aggregationGroupBy: true,   // probe 3: groupByFields on entities/query (v3.0.1)
  aggregationGroupByArray: false, // probe 3: "group by field categories has unsupported data type Array"
  aggregationOrderByCount: false, // probe 3: "ORDER BY on aggregate expression 'count(*)' is not yet supported"
  /**
   * probe 3 — a grouped query whose ORDER BY covers only a *prefix* of the group key.
   * Before 3.0.4 its aggregates were silently PARTIAL once the limit truncated the bucket
   * list (the per-shard cut landed before the proxy merged contributions — GROUP BY
   * (main_category, store) ORDER BY main_category gave 7 at limit 5, 10 at limit 50, the
   * true 13 only untruncated; milvus-io/milvus#52067 item 2). Fixed by #54393 (3.0.4): the
   * 2026-11-26 probe reads 11 at limit 5, 11 untruncated, 11 counted directly.
   * `facetGroupByParam` keeps its single-field, same-field-order_by rule anyway — it is
   * still the simplest shape that is exact on every build.
   */
  aggregationPrefixOrderExact: true,
  aggregationCountWithOthers: false, // probe 3: global count(*) may not be combined with min/max/avg/sum
  aggregationGroupedCountWithOthers: true, // probe 3: ...but a GROUPED count(*) may
  aggregationBucketWindow: 16384, // probe 3: limit+offset cap; page by `key > last` beyond it
  searchAggregation: true,    // probe 3b: searchAggregation buckets on entities/search
  searchAggregationFacetCounts: false, // probe 3b: bucket count tracks topHits.size, not the match set
  searchAggregationHybrid: false, // probe 3b: "searchAggregation is not supported for hybrid search"
  searchAggregationArray: false, // probe 3b: "unsupported data type ARRAY for group by operator"
  highlightSparse: false,     // probe 4: no highlighter field on entities/search
  highlightHybrid: false,     // probe 4: ... nor on entities/hybrid_search
  phraseMatch: true,          // probe 5: PHRASE_MATCH() in filter on dense, sparse and hybrid
  groupSearch: true,          // probe 6: groupingField/groupSize/strictGroupSize
  groupHybrid: true,          // probe 6: ... also on entities/hybrid_search
  decaySearch: true,          // probe 7: functionScore on entities/search
  decayOnHybrid: true,        // probe 7: functionScore also runs on entities/hybrid_search...
  decayStacksWithFusion: false, // probe 7: ...but it REPLACES `rerank`; only one function allowed
  decayTimestamptz: false,    // probe 7: "decay input field first_seen must be numeric, got Timestamptz"
  boostReranker: true,        // probe 7: params {reranker:"boost", weight, filter} re-scores matches
  boostWithWeightedFusion: true, // probe 7b: functionScore [weighted fn, boost fn] on hybrid_search — fusion + boost, one call
  boostWithRrfFusion: true,   // probe 7b: functionScore [rrf fn, boost fn] on hybrid_search
  boostWithGroupBy: false,    // probe 7b: "don't support use segment scorer with group_by or search_iterator"
  boostWithRerankField: false, // probe 7b: `rerank` + functionScore boost → "rerankMeta is nil" — put fusion inside functionScore
  rrfWeights: true,           // probe 7c: rrf params.weights (one per sub-search, 0..1) reorder the fusion; 3.0.1+ (older builds ignore them)
  timestamptzFilter: true,    // probe 8: first_seen > ISO '...'; output is an ISO-8601 string
  geoStDWithin: true,         // probe 9: st_dwithin(store_location, 'POINT (lon lat)', metres)
  rrfHybrid: true,            // probe 10: rerank {strategy:"rrf", params:{k}}
  runAnalyzer: false,         // probe 11: no REST route
  describeIndex: true,        // probe 12: indexes/describe → row.indexType ("IVF_RABITQ")
};

// ---------------------------------------------------------------------------------------
// Request builders. Each turns app-level intent (a SortKey, a Boost, a fusion choice) into
// the REST v2 fragment the proxy spreads into a request body, plus the matching pymilvus
// fragment for the diagnostics transcript. Both come from the same gate, so the transcript
// can never claim a parameter the request did not carry.

export type QueryMode = "search" | "browse" | "similar";
export type OrderBy = { field: string; order: "asc" | "desc" };

// Highlight sentinels. This build exposes no highlighter (probe 4), so nothing emits them
// today; they stay as the agreed marker pair for the day one appears.
export const HL_OPEN = "\u0001";
export const HL_CLOSE = "\u0002";

// Trim float noise (e.g. 1 - 0.7 -> 0.30000000000000004) for readable weights.
export const pyNum = (n: number) => String(Number(n.toFixed(4)));
// Python list of string literals.
export const pyList = (items: string[]) => `[${items.map((s) => `"${s}"`).join(", ")}]`;

/**
 * What a sort means, as a field/direction description. This is the *diagnostics* shape
 * (SearchDebug.orderBy), not the wire shape — most of these can only be honoured by the
 * proxy's own pool sort. `nativeOrderByFields` says what can actually be pushed down.
 */
export function orderByFor(sort: SortKey): OrderBy[] | undefined {
  switch (sort) {
    case "price_asc": return [{ field: "price", order: "asc" }];
    case "price_desc": return [{ field: "price", order: "desc" }];
    case "rating": return [{ field: "average_rating", order: "desc" }, { field: "rating_number", order: "desc" }];
    case "reviews": return [{ field: "rating_number", order: "desc" }];
    case "newest": return [{ field: "first_seen", order: "desc" }];
    default: return undefined;
  }
}

/** One `orderByFields` item: `"price"` for the default ascending, else `"price:desc"`. */
const obItem = (o: OrderBy) => (o.order === "asc" ? o.field : `${o.field}:${o.order}`);

/**
 * The sorts this build can push down to Milvus, as the `string[]` of `"field[:dir]"` items
 * `orderByFields` actually takes. `undefined` means the proxy must sort the pool itself.
 *
 * Three gates, all from probe 2:
 *  - the endpoint must implement the parameter at all (hybrid_search does not, so "similar"
 *    never pushes down);
 *  - it must sort the *whole filtered set*, not just the returned window. On
 *    `entities/search` it is a window sort: it reorders the `offset+limit` rows the request
 *    already asked for, so page 2 would sort a different window and pagination would be
 *    incoherent. That rules search mode out even though the parameter works there — and it
 *    is also refused alongside a boost's `functionScore` (CAPS.orderByWithFunctionScore).
 *  - the fields must be expressible: descending now is, TIMESTAMPTZ `first_seen` is not.
 *
 * What survives is every browse sort except "newest". (`price` carries no `-1` sentinels in
 * `amazon_reviews_v3`, so ascending order needs no unknown-price fix-up.)
 */
export function nativeOrderByFields(sort: SortKey, mode: QueryMode): string[] | undefined {
  const supported = mode === "browse" ? CAPS.orderByQuery : mode === "similar" ? CAPS.orderByHybrid : CAPS.orderBySearch;
  if (!supported) return undefined;
  const semantics = mode === "browse" ? CAPS.orderByQuerySemantics : CAPS.orderBySearchSemantics;
  if (semantics !== "whole-set") return undefined;
  const ob = orderByFor(sort);
  if (!ob) return undefined;
  const pushable = ob.every(
    (o) =>
      (o.order === "asc" || CAPS.orderByDescending) &&
      (o.field !== "first_seen" || CAPS.orderByTimestamptz),
  );
  return pushable ? ob.map(obItem) : undefined;
}

/**
 * `orderByFields` for the facet queries, which are plain `entities/query` calls and so get
 * the whole-set sort unconditionally. Used to page bucket keys by `key > last`.
 */
export const facetOrderByParam = (field: string): Record<string, unknown> =>
  CAPS.orderByQuery ? { [REST_NAMES.orderBy]: [field] } : {};

/**
 * GROUP BY for the facet queries; `{}` when the build has no group-by parameter.
 *
 * Deliberately **one field, not a list**. Per CAPS.aggregationPrefixOrderExact, a group key
 * wider than the ORDER BY silently returns partial counts as soon as the limit truncates the
 * bucket list — and the facet queries always truncate at `store`. Taking a single field, and
 * pairing it with `facetOrderByParam(field)` on the same field, makes that shape
 * unexpressible rather than merely discouraged. Widen this only alongside a fix upstream
 * (milvus-io/milvus#52067) or an ORDER BY that covers every group field.
 */
export const facetGroupByParam = (field: string): Record<string, unknown> =>
  CAPS.aggregationGroupBy && REST_NAMES.groupByFields ? { [REST_NAMES.groupByFields]: [field] } : {};

export const orderByParam = (sort: SortKey, mode: QueryMode): Record<string, unknown> => {
  const fields = nativeOrderByFields(sort, mode);
  return fields ? { [REST_NAMES.orderBy]: fields } : {};
};

// Group-by search: one row per `store` (probe 6 — works on search and hybrid_search).
export const groupParam = (on: boolean): Record<string, unknown> =>
  on && CAPS.groupSearch ? { groupingField: "store", groupSize: 1, strictGroupSize: true } : {};

/**
 * Documented no-op. Probe 4 found no highlighter field on `entities/search` or
 * `entities/hybrid_search` on this build (CAPS.highlightSparse / CAPS.highlightHybrid are
 * both false), so there is nothing to send and callers can spread this unconditionally.
 * If a build gains the highlighter, emit the `REST_NAMES.highlighterStyle` object here.
 */
export const highlighterParam = (_on: boolean): Record<string, unknown> => ({});

export const weightedRerank = (alpha: number) =>
  ({ rerank: { strategy: "weighted", params: { weights: [alpha, 1 - alpha], norm_score: true } } });
/** Per-path RRF weights [α, 1−α] (dense first), or none on a build without weighted RRF. */
const rrfWeights = (alpha: number): { weights?: number[] } =>
  CAPS.rrfWeights ? { weights: [Number(alpha.toFixed(4)), Number((1 - alpha).toFixed(4))] } : {};

/** RRF fusion; weighted by α when given (search), classic when not ("More like this"). */
export const rrfRerank = (alpha?: number) =>
  ({ rerank: { strategy: "rrf", params: { k: 60, ...(alpha === undefined ? {} : rrfWeights(alpha)) } } });

// --- campaign boost --------------------------------------------------------------------

/**
 * The campaign boost (probe 7 / 7b): campaign products' scores × `weight`. The filter comes
 * from shared config, never from the request, so the browser can only choose a weight.
 */
export const boostFunction = (weight: number): Record<string, unknown> => ({
  name: "campaign",
  type: "Rerank",
  params: { reranker: "boost", filter: campaignFilter(), weight },
});

/** The fusion step as a `functionScore` function, for when a boost rides alongside it. */
const fusionFunction = (fusion: Fusion, alpha: number): Record<string, unknown> => ({
  name: "fusion",
  type: "Rerank",
  params: fusion === "rrf" ? { reranker: "rrf", k: 60, ...rrfWeights(alpha) } : { reranker: "weighted", weights: [alpha, 1 - alpha], norm_score: true },
});

export type RankerOpts = { mode: QueryMode; hybrid: boolean; fusion: Fusion; alpha: number; campaign: number | null };

/** What reranks a request: the fusion (hybrid only) and the boost weight (null = none). */
function rankerPlan(o: RankerOpts): { fusion: Fusion | null; boost: number | null } {
  const fusion = o.hybrid ? o.fusion : null;
  const wantsBoost = o.mode === "search" && campaignBoosts(o.campaign);
  // On hybrid the boost must share functionScore with the fusion (probe 7b); a build that
  // cannot do that for this fusion keeps the fusion and drops the boost.
  const boostOk = !fusion || (fusion === "rrf" ? CAPS.boostWithRrfFusion : CAPS.boostWithWeightedFusion);
  return { fusion, boost: wantsBoost && boostOk ? o.campaign : null };
}

/**
 * The rerank fragment for a search request — the ONE place fusion and boost are decided.
 *  - single-field, no boost: {} (native order)
 *  - single-field + boost: functionScore [boost]
 *  - hybrid, no boost: the legacy `rerank` field (weighted / RRF)
 *  - hybrid + boost: functionScore [fusion, boost], and NO `rerank` — the server refuses
 *    both together ("rerankMeta is nil", CAPS.boostWithRerankField)
 */
export function rankerParam(o: RankerOpts): Record<string, unknown> {
  const plan = rankerPlan(o);
  if (plan.boost != null) {
    const functions = [...(plan.fusion ? [fusionFunction(plan.fusion, o.alpha)] : []), boostFunction(plan.boost)];
    return { [REST_NAMES.decayStyle]: { functions } };
  }
  if (plan.fusion === "rrf") return rrfRerank(o.alpha);
  if (plan.fusion === "weighted") return weightedRerank(o.alpha);
  return {};
}

/** Boost and group_by cannot share a request (CAPS.boostWithGroupBy): the boost wins. */
export function effectiveGrouping(groupByBrand: boolean, campaign: number | null): { group: boolean; dropped: boolean } {
  const conflict = groupByBrand && campaignBoosts(campaign) && !CAPS.boostWithGroupBy;
  return { group: groupByBrand && !conflict, dropped: conflict };
}

// --- pymilvus rendering fragments ------------------------------------------------------
// Each mirrors the builder above it and renders nothing whenever that builder sends nothing.

export const pyOrderBy = (sort: SortKey, mode: QueryMode): string[] => {
  const fields = nativeOrderByFields(sort, mode);
  return fields ? [`    order_by_fields=${pyList(fields)},`] : [];
};

export const pyGroup = (on: boolean): string[] =>
  Object.keys(groupParam(on)).length
    ? [`    group_by_field="store",`, `    group_size=1,`, `    strict_group_size=True,`]
    : [];

/** No-op twin of `highlighterParam` — nothing is sent, so nothing is rendered. */
export const pyHighlighter = (_on: boolean): string[] => [];

/** A Python literal for a JSON-ish value: strings quoted, booleans as True/False. */
const pyValue = (v: unknown): string =>
  typeof v === "string" ? JSON.stringify(v)
  : typeof v === "boolean" ? (v ? "True" : "False")
  : typeof v === "number" ? pyNum(v)
  : Array.isArray(v) ? `[${v.map(pyValue).join(", ")}]`
  : String(v);
const pyFunction = (f: { name: string; params: Record<string, unknown> }): string =>
  `Function(name="${f.name}", function_type=FunctionType.RERANK, input_field_names=[], params={${Object.entries(f.params)
    .map(([k, v]) => `"${k}": ${pyValue(v)}`)
    .join(", ")}})`;

/**
 * The `ranker=` argument for the transcript, from the same plan as `rankerParam`; null when
 * the request carries no reranker at all.
 */
export function pyRanker(o: RankerOpts): string | null {
  const plan = rankerPlan(o);
  if (plan.boost != null) {
    const fns = [...(plan.fusion ? [fusionFunction(plan.fusion, o.alpha)] : []), boostFunction(plan.boost)];
    return `FunctionScore(functions=[${fns.map((f) => pyFunction(f as any)).join(", ")}])`;
  }
  // Weighted RRF has no RRFRanker argument for weights: pymilvus takes it as an rrf Function.
  if (plan.fusion === "rrf") return CAPS.rrfWeights ? pyFunction(fusionFunction("rrf", o.alpha) as any) : "RRFRanker(60)";
  if (plan.fusion === "weighted") return `WeightedRanker(${pyNum(o.alpha)}, ${pyNum(1 - o.alpha)}, norm_score=True)`;
  return null;
}
