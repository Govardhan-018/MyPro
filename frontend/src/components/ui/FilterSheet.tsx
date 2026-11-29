/**
 * One Filter button and one sheet for every facet, shop-style.
 *
 * Replaces stacked rows of pills: the page shows a search bar, a Filter button
 * (with a count of what is active) and removable chips for the active
 * choices; everything else lives in a sheet (bottom sheet on a phone, a
 * popover panel on a wide screen). Choices are drafted in the sheet and only
 * applied on "Show N results", so the list never re-renders per tap.
 *
 * Generic over facets; the page supplies the options and a live count.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, SlidersHorizontal, X } from "lucide-react";

export interface FacetOption {
  id: string;
  label: string;
  /** Items this option alone would match, shown beside it. */
  count?: number;
}

export interface Facet {
  id: string;
  label: string;
  /** "multi": any number (none = all). "single": exactly one (e.g. sort). */
  mode: "multi" | "single";
  options: FacetOption[];
}

/** Facet id → selected option ids. */
export type FilterValue = Record<string, string[]>;

/** How many choices differ from the defaults — the badge on the button. */
export function activeFilterCount(value: FilterValue, defaults: FilterValue): number {
  let n = 0;
  for (const [facet, ids] of Object.entries(value)) {
    const base = defaults[facet] ?? [];
    const same = ids.length === base.length && ids.every((id) => base.includes(id));
    if (!same) n += ids.length || 1;
  }
  return n;
}

/** Toggle an option in a draft, honouring the facet's mode. */
export function toggleOption(value: FilterValue, facet: Facet, optionId: string): FilterValue {
  const current = value[facet.id] ?? [];
  if (facet.mode === "single") return { ...value, [facet.id]: [optionId] };
  const next = current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId];
  return { ...value, [facet.id]: next };
}

export function FilterButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`filter-button ${count ? "is-active" : ""}`}
      onClick={onClick}
      aria-label={count ? `Filter, ${count} active` : "Filter"}
      aria-haspopup="dialog"
    >
      <SlidersHorizontal size={17} />
      <span>Filter</span>
      {count > 0 && <b className="filter-badge">{count}</b>}
    </button>
  );
}

/** Removable chips for the active choices, under the search bar. */
export function ActiveFilterChips({
  facets,
  value,
  defaults,
  onChange,
}: {
  facets: Facet[];
  value: FilterValue;
  defaults: FilterValue;
  onChange: (value: FilterValue) => void;
}) {
  const chips: { facet: Facet; option: FacetOption }[] = [];
  for (const facet of facets) {
    const base = defaults[facet.id] ?? [];
    for (const id of value[facet.id] ?? []) {
      if (facet.mode === "single" && base.includes(id)) continue;
      const option = facet.options.find((o) => o.id === id);
      if (option) chips.push({ facet, option });
    }
  }
  if (!chips.length) return null;
  return (
    <div className="filter-chips" aria-label="Active filters">
      {chips.map(({ facet, option }) => (
        <button
          type="button"
          key={`${facet.id}:${option.id}`}
          className="filter-chip"
          onClick={() =>
            onChange(
              facet.mode === "single"
                ? { ...value, [facet.id]: defaults[facet.id] ?? [] }
                : { ...value, [facet.id]: (value[facet.id] ?? []).filter((id) => id !== option.id) },
            )
          }
          aria-label={`Remove ${option.label}`}
        >
          {facet.mode === "single" ? `${facet.label}: ${option.label}` : option.label}
          <X size={13} />
        </button>
      ))}
      <button type="button" className="filter-chip-clear" onClick={() => onChange(defaults)}>
        Clear all
      </button>
    </div>
  );
}

export function FilterSheet({
  open,
  title = "Filters",
  facets,
  value,
  defaults,
  countFor,
  onApply,
  onClose,
}: {
  open: boolean;
  title?: string;
  facets: Facet[];
  value: FilterValue;
  defaults: FilterValue;
  /** Results the draft would show — for the "Show N results" button. */
  countFor: (draft: FilterValue) => number;
  onApply: (value: FilterValue) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<FilterValue>(value);
  const sheetRef = useRef<HTMLDivElement>(null);
  // Each opening starts from what is applied, not a stale draft.
  useEffect(() => {
    if (open) setDraft(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    sheetRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const results = useMemo(() => (open ? countFor(draft) : 0), [open, draft, countFor]);
  if (!open) return null;

  return (
    <div className="filter-sheet-backdrop" onMouseDown={onClose}>
      <div
        ref={sheetRef}
        className="filter-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="filter-sheet-grabber" aria-hidden="true" />
        <header className="filter-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="filter-reset" onClick={() => setDraft(defaults)}>
            Reset all
          </button>
          <button type="button" className="icon-button filter-close" aria-label="Close filters" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <div className="filter-sheet-body">
          {facets.map((facet) => {
            const selected = draft[facet.id] ?? [];
            return (
              <section className="filter-facet" key={facet.id}>
                <h3>
                  {facet.label}
                  {facet.mode === "multi" && <small>{selected.length ? `${selected.length} selected` : "Any"}</small>}
                </h3>
                <div
                  className={`filter-options ${facet.mode === "single" ? "is-single" : ""}`}
                  role={facet.mode === "single" ? "radiogroup" : "group"}
                  aria-label={facet.label}
                >
                  {facet.options.map((option) => {
                    const on = selected.includes(option.id);
                    return (
                      <button
                        type="button"
                        key={option.id}
                        role={facet.mode === "single" ? "radio" : "checkbox"}
                        aria-checked={on}
                        className={`filter-option ${on ? "is-on" : ""}`}
                        onClick={() => setDraft((d) => toggleOption(d, facet, option.id))}
                      >
                        {on && <Check size={14} />}
                        <span>{option.label}</span>
                        {option.count !== undefined && <small>{option.count}</small>}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
        <footer className="filter-sheet-foot">
          <button
            type="button"
            className="filter-apply"
            onClick={() => {
              onApply(draft);
              onClose();
            }}
          >
            {results === 0 ? "No results — show anyway" : `Show ${results} ${results === 1 ? "result" : "results"}`}
          </button>
        </footer>
      </div>
    </div>
  );
}
