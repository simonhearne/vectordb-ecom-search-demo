// A last-writer-wins guard for effects that start async work: take a ticket each run, and
// apply a result only if its ticket is still the latest. Used by the facets effect so a slow
// browse `/api/facets` response cannot land after the user has moved into search mode.
export function createLatest(): { next: () => number; isCurrent: (ticket: number) => boolean } {
  let current = 0;
  return {
    next: () => ++current,
    isCurrent: (ticket) => ticket === current,
  };
}
