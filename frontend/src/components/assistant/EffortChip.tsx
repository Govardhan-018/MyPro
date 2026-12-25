import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { EffortMode } from "../../lib/api";

const choices = [
  { value: "light", name: "Light", description: "Quick answers and simple tasks." },
  { value: "default", name: "Normal", description: "Balanced everyday help." },
  { value: "deep", name: "Deep", description: "More planning and verification." },
] as const;

function LevelBars({ level }: { level: number }) {
  return <span className="effort-level-bars" aria-hidden="true">{[1, 2, 3].map((n) => <i key={n} data-on={n <= level} />)}</span>;
}

export function EffortChip({ mode, onChange }: { mode: EffortMode | null; onChange: (mode: EffortMode) => void }) {
  const selected = Math.max(0, choices.findIndex(c => c.value === (mode ?? "default")));
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const keyboard = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setOpen(false); if (ref.current?.contains(document.activeElement)) trigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keyboard);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", keyboard); };
  }, [open]);
  return <div className="effort-chip-wrap" ref={ref} data-no-tab-swipe>
    <button type="button" className="effort-chip" ref={trigger} aria-label={`Effort: ${choices[selected].name}`} aria-expanded={open}
      aria-controls="chat-effort-popover" onPointerDown={e => { if (document.activeElement?.matches("textarea")) e.preventDefault(); }}
      onClick={() => setOpen(v => !v)}>
      <LevelBars level={selected + 1} />{choices[selected].name}<ChevronDown size={12} />
    </button>
    {open && <div className="effort-popover" id="chat-effort-popover">
      <div className="effort-segments" role="radiogroup" aria-label="Effort for the next message" style={{ "--effort-index": selected } as React.CSSProperties}
        onKeyDown={e => {
          const delta = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
          if (!delta) return;
          e.preventDefault();
          const i = Math.max(0, Math.min(choices.length - 1, selected + delta));
          onChange(choices[i].value);
          e.currentTarget.querySelectorAll<HTMLButtonElement>("button")[i]?.focus();
        }}>
        <span className="effort-segment-indicator" aria-hidden="true" />
        {choices.map((c, i) => <button key={c.value} type="button" role="radio" aria-checked={selected === i}
          aria-describedby={`effort-desc-${c.value}`} tabIndex={selected === i ? 0 : -1}
          onPointerDown={e => { if (document.activeElement?.matches("textarea")) e.preventDefault(); }}
          onClick={() => onChange(c.value)}>{c.name}</button>)}
      </div>
      <div className="effort-descriptions">
        {choices.map(c => <p key={c.value} id={`effort-desc-${c.value}`}><strong>{c.name}</strong> {c.description}</p>)}
      </div>
    </div>}
  </div>;
}
