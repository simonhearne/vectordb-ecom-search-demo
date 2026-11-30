// Pins every request-builder gate in rest.ts (REST_NAMES/CAPS) to its verified behaviour,
// so a future edit that quietly widens a capability (e.g. claims a param the probe never
// confirmed) fails a test instead of silently reaching the wire.
import { describe, it, expect } from "vitest";
import {
  CAPS,
  boostFunction,
  effectiveGrouping,
  facetGroupByParam,
  facetOrderByParam,
  groupParam,
  highlighterParam,
  nativeOrderByFields,
  orderByParam,
  pyOrderBy,
  pyRanker,
  rankerParam,
  rrfRerank,
} from "./rest";

describe("nativeOrderByFields", () => {
  it("pushes price_asc down on browse (entities/query, a whole-set sort)", () => {
    expect(nativeOrderByFields("price_asc", "browse")).toEqual(["price"]);
  });
  it("pushes price_desc down on browse (v3.0.1 carries the direction in the field string)", () => {
    expect(nativeOrderByFields("price_desc", "browse")).toEqual(["price:desc"]);
  });
  it("pushes a multi-field descending sort down on browse", () => {
    expect(nativeOrderByFields("rating", "browse")).toEqual(["average_rating:desc", "rating_number:desc"]);
  });
  it("cannot push price_asc down on search — entities/search sorts only the window it was given", () => {
    expect(nativeOrderByFields("price_asc", "search")).toBeUndefined();
  });
  it("cannot push price_asc down on similar (orderByFields dropped by hybrid_search)", () => {
    expect(nativeOrderByFields("price_asc", "similar")).toBeUndefined();
  });
  it("cannot push newest down on browse (TIMESTAMPTZ is not sortable)", () => {
    expect(nativeOrderByFields("newest", "browse")).toBeUndefined();
  });
});

describe("orderByParam", () => {
  it("carries orderByFields when pushable", () => {
    expect(orderByParam("price_asc", "browse")).toEqual({ orderByFields: ["price"] });
  });
  it("is empty when not pushable", () => {
    expect(orderByParam("price_asc", "search")).toEqual({});
  });
});

describe("facet aggregation params", () => {
  it("carries the group-by fragment /api/facets counts brands with", () => {
    expect(facetGroupByParam("store")).toEqual({ groupByFields: ["store"] });
  });
  it("takes one field, so a group key wider than the order key is unexpressible", () => {
    // A prefix ORDER BY yields silently partial counts once the limit truncates the
    // bucket list (CAPS.aggregationPrefixOrderExact / milvus#52067). The builder pairs
    // with facetOrderByParam on the same single field, so the unsafe shape cannot be built.
    expect(Object.values(facetGroupByParam("store"))[0]).toHaveLength(1);
  });
  it("orders bucket keys ascending, so the proxy can page by `key > last`", () => {
    expect(facetOrderByParam("store")).toEqual({ orderByFields: ["store"] });
  });
});

describe("groupParam", () => {
  it("carries the store grouping fragment when on", () => {
    expect(groupParam(true)).toEqual({ groupingField: "store", groupSize: 1, strictGroupSize: true });
  });
  it("is empty when off", () => {
    expect(groupParam(false)).toEqual({});
  });
});

describe("highlighterParam", () => {
  it("is always empty — no highlighter field exists on this build", () => {
    expect(highlighterParam(true)).toEqual({});
  });
});

const W = { reranker: "weighted", weights: [0.6, 0.4], norm_score: true };
describe("rankerParam", () => {
  it("single field, no campaign: nothing", () =>
    expect(rankerParam({ mode: "search", hybrid: false, fusion: "weighted", alpha: 1, campaign: null })).toEqual({}));
  it("single field, ×1.0 tags only: nothing", () =>
    expect(rankerParam({ mode: "search", hybrid: false, fusion: "weighted", alpha: 0, campaign: 1 })).toEqual({}));
  it("single field ×1.2: functionScore [boost]", () =>
    expect(rankerParam({ mode: "search", hybrid: false, fusion: "weighted", alpha: 1, campaign: 1.2 })).toEqual({
      functionScore: { functions: [boostFunction(1.2)] },
    }));
  it("weighted hybrid, no campaign: the legacy rerank field", () =>
    expect(rankerParam({ mode: "search", hybrid: true, fusion: "weighted", alpha: 0.6, campaign: null })).toEqual({
      rerank: { strategy: "weighted", params: { weights: [0.6, 0.4], norm_score: true } },
    }));
  it("weighted hybrid ×1.2: fusion + boost in functionScore, and no rerank", () => {
    const p = rankerParam({ mode: "search", hybrid: true, fusion: "weighted", alpha: 0.6, campaign: 1.2 }) as any;
    expect(p.rerank).toBeUndefined();
    expect(p.functionScore.functions[0].params).toEqual(W);
    expect(p.functionScore.functions[1]).toEqual(boostFunction(1.2));
  });
  it("rrf hybrid, no campaign: weighted RRF in the rerank field, dense weight first", () =>
    expect(rankerParam({ mode: "search", hybrid: true, fusion: "rrf", alpha: 0.5, campaign: null })).toEqual({
      rerank: { strategy: "rrf", params: { k: 60, weights: [0.5, 0.5] } },
    }));
  it("rrf weights are rounded, so 1 - 0.7 is sent as 0.3", () => {
    const p = rankerParam({ mode: "search", hybrid: true, fusion: "rrf", alpha: 0.7, campaign: null }) as any;
    expect(p.rerank.params.weights).toEqual([0.7, 0.3]);
  });
  it("rrf hybrid ×1.5: [rrf k=60 with weights, boost]", () => {
    const p = rankerParam({ mode: "search", hybrid: true, fusion: "rrf", alpha: 0.6, campaign: 1.5 }) as any;
    expect(p.rerank).toBeUndefined();
    expect(p.functionScore.functions[0].params).toEqual({ reranker: "rrf", k: 60, weights: [0.6, 0.4] });
    expect(p.functionScore.functions[1]).toEqual(boostFunction(1.5));
  });
  it("campaign is ignored outside search mode", () =>
    expect(rankerParam({ mode: "browse", hybrid: false, fusion: "weighted", alpha: 1, campaign: 1.5 })).toEqual({}));
});

describe("boostFunction", () => {
  it("is the verified boost shape: type Rerank, reranker boost, the campaign filter, the weight", () => {
    const f = boostFunction(1.2) as any;
    expect(f.type).toBe("Rerank");
    expect(f.params.reranker).toBe("boost");
    expect(f.params.weight).toBe(1.2);
    expect(f.params.filter).toMatch(/^store in \["HP", /);
  });
});

describe("effectiveGrouping", () => {
  it("drops grouping when the campaign boosts (server refuses boost + group_by)", () =>
    expect(effectiveGrouping(true, 1.2)).toEqual({ group: false, dropped: true }));
  it("keeps grouping with a tag-only campaign", () =>
    expect(effectiveGrouping(true, 1)).toEqual({ group: true, dropped: false }));
  it("no grouping requested: nothing dropped", () =>
    expect(effectiveGrouping(false, 1.5)).toEqual({ group: false, dropped: false }));
});

describe("pyRanker", () => {
  it("renders fusion + boost as one FunctionScore", () => {
    const s = pyRanker({ mode: "search", hybrid: true, fusion: "weighted", alpha: 0.6, campaign: 1.2 })!;
    expect(s).toMatch(/^FunctionScore\(/);
    expect(s).toContain('"reranker": "weighted"');
    expect(s).toContain('"reranker": "boost"');
    expect(s).toContain('"weight": 1.2');
  });
  it("renders a single-field boost as FunctionScore([boost])", () => {
    const s = pyRanker({ mode: "search", hybrid: false, fusion: "weighted", alpha: 1, campaign: 1.5 })!;
    expect(s).toMatch(/^FunctionScore\(/);
    expect(s).not.toContain('"reranker": "weighted"');
  });
  it("renders weighted RRF as an rrf Function carrying its weights", () => {
    const s = pyRanker({ mode: "search", hybrid: true, fusion: "rrf", alpha: 0.5, campaign: null })!;
    expect(s).toMatch(/^Function\(/);
    expect(s).toContain('"reranker": "rrf"');
    expect(s).toContain('"weights": [0.5, 0.5]');
  });
  it("keeps WeightedRanker without a campaign", () => {
    expect(pyRanker({ mode: "search", hybrid: true, fusion: "weighted", alpha: 0.6, campaign: 1 })).toContain("WeightedRanker(0.6, 0.4");
  });
  it("is null for single-field with no boost", () =>
    expect(pyRanker({ mode: "search", hybrid: false, fusion: "weighted", alpha: 1, campaign: 1 })).toBeNull());
});

describe("pyOrderBy", () => {
  it("renders an order_by_fields line on browse", () => {
    const lines = pyOrderBy("price_asc", "browse");
    expect(lines.join("\n")).toContain('order_by_fields=["price"]');
  });
  it("renders nothing on search", () => {
    expect(pyOrderBy("price_asc", "search")).toEqual([]);
  });
});

describe("CAPS (post-upgrade, build 2026-11-23)", () => {
  it("boost composes with both fusions inside functionScore", () => {
    expect(CAPS.boostWithWeightedFusion).toBe(true);
    expect(CAPS.boostWithRrfFusion).toBe(true);
  });
  it("boost refuses group_by and a sibling rerank field", () => {
    expect(CAPS.boostWithGroupBy).toBe(false);
    expect(CAPS.boostWithRerankField).toBe(false);
  });
  it("prefix-ordered grouped counts are exact since 3.0.4 (milvus#52067)", () => {
    expect(CAPS.aggregationPrefixOrderExact).toBe(true);
  });
});

describe("rrfRerank", () => {
  it("is classic RRF with no weights (More like this keeps it)", () => {
    expect(rrfRerank()).toEqual({ rerank: { strategy: "rrf", params: { k: 60 } } });
  });
});

describe("CAPS: weighted RRF", () => {
  it("rrf weights take effect on this build (3.0.1+; older builds silently ignore them)", () => {
    expect(CAPS.rrfWeights).toBe(true);
  });
});
