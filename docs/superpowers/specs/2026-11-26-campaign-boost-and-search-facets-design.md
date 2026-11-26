# Campaign boost, fixed candidate depth, and search facets from the same call

Branch `milvus-3.0.6`, off `main`. Cluster `in01-014c1622b934b1b`, upgraded 2026-11-26 to the
build reporting `build_time 2026-11-23` (Milvus 3.0.6 by the upgrade record; REST v2 has no
version endpoint).

## Intent

Make the demo use native Milvus features wherever possible, with **one Milvus request per
search objective**, and show **merchandising** as a selling point. Modash is the reference
customer: it wants to move queries from Elasticsearch to Milvus without side calls. The
design follows two slides from the "Vector Search in Production" talk
(`~/Projects/presentations/builder/talks/vector-search-production/slides.md`):

- **B5 "Be mindful of merchandisers!"**: a campaign is a ranking rule. Campaign products
  get their score multiplied by a weight. Show the business the trade-off and let them pick
  the weight. Fix the candidate depth (about 200), or reach moves with the segment layout.
- **B2c "Build search facets from the top results"**: searching, count the top 100 and hide
  the numbers. Browsing, count exactly.
- **Hybrid ladder ("Tune hybrid on your own searches")**: 100 candidates per arm lets RRF see
  agreement below the page.

## Goals

1. A **campaign boost** replaces the decay Boost select. It works in one call on every search
   path: dense, BM25, weighted hybrid and RRF hybrid.
2. **Fixed candidate depth**: 100 per arm for hybrid, about 200 candidates whenever the
   campaign boosts.
3. **Search-mode facets come from the search's own top 100**, so `/api/facets` is not called
   while searching. Browse keeps exact counts.

## Non-goals

- Function Chain. It works on this build (verified below) but is mutually exclusive with
  `functionScore`, so it can't carry the campaign boost. It's a later step.
- Consolidating the browse-mode facet calls (count + bounds + categories into one grouped
  `main_category` query). It's a possible follow-up, not in this change.
- "More like this" by `ids` (one call, text only). It's a possible follow-up. Hybrid
  sub-searches have no `ids` field, so the text+image blend stays at two calls.
- Any data or schema change. The campaign is a filter over existing `store` values.

## Anti-goals

- Hiding a server limitation behind client-side emulation. Where the server refuses a
  combination (campaign + One-per-brand), the UI says so. It does not fake it.
- Facet numbers in search mode. Top-100 tallies are not totals, so they are not shown.

## Verified facts (read-only probes, 2026-11-26, upgraded cluster)

| Shape | Result |
|---|---|
| `entities/search` + `functionScore.functions:[{type:"Rerank", params:{reranker:"boost", filter, weight}}]` | works, dense and BM25 |
| two boost functions in one `functionScore` | works (scores multiply); `params.boost_mode:"sum"` switches to additive |
| `entities/hybrid_search` + `functionScore.functions:[{reranker:"weighted",weights,norm_score}, boost]` | works: fusion + campaign in one call |
| `entities/hybrid_search` + `functionScore.functions:[{reranker:"rrf",k:60}, boost]` | works. At ×1.2, 4 of the top 10 were campaign brands, against 0 without it |
| `rerank` + `functionScore` boost on the same hybrid request | refused: `rerankMeta is nil` |
| boost in a hybrid **sub-search's** `functionScore` | silently ignored, results identical |
| boost + `groupingField` | refused: `don't support use segment scorer with group_by` |
| boost + decay in one `functionScore` | fails: `Map failed: column "price" not found` (the bug from the Modash smoke tests, still present) |
| two decays in one `functionScore` | refused: `only supports one rerank function` |
| boost with a 10-candidate window | no visible effect: only the returned candidates are rescored |
| `probe:v3` after the upgrade | 56 of 57 rows unchanged; "ORDER BY a PREFIX of the group key" is now exact (11/11/11), the milvus#52067 fix in 3.0.4 |

## Approaches considered

For what happens to the existing decay boosts (cheaper / better rated / popular):

- **A. Drop them; the campaign becomes the only merchandising control.** *Chosen.* Decay is
  the part that can't share a call with a boost, and the Sort control already covers
  "cheaper".
- B. Keep both, mutually exclusive. More to demo, but decay still works only at α=0/1, and the
  UI has to explain why.
- C. Move decay to Function Chain (works on every blend), exclusive with the campaign behind a
  mode switch. More UI, and the boost story is split across two mechanisms.

## Design

### Campaign boost

- **Contract.** `SearchRequest.boost` is replaced by `SearchRequest.campaign?: number | null`,
  the campaign weight. `null` or absent means off. The client sends a weight only. The brand
  list lives in shared config (`src/lib/config.ts`, `CAMPAIGN`), so the client can't inject a
  filter.
- **Campaign definition.** A named preset (for example "Black Friday sale") with a fixed list of
  `store` values. *Builder's call:* pick roughly 20–40 brands that turn up on common queries
  (from the top brands in `public/facets.json`). Too few and a campaign product rarely
  reaches a page; too many and every slot is on sale. Build the filter as
  `store in [...]` with `esc()` per value.
- **UI.** The Boost select becomes a Campaign select: `Off` / `×1.0 (tag only)` / `×1.1` /
  `×1.2` / `×1.5`. ×1.0 tags campaign products without boosting them, which is B5's "no boost"
  baseline. Campaign products get a **Sale** tag on their card whenever the campaign isn't
  `Off`. It shows in search mode only, like the other search controls.
- **Wire shapes** (gate each one through `CAPS` in `rest.ts`, change there only):
  - α=1 dense, α=0 BM25: `functionScore: { functions: [boost] }`.
  - weighted hybrid: `functionScore: { functions: [weightedFn(α), boost] }`, with **no**
    `rerank` field (the server refuses both together).
  - RRF hybrid: `functionScore: { functions: [rrfFn(60), boost] }`, with no `rerank`.
  - weight ×1.0 or `Off`: no `functionScore`. The request is identical to today's
    no-boost request.
- **Exclusivity with One-per-brand.** The server refuses boost + `groupingField`. When a
  campaign weight above 1.0 is set, One-per-brand is disabled with a reason tooltip (and the
  reverse), replacing today's `boostDisabledReason`. The proxy enforces the same rule. A
  request carrying both drops the grouping and says so in `debug`.
- **Diagnostics.** The Ranker row renders the real combination, for example
  `FunctionScore([WeightedRanker(0.6, 0.4, norm_score=True), Boost(store in campaign, ×1.2)])`.
  Add a row for **slots on sale**: the number of campaign products on this page out of the
  page size, as in B5.
- **Removed.** `Boost`, `BOOST_OPTIONS`, `decaySpec`, `decayParam`, `pyDecayFunction`, the
  α=0/1 boost gate, and `CAPS.decayStacksWithFusion`'s use in `search.ts`. Keep the decay
  probe rows in `probe:v3` as documentation. Only the app stops using decay.

### Fixed candidate depth

- **Hybrid sub-search depth** = `max(100, offset + limit)`, capped at `MAX_LIMIT`. Today it's
  `offset + limit`, about 24.
- **Campaign on (weight above 1.0)**: fetch a window of `max(200, offset + limit)` from offset 0,
  let Milvus rescore it, and slice the page in the proxy. Pages are then stable slices of
  one boosted ordering, not separately rescored windows. This reuses the existing over-fetch
  and slice path.
- `POOL_SIZE` (250) already exceeds both depths, so the scalar-sort pool path is unchanged.

### Search-mode facets from the same call

- In **search mode**, the search fetches at least its top 100 (see depth above; with the
  campaign off, fetch `max(100, offset + limit)` from offset 0 and slice). The proxy tallies
  `store` and `categories` over the **first 100 rows of the ranked result** and returns them
  on `SearchResponse` as ranked value lists with no counts, for example
  `facets: { brands: string[], categories: string[], depth: 100 }`. Reuse
  `src/lib/facetCounts.ts` for the tally.
- **Client.** In search mode, `App.tsx` doesn't call `/api/facets`. FilterPanel renders
  brands and categories from `response.facets` with no counts, drops the "N in catalogue
  matching your search" line, and uses the static price bounds. Standard faceting still
  matters: a brand or category the shopper has already selected stays visible and selected
  even if it isn't in the top 100.
- **Browse mode** keeps `/api/facets` and its exact counts unchanged. **Similar mode** is
  unchanged (no facets call today).
- **Diagnostics.** The Facet aggregation section says, in search mode, "from the top 100 of
  this search (no extra Milvus call)" instead of the four `client.query(...)` calls.

### CAPS and probe

- Add `CAPS` entries with probe rows behind them: `boostReranker` (exists),
  `boostWithWeightedFusion: true`, `boostWithRrfFusion: true`, `boostWithGroupBy: false`,
  `boostWithRerankField: false`.
- Flip `aggregationPrefixOrderExact` to `true`, from the post-upgrade probe. Keep
  `facetGroupByParam`'s single-field rule anyway: it's still the simplest safe shape.
- Add the probe rows to `scripts/probe-v3.mjs` (section 7, boost on hybrid and with
  group-by). Each row needs an observable-effect check, not "the call succeeded". Use a query
  and campaign whose window demonstrably contains campaign products, so a reorder is visible.
- Update the `rest.ts` header to record the re-verification against the 2026-11-23 build.

### Docs

`CLAUDE.md`: the Boost bullet in "Milvus 3.0 features" becomes the Campaign bullet. Also
update the facets description (search mode from the top 100, browse exact), the
hybrid-depth note, and the record that the cluster is now on 3.0.6.

## Testing

- Unit (vitest): the campaign filter builder (escaping, stable order), the ranker and wire
  builder for all four paths plus Off/×1.0, the One-per-brand exclusivity rule, and the
  top-100 tally (ordering, ties, a selected brand kept).
- `npm run probe:v3`: the new rows pass on the live cluster.
- Live check through `npm run dev`. "wireless headphones" at α=0, α=1, weighted 0.6 and RRF,
  each at Off / ×1.0 / ×1.2 / ×1.5: one `/api/search` request per change, no `/api/facets`
  request in search mode, and Sale tags plus slots-on-sale moving with the weight.

## Left to the builder

- The exact campaign brand list and its display name.
- The exact UI for the slots-on-sale figure (diagnostics row or results header).
- The wording of the disabled-reason tooltips.
