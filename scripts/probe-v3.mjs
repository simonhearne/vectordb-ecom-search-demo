/**
 * STEP 0 for the Milvus 3.0 branch: try each REST v2 call shape the proxy will depend on
 * and print PASS/FAIL with the response shape. Reads ZILLIZ_ENDPOINT / ZILLIZ_TOKEN from
 * env or .dev.vars. Never writes. Usage: node scripts/probe-v3.mjs [--verbose]
 *
 * Note on method: the REST v2 request decoder is *strict about types on fields it knows*
 * and *silently drops fields it does not know*. So "the call succeeded" proves nothing.
 * Every probe therefore either (a) checks an observable effect, or (b) uses `inStruct()`,
 * which sends a deliberately wrong-typed value: a type-mismatch error means the field
 * exists in the request struct; a clean 200 means the field is not implemented at all.
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const COLLECTION = "amazon_reviews_v3";
const VERBOSE = process.argv.includes("--verbose");

function loadEnv() {
  let endpoint = process.env.ZILLIZ_ENDPOINT, token = process.env.ZILLIZ_TOKEN;
  const dv = join(ROOT, ".dev.vars");
  if ((!endpoint || !token) && existsSync(dv)) {
    for (const line of readFileSync(dv, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const v = m[2].replace(/^["']|["']$/g, "");
      if (m[1] === "ZILLIZ_ENDPOINT" && !endpoint) endpoint = v;
      if (m[1] === "ZILLIZ_TOKEN" && !token) token = v;
    }
  }
  if (!endpoint || !token) throw new Error("Missing ZILLIZ_ENDPOINT / ZILLIZ_TOKEN");
  return { endpoint, token };
}
const ENV = loadEnv();

async function rawCall(path, body) {
  const res = await fetch(`${ENV.endpoint}/v2/vectordb/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ENV.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

async function call(path, body) {
  const { status, text } = await rawCall(path, body);
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`HTTP ${status} non-JSON: ${text.slice(0, 80)}`); }
  if (json.code !== 0 && json.code !== 200) throw new Error(json.message ?? JSON.stringify(json));
  return json;
}

/** True when `key` is a real field of the request struct (it rejects a wrong-typed value). */
async function inStruct(path, body, key, badValue = { __probe: 1 }) {
  const { text } = await rawCall(path, { ...body, [key]: badValue });
  return /Mismatch type/.test(text);
}

// Shape of a value, one level deep, for the report.
const shape = (v) =>
  Array.isArray(v) ? `[${v.length}] ${shape(v[0])}` :
  v && typeof v === "object" ? `{${Object.keys(v).slice(0, 12).join(",")}}` : typeof v;

const results = [];
const push = (id, name, status, variant, sh) => results.push({ id, name, status, variant, shape: sh ?? "-" });
const info = (id, name, variant = "-") => push(id, name, "INFO", variant);

/**
 * variants: [{label, path, body}] — every one is tried; the first that satisfies `check`
 * wins (PASS). If none satisfies it but some call succeeded, the first such is reported
 * WEAK (accepted but no observable effect => silently ignored). None accepted => FAIL.
 */
async function probe(id, name, variants, check = () => true) {
  let weak = null;
  for (const v of variants) {
    let out;
    try {
      out = await call(v.path, v.body);
    } catch (e) {
      if (VERBOSE) console.log(`  ${id} ${v.label}: ERR ${e.message}`);
      continue;
    }
    const rows = out.data ?? [];
    let ok = false;
    try { ok = check(rows, out); } catch { ok = false; }
    if (VERBOSE) console.log(`  ${id} ${v.label}: ${ok ? "PASS" : "WEAK"} ${JSON.stringify(rows.slice(0, 2))}`.slice(0, 500));
    if (ok) {
      push(id, name, "PASS", v.label, shape(rows));
      return { ok: true, rows, out, variant: v.label };
    }
    if (!weak) weak = { rows, out, variant: v.label };
  }
  if (weak) {
    push(id, name, "WEAK", weak.variant, shape(weak.rows));
    return { ok: false, weak: true, ...weak };
  }
  push(id, name, "FAIL", "-", "-");
  return { ok: false, rows: [] };
}

// A seed dense vector: read one from the collection so no embedding is needed here.
const seed = (await call("entities/query", {
  collectionName: COLLECTION, filter: "price > 0", limit: 1,
  outputFields: ["parent_asin", "title", "text_vec"],
})).data[0];
const qv = seed.text_vec;
if (VERBOSE) console.log(`seed: ${seed.parent_asin} "${seed.title}" dim=${qv.length}`);
const base = { collectionName: COLLECTION, limit: 5, outputFields: ["parent_asin", "title", "price", "store"] };
const S = (extra) => ({ path: "entities/search", body: { ...base, data: [qv], annsField: "text_vec", ...extra } });
const SP = (extra) => ({ path: "entities/search", body: { ...base, data: ["wireless earbuds"], annsField: "text_sparse", ...extra } });
const Q = (extra) => ({ path: "entities/query", body: { ...base, filter: "price > 0", ...extra } });
const WEIGHTED = { strategy: "weighted", params: { weights: [0.6, 0.4], norm_score: true } };
const H = (extra) => ({
  path: "entities/hybrid_search",
  body: {
    ...base,
    search: [
      { data: [qv], annsField: "text_vec", limit: 20 },
      { data: ["wireless earbuds"], annsField: "text_sparse", limit: 20 },
    ],
    rerank: WEIGHTED,
    ...extra,
  },
});
const ids = (rows) => rows.map((x) => x.parent_asin).join();

// ── 1 analyzer + BM25 + synonyms ──────────────────────────────────────────────
await probe(1, "bm25 on text_sparse", [{ label: "text_sparse", ...SP({}) }], (r) => r.length > 0);
await probe(1, "synonyms: 'tablet' on text_syn_sparse returns iPad", [
  { label: "text_syn_sparse", path: "entities/search", body: { ...base, data: ["tablet"], annsField: "text_syn_sparse", limit: 20 } },
], (r) => r.some((x) => /ipad/i.test(x.title)));

// ── 2 order_by ────────────────────────────────────────────────────────────────
// Candidate names x candidate value shapes. The directional shapes come FIRST: where both
// work, the richer one is the one worth recording, and on a build that only takes bare
// names the directional spelling fails as an unknown field and falls through.
const ORDER_CANDIDATES = [
  ["orderByFields", ["price:asc"]],
  ["orderByFields", ["price asc"]],
  ["orderByFields", [{ field: "price", order: "asc" }]],
  ["orderByFields", ["price"]],
  ["order_by_fields", ["price:asc"]],
  ["order_by_fields", ["price"]],
  ["order_by_fields", [{ field: "price", order: "asc" }]],
  ["orderBy", ["price"]],
  ["order_by", ["price"]],
  ["sortBy", ["price"]],
  ["sort_by", ["price"]],
];
const orderVariants = (mk) => ORDER_CANDIDATES.map(([k, v]) => ({ label: `${k}=${JSON.stringify(v)}`, ...mk({ [k]: v }) }));
const sortedBy = (key, dir) => (r) =>
  r.length > 1 && r.every((x, i) => i === 0 || (dir === "asc" ? x[key] >= r[i - 1][key] : x[key] <= r[i - 1][key]));
const sortedAsc = sortedBy("price", "asc");

const obQuery = await probe(2, "order_by on query (browse)", orderVariants(Q), sortedAsc);

// Derive the parameter name AND the accepted value shape from whichever variant won, so a
// future build that renames the parameter (or changes the value shape) does not make every
// downstream order_by probe emit a false FAIL against the stale name.
const obWinner = obQuery.ok
  ? ORDER_CANDIDATES.find(([k, v]) => `${k}=${JSON.stringify(v)}` === obQuery.variant)
  : null;
const OB = obWinner ? obWinner[0] : null;
/**
 * Re-express a list of field names in the winning variant's value shape, at `dir`.
 * Returns null when the winning shape carries no direction at all — the caller then knows
 * descending is unexpressible rather than merely unsupported.
 */
const obVal = (fields, dir = "asc") => {
  const sample = obWinner[1][0];
  if (sample && typeof sample === "object") return fields.map((f) => ({ ...sample, order: dir, field: f }));
  if (typeof sample === "string" && /[: ]/.test(sample)) {
    const sep = sample.includes(":") ? ":" : " ";
    return fields.map((f) => `${f}${sep}${dir}`);
  }
  return dir === "asc" ? fields : null;
};

if (OB) {
  // Semantics: is the sorted page the top-`limit` window or the whole filtered set?
  const semantics = async (path, mk) => {
    const wide = await call(path, mk(200));
    const narrow = await call(path, mk(5));
    return ids(narrow.data) === ids(wide.data.slice(0, 5)) ? "whole-set sort" : "window sort";
  };
  info(2, `order_by semantics on query: ${await semantics("entities/query", (limit) => Q({ [OB]: obVal(["price"]), limit }).body)}`, OB);

  // Descending. Older builds had no direction field in the struct at all; the v3.0.1
  // spelling carries it in the field string, so this is an observable-effect probe.
  const descVal = obVal(["price"], "desc");
  if (!descVal) push(2, "order_by descending", "FAIL", "winning value shape carries no direction");
  else await probe(2, "order_by descending (query)", [{ label: `${OB}=${JSON.stringify(descVal)}`, ...Q({ [OB]: descVal }) }], sortedBy("price", "desc"));

  await probe(2, "order_by multi-field (query)", [{ label: OB, ...Q({ [OB]: obVal(["average_rating", "price"]), outputFields: ["parent_asin", "price", "average_rating"] }) }],
    (r) => r.length > 1 && r.every((x, i) => i === 0 || x.average_rating >= r[i - 1].average_rating));
  if (descVal) await probe(2, "order_by multi-field descending (query)", [
    { label: OB, ...Q({ [OB]: obVal(["average_rating", "rating_number"], "desc"), outputFields: ["parent_asin", "average_rating", "rating_number"] }) },
  ], sortedBy("average_rating", "desc"));

  // Search / hybrid_search. A bogus field name is REJECTED where order_by is implemented
  // and ACCEPTED where the field is not in the request struct — but a rejection only
  // proves the parameter is *parsed*, so each is confirmed by an observable sort too.
  const inSchema = async (path, mk) => /does not exist/.test((await rawCall(path, mk({ [OB]: obVal(["nosuchfield"]) }).body)).text);
  const searchSorts = await probe(2, "order_by on search", [
    { label: `${OB} asc`, ...SP({ [OB]: obVal(["price"]), limit: 20, outputFields: ["parent_asin", "price"] }) },
  ], sortedAsc);
  if (!searchSorts.ok) push(2, "order_by on search: parsed but not applied?", "INFO", `bogus field rejected: ${await inSchema("entities/search", SP)}`);
  if (searchSorts.ok && descVal) await probe(2, "order_by descending (search)", [
    { label: `${OB} desc`, ...SP({ [OB]: obVal(["price"], "desc"), limit: 20, outputFields: ["parent_asin", "price"] }) },
  ], sortedBy("price", "desc"));
  if (searchSorts.ok) {
    // Window or whole-set? This decides whether the proxy can paginate with it at all.
    info(2, `order_by semantics on search: ${await semantics("entities/search", (limit) => SP({ [OB]: obVal(["price"]), limit, outputFields: ["parent_asin", "price"] }).body)}`, OB);
  }
  await probe(2, "order_by on hybrid_search", [
    { label: `${OB} asc`, ...H({ [OB]: obVal(["price"]), limit: 20, outputFields: ["parent_asin", "price"] }) },
  ], sortedAsc);
  push(2, "order_by on hybrid_search: in the request struct?", "INFO", `bogus field rejected: ${await inSchema("entities/hybrid_search", H)}`);

  // order_by and a decay/boost FunctionScore are two different sort criteria — does this
  // build let them coexist? (It decides whether a boosted search can also be sorted.)
  const obFsErr = (await rawCall("entities/search", SP({
    [OB]: obVal(["price"]), limit: 5,
    functionScore: { functions: [{ name: "p", type: "Rerank", inputFieldNames: ["price"], params: { reranker: "decay", function: "gauss", origin: 0, scale: 5, offset: 0, decay: 0.5 } }] },
  }).body)).text;
  push(2, "order_by together with functionScore", /cannot be used together|conflicting/.test(obFsErr) ? "FAIL" : "PASS",
    /cannot be used together|conflicting/.test(obFsErr) ? "refused: conflicting sort criteria" : "accepted");
}

// ── 3 aggregation (entities/query with aggregate expressions in outputFields) ──
const A = (extra) => ({ path: "entities/query", body: { collectionName: COLLECTION, filter: "", ...extra } });
await probe(3, "aggregate count(*)", [{ label: "outputFields:count(*)", ...A({ outputFields: ["count(*)"] }) }],
  (r) => r.length === 1 && typeof r[0]["count(*)"] === "number");
await probe(3, "aggregate min/max/avg/sum (no count)", [
  { label: "outputFields:min|max|avg|sum", ...A({ outputFields: ["min(price)", "max(price)", "avg(price)", "sum(rating_number)"] }) },
], (r) => r.length === 1 && r[0]["min(price)"] != null && r[0]["max(price)"] != null);
await probe(3, "aggregate count(*) together with min/max", [
  { label: "count+min", ...A({ outputFields: ["count(*)", "min(price)"] }) },
], (r) => r.length === 1 && r[0]["count(*)"] != null && r[0]["min(price)"] != null);
await probe(3, "aggregate under a TEXT_MATCH filter", [
  { label: "text_match", ...A({ filter: 'TEXT_MATCH(text_snippet, "wireless earbuds")', outputFields: ["count(*)"] }) },
], (r) => r.length === 1 && r[0]["count(*)"] > 0);
// GROUP BY on the query path. Added to REST v2 in milvus #52071 / #52118 (3.0.1); on
// builds without it every candidate name is silently dropped.
const groupNames = ["groupByFields", "group_by_fields", "groupBy", "group_by", "groupByField", "group_by_field"];
let groupName = null;
for (const g of groupNames) if (await inStruct("entities/query", A({ outputFields: ["count(*)"] }).body, g, "BOGUS")) { groupName = g; break; }
const grouped = await probe(3, "aggregate count(*) grouped by main_category", groupNames.map((g) => ({
  label: g, ...A({ [g]: ["main_category"], outputFields: ["main_category", "count(*)"] }),
})), (r) => r.length > 1 && r[0]["count(*)"] != null && typeof r[0].main_category === "string");
push(3, "group-by field in the query request struct", groupName ? "PASS" : "FAIL", groupName ?? "not in struct");

const GB = grouped.ok ? grouped.variant : null;
if (GB) {
  // Unlike the global case, count(*) CAN share a grouped call with min/max — which is
  // what lets /api/facets take a dimension's counts and its price bounds together.
  await probe(3, "grouped count(*) together with min/max", [
    { label: GB, ...A({ [GB]: ["main_category"], outputFields: ["main_category", "count(*)", "min(price)", "max(price)"] }) },
  ], (r) => r.length > 1 && r[0]["count(*)"] != null && r[0]["min(price)"] != null);
  await probe(3, "group-by two fields", [
    { label: GB, ...A({ [GB]: ["main_category", "store"], outputFields: ["main_category", "store", "count(*)"] }) },
  ], (r) => r.length > 1 && typeof r[0].store === "string" && r[0]["count(*)"] != null);
  await probe(3, "group-by under a TEXT_MATCH filter", [
    { label: GB, ...A({ filter: 'TEXT_MATCH(text_snippet, "wireless earbuds")', [GB]: ["main_category"], outputFields: ["main_category", "count(*)"] }) },
  ], (r) => r.length > 1 && r[0]["count(*)"] > 0);
  // ARRAY<VARCHAR> keys — this is what decides whether category counts can be native.
  await probe(3, "group-by an ARRAY<VARCHAR> field (categories)", [
    { label: GB, ...A({ [GB]: ["categories"], outputFields: ["categories", "count(*)"] }) },
  ], (r) => r.length > 1);
  // ORDER BY an aggregate would give "top N brands by count" in one call.
  if (OB) await probe(3, "ORDER BY count(*) on a grouped query", [
    { label: `${GB}+${OB}`, ...A({ [GB]: ["store"], [OB]: obVal(["count(*)"], "desc") ?? ["count(*)"], outputFields: ["store", "count(*)"], limit: 10 }) },
  ], (r) => r.length > 1 && r.every((x, i) => i === 0 || x["count(*)"] <= r[i - 1]["count(*)"]));

  // Are grouped counts exact when the limit TRUNCATES the bucket list? Two shapes:
  // ORDER BY over the whole group key (what /api/facets sends) vs. over a prefix of it.
  // The prefix shape cuts per shard before the proxy merges, so buckets can come back
  // silently partial (milvus#52067 item 2). Compared against an independent count(*),
  // and against the same query with nothing truncated — a count that CHANGES with the
  // limit is the bug; agreeing with the direct count at every limit is the safe shape.
  if (OB) {
    const one = async (body) => (await call("entities/query", A(body).body)).data;
    const direct = async (f) => (await one({ filter: f, outputFields: ["count(*)"] }))[0]["count(*)"];
    const cat = "All Electronics";
    // Full-key: GROUP BY store, ORDER BY store.
    const fullAt = async (limit) => (await one({ filter: `main_category == "${cat}"`, [GB]: ["store"], [OB]: obVal(["store"]), outputFields: ["store", "count(*)"], limit }))[0];
    const [fSmall, fBig] = [await fullAt(5), await fullAt(16384)];
    const fReal = await direct(`main_category == "${cat}" and store == "${fSmall.store}"`);
    push(3, "grouped counts exact when truncated — ORDER BY the whole group key",
      fSmall["count(*)"] === fReal && fSmall["count(*)"] === fBig["count(*)"] ? "PASS" : "FAIL",
      `limit 5 -> ${fSmall["count(*)"]}, limit 16384 -> ${fBig["count(*)"]}, direct -> ${fReal}`);
    // Prefix: GROUP BY (main_category, store), ORDER BY main_category only.
    const preAt = async (limit) => (await one({ filter: `main_category == "${cat}"`, [GB]: ["main_category", "store"], [OB]: obVal(["main_category"]), outputFields: ["main_category", "store", "count(*)"], limit }))[0];
    const [pSmall, pBig] = [await preAt(5), await preAt(16384)];
    const pReal = await direct(`main_category == "${cat}" and store == "${pSmall.store}"`);
    push(3, "grouped counts exact when truncated — ORDER BY a PREFIX of the group key",
      pSmall["count(*)"] === pReal ? "PASS" : "FAIL",
      `limit 5 -> ${pSmall["count(*)"]}, limit 16384 -> ${pBig["count(*)"]}, direct -> ${pReal}`,
      pSmall["count(*)"] === pReal ? "-" : "partial aggregates (milvus#52067)");
  }

  // Bucket window + paging. A high-cardinality key (store) overflows one window, so the
  // proxy needs a key-paging story: does an ordered group-by page by `key > last`?
  const bucketPage = async (extra = {}) => (await call("entities/query", A({
    filter: "price > 0", [GB]: ["store"], outputFields: ["store", "count(*)"], limit: 16384,
    ...(OB ? { [OB]: obVal(["store"]) } : {}), ...extra,
  }).body)).data;
  const page1 = await bucketPage();
  const sum = (rows) => rows.reduce((a, b) => a + b["count(*)"], 0);
  if (page1.length === 16384 && OB) {
    const last = page1[page1.length - 1].store;
    const page2 = await bucketPage({ filter: `price > 0 and store > "${last.replace(/"/g, '\\"')}"` });
    const total = (await call("entities/query", A({ filter: "price > 0", outputFields: ["count(*)"] }).body)).data[0]["count(*)"];
    push(3, "group-by key-paging (store > last)", sum(page1) + sum(page2) === total ? "PASS" : "FAIL",
      `${page1.length}+${page2.length} buckets`, `counts sum to ${sum(page1) + sum(page2)} of ${total}`);
  } else {
    info(3, `group-by on store fits one window: ${page1.length} buckets summing ${sum(page1)}`, GB);
  }
}

// ── 3b search-side bucket aggregation (`searchAggregation`) ───────────────────
// A second, richer aggregation surface that rides on entities/search: buckets with
// per-bucket metrics, nested sub-aggregations and `topHits` document snapshots. Present
// since v3.0.0. The decisive question for faceting is what `count` counts — see below.
const aggSpec = (extra = {}) => ({
  fields: ["main_category"], size: 5,
  metrics: { n: { op: "count", fieldName: "*" } },
  order: [{ key: "_count", direction: "desc" }],
  ...extra,
});
const buckets = (out) => out?.data?.[0]?.buckets ?? [];
const sa = await probe("3b", "searchAggregation on search", [
  { label: "searchAggregation", path: "entities/search", body: { collectionName: COLLECTION, data: ["wireless earbuds"], annsField: "text_sparse", limit: 1, searchAggregation: aggSpec() } },
], (_r, out) => buckets(out).length > 1 && typeof buckets(out)[0].count === "number");
if (sa.ok) {
  // Does `count` cover every matching row (a facet count) or only the documents pulled
  // into the bucket (a top-groups retrieval)? Vary topHits.size and watch count follow.
  const countsAt = async (topHitsSize) => {
    const out = await call("entities/search", {
      collectionName: COLLECTION, data: ["wireless earbuds"], annsField: "text_sparse", limit: 1,
      searchAggregation: aggSpec({ searchSize: 500, topHits: { size: topHitsSize } }),
    });
    return buckets(out).map((b) => b.count);
  };
  const [c1, c20] = [await countsAt(1), await countsAt(20)];
  const tracksTopHits = c1.every((n) => n === 1) && c20.every((n) => n === 20);
  push("3b", "searchAggregation count = facet count over the whole match set", tracksTopHits ? "FAIL" : "PASS",
    tracksTopHits ? "count tracks topHits.size (top-groups retrieval, not a facet count)" : "count independent of topHits.size",
    `topHits 1 -> ${c1.join()}, topHits 20 -> ${c20.join()}`);
  await probe("3b", "searchAggregation on ARRAY<VARCHAR> (categories)", [
    { label: "fields:[categories]", path: "entities/search", body: { collectionName: COLLECTION, data: ["wireless earbuds"], annsField: "text_sparse", limit: 1, searchAggregation: aggSpec({ fields: ["categories"], metrics: {}, order: [] }) } },
  ], (_r, out) => buckets(out).length > 1);
}
const saHybrid = await rawCall("entities/hybrid_search", H({ searchAggregation: aggSpec() }).body);
push("3b", "searchAggregation on hybrid_search", /not supported for hybrid search/.test(saHybrid.text) ? "FAIL" : "PASS",
  /not supported for hybrid search/.test(saHybrid.text) ? "explicitly refused" : "accepted");

// ── 4 highlighter ─────────────────────────────────────────────────────────────
const hlCamel = { type: "lexical", fields: ["text_snippet"], highlightSearchText: true, preTags: ["\u0001"], postTags: ["\u0002"], fragmentSize: 160, numOfFragments: 1 };
const hlSnake = { type: "lexical", fields: ["text_snippet"], highlight_search_text: true, pre_tags: ["\u0001"], post_tags: ["\u0002"], fragment_size: 160, num_of_fragments: 1 };
const hasHl = (_r, out) => JSON.stringify(out).includes("\\u0001");
const withSnippet = { outputFields: ["parent_asin", "title", "price", "store", "text_snippet"] };
const hlVariants = (mk) => [
  { label: "highlighter camel", ...mk({ highlighter: hlCamel, ...withSnippet }) },
  { label: "highlighter snake", ...mk({ highlighter: hlSnake, ...withSnippet }) },
  { label: "highlight camel", ...mk({ highlight: hlCamel, ...withSnippet }) },
  { label: "highlights camel", ...mk({ highlights: hlCamel, ...withSnippet }) },
  { label: "highlighter+query", ...mk({ highlighter: { ...hlCamel, query: "wireless earbuds" }, ...withSnippet }) },
  { label: "searchParams.highlighter", ...mk({ searchParams: { highlighter: hlCamel }, ...withSnippet }) },
  { label: "outputFields highlight()", ...mk({ outputFields: ["parent_asin", "highlight(text_snippet)"] }) },
];
await probe(4, "highlighter on sparse search", hlVariants(SP), hasHl);
await probe(4, "highlighter on hybrid_search", hlVariants(H), hasHl);
const hlNames = ["highlighter", "highlight", "highlights", "highlighting", "highlightFields", "highlighterParams"];
let hlName = null;
for (const n of hlNames) if (await inStruct("entities/search", SP({}).body, n, "BOGUS")) { hlName = n; break; }
push(4, "highlighter field in the search request struct", hlName ? "PASS" : "FAIL", hlName ?? "not in struct");

// ── 5 phrase match ────────────────────────────────────────────────────────────
const PM = 'PHRASE_MATCH(text_snippet, "wireless earbuds", 2)';
await probe(5, "PHRASE_MATCH filter on dense", [{ label: "expr", ...S({ filter: PM }) }], (r) => r.length > 0);
await probe(5, "PHRASE_MATCH filter on sparse", [{ label: "expr", ...SP({ filter: PM }) }], (r) => r.length > 0);
await probe(5, "PHRASE_MATCH filter on hybrid", [{ label: "expr", ...H({ search: [
  { data: [qv], annsField: "text_vec", limit: 20, filter: PM },
  { data: ["wireless earbuds"], annsField: "text_sparse", limit: 20, filter: PM },
] }) }], (r) => r.length > 0);
await probe(5, "TEXT_MATCH filter on query", [{ label: "expr", ...Q({ filter: 'TEXT_MATCH(text_snippet, "wireless earbuds")' }) }], (r) => r.length > 0);

// ── 6 grouping search ─────────────────────────────────────────────────────────
const distinctStores = (r) => r.length > 1 && new Set(r.map((x) => x.store)).size === r.length;
await probe(6, "group by store on search", [
  { label: "groupingField", ...S({ groupingField: "store", groupSize: 1, strictGroupSize: true }) },
], distinctStores);
await probe(6, "group by store on hybrid_search", [
  { label: "groupingField", ...H({ groupingField: "store", groupSize: 1, strictGroupSize: true }) },
], distinctStores);

// ── 7 decay / boost rerank ────────────────────────────────────────────────────
const decayParams = { reranker: "decay", function: "gauss", origin: 0, scale: 5, offset: 0, decay: 0.5 };
const fnScore = (params, field) => ({ functions: [{ name: "p", type: "Rerank", ...(field ? { inputFieldNames: [field] } : {}), params }] });
const decayVariants = (mk, field = "price", params = decayParams) => [
  { label: "functionScore(type:Rerank)", ...mk({ functionScore: fnScore(params, field) }) },
  { label: "function_score", ...mk({ function_score: { functions: [{ name: "p", type: "Rerank", input_field_names: [field], params }] } }) },
  { label: "rerank.strategy=decay", ...mk({ rerank: { strategy: "decay", params: { ...params, input_field_names: [field] } } }) },
  { label: "ranker", ...mk({ ranker: { strategy: "decay", params: { ...params, input_field_names: [field] } } }) },
];
const searchBaseline = ids((await call("entities/search", S({ filter: "price > 0" }).body)).data);
const hybridBaseline = ids((await call("entities/hybrid_search", H({}).body)).data);
const reordered = (r) => r.length > 0 && ids(r) !== searchBaseline;
const hReordered = (r) => r.length > 0 && ids(r) !== hybridBaseline;

const dec = await probe(7, "decay rerank on price (search)", decayVariants((x) => S({ filter: "price > 0", ...x })), reordered);
await probe(7, "decay rerank on price (hybrid_search)", decayVariants(H), hReordered);
if (dec.ok) {
  // Only the winning style can answer this — the others are silently dropped, so a
  // "success" from them would be a false PASS.
  const tsParams = { reranker: "decay", function: "gauss", origin: 1772668800, scale: 2592000, decay: 0.5 };
  const tsShape = { outputFields: ["parent_asin", "first_seen"] };
  // Baseline must come from the SAME request minus the reranker — comparing against a
  // differently-filtered baseline would score "reordered" even if decay were ignored.
  const tsBaseline = ids((await call("entities/search", S(tsShape).body)).data);
  await probe(7, "decay rerank on TIMESTAMPTZ first_seen", decayVariants(
    (x) => S({ ...tsShape, ...x }), "first_seen", tsParams,
  ).filter((v) => v.label === dec.variant), (r) => r.length > 0 && ids(r) !== tsBaseline);
  // Does functionScore STACK on the weighted/rrf fusion, or replace it?
  const withW = ids((await call("entities/hybrid_search", H({ functionScore: fnScore(decayParams, "price") }).body)).data);
  const withR = ids((await call("entities/hybrid_search", H({ rerank: { strategy: "rrf", params: { k: 60 } }, functionScore: fnScore(decayParams, "price") }).body)).data);
  const alone = ids((await call("entities/hybrid_search", { ...H({}).body, rerank: undefined, functionScore: fnScore(decayParams, "price") })).data);
  const stacks = !(withW === withR && withW === alone);
  info(7, `decay + fusion on hybrid: weighted/rrf/none give ${stacks ? "DIFFERENT" : "IDENTICAL"} results -> functionScore ${stacks ? "stacks on" : "REPLACES"} the rerank fusion`, "functionScore");
  await probe(7, "two rerank functions in one functionScore", [
    { label: "weighted+decay", ...H({ functionScore: { functions: [
      { name: "w", type: "Rerank", params: { reranker: "weighted", weights: [0.6, 0.4], norm_score: true } },
      { name: "d", type: "Rerank", inputFieldNames: ["price"], params: decayParams },
    ] } }) },
  ], hReordered);
  await probe(7, "weighted fusion expressed via functionScore", [
    { label: "reranker:weighted", ...H({ rerank: undefined, functionScore: fnScore({ reranker: "weighted", weights: [0.6, 0.4], norm_score: true }) }) },
  ], (r) => ids(r) === hybridBaseline);
  // Which `params.reranker` values does this build accept? The server does NOT enumerate them,
  // so each candidate is sent on its own: "unsupported reranker <x>" means the name is unknown;
  // ANY other error (missing/invalid params for that reranker) means the name IS known.
  // `__bogus__` is the control that proves the rejection message is the discriminator.
  const RERANKER_CANDIDATES = ["weighted", "rrf", "decay", "model", "boost", "normalize", "chain", "score", "__bogus__"];
  const acceptedRerankers = [];
  for (const rk of RERANKER_CANDIDATES) {
    const { text } = await rawCall("entities/hybrid_search", H({ functionScore: fnScore({ reranker: rk }, "price") }).body);
    if (!text.includes(`unsupported reranker ${rk}`)) acceptedRerankers.push(rk);
    if (VERBOSE) console.log(`  7 reranker=${rk}: ${text.slice(0, 180)}`);
  }
  const controlRejected = !acceptedRerankers.includes("__bogus__");
  push(7, "params.reranker values accepted (probed name-by-name; server does not enumerate)",
    controlRejected && acceptedRerankers.length > 0 ? "PASS" : "FAIL",
    acceptedRerankers.join("|") || "none", `control __bogus__ ${controlRejected ? "rejected" : "ACCEPTED - test invalid"}`);
  // The decay `function` enum, by contrast, IS enumerated by the server's own error text.
  const fnErr = (await rawCall("entities/search", S({ filter: "price > 0", functionScore: fnScore({ ...decayParams, function: "__bogus__" }, "price") }).body)).text;
  const fnEnum = fnErr.match(/must be one of \[([^\]]+)\]/);
  push(7, "decay `function` values accepted (from the server's own error text)",
    fnEnum ? "PASS" : "FAIL", fnEnum ? fnEnum[1].split(/,\s*/).join("|") : "server did not enumerate");

  await probe(7, "boost reranker (filter + weight)", [
    { label: "reranker:boost", ...S({ filter: "price > 0", functionScore: fnScore({ reranker: "boost", weight: 2.0, filter: "price < 10" }) }) },
  ], reordered);
}

// ── 7b campaign boost: does a boost compose with fusion in ONE call? ─────────
// The boost filter targets the products ranked 8th and 9th in a limit-10 baseline, so they
// are inside the candidate window by construction; a ×5 boost must lift them into the top 5.
// "The call succeeded" proves nothing here — the check is that both targets moved up.
{
  const boostOn = (pks) => ({ name: "campaign", type: "Rerank", params: { reranker: "boost", filter: `parent_asin in [${pks.map((p) => JSON.stringify(p)).join(", ")}]`, weight: 5 } });
  const lifted = (targets) => (r) => r.length > 0 && targets.every((t) => r.some((x) => x.parent_asin === t));
  const WEIGHTED_FN = { name: "fusion", type: "Rerank", params: { reranker: "weighted", weights: [0.6, 0.4], norm_score: true } };
  const RRF_FN = { name: "fusion", type: "Rerank", params: { reranker: "rrf", k: 60 } };
  const targetsFor = async (body) => (await call("entities/hybrid_search", { ...body, limit: 10 })).data.slice(7, 9).map((x) => x.parent_asin);

  const wTargets = await targetsFor(H({}).body);
  await probe(7, "boost with weighted fusion (functionScore [weighted, boost])", [
    { label: "functionScore[weighted,boost]", ...H({ rerank: undefined, functionScore: { functions: [WEIGHTED_FN, boostOn(wTargets)] } }) },
  ], lifted(wTargets));
  const rTargets = await targetsFor(H({ rerank: { strategy: "rrf", params: { k: 60 } } }).body);
  await probe(7, "boost with rrf fusion (functionScore [rrf, boost])", [
    { label: "functionScore[rrf,boost]", ...H({ rerank: undefined, functionScore: { functions: [RRF_FN, boostOn(rTargets)] } }) },
  ], lifted(rTargets));

  // Expected refusals: report the server's own words, PASS only if a build starts accepting them.
  const refusal = async (name, req) => {
    const { text } = await rawCall(req.path, req.body);
    let j = {}; try { j = JSON.parse(text); } catch {}
    push(7, name, (j.code ?? 0) === 0 ? "PASS" : "FAIL", (j.code ?? 0) === 0 ? "accepted" : String(j.message ?? text).slice(0, 70));
  };
  await refusal("boost with group_by", S({ functionScore: { functions: [boostOn(wTargets)] }, groupingField: "store", groupSize: 1 }));
  await refusal("rerank field + functionScore boost on hybrid", H({ functionScore: { functions: [boostOn(wTargets)] } }));
}

// ── 7c weighted RRF (3.0.1+; older builds silently ignore `weights`) ──────────
// Observable effect, not "the call succeeded": weights [1, 0] must reproduce the dense
// sub-search's own top 5, which classic RRF (both paths at weight 1) does not.
{
  const RRF = (params) => H({ rerank: { strategy: "rrf", params } });
  const denseTop = ids((await call("entities/search", S({}).body)).data);
  const classicTop = ids((await call("entities/hybrid_search", RRF({ k: 60 }).body)).data);
  await probe(7, "weighted rrf (rerank params.weights)", [
    { label: "weights:[1,0]", ...RRF({ k: 60, weights: [1, 0] }) },
  ], (r) => r.length > 0 && ids(r) === denseTop && denseTop !== classicTop);
}

// ── 8 dates ───────────────────────────────────────────────────────────────────
await probe(8, "TIMESTAMPTZ filter + output", [
  { label: "ISO literal", ...S({ filter: "first_seen > ISO '2026-08-01T00:00:00Z'", outputFields: ["parent_asin", "first_seen"] }) },
  { label: "bare literal", ...S({ filter: "first_seen > '2026-08-01T00:00:00Z'", outputFields: ["parent_asin", "first_seen"] }) },
], (r) => r.length > 0 && typeof r[0].first_seen === "string");
if (OB) await probe(8, "order_by first_seen (TIMESTAMPTZ)", [
  { label: OB, ...Q({ [OB]: obVal(["first_seen"]), filter: "", outputFields: ["parent_asin", "first_seen"] }) },
], (r) => r.length > 1);

// ── 9 geo ─────────────────────────────────────────────────────────────────────
const EU = ["London", "Manchester", "Paris", "Brussels", "Amsterdam", "Dublin"];
await probe(9, "st_dwithin filter + GEOMETRY output", [
  { label: "st_dwithin", ...S({ filter: "st_dwithin(store_location, 'POINT (-0.1276 51.5072)', 400000)", outputFields: ["parent_asin", "store_city", "store_location"] }) },
], (r) => r.length > 0 && r.every((x) => EU.includes(x.store_city)));

// ── 10 rrf ────────────────────────────────────────────────────────────────────
await probe(10, "rrf hybrid", [{ label: "rrf", ...H({ rerank: { strategy: "rrf", params: { k: 60 } } }) }], (r) => r.length > 0);

// ── 11 run_analyzer ───────────────────────────────────────────────────────────
const raPaths = ["collections/run_analyzer", "entities/run_analyzer", "collections/fields/run_analyzer", "run_analyzer", "collections/runAnalyzer", "texts/run_analyzer"];
let raRouted = null;
for (const p of raPaths) {
  const r = await rawCall(p, { collectionName: COLLECTION, fieldName: "text_syn", text: ["wireless tablet"] });
  if (VERBOSE) console.log(`  11 ${p}: HTTP ${r.status} ${r.text.slice(0, 60)}`);
  if (r.status !== 404) { raRouted = p; break; }
}
push(11, "run_analyzer over REST v2", raRouted ? "PASS" : "FAIL", raRouted ?? "404 on every candidate path");

// ── 12 index type ─────────────────────────────────────────────────────────────
const idx = await probe(12, "indexes/describe text_vec", [
  { label: "indexName=text_vec", path: "indexes/describe", body: { collectionName: COLLECTION, indexName: "text_vec" } },
], (r) => r.length > 0 && typeof r[0].indexType === "string");
if (idx.ok) info(12, `index type field: indexType="${idx.rows[0].indexType}" metricType="${idx.rows[0].metricType}"`, "indexType");

// ── caps: are the serverless limit/offset clamps still needed? ─────────────────
const capOk = async (limit, offset) => {
  try { await call("entities/search", { collectionName: COLLECTION, data: [qv], annsField: "text_vec", limit, offset, outputFields: ["parent_asin"] }); return true; }
  catch { return false; }
};
info(0, `caps: limit=1024 ${await capOk(1024, 0) ? "ok" : "rejected"}, limit=16384 ${await capOk(16384, 0) ? "ok" : "rejected"}, limit+offset=16500 ${await capOk(1000, 15500) ? "ok" : "rejected"}`, "entities/search");

// 0 embedding parity is run separately (needs Workers AI) — see Task 3 Step 3.

console.table(results.map(({ id, name, status, variant, shape }) => ({ id, name, status, variant, shape })));
