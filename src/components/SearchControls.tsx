import type { Fusion } from "../lib/types";
import { FUSION_OPTIONS } from "../lib/config";
import { CAMPAIGN, CAMPAIGN_OPTIONS } from "../lib/campaign";
import { ChevronDown } from "./icons";

function Toggle({ label, on, onChange, title, disabled }: { label: string; on: boolean; onChange: (v: boolean) => void; title?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!on)}
      aria-pressed={on}
      title={title}
      disabled={disabled}
      className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        on ? "border-accent bg-accent-soft text-accent" : "border-line bg-surface text-muted hover:border-accent"
      }`}
    >
      {label}
    </button>
  );
}

// Milvus 3.0 search controls: fusion strategy, synonym analyzer, brand grouping, and the
// merchandising campaign. Shown only in search mode (alongside the blend slider).
// One-per-brand and a boosting campaign are mutually exclusive (Milvus refuses a boost with
// group_by), so each side carries the other's disabled reason.
export function SearchControls({
  fusion, onFusion, synonyms, onSynonyms, groupByBrand, onGroupByBrand,
  campaign, onCampaign, boostDisabledReason, groupDisabledReason,
}: {
  fusion: Fusion; onFusion: (f: Fusion) => void;
  synonyms: boolean; onSynonyms: (v: boolean) => void;
  groupByBrand: boolean; onGroupByBrand: (v: boolean) => void;
  campaign: number | null; onCampaign: (w: number | null) => void;
  boostDisabledReason?: string; // disables only the boosting weights (> 1)
  groupDisabledReason?: string; // disables the One-per-brand toggle
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-label="Fusion strategy" className="flex overflow-hidden rounded-full border border-line bg-surface text-xs font-semibold">
        {FUSION_OPTIONS.map((o) => (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={fusion === o.key}
            onClick={() => onFusion(o.key)}
            className={`px-3 py-1.5 ${fusion === o.key ? "bg-ink text-paper" : "text-muted hover:text-ink"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
      <Toggle label="Synonyms" on={synonyms} onChange={onSynonyms} title="BM25 over the synonym-expanded analyzer (text_syn_sparse)" />
      <Toggle
        label="One per brand"
        on={groupByBrand}
        onChange={onGroupByBrand}
        disabled={!!groupDisabledReason}
        title={groupDisabledReason ?? "group_by_field=store, group_size=1"}
      />
      <div className="relative" title={boostDisabledReason ?? `${CAMPAIGN.name}: ${CAMPAIGN.brands.length} brands, score × weight`}>
        <select
          value={campaign == null ? "" : String(campaign)}
          onChange={(e) => onCampaign(e.target.value === "" ? null : Number(e.target.value))}
          aria-label="Campaign"
          className="appearance-none rounded-full border border-line bg-surface py-1.5 pl-3 pr-8 text-xs font-semibold text-ink"
        >
          {CAMPAIGN_OPTIONS.map((o) => (
            <option
              key={o.label}
              value={o.value == null ? "" : String(o.value)}
              disabled={!!boostDisabledReason && o.value != null && o.value > 1}
            >
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
      </div>
    </div>
  );
}
