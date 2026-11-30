# vdb-ecom — vector-search e-commerce demo

Minimalist Amazon-style product search UI over an existing Zilliz Cloud (Milvus)
collection. Static React SPA on **Cloudflare Pages** + a same-origin **Pages Function**
proxy that embeds the query via **Workers AI** and searches Zilliz. The browser never
sees the DB key and never calls Zilliz directly.

## Commands
- `npm run dev` — full-stack local dev (`scripts/dev.mjs`): **Vite is the front door**
  (HMR, http://localhost:5173) and proxies `/api` to a `wrangler pages dev` Functions backend
  (http://localhost:8788) that holds the AI binding + secrets. Open the **:5173** URL. Needs
  `.dev.vars` (see below) + `wrangler login`. (Why a launcher, not `pages dev -- vite`: current
  wrangler rejects a proxy *command* when the config sets `pages_build_output_dir` — which
  `pages deploy` needs to apply the `[ai]` binding — so we run wrangler in directory mode and
  let Vite proxy to it; see `vite.config.ts`.)
- `npm run dev:vite` — UI only on :5173 (no backend, so `/api` calls fail).
- `npm run build` — `vite build` → `dist/`.
- `npm run build:facets` — regenerate `public/facets.json` (the brand/category lists shown
  before the first `/api/facets` response; live counts replace them once a query/filter runs).
- `npm run load:v3` — `.venv/bin/python scripts/load_v3.py`: (re)builds `amazon_reviews_v3` on
  the dedicated Milvus 3.0 cluster from the lab parquet. `--drop` recreates; `--schema-only`
  prints the schema without touching data; `--limit N` for a small validation run; `--reanchor`
  re-upserts `first_seen` only (see the 30-day trap below). Reads `ZILLIZ_ENDPOINT` +
  `ZILLIZ_WRITE_TOKEN` (data-admin key) from `.dev.vars`, never a Pages secret. Needs the venv:
  `uv venv --python 3.13 .venv && uv pip install -r scripts/requirements-v3.txt` (gitignored).
- `npm run probe:v3` — `scripts/probe-v3.mjs`: read-only REST v2 capability probe against the
  live cluster; its PASS/FAIL table is the source for `functions/api/rest.ts`
  (`REST_NAMES`/`CAPS`) and the design spec's "Verified facts" section.
- `npm test` — `vitest run` (`src/lib/filter.test.ts`, `src/lib/highlight.test.ts`). Also
  `.venv/bin/python -m pytest scripts/test_synth.py` for the synthetic-column generator.
- `npm run typecheck` — `tsc --noEmit`.
- `npm run deploy` — build + `wrangler pages deploy dist` (preview, named after git branch).
- `npm run deploy:prod` — build + deploy to production (`--branch main` → `vdb-ecom.pages.dev`).

## Secrets / config
- Local: `.dev.vars` (gitignored) with `ZILLIZ_ENDPOINT`, `ZILLIZ_TOKEN`. Template in
  `.dev.vars.example`.
- Prod: the Pages project must exist first (`wrangler pages project create vdb-ecom
  --production-branch main`), then `wrangler pages secret put ZILLIZ_ENDPOINT` / `... TOKEN`.
- Secrets are **per-environment**: `secret put` targets production only on wrangler 4.101; preview
  secrets go through the Pages API (see "Preview secrets" below). Changes apply only to the *next* deploy. Preview URL is
  `<branch>.vdb-ecom.pages.dev`; production is `vdb-ecom.pages.dev`.
- Workers AI: `[ai]` binding `AI` in `wrangler.toml`. The binding proxies to real Workers
  AI **even in local dev** (incurs charges).
- **Both environments** (production and preview) point `ZILLIZ_ENDPOINT`/`ZILLIZ_TOKEN` at the
  dedicated Milvus 3.0-compatible cluster hosting `amazon_reviews_v3` (Milvus 3.0 merged to
  `main` 2026-10-05, PR #2). The old 2.x serverless cluster is retired. Preview secrets are shared
  across *all* preview branches. The loader uses a separate `ZILLIZ_WRITE_TOKEN` (data-admin
  key, `.dev.vars` only, never a Pages secret). The app's own `ZILLIZ_TOKEN` stays read-only
  (Search/Query/Describe).
- ⚠️ **Symptom of a wrong-cluster secret:** `can't find collection[database=db_…][collection=amazon_reviews_v3]`.
  A `db_<hex>` database name means the request reached a *serverless* cluster. The dedicated
  cluster uses `default`. Check that environment's secrets, then redeploy (secrets only apply to
  the next deploy).

- **Preview secrets on wrangler 4.101:** `wrangler pages secret put` has no `--environment`
  flag (it only writes production), so preview-environment secrets are set with the Pages API
  that wrangler itself uses: `PATCH https://api.cloudflare.com/client/v4/accounts/<account>/pages/projects/vdb-ecom`
  with `{"deployment_configs":{"preview":{"env_vars":{"ZILLIZ_ENDPOINT":{"type":"secret_text","value":…},"ZILLIZ_TOKEN":{…}}}}}`
  and the OAuth token from `~/Library/Preferences/.wrangler/config/default.toml` (done
  2026-09-04). Secrets apply to the *next* deploy. The Pages project lives in the **Loxima**
  account (`88729be0c36b22faf8073deca088968c`); with several accounts on the login, export
  `CLOUDFLARE_ACCOUNT_ID` before `npm run dev`/`npm run deploy` or wrangler refuses to pick one.

## Collection — `amazon_reviews_v3` (dedicated Milvus 3.0 cluster, AWS eu-west-1)
The app runs against a **dedicated** Milvus 3.0-compatible Zilliz Cloud cluster
(`in01-…:19530`, REST v2 at that endpoint). It replaced the earlier 2.x serverless cluster. The
cluster also holds an unrelated older `amazon_reviews` collection; the app must
never touch it.

PK `parent_asin` (VARCHAR). Scalars: `title`, `store` (brand), `main_category`, `image_url`,
`categories` (ARRAY<VARCHAR>), `price`/`average_rating` (DOUBLE), `rating_number` (INT64).
`text_snippet` (`enable_analyzer` + `enable_match`, English chain: standard tokenizer →
lowercase → asciifolding → english stemmer → english stop) feeds the `text_snippet_bm25` BM25
**function** → `text_sparse`. A second analyzed copy, `text_syn` (same text, same chain plus a
synonym filter — rules in `scripts/synonyms.txt` — inserted just before the stemmer), feeds
`text_syn_bm25` → `text_syn_sparse`; this is what the **Synonyms** toggle switches between.
`first_seen` (TIMESTAMPTZ, synthetic, seeded by PK, 20% within the trailing 30 days, anchored at
load time — **no index is possible** on this type) drives "Listed within". `store_city`
(VARCHAR) + `store_location` (GEOMETRY, RTREE index; synthetic, seeded by `store` from a shared
40-city table — `scripts/synth.py` / `src/lib/cities.ts`) drive "Ships from". Vectors
`text_vec`/`image_vec` (1024-d, COSINE) use **IVF_RABITQ** (nlist 1024, refine SQ8). INVERTED
indexes on `main_category`/`store`/`price`/`average_rating`/`rating_number`.

97,894 rows loaded from the lab parquet (`~/Projects/milvus_es_lab/data/amazon_reviews.parquet`,
sourced from HF `simonhearne/milvus-es-live-data`) via `npm run load:v3`
(`scripts/load_v3.py`, pymilvus ≥3.0) — no re-embedding; `text_vec`/`image_vec` come straight
from the parquet. **Do NOT create this collection by hand** — the loader is the only writer.

⚠️ **30-day trap:** `first_seen` is anchored at load time. If the collection was loaded more
than 30 days before a demo, "Listed within 30 days" returns nothing — run
`npm run load:v3 -- --reanchor` (re-upserts `first_seen` only) beforehand.

⚠️ **Data note:** unlike the 2.x collection, this data has **no `-1` price sentinels** (min
$0.0099, no nulls). `hasPrice()` and the `price > 0` clause are kept anyway (harmless, keeps
the diff focused).

## STEP 0 findings (verified live on the 3.0 cluster)
- Embedding dim **1024** and the Workers AI response shape (`{ shape, data }`) are unchanged.
- Query-embedding parity between Workers AI (`@cf/qwen/qwen3-embedding-0.6b`) and the parquet's
  stored `text_vec`/`image_vec` (produced by the same Qwen3-Embedding-0.6B / SigLIP pipeline)
  must be confirmed on this cluster before trusting search: `wrangler login`, `npm run dev`,
  then six `POST /api/search` calls with exact product titles at `alpha: 1`, expecting the seed
  product at rank 1.
- Core REST v2 shapes (`entities/search`, `entities/query`, `Authorization: Bearer`) are
  unchanged. Caps differ from the 2.x serverless cluster: `limit` up to **16384** is accepted
  here, `limit + offset ≤ 16384` still holds — the proxy keeps its existing clamps regardless.
- The full parameter-level capability survey (`order_by`, aggregation, phrase match, grouping,
  decay rerank, GEOMETRY, `indexes/describe`, highlighting, …) lives in
  `functions/api/rest.ts` (`REST_NAMES`/`CAPS` — "change here, nowhere else") and is produced by
  `npm run probe:v3`, not repeated here. See "Milvus 3.0 features" below for what it means for
  the app.
- ⚠️ **The cluster gets upgraded under us — re-run `npm run probe:v3` before trusting `CAPS`.**
  Between 2026-09-03 and 2026-09-15 it moved to a v3.0.1-class build, which turned three
  `false`s true: query-path GROUP BY, search-side `orderByFields`, and descending `order_by`
  (milvus-io/milvus#52071 → #52118, cherry-picked to the 3.0 branch 2026-08-03, released in
  v3.0.1 on 2026-09-09). On 2026-11-26 it was upgraded to **3.0.6** (build_time 2026-11-23),
  which made prefix-ordered grouped counts exact (#54393, 3.0.4) and let a boost share
  `functionScore` with the fusion (probe 7b). A stale `false` costs a feature silently —
  nothing fails, the app just keeps its fallback. There is no version endpoint over REST v2
  (gRPC `get_server_version(detail=True)` gives only "Compatible with Milvus 3.0" + a build
  time); the probe is the test.

## Layout
- `functions/api/search.ts` — proxy: `POST /api/search` (search when `q` — tunable hybrid
  dense+BM25 blend, see below; "More like this" similarity when `similarTo`; scalar browse
  otherwise). `understandQuery()` runs NL query understanding; `compileFilter()` builds the
  Milvus expr (escaped); `applySort()` reorders the retrieved window. Response includes
  `parsed` (interpretation) and a `debug` block (compiled filter, embed dim, blend
  strategy/α, timing breakdown) consumed by the diagnostics panel.
- `functions/api/rest.ts` — single source of truth for verified Milvus 3.0 REST v2 parameter
  names and instance capabilities (`REST_NAMES`, `CAPS`), populated by `npm run probe:v3`.
  "Change here, nowhere else" — `search.ts`/`facets.ts` gate every 3.0-only request fragment
  through this file, so the diagnostics transcript can never claim a parameter the request
  didn't actually carry.
- `functions/api/facets.ts` — proxy: `POST /api/facets`, scoped to the current filters (+
  `TEXT_MATCH` once a query is committed). `count(*)` and `min/max(price)` are scalar
  aggregations (two `entities/query` calls — a *global* `count(*)` can't share one).
  **Per-brand counts** are a native GROUP BY (`groupByFields:["store"]` + `count(*)` in
  `outputFields`) — exact over the whole matching set, paged by `store > last` under an
  ascending `orderByFields` because `store` has ~24k distinct values and one window holds
  16,384 buckets. **Per-category counts** are still tallied in the proxy
  (`src/lib/facetCounts.ts`): `categories` is ARRAY<VARCHAR> and group-by rejects ARRAY keys,
  so the matching rows' `categories` are fetched PK-ordered, max 2 pages of 16,384. Both
  halves share `pageByKey()`. Standard faceting: brand counts ignore the brand filter,
  category counts ignore the category filter. Returns `{ total, priceMin, priceMax, brands,
  categories, exact, sampled }`; `exact: false` means only the **category** counts were
  truncated past 32,768 rows — brand counts are never approximate. `public/facets.json` is
  only the pre-response fallback list. **Browse mode only**: in search mode the client never
  calls it — `/api/search` returns brand/category values from its own top 100 (see below).
- `functions/api/window.ts` — `searchWindow()`: how deep each request fetches and whether
  the proxy slices the page. Search mode fetches from offset 0: top 100 (facet depth, and 100
  per hybrid arm), 200 with a boosting campaign, through `offset+limit` beyond that, native
  offset paging past `MAX_LIMIT` (1024, no facets then). Browse/similar page natively;
  scalar sorts keep the `POOL_SIZE` pool.
- `src/lib/campaign.ts` — the merchandising campaign ("Black Friday sale", 31 brands, ~6.9%
  of the catalogue), the allowed weights, the `store in [...]` boost filter, and the
  One-per-brand exclusivity rule. Shared by proxy and UI; the browser sends only a weight.
- `src/lib/filter.ts` — `compileFilter()` (shared by `search.ts` and `facets.ts`,
  unit-tested): price/rating/reviews/brand/category, plus `PHRASE_MATCH`, the `first_seen`
  date cutoff (`dateCutoffIso`, floored to UTC midnight so the cache key stays stable within a
  day), and `st_dwithin` geo. `extractPhrase()` pulls a `"quoted phrase"` out of the raw query
  before it reaches query understanding.
- `src/lib/highlight.ts` — `daysSince()`, gating the "New" badge (`first_seen` within
  `NEW_BADGE_DAYS`). This build has no server-side highlighter (see "Milvus 3.0 features"
  below), so there's no snippet-marking helper here.
- `src/lib/cities.ts` — the 40-city `{name, lon, lat}` table (kept in sync with
  `scripts/synth.py`), resolving `Filters.near.city` for `st_dwithin`.
- `src/components/SearchControls.tsx` — Fusion (Weighted/RRF) segmented control, Synonyms and
  One-per-brand toggles, Campaign select. Search-mode only, alongside the blend slider.
- `src/components/DiagnosticsPanel.tsx` — collapsible panel beneath the results showing the
  query, compiled filter, window, latency (client round-trip + server understand/embed/
  zilliz), and raw results JSON, plus server-side sort / group-by / ranker /
  sparse field / vector index / campaign / slots-on-sale rows and a "Facet aggregation"
  section (browse: the four `client.query(...)` calls behind `/api/facets`; search: "top 100
  of this search · no extra Milvus call"). No tokens row (`run_analyzer` is unavailable over
  REST v2 here).
- `src/components/InterpretationNote.tsx` — shows how a NL query was interpreted (cleaned
  text + implied-filter chips), dismissible.
- `src/App.tsx` — state container: submit-driven search, filters/sort/pagination, drawer,
  adopting the proxy's interpretation.
- `src/components/SimilarNote.tsx` — banner shown in "More like this" mode (names the seed
  product, offers an exit ×).
- `src/lib/searchClient.ts` — single front-end DB seam (all DB access via `/api/search`;
  "More like this" reuses it with `similarTo`).
- `src/lib/types.ts` — shared request/response contract (imported by both sides).
- `scripts/build-facets.mjs` → `public/facets.json` (top brands/categories/price bounds).
- `src/components/` — Header (search + Search button + blend slider + sort), BlendSlider
  (the dense↔keyword relevance slider), FilterPanel, ProductGrid/Card, Pagination, Stars,
  States, icons.

## Hybrid search (dense + BM25)
Query search blends **dense** vector relevance (`text_vec`) with **BM25 lexical** scoring
(`text_sparse`), controlled by a single weight **α ∈ [0,1] = dense/semantic weight**
(`DEFAULT_HYBRID_ALPHA = 0.6` in `src/lib/config.ts`, shared client/server; sent as
`SearchRequest.alpha`). The proxy dispatches on α (clamped) in the search branch:
- **α ≥ 1** → pure dense `entities/search` on `text_vec` (embedded cleaned query).
- **α ≤ 0** → pure BM25 `entities/search` on `text_sparse` with `data:[cleanedQuery]` (raw
  text; Milvus applies the analyzer + BM25 function). **Skips the embedding call** entirely.
- **0 < α < 1** → `entities/hybrid_search`: dense sub-search **first** + sparse sub-search,
  `rerank:{strategy:"weighted",params:{weights:[α,1−α],norm_score:true}}`. `norm_score:true`
  is load-bearing — without it raw BM25 (~9.6) swamps cosine (~1) and the weights aren't
  linear. Sub-search order is positional: dense first so `weights[0]=α` applies to it.
  Each sub-search fetches at least **100 candidates** (`HYBRID_ARM_DEPTH`), so RRF/weighted
  fusion can see agreement below the page.

The compiled `filter` applies to every branch/sub-search; the POOL_SIZE over-fetch→sort→slice
path is unchanged (the blended set is the candidate pool). UI: `BlendSlider` (labels
Keyword↔Semantic) shows **only in search mode** (a committed query, not browse/similar) — on
desktop beside Sort, on mobile in the filter drawer. α persists across queries / "More like
this" / clear (a global preference). Changing α refetches + resets to page 0 but does **not**
re-run query understanding (query text is unchanged). `debug.strategy`/`debug.alpha` surface
the resolved blend. NB: "More like this" keeps its own separate `text_vec + image_vec` RRF
blend (below) — α does not apply there.

Milvus 3.0 adds two more search-mode knobs on top of the α dispatch above: **Fusion**
(Weighted, using α as above, or **weighted RRF** — `rerank:{strategy:"rrf",params:{k:60,
weights:[α,1−α]}}`, dense first; the same slider sets the path weights, with its own state
defaulting to **50:50** (`DEFAULT_RRF_ALPHA`), which ranks exactly like classic RRF. Weighted
RRF needs Milvus 3.0.1+ — older builds silently ignore `weights` — so it is gated by
`CAPS.rrfWeights`, probe 7c) and **Synonyms** (default on: BM25 sub-searches run against
`text_syn_sparse`; off switches to plain `text_sparse`). See "Milvus 3.0 features" below for
how the **Campaign** boost rides alongside fusion.

## Query understanding
NL queries like "remote control under $10" are parsed by the proxy via Workers AI JSON mode
(`@cf/meta/llama-4-scout-17b-16e-instruct`, `response_format: json_schema`) into a cleaned
query (embedded) + implied numeric filters (price/rating/reviews, incl. ranges). Scope is
intentionally numeric only — brand/category stay on the manual controls (extracting them needs
facet lists in-prompt and risks hallucination). `backstopFilters()` is a deterministic regex
that fills any explicit `$N` / `N star` / `N reviews` the model misses (and recovers filters
if the LLM call fails). Before the LLM call, a deterministic pass (`extractPhrase()` in `src/lib/filter.ts`) pulls a
`"quoted phrase"` out of the raw query into `Filters.phrase` and strips the quote marks from the
text the model sees; the phrase words stay in the cleaned text (still relevant to embedding and
BM25). Search is **submit-driven** (Enter or the Search button), not
as-you-type: typing updates `query`; submit sets `committedQuery`, which drives the fetch.
Submitting a *new* query text clears the filter rail first (fresh slate, so the prior query's
implied filters don't leak in); re-submitting the same text keeps filters. Filters/sort/
pagination still auto-apply without a submit. The client sends `understand: true` only when the
committed query *text* changes (not on filter/sort/page changes), adopts the cleaned query
into the box + committed query, and merges implied filters into the rail. Best-effort: on LLM
failure the backstop + raw query are used.

Model notes (Workers AI, as of 2026-06): Llama 4 Scout is correct on ranges/multi-constraint
at ~0.6-1s. AVOID: `llama-3.1-8b-instruct`/`-fast`, `llama-3-8b-instruct`,
`hermes-2-pro-mistral-7b`, `mistral-7b` (deprecated 2026-05-30); `llama-3.3-70b-instruct-fp8-fast`
(correct but ~60s); `gemma-3-12b-it` / `mistral-small-3.1-24b` (dropped constraints on ranges).

## More like this (similar products)
A third query type alongside search/browse. Clicking the hover-revealed "More like this"
button on any `ProductCard` runs a similarity search **seeded by that product's stored
vectors** — no browser embedding. The proxy: (1) reads the seed's `text_vec` + `image_vec`
by PK via `entities/query` (`outputFields:["text_vec","image_vec"]` — vectors *are*
retrievable), (2) runs `entities/hybrid_search` with two sub-searches (one per
field) blended by **RRF** (`rerank:{strategy:"rrf",params:{k:60}}`), excluding the seed
(`parent_asin != "<id>"`) and folding in any manual filters. Score field is the RRF
`distance`. If the seed has no `image_vec`, it degrades to a single `text_vec`
`entities/search`. Driven by `SearchRequest.similarTo` (a `parent_asin`); `mode:"similar"`.
Client (`App.tsx`): clicking sets `similarTo` (the whole `Product`, for the banner title) and
starts a **fresh slate** (clears query text + filters, like a new query); a typed search or the
banner × exits similar mode. Reuses the whole fetch effect, grid, sort, filters, pagination,
and diagnostics. The proxy's clamps still apply (per-call `limit ≤ 1024`, `offset+limit ≤ 16384`).
The search-mode controls (Fusion/Synonyms/One-per-brand/Campaign) are hidden here and don't
apply — "More like this" keeps its own fixed RRF blend.

## Milvus 3.0 features
One UI control per verified REST v2 capability. `functions/api/rest.ts`'s `CAPS` gates every
one of these — a `false` there means the app never sends that parameter, not "sends it and
hopes":

- **Exact phrase** — `"quoted phrases"` in the query become
  `PHRASE_MATCH(text_snippet, "…", 2)`, extracted before query understanding sees the text;
  shown as a chip in the interpretation note.
- **Listed within** (Any / 30 / 90 / 365 days) — `first_seen > ISO '<UTC-midnight cutoff>'`.
  **Newest** sort is a client-side pool sort (`applySort` over the over-fetched `POOL_SIZE`
  candidates), not native — TIMESTAMPTZ accepts no server-side order. "New" badge ≤30 days.
- **Ships from within N km of `<city>`** — `st_dwithin(store_location, 'POINT (lon lat)',
  N*1000)` against the 40-city table; cards show "Ships from {store_city}".
- **Synonyms** toggle — swaps the BM25 sparse field between `text_syn_sparse` and
  `text_sparse`.
- **Fusion**: Weighted / RRF — weighted RRF `rerank:{strategy:"rrf",params:{k:60,weights:[α,1−α]}}`
  vs. the existing weighted blend. Under RRF the slider sets the path weights (its own value,
  default 50:50; label "RRF 50:50"). "More like this" keeps classic, unweighted RRF.
- **One per brand** — `groupingField:"store", groupSize:1`; works on both plain search and
  hybrid search.
- **Campaign** (merchandising): Off / ×1.0 (tag only) / ×1.1 / ×1.2 / ×1.5 — a `functionScore`
  **boost** (`type:"Rerank"`, `params:{reranker:"boost", filter:"store in [...]", weight}`)
  over the 31-brand campaign in `src/lib/campaign.ts`; promoted cards get a **Sale** tag and
  diagnostics shows slots on sale. **One call on every path**: single-field search carries
  `functionScore:[boost]`; hybrid carries `functionScore:[{reranker:"weighted"|"rrf",…}, boost]`
  and **no `rerank` field** (the server refuses both: "rerankMeta is nil"). `rankerParam()` in
  `rest.ts` is the one place this is decided. **Exclusive with One per brand** (boost +
  `groupingField` is refused) — the UI disables the other control and the proxy drops the
  grouping (`debug.groupingDropped`). With the boost on, the window is 200 from offset 0 and
  pages are slices of one boosted ordering (a boost only rescores the candidates it is handed).
  The decay boosts (cheaper/rated/popular) were removed: decay + boost in one `functionScore`
  fails (`Map failed: column "price" not found`, the bug from the Modash smoke tests), only one
  decay is allowed per request, and decay rejects TIMESTAMPTZ.
- **Search-mode facets** — the search's own top 100 rows, tallied in the proxy
  (`rankedFacetValues`) and returned on `SearchResponse.facets`: brand/category values with
  **no counts** (a count of 100 results is not a total). No `/api/facets` call while
  searching, so a search is one Milvus request. Deep pages past 1024 carry no facets.
- **Browse-mode catalogue count, price bounds and per-brand/category counts** (`/api/facets`) —
  `count(*)` and `min(price)`/`max(price)` are scalar aggregation calls (a global `count(*)`
  can't be combined with others; a *grouped* one can). **Brand counts are a native GROUP BY**
  (`groupByFields` on `entities/query`, added to REST v2 in milvus#52118 and released in
  v3.0.1) — exact over the whole matching set, bucket-paged by `store > last`. **Category
  counts stay fetch-and-count in the proxy**: group-by rejects ARRAY<VARCHAR> keys. Scoped to
  the current filters plus `TEXT_MATCH(text_snippet, q)` once a query is committed. Rail shows
  "N in catalogue matching your search", live price-slider bounds, a count beside every brand,
  and counts in the category dropdown; only the category counts can be labelled approximate.
  There is no ORDER BY on an aggregate yet, so the proxy ranks the buckets itself.
  History: before 3.0.4 a grouped query whose ORDER BY covered only a **prefix** of the group
  key returned silently **partial** counts once the limit truncated the bucket list
  (milvus-io/milvus#52067 item 2; 7 at limit 5, 10 at limit 50, the true 13 untruncated). Fixed
  by #54393 — the 2026-11-26 probe reads 11/11/11. `facetGroupByParam` still takes a *single*
  field paired with `facetOrderByParam` on that same field: exact on every build.
- **Sort** — native `orderByFields` (`"field"` / `"field:asc"` / `"field:desc"`) works on
  `entities/query` and `entities/search`, but only the **query** path sorts the whole filtered
  set; on search it reorders just the window it was handed, so it cannot paginate and is
  refused alongside a boost's `functionScore`. So **every browse sort except "newest" pushes
  down** (price both ways, rating, reviews — all whole-set, natively paginated); "newest" and
  every sort in search/similar mode keep the `POOL_SIZE` over-fetch → sort → slice path.
  `entities/hybrid_search` has no `orderByFields` in its request struct at all.
- **Vector index** — `indexes/describe` reports the live index type (`IVF_RABITQ`), shown in
  diagnostics.

**Not available over REST v2 on this cluster** (so not in the app): result highlighting (no
highlighter field on `entities/search`/`hybrid_search` — cards show the plain `text_snippet`;
`HL_OPEN`/`HL_CLOSE` sentinels are defined in `rest.ts` as a documented no-op for if a future
build gains one), GROUP BY on an ARRAY<VARCHAR> key (so category counts stay in the proxy),
`ORDER BY count(*)` on a grouped query, `order_by` on `entities/hybrid_search` or alongside a
`functionScore`, `run_analyzer` (no token preview in diagnostics), decay reranking or
`order_by` on TIMESTAMPTZ, a whole-set `order_by` on `entities/search`, decay + boost (or two
decays) in one `functionScore`, and a boost with `groupingField`.

Also present, not yet used: **Function Chain** (`functionChains` on `entities/search` and, since
3.0.3, `entities/hybrid_search`): `merge` (rrf/weighted/max/sum/avg) → `map` (`decay`,
`num_combine`, …) → `sort` → `limit`. Verified live 2026-11-26: stacked decays on any blend,
server-side sort on price/`rating_number`/**`first_seen`** with paging, and `decay` on
`first_seen` with a **microsecond** epoch origin. It is mutually exclusive with `functionScore`,
so it cannot carry the campaign boost — the candidate for moving the pool sort server-side.

Also present but deliberately unused: **`searchAggregation`** on `entities/search` (buckets
with per-bucket metrics, nested sub-aggregations and `topHits` snapshots, since v3.0.0). Its
bucket `count` tracks `topHits.size` rather than the whole match set, so it is a top-groups
retrieval, not a facet counter — `/api/facets` uses the query-path GROUP BY instead. It is
also refused on `hybrid_search`. Upstream tracking for the remaining gaps:
milvus-io/milvus#50924 (range/histogram buckets, `count_distinct`, aggregation with hybrid
search, HAVING) and #50925 (ORDER BY aggregate, sort after hybrid/rerank) — both open, no
target release.

Milvus 3.0 diagnostics panel additions: **Sort (server)** — native fields, or `pool N ·
client-side`; **Group by** (or "dropped: boost + group_by refused"); **Ranker**
(`WeightedRanker(...)` / `RRFRanker(60)` / `FunctionScore([fusion, campaign])`); **Campaign**
and **Slots on sale**; **Sparse field**; **Vector index**; plus a **Facet aggregation** section
— browse: the four `client.query(...)` calls behind `/api/facets` (count, price bounds, the
brand GROUP BY, the category row fetch); search: "top 100 of this search · no extra Milvus
call". No tokens row.
