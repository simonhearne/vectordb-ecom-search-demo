import { describe, expect, it } from "vitest";
import { DEFAULT_HYBRID_ALPHA, DEFAULT_RRF_ALPHA } from "./config";
import { resolveAlpha } from "./blend";

describe("resolveAlpha", () => {
  it("defaults by fusion: weighted 0.6, RRF 50:50", () => {
    expect(DEFAULT_HYBRID_ALPHA).toBe(0.6);
    expect(DEFAULT_RRF_ALPHA).toBe(0.5);
    expect(resolveAlpha(undefined, "weighted")).toBe(0.6);
    expect(resolveAlpha(undefined, "rrf")).toBe(0.5);
  });
  it("clamps to [0, 1]", () => {
    expect(resolveAlpha(2, "rrf")).toBe(1);
    expect(resolveAlpha(-1, "weighted")).toBe(0);
  });
  it("a non-number or NaN falls back to the fusion's default", () => {
    expect(resolveAlpha("0.3", "rrf")).toBe(0.5);
    expect(resolveAlpha(NaN, "weighted")).toBe(0.6);
  });
});
