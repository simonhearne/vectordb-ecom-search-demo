// The dense/semantic weight α for a request, shared by the proxy and its cache key: clamped
// to [0, 1], and defaulted per fusion — weighted 0.6, RRF 50:50 — when absent or not a number.
import { DEFAULT_HYBRID_ALPHA, DEFAULT_RRF_ALPHA } from "./config";
import type { Fusion } from "./types";

export function resolveAlpha(raw: unknown, fusion: Fusion): number {
  const fallback = fusion === "rrf" ? DEFAULT_RRF_ALPHA : DEFAULT_HYBRID_ALPHA;
  const a = typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
  return Math.min(1, Math.max(0, a));
}
