import { describe, expect, it } from "vitest";
import { createLatest } from "./latest";

describe("createLatest", () => {
  it("only the most recent ticket is current", () => {
    const latest = createLatest();
    const a = latest.next();
    const b = latest.next();
    expect(latest.isCurrent(a)).toBe(false);
    expect(latest.isCurrent(b)).toBe(true);
  });
  it("a slow browse facets response is dropped once search mode has started", () => {
    // The facets effect takes a ticket on every run — including the search-mode run that
    // fetches nothing — so a browse response resolving after it no longer applies.
    const latest = createLatest();
    const browse = latest.next(); // browse: /api/facets in flight
    latest.next(); // user submits a query: search-mode run, no fetch
    expect(latest.isCurrent(browse)).toBe(false);
  });
});
