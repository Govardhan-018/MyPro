/**
 * Health — every sickness as a card, coloured by severity (mild mint,
 * moderate amber, severe rose). Tap a card for its details; edit it for 10
 * days after its last edit, after which it is locked (the API enforces the
 * same rule with a 403). No documents or photos are kept.
 */
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { HeartPulse, Link2, Lock, Pencil, Pill, Plus, Stethoscope, Trash, X } from "lucide-react";
import type { HealthRecordInput, HealthRecordRow } from "@mypro/shared";
import { useHealth } from "../../lib/useHealth";
import { AnimatedNumber } from "../ui/AnimatedNumber";
import { ProgressBar } from "../ui/Progress";
import { HealthWizard } from "./HealthWizard";
import { SEVERITY, editBadge, medLabel, shortDate, sortRecords, statusLabel } from "./healthModel";

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function HealthView() {
  const health = useHealth();
  const [wizard, setWizard] = useState<{ open: boolean; record: HealthRecordRow | null }>({ open: false, record: null });
  const [detailId, setDetailId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const today = localToday();

  // Keep the countdown badges honest while the page sits open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const records = useMemo(() => sortRecords(health.records), [health.records]);
  const byId = useMemo(() => new Map(health.records.map((r) => [r.id, r])), [health.records]);
  const ongoing = records.filter((r) => !r.ended_on).length;
  const detail = detailId ? byId.get(detailId) ?? null : null;

  const save = async (input: HealthRecordInput) => {
    await health.save(input, wizard.record?.id);
  };

  return (
    <div className="page-content health-view hl-view">
      <header className="page-heading hl-heading">
        <div>
          <div className="eyebrow muted-eyebrow">HEALTH</div>
          <h1>How you’ve been.</h1>
          <p className="page-meta">
            {health.loading
              ? "Loading…"
              : records.length
                ? `${ongoing} ongoing · ${records.length} logged`
                : "Log it while you’re unwell — fill the rest in later."}
          </p>
        </div>
        <button
          type="button"
          className="habits-add"
          onClick={() => setWizard({ open: true, record: null })}
          disabled={!health.configured}
          aria-label="Log a sickness"
        >
          <Plus size={22} strokeWidth={2.4} />
        </button>
      </header>

      {!health.configured && (
        <div className="data-banner" role="status">
          Health records need the backend configured — set VITE_API_URL.
        </div>
      )}
      {health.error && (
        <div className="data-banner data-banner-error habits-banner" role="alert">
          <span>{health.error}</span>
          <button type="button" onClick={health.clearError} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}

      {health.loading ? (
        <div className="habits-skeleton" aria-label="Loading records">
          {Array.from({ length: 3 }, (_, i) => (
            <i key={i} className="bar" />
          ))}
        </div>
      ) : records.length === 0 ? (
        <section className="habits-empty">
          <span className="habits-empty-mark" aria-hidden="true">
            <HeartPulse size={26} />
          </span>
          <h2>Nothing logged</h2>
          <p>When you’re unwell, just name the symptom and when it started. You have 10 days to add the rest.</p>
          <button
            type="button"
            className="hsheet-save"
            onClick={() => setWizard({ open: true, record: null })}
            disabled={!health.configured}
          >
            Log a sickness
          </button>
        </section>
      ) : (
        <>
        <section className="health-record-summary glass-card" aria-label="Record status breakdown">
          {([{label:"Ongoing",value:ongoing},{label:"Ended",value:records.length-ongoing}]).map(item=>
            <div key={item.label} className="health-record-summary-row"><div><span>{item.label}</span><strong><AnimatedNumber value={item.value}/></strong></div><ProgressBar value={item.value/records.length} height={6}/></div>
          )}
        </section>
        <div className="hl-cards">
          {records.map((r) => (
            <HealthCard
              key={r.id}
              record={r}
              parent={r.parent_record_id ? byId.get(r.parent_record_id) : undefined}
              now={now}
              onOpen={() => setDetailId(r.id)}
              onEdit={() => setWizard({ open: true, record: r })}
            />
          ))}
        </div>
        </>
      )}

      <HealthWizard
        open={wizard.open}
        record={wizard.record}
        records={health.records}
        today={today}
        onClose={() => setWizard((w) => ({ ...w, open: false }))}
        onSave={save}
      />
      {detail && (
        <HealthDetail
          record={detail}
          parent={detail.parent_record_id ? byId.get(detail.parent_record_id) : undefined}
          now={now}
          onClose={() => setDetailId(null)}
          onEdit={() => {
            setDetailId(null);
            setWizard({ open: true, record: detail });
          }}
          onDelete={async () => {
            await health.remove(detail.id);
            setDetailId(null);
          }}
        />
      )}
    </div>
  );
}

function HealthCard({
  record: r,
  parent,
  now,
  onOpen,
  onEdit,
}: {
  record: HealthRecordRow;
  parent?: HealthRecordRow;
  now: number;
  onOpen: () => void;
  onEdit: () => void;
}) {
  const badge = editBadge(r, now);
  const meds = r.health_medications?.length ?? 0;
  const sev = r.severity;
  return (
    <article className={`hl-card ${r.ended_on ? "" : "ongoing"}`} data-severity={sev ?? "none"}>
      <button type="button" className="hl-open" onClick={onOpen} aria-label={`${r.name}: details`}>
        <span className="hl-badge" aria-hidden="true">
          <HeartPulse size={20} />
        </span>
        <span className="hl-text">
          <span className="hl-title">{r.name}</span>
          <span className="hl-meta">
            {sev && <span className="hl-sev">{SEVERITY[sev].label}</span>}
            <span className={`hl-status ${r.ended_on ? "" : "is-ongoing"}`}>{statusLabel(r)}</span>
            {r.doctor_visited && (
              <span className="hl-flag" title="Saw a doctor">
                <Stethoscope size={12} /> Doctor
              </span>
            )}
            {meds > 0 && (
              <span className="hl-flag" title={`${meds} medicine${meds === 1 ? "" : "s"}`}>
                <Pill size={12} /> {meds}
              </span>
            )}
            {r.parent_record_id && (
              <span className="hl-flag hl-cont">
                <Link2 size={12} /> {parent ? `Continues ${parent.name}` : "Continuation"}
              </span>
            )}
          </span>
        </span>
      </button>
      <div className="hl-side">
        {badge.editable ? (
          <button type="button" className="hl-edit" onClick={onEdit} aria-label={`Edit ${r.name}`}>
            <Pencil size={16} />
          </button>
        ) : (
          <span className="hl-lock" title="The 10-day edit window has closed">
            <Lock size={12} /> Locked
          </span>
        )}
      </div>
      {badge.editable && <span className="hl-window">{badge.label}</span>}
    </article>
  );
}

function HealthDetail({
  record: r,
  parent,
  now,
  onClose,
  onEdit,
  onDelete,
}: {
  record: HealthRecordRow;
  parent?: HealthRecordRow;
  now: number;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const badge = editBadge(r, now);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const rows: [string, string][] = [
    ["Severity", r.severity ? SEVERITY[r.severity].label : "Not recorded"],
    ["Started", shortDate(r.started_on)],
    ["Ended", r.ended_on ? shortDate(r.ended_on) : "Still going on"],
    ...(r.parent_record_id ? ([["Continues", parent ? `${parent.name} · ${shortDate(parent.started_on)}` : "An earlier sickness"]] as [string, string][]) : []),
    ["Doctor", r.doctor_visited === true ? "Visited" : r.doctor_visited === false ? "Didn’t visit" : "Not recorded"],
    ...(r.doctor_visited
      ? ([
          ["Doctor / hospital", r.doctor || "—"],
          ["Location", r.hospital_location || "—"],
          ["Visited on", r.consultation_on ? shortDate(r.consultation_on) : "—"],
        ] as [string, string][])
      : []),
    ["Recovery", r.recovery_days != null ? `${r.recovery_days} day${r.recovery_days === 1 ? "" : "s"}` : "Not recorded"],
  ];

  return createPortal(
    <div className="hw-layer" role="presentation" data-no-tab-swipe="true">
      <div className="hw-backdrop" onClick={onClose} aria-hidden="true" />
      <div className="hw-sheet" role="dialog" aria-modal="true" aria-label={r.name} data-severity={r.severity ?? "none"}>
        <div className="hw-grip" aria-hidden="true" />
        <header className="hw-head">
          <div>
            <span className="hw-kicker">{statusLabel(r)}</span>
            <h2>{r.name}</h2>
          </div>
          <button type="button" className="hw-close" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="hw-body">
          <dl className="hl-detail">
            {rows.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <h3 className="hl-detail-h">Medicines</h3>
          {r.health_medications?.length ? (
            <ul className="hl-meds">
              {r.health_medications.map((m, i) => (
                <li key={m.id ?? i}>
                  <Pill size={14} /> <span>{m.name}</span>
                  {medLabel(m) && <small>{medLabel(m)}</small>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="hl-none">None recorded.</p>
          )}
          <h3 className="hl-detail-h">Notes</h3>
          {r.notes ? <p className="hl-notes">{r.notes}</p> : <p className="hl-none">None.</p>}
        </div>
        <footer className="hw-foot">
          <p className="hl-window-note">
            {badge.editable
              ? `${badge.label} — every edit restarts the 10 days.`
              : "Locked — the 10-day edit window has closed."}
          </p>
          <div className="hw-actions">
            <button
              type="button"
              className="hw-back hl-delete"
              disabled={busy}
              onClick={async () => {
                if (!confirm) return setConfirm(true);
                setBusy(true);
                try {
                  await onDelete();
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Trash size={15} /> {confirm ? "Tap again" : "Delete"}
            </button>
            {badge.editable ? (
              <button type="button" className="hw-next" onClick={onEdit}>
                <Pencil size={15} /> Edit
              </button>
            ) : (
              <button type="button" className="hw-next" disabled>
                <Lock size={15} /> Locked
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>,
    document.querySelector(".app-shell") ?? document.body,
  );
}
