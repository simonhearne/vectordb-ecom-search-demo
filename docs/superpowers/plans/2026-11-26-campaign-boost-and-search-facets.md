# Campaign Boost and Search Facets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the decay Boost with a one-call campaign rule boost on every search path, fix candidate depth, and serve search-mode facets from the search's own top 100, so searching makes one Milvus request.

**Architecture:** The campaign is a fixed brand list in shared code (`src/lib/campaign.ts`). The browser sends only a weight. The proxy turns it into a `functionScore` boost, carried alongside the fusion function (`[weighted|rrf, boost]`) on hybrid. A pure `searchWindow()` decides how deep to fetch and whether the proxy slices the page. In search mode the proxy tallies brand and category over the first 100 ranked rows and returns them on `SearchResponse.facets`. The client then skips `/api/facets` in search mode.

**Tech Stack:** TypeScript, React, Cloudflare Pages Functions, Zilliz Cloud REST v2, vitest.

**Spec:** `docs/superpowers/specs/2026-11-26-campaign-boost-and-search-facets-design.md`

## Global Constraints

- Branch `milvus-3.0.6`. Personal repo (no `milvus-io`/`zilliztech` parent): commit with the repo's existing git identity, and end every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Campaign weights are exactly `[1, 1.1, 1.2, 1.5]`; Off is `null`. `1` tags only, and anything above `1` boosts.
- Campaign name: `"Black Friday sale"`. Brands, verbatim, all verified to exist (6,715 products, about 6.9% of the catalogue): `HP, SAMSUNG, Logitech, Nikon, Dell, Canon, Panasonic, OLYMPUS, Western Digital, ASUS, Belkin, StarTech, PHILIPS, Toshiba, Seagate, Monoprice, Tripp Lite, Anker, JBL, Amazon Basics, Soundcore, Bose, Sennheiser, Apple, Kingston, SanDisk, TP-Link, NETGEAR, Microsoft, Lenovo, Garmin`.
- Depths: hybrid arm `100`, campaign window `200`, facet depth `100`. `POOL_SIZE` stays `250` and `MAX_LIMIT` stays `1024`.
- Every 3.0-only request fragment is gated through `CAPS` in `functions/api/rest.ts`. A hybrid request carrying `functionScore` never also carries `rerank`.
- The app's token is read-only. No data or schema changes. Never touch the `amazon_reviews` collection.
- `npm run typecheck` and `npm test` pass at the end of every task.

## Review Focus

1. **Deep pages in search mode** (`offset + limit > 1024`): search must still return the page, using native offset paging, with no facets and no crash. Pinned in Task 2 (`searchWindow` deep-page test).
2. **A crafted `campaign` value** (`3`, `-1`, `"1.2"`, `NaN`): the server treats anything outside the weight list as Off, never as a boost. Pinned in Task 2 (`normalizeCampaign` tests).
3. **Campaign above ×1.0 plus One-per-brand in one request** (a stale client): the server refuses the pair, so the proxy drops the grouping, flags it in `debug.groupingDropped`, and still answers. Pinned in Task 3 (`effectiveGrouping` test).
4. **A brand or category the shopper selected that isn't in the top 100**: it stays listed and selected. Pinned in Task 2 (`facetRows` test).
5. **The campaign outside search mode** (browse or similar sends a `campaign`): it's ignored, and neither the boost nor the tags appear. Pinned in Task 3 (wire test on `rankerParam` with `mode`) and Task 4 (tags only when `showBlend`).

---

### Task 1: Probe rows and CAPS for the campaign boost

**Files:**
- Modify: `scripts/probe-v3.mjs` (section 7, after the `boost reranker (filter + weight)` probe, around line 462)
- Modify: `functions/api/rest.ts:1-14` (header) and `CAPS` (lines 66-113)
- Test: `functions/api/rest.test.ts`

**Interfaces:**
- Produces: `CAPS.boostWithWeightedFusion: true`, `CAPS.boostWithRrfFusion: true`, `CAPS.boostWithGroupBy: false`, `CAPS.boostWithRerankField: false`, `CAPS.aggregationPrefixOrderExact: true`.

- [ ] **Step 1: Add four probe rows to section 7**, each judged by an observable effect. Use a boost filter that is guaranteed to hit the probe's candidate window: `parent_asin in [<the hybrid baseline's last two ids>]` at weight `5`, so a reorder must lift them.
  - `boost with weighted fusion (functionScore [weighted, boost])`: `H({ rerank: undefined, functionScore: { functions: [weightedFn, boostFn] } })`. PASS when the two ids move up against `hybridBaseline`.
  - `boost with rrf fusion (functionScore [rrf, boost])`: the same, with `{ reranker: "rrf", k: 60 }` and an RRF baseline.
  - `boost with group_by`: `S({ functionScore: { functions: [boostFn] }, groupingField: "store", groupSize: 1 })`. FAIL is expected (`segment scorer with group_by`). Record the error text.
  - `rerank field + functionScore boost on hybrid`: `H({ functionScore: { functions: [boostFn] } })`, which keeps `rerank: WEIGHTED`. FAIL is expected (`rerankMeta is nil`).

- [ ] **Step 2: Run the probe.**
  Run: `npm run probe:v3`
  Expected: the first two new rows PASS and the second two FAIL. The "ORDER BY a PREFIX of the group key" row PASSES (11/11/11).

- [ ] **Step 3: Write the failing test** in `rest.test.ts`:

```ts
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
```

- [ ] **Step 4: Run it to see it fail.** Run `npx vitest run functions/api/rest.test.ts`. Expected: FAIL (the properties are undefined, and `aggregationPrefixOrderExact` is false).

- [ ] **Step 5: Add the four CAPS flags with probe-citing comments, flip `aggregationPrefixOrderExact`, and rewrite the header.** The header records the re-verification on 2026-11-26 against the build reporting `build_time 2026-11-23` (Milvus 3.0.6 by the upgrade record). Update the doc comment on `aggregationPrefixOrderExact`: the bug is fixed upstream, and `facetGroupByParam` keeps its single-field rule anyway.

- [ ] **Step 6: Run the tests.** Run `npm test && npm run typecheck`. Expected: PASS.

- [ ] **Step 7: Commit.** `git add scripts/probe-v3.mjs functions/api/rest.ts functions/api/rest.test.ts && git commit -m "feat(v3.0.6): probe and CAPS for campaign boost with fusion"`

---

### Task 2: Pure helpers: campaign, search window, ranked facets, facet rows

**Files:**
- Create: `src/lib/campaign.ts`, `src/lib/campaign.test.ts`
- Create: `functions/api/window.ts`, `functions/api/window.test.ts`
- Create: `src/lib/facetRows.ts`, `src/lib/facetRows.test.ts`
- Modify: `src/lib/facetCounts.ts` (add `rankedFacetValues`, and export `TOP_BRANDS = 40` and `TOP_CATEGORIES = 60`), `src/lib/facetCounts.test.ts`
- Modify: `functions/api/facets.ts:37-38` (import `TOP_BRANDS`/`TOP_CATEGORIES` instead of declaring them)

**Interfaces:**
- Produces, in `src/lib/campaign.ts`:
  - `CAMPAIGN: { name: string; brands: readonly string[] }`
  - `CAMPAIGN_WEIGHTS: readonly number[]`
  - `CAMPAIGN_OPTIONS: { value: number | null; label: string }[]`, labelled `Off`, `Campaign ×1.0 (tag only)`, `×1.1`, `×1.2`, `×1.5`
  - `normalizeCampaign(raw: unknown): number | null`
  - `campaignBoosts(w: number | null): boolean` (true when `w != null && w > 1`)
  - `isCampaignProduct(p: { store?: string }): boolean`
  - `campaignFilter(): string`
  - `exclusivity(groupByBrand: boolean, campaign: number | null): { groupDisabledReason?: string; boostDisabledReason?: string }`
- Produces, in `functions/api/window.ts`:
  - `MAX_LIMIT = 1024`, `HYBRID_ARM_DEPTH = 100`, `FACET_DEPTH = 100`, `CAMPAIGN_DEPTH = 200`
  - `interface SearchWindow { fetchLimit: number; fetchOffset: number; subLimit: number; sliced: boolean; facets: boolean }`
  - `searchWindow(o: { mode: QueryMode; sorted: boolean; campaignBoost: boolean; offset: number; limit: number }): SearchWindow` (`QueryMode` is imported from `./rest`)
- Produces, in `src/lib/facetCounts.ts`: `rankedFacetValues(rows: FacetRow[], depth: number): { brands: string[]; categories: string[] }`
- Produces, in `src/lib/facetRows.ts`: `type FacetRowView = { value: string; count: number | null }` and `facetRows(src: { ranked?: string[] | null; live?: FacetBucket[] | null; fallback: string[] }, selected: string[]): FacetRowView[]`

- [ ] **Step 1: Write the failing tests.**

`campaign.test.ts`:

```ts
it("accepts only the listed weights", () => {
  expect(normalizeCampaign(1.2)).toBe(1.2);
  for (const bad of [3, -1, 0, "1.2", NaN, undefined, null]) expect(normalizeCampaign(bad)).toBeNull();
});
it("boosts only above 1", () => {
  expect(campaignBoosts(null)).toBe(false); expect(campaignBoosts(1)).toBe(false); expect(campaignBoosts(1.1)).toBe(true);
});
it("builds an escaped, stable store-in filter over all 31 brands", () => {
  const f = campaignFilter();
  expect(f.startsWith('store in ["HP", "SAMSUNG"')).toBe(true);
  expect(f.match(/", "/g)?.length).toBe(30);
  expect(campaignFilter()).toBe(f);
});
it("tags by exact store", () => {
  expect(isCampaignProduct({ store: "Anker" })).toBe(true);
  expect(isCampaignProduct({ store: "Sony" })).toBe(false);
  expect(isCampaignProduct({})).toBe(false);
});
it("a boosting campaign disables One-per-brand, and grouping disables boosting", () => {
  expect(exclusivity(false, 1.2).groupDisabledReason).toBeTruthy();
  expect(exclusivity(true, null).boostDisabledReason).toBeTruthy();
  expect(exclusivity(false, 1)).toEqual({});
});
```

`window.test.ts` (search, `sorted:false`, `campaignBoost:false`, unless noted):

| Case | Input | Expected |
|---|---|---|
| page 0 | offset 0, limit 24 | `{fetchLimit:100, fetchOffset:0, subLimit:100, sliced:true, facets:true}` |
| campaign | offset 0, limit 24, `campaignBoost:true` | `{fetchLimit:200, fetchOffset:0, subLimit:200, sliced:true, facets:true}` |
| page 4 | offset 96, limit 24 | `{fetchLimit:120, fetchOffset:0, subLimit:120, sliced:true, facets:true}` |
| deep page | offset 1008, limit 24 | `{fetchLimit:24, fetchOffset:1008, subLimit:1024, sliced:false, facets:false}` |
| sorted search | offset 24, limit 24, `sorted:true` | `{fetchLimit:250, fetchOffset:0, subLimit:250, sliced:true, facets:true}` |
| browse | mode browse, offset 48, limit 24 | `{fetchLimit:24, fetchOffset:48, subLimit:72, sliced:false, facets:false}` |
| sorted browse | mode browse, `sorted:true` | `{fetchLimit:250, fetchOffset:0, subLimit:250, sliced:true, facets:false}` |
| similar | mode similar, offset 0, limit 24 | `{fetchLimit:24, fetchOffset:0, subLimit:24, sliced:false, facets:false}` |

`facetCounts.test.ts`: `rankedFacetValues(rows, 2)` counts only the first two rows, orders by count with ties alphabetical, and returns plain strings.

`facetRows.test.ts`:
- `ranked` wins over `live`, and every count is `null`.
- `live` gives counts. A selected value missing from `live` is appended with count `0`.
- A selected value missing from `ranked` is appended with count `null` (Review Focus 4).
- With only `fallback`, every count is `null`.

- [ ] **Step 2: Run them to see them fail.** Run `npm test`. Expected: FAIL, because the modules don't exist.

- [ ] **Step 3: Implement.**
  - `campaignFilter()` maps `CAMPAIGN.brands` through `esc` from `src/lib/filter.ts`, as `store in ["A", "B"]`.
  - In `searchWindow`, the search-mode unsorted rule is `need = offset + limit`. When `need > MAX_LIMIT`, use native paging. Otherwise `fetchLimit = max(campaignBoost ? CAMPAIGN_DEPTH : FACET_DEPTH, need)` from offset 0. Sorted fetches `min(POOL_SIZE, MAX_LIMIT)` from offset 0. `subLimit = min(max(mode === "search" ? HYBRID_ARM_DEPTH : 0, fetchOffset + fetchLimit), MAX_LIMIT)`. `facets` is `mode === "search" && sliced`.
  - `rankedFacetValues` is `countFacets(rows.slice(0, depth), { topBrands: TOP_BRANDS, topCategories: TOP_CATEGORIES })` mapped to values.
  - `facetRows` replaces `FilterPanel`'s inline `withSelected` logic, but `FilterPanel` doesn't switch to it until Task 5.

- [ ] **Step 4: Run the tests.** Run `npm test && npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat(v3.0.6): campaign, search-window and ranked-facet helpers"`

---

### Task 3: Proxy: campaign on the wire, fixed depth, facets in the search response

**Files:**
- Modify: `functions/api/rest.ts`: add `boostFunction`, `rankerParam` and `effectiveGrouping`; change `pyRanker`; delete `decaySpec`, `decayParam`, `pyDecayFunction` and the `Boost` import. Leave `REST_NAMES.decayStyle` and the decay `CAPS` (probe documentation).
- Modify: `functions/api/search.ts`: `MAX_LIMIT` now comes from `./window`. Rewire `runSearch` (lines 541-892), `normalizeForKey` (436-457) and the `pySearch`/`pyHybrid` ranker rendering.
- Modify: `src/lib/types.ts`: add `SearchRequest.campaign?: number | null`, `SearchResponse.facets?: { brands: string[]; categories: string[]; depth: number }`, `SearchDebug.campaign?: { name: string; weight: number; boosted: boolean; onPage: number; pageSize: number }`, `SearchDebug.groupingDropped?: boolean` and `SearchDebug.candidates?: number`. **Keep** `boost` and `Boost` for now; Task 4 removes them.
- Test: `functions/api/rest.test.ts`

**Interfaces:**
- Consumes: Task 1's `CAPS`; Task 2's `campaignFilter`, `campaignBoosts`, `normalizeCampaign`, `searchWindow` and `rankedFacetValues`.
- Produces:
  - `boostFunction(weight: number): Record<string, unknown>`, returning `{ name: "campaign", type: "Rerank", params: { reranker: "boost", filter: campaignFilter(), weight } }`
  - `rankerParam(o: { mode: QueryMode; hybrid: boolean; fusion: Fusion; alpha: number; campaign: number | null }): Record<string, unknown>`
  - `effectiveGrouping(groupByBrand: boolean, campaign: number | null): { group: boolean; dropped: boolean }`
  - `pyRanker(o: { mode: QueryMode; hybrid: boolean; fusion: Fusion; alpha: number; campaign: number | null }): string | null`

- [ ] **Step 1: Write the failing tests.** Replace the `decayParam` block and the old `pyRanker` cases in `rest.test.ts`:

```ts
const W = { reranker: "weighted", weights: [0.6, 0.4], norm_score: true };
describe("rankerParam", () => {
  it("single field, no campaign: nothing", () =>
    expect(rankerParam({ mode: "search", hybrid: false, fusion: "weighted", alpha: 1, campaign: null })).toEqual({}));
  it("single field, ×1.0 tags only: nothing", () =>
    expect(rankerParam({ mode: "search", hybrid: false, fusion: "weighted", alpha: 0, campaign: 1 })).toEqual({}));
  it("single field ×1.2: functionScore [boost]", () =>
    expect(rankerParam({ mode: "search", hybrid: false, fusion: "weighted", alpha: 1, campaign: 1.2 }))
      .toEqual({ functionScore: { functions: [boostFunction(1.2)] } }));
  it("weighted hybrid, no campaign: the legacy rerank field", () =>
    expect(rankerParam({ mode: "search", hybrid: true, fusion: "weighted", alpha: 0.6, campaign: null }))
      .toEqual({ rerank: { strategy: "weighted", params: { weights: [0.6, 0.4], norm_score: true } } }));
  it("weighted hybrid ×1.2: fusion + boost in functionScore, and no rerank", () => {
    const p = rankerParam({ mode: "search", hybrid: true, fusion: "weighted", alpha: 0.6, campaign: 1.2 }) as any;
    expect(p.rerank).toBeUndefined();
    expect(p.functionScore.functions[0].params).toEqual(W);
    expect(p.functionScore.functions[1]).toEqual(boostFunction(1.2));
  });
  it("rrf hybrid ×1.5: [rrf k=60, boost]", () => {
    const p = rankerParam({ mode: "search", hybrid: true, fusion: "rrf", alpha: 0.6, campaign: 1.5 }) as any;
    expect(p.functionScore.functions[0].params).toEqual({ reranker: "rrf", k: 60 });
  });
  it("campaign is ignored outside search mode", () =>
    expect(rankerParam({ mode: "browse", hybrid: false, fusion: "weighted", alpha: 1, campaign: 1.5 })).toEqual({}));
});
describe("effectiveGrouping", () => {
  it("drops grouping when the campaign boosts (server refuses boost + group_by)", () =>
    expect(effectiveGrouping(true, 1.2)).toEqual({ group: false, dropped: true }));
  it("keeps grouping with a tag-only campaign", () =>
    expect(effectiveGrouping(true, 1)).toEqual({ group: true, dropped: false }));
});
describe("pyRanker", () => {
  it("renders fusion + boost as one FunctionScore", () => {
    const s = pyRanker({ mode: "search", hybrid: true, fusion: "weighted", alpha: 0.6, campaign: 1.2 })!;
    expect(s).toMatch(/^FunctionScore\(/);
    expect(s).toContain('"reranker": "weighted"');
    expect(s).toContain('"reranker": "boost"');
    expect(s).toContain('"weight": 1.2');
  });
  it("keeps WeightedRanker / RRFRanker(60) without a campaign", () => {
    expect(pyRanker({ mode: "search", hybrid: true, fusion: "rrf", alpha: 0.6, campaign: null })).toBe("RRFRanker(60)");
  });
  it("is null for single-field with no boost", () =>
    expect(pyRanker({ mode: "search", hybrid: false, fusion: "weighted", alpha: 1, campaign: 1 })).toBeNull());
});
```

- [ ] **Step 2: Run them to see them fail.** Run `npx vitest run functions/api/rest.test.ts`. Expected: FAIL (the functions are undefined).

- [ ] **Step 3: Implement the builders in `rest.ts`.**
  - `rankerParam` returns `{}` unless `mode === "search"`. Hybrid plus a boosting campaign requires `CAPS.boostWithWeightedFusion` or `CAPS.boostWithRrfFusion` for the chosen fusion. When the cap is false, fall back to the fusion alone.
  - Inside `functionScore`, the fusion function is `{ name: "fusion", type: "Rerank", params: W }` (or `{ reranker: "rrf", k: 60 }`).
  - `pyRanker` renders each function as `Function(name=…, function_type=FunctionType.RERANK, input_field_names=[], params={…})` inside `FunctionScore(functions=[…])`. Keep the existing `WeightedRanker(...)`/`RRFRanker(60)` strings when there's no boost.

- [ ] **Step 4: Rewire `runSearch` in `search.ts`.**
  - `const campaign = normalizeCampaign(body.campaign)`
  - `const win = searchWindow({ mode, sorted, campaignBoost: mode === "search" && campaignBoosts(campaign), offset, limit })`. This replaces `fetchLimit`/`fetchOffset`/both `subLimit`s, and `win.subLimit` feeds every sub-search.
  - `const { group, dropped } = effectiveGrouping(groupByBrand, campaign)`
  - Spread `rankerParam({...})` into all three search branches, in place of `decayParam` / `weightedRerank` / `rrfRerank`. The hybrid branch no longer spreads `rerank` itself.
  - Slice: `results = win.sliced ? (sorted ? applySort(pool, sort) : pool).slice(offset, offset + limit) : pool`. `total` is still set only when `sorted`.
  - When `win.facets`: `payload.facets = { ...rankedFacetValues(rows, FACET_DEPTH), depth: FACET_DEPTH }`. Tally `rows` in server order, before any `applySort`.
  - Debug:
    - `campaign` is set when `mode === "search" && campaign != null`, with `onPage = results.filter(isCampaignProduct).length` and `pageSize = limit`.
    - `groupingDropped = dropped || undefined`.
    - `candidates = win.fetchLimit` when sliced.
    - `ranker` comes from `pyRanker`.
  - `normalizeForKey`: replace `boost` with `campaign: normalizeCampaign(body.campaign)`. Update the `day` comment, since it now rolls only the date cutoffs.
  - Similar mode keeps its RRF `rerank` and doesn't read `campaign`.

- [ ] **Step 5: Run the tests.** Run `npm test && npm run typecheck`. Expected: PASS, with no remaining references to `decayParam`/`decaySpec`/`pyDecayFunction` (`grep -rn "decayParam\|decaySpec\|pyDecayFunction" functions src` prints nothing).

- [ ] **Step 6: Commit.** `git commit -m "feat(v3.0.6): campaign boost on every search path, fixed depth, top-100 facets in the search response"`

---

### Task 4: Campaign UI

**Files:**
- Modify: `src/lib/types.ts`: delete `Boost` and `SearchRequest.boost`
- Modify: `src/lib/config.ts`: delete `BOOST_OPTIONS` and its comment
- Modify: `src/components/SearchControls.tsx`: the Boost select becomes a Campaign select
- Modify: `src/App.tsx`: `boost` state becomes `campaign: number | null`; `boostDisabledReason` becomes `exclusivity()`
- Modify: `src/components/ProductCard.tsx` (and `ProductGrid.tsx`, to pass the prop): Sale tag
- Modify: `src/components/DiagnosticsPanel.tsx`: Campaign and Slots on sale rows

**Interfaces:**
- Consumes: `CAMPAIGN`, `CAMPAIGN_OPTIONS`, `isCampaignProduct` and `exclusivity` (Task 2); `SearchDebug.campaign` and `groupingDropped` (Task 3).
- Produces: the `SearchControls` props `campaign: number | null`, `onCampaign(w: number | null)`, `boostDisabledReason?: string` (disables only options with `value > 1`) and `groupDisabledReason?: string` (disables the One-per-brand toggle). The `ProductCard` prop is `campaignActive: boolean`.

- [ ] **Step 1: Swap the types and config.** Run `npm run typecheck`. Expected: FAIL at every `boost`/`Boost`/`BOOST_OPTIONS` use. That list is the task's worklist.
- [ ] **Step 2: Build the Campaign select from `CAMPAIGN_OPTIONS`**, with an `aria-label` of `"Campaign"` and `title` showing `CAMPAIGN.name`. A `null` value renders as `""`. Options above 1 get `disabled` when `boostDisabledReason` is set, and the toggle gets `disabled` + `title` from `groupDisabledReason`.
- [ ] **Step 3: Update `App.tsx`.**
  - `campaign` replaces `boost` in state, in the request spread (`...(rawQ !== "" ? { alpha, fusion, synonyms, groupByBrand, campaign } : {})`) and in both effect dependency lists.
  - Delete the old `hybrid`/`boostDisabledReason` block. Compute `const { groupDisabledReason, boostDisabledReason } = exclusivity(groupByBrand, campaign)` and pass both to both `SearchControls` instances.
  - Pass `campaignActive={showBlend && campaign != null}` down to the cards.
- [ ] **Step 4: Add the Sale tag to `ProductCard`.** When `campaignActive && isCampaignProduct(p)`, render a "Sale" pill styled apart from the accent "New" badge. It must not overlap the brand chip (top-left) or "New" (top-right). The builder picks the corner, for example bottom-left.
- [ ] **Step 5: Add the diagnostics rows.**
  - `Campaign` shows `—` when absent, `` `${name} · tag only` `` when the campaign isn't boosting, and `` `${name} ×${weight}` `` when it is.
  - `Slots on sale` shows `` `${onPage} of ${pageSize}` ``.
  - When `groupingDropped`, the `Group by` row reads `dropped: boost + group_by refused`.
- [ ] **Step 6: Run the checks.** Run `npm test && npm run typecheck && npm run build`. Expected: PASS.
- [ ] **Step 7: Commit.** `git commit -m "feat(v3.0.6): campaign select, Sale tags and diagnostics; remove decay boost UI"`

---

### Task 5: Search-mode facets on the client

**Files:**
- Modify: `src/App.tsx`: the facets effect (lines 105-125) and new `rankedFacets` state
- Modify: `src/components/FilterPanel.tsx`: new `ranked` prop; row building via `facetRows`
- Modify: `src/components/DiagnosticsPanel.tsx`: search-mode facet section text

**Interfaces:**
- Consumes: `SearchResponse.facets` (Task 3); `facetRows` (Task 2).
- Produces: the `FilterPanel` prop `ranked?: { brands: string[]; categories: string[] } | null`.

- [ ] **Step 1: Update the facets effect in `App.tsx`.**
  - When `committedQuery.trim() !== ""` (search mode), don't call `fetchFacets`. Set `liveFacets` to `null`, set `facetsDebugRef.current` to `undefined`, and return.
  - Browse keeps today's call. Similar mode is unchanged.
  - In the search effect's `.then`: when `res.mode === "search" && res.facets`, set `rankedFacets` to `res.facets`. When `res.mode !== "search"`, set it to `null`. A deep page (no `facets`) leaves the previous lists in place.
- [ ] **Step 2: Update `FilterPanel`.** Build brand and category rows with `facetRows({ ranked: ranked?.brands, live: live?.brands, fallback: facets.brands }, filters.brands ?? [])`, and the same for categories (selected is `[filters.category]` when set). Delete the inline `withSelected`. The "N in catalogue" line still renders only when `live` is set, which it never is in search mode. Pass `ranked={rankedFacets}` at both call sites in `App.tsx`.
- [ ] **Step 3: Update `DiagnosticsPanel`.** When `diag.response.mode === "search" && diag.response.facets`, the Facet aggregation section shows `Facets: top ${depth} of this search · no extra Milvus call` in place of the `client.query(...)` transcript.
- [ ] **Step 4: Run the checks.** Run `npm test && npm run typecheck && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(v3.0.6): search-mode facets from the search's own top 100; no /api/facets while searching"`

---

### Task 6: Docs and live verification

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Update `CLAUDE.md`.**
  - The cluster is on 3.0.6, upgraded 2026-11-26, and reports build 2026-11-23. The version is only readable over gRPC (`get_server_version(detail=True)`).
  - The Milvus 3.0 features list: the **Boost** bullet becomes **Campaign** (weights, the `[weighted|rrf, boost]` shapes, no `rerank` beside `functionScore`, exclusive with One-per-brand, the boost + decay `column not found` bug). The **Live catalogue count** bullet says that search mode takes facets from the top 100 of the search, with no `/api/facets` call, and browse stays exact.
  - Note under hybrid search: 100 candidates per arm in search mode.
  - Drop the "prefix ORDER BY returns partial counts" ⚠️ paragraph's present tense. It's fixed in 3.0.4 and kept as history.
  - The "Not available" list loses nothing and gains "decay + boost in one `functionScore`".
- [ ] **Step 2: Run the dev server.** Run `export CLOUDFLARE_ACCOUNT_ID=88729be0c36b22faf8073deca088968c && npm run dev` (in the background), then open http://localhost:5173. This needs `wrangler login`.
- [ ] **Step 3: Live check.** Search "wireless headphones" at Keyword (α=0), Semantic (α=1), weighted 0.6 and RRF, each at Off / ×1.0 / ×1.2 / ×1.5. Expected each time:
  - one `/api/search` request and **no** `/api/facets` request (network panel);
  - `debug.ranker` shows the expected shape;
  - Sale tags appear from ×1.0 on;
  - Slots on sale doesn't decrease as the weight rises;
  - One-per-brand is disabled above ×1.0.
  Then clear the query (browse). Expected: `/api/facets` fires and the counts return.
- [ ] **Step 4: Commit.** `git commit -m "docs: campaign boost and search-mode facets on Milvus 3.0.6"`
