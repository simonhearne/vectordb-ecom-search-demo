import { useEffect, useState } from "react";

// A compact controlled slider for the dense/semantic blend (α ∈ [0,1]). 0 = pure keyword
// (BM25), 1 = pure semantic (dense vector), in-between = weighted hybrid. Under RRF it sets
// the per-path weights [α, 1−α] (weighted RRF), labelled as such.
//
// A native <input type=range>'s React onChange fires on every step during a drag, which
// would refetch on each intermediate value. So we hold a *local* visual value while the
// user drags and only commit (call onChange) on release — pointer-up, key-up, or the
// input's change/blur — and keep the thumb in sync with the committed `alpha` prop.
export function BlendSlider({
  alpha,
  onChange,
  className = "",
  disabled = false,
  rrf = false,
}: {
  alpha: number;
  onChange: (a: number) => void;
  className?: string;
  disabled?: boolean;
  rrf?: boolean;
}) {
  const [local, setLocal] = useState(alpha);
  const [dragging, setDragging] = useState(false);

  // Adopt external changes (e.g. a reset elsewhere) only while not mid-drag.
  useEffect(() => {
    if (!dragging) setLocal(alpha);
  }, [alpha, dragging]);

  const commit = () => {
    setDragging(false);
    if (local !== alpha) onChange(local);
  };

  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      {/* One line in every mode: the value never wraps, so Weighted and RRF are the same height. */}
      <div className="flex items-center justify-between gap-3 whitespace-nowrap">
        <span className="eyebrow">Relevance blend</span>
        <span className="text-xs font-medium tabular-nums text-muted">
          {disabled
            ? "rank fusion"
            : rrf
              ? // keyword:semantic, matching the slider's left and right ends
                `RRF ${100 - Math.round(local * 100)}:${Math.round(local * 100)}`
              : `${Math.round(local * 100)}% semantic`}
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={local}
        disabled={disabled}
        onChange={(e) => setLocal(Number(e.target.value))}
        onPointerDown={() => setDragging(true)}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        aria-label="Relevance blend: keyword to semantic"
        aria-valuetext={`${Math.round(local * 100)} percent semantic`}
        className={`w-full ${disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"}`}
      />
      <div className="flex items-center justify-between text-[11px] font-medium text-faint">
        <span>Keyword</span>
        <span>Semantic</span>
      </div>
    </div>
  );
}
