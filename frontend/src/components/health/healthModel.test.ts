import { describe, expect, it } from "vitest";
import type { HealthRecordRow } from "@mypro/shared";
import { editBadge, medLabel, sortRecords, statusLabel } from "./healthModel";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const HOUR = 3_600_000;

const rec = (over: Partial<HealthRecordRow>): HealthRecordRow => ({
  id: "x",
  name: "Fever",
  started_on: "2026-11-28",
  ended_on: null,
  severity: null,
  created_at: "2026-11-28T00:00:00Z",
  editable: true,
  editable_until: null,
  ...over,
});

describe("statusLabel", () => {
  it("is Ongoing without an end date, else the range", () => {
    expect(statusLabel(rec({}), 2026)).toBe("Ongoing");
    expect(statusLabel(rec({ started_on: "2026-11-12", ended_on: "2026-11-18" }), 2026)).toBe("12 Nov – 18 Nov");
    expect(statusLabel(rec({ started_on: "2025-12-30", ended_on: "2026-01-04" }), 2026)).toBe("30 Dec 2025 – 4 Jan");
  });
});

describe("editBadge", () => {
  it("counts down days, then hours, then locks", () => {
    expect(editBadge(rec({ editable_until: new Date(NOW + 6.5 * 24 * HOUR).toISOString() }), NOW).label).toBe(
      "Editable · 7d left",
    );
    expect(editBadge(rec({ editable_until: new Date(NOW + 5 * HOUR).toISOString() }), NOW).label).toBe(
      "Editable · 5h left",
    );
    expect(editBadge(rec({ editable_until: new Date(NOW - 1).toISOString() }), NOW)).toEqual({
      editable: false,
      label: "Locked",
    });
    expect(editBadge(rec({ editable: false }), NOW).label).toBe("Locked");
  });
});

describe("sortRecords", () => {
  it("puts ongoing first, then the most recent", () => {
    const out = sortRecords([
      rec({ id: "old", started_on: "2026-10-01", ended_on: "2026-10-05" }),
      rec({ id: "now", started_on: "2026-11-01" }),
      rec({ id: "recent", started_on: "2026-11-20", ended_on: "2026-11-25" }),
    ]);
    expect(out.map((r) => r.id)).toEqual(["now", "recent", "old"]);
  });
});

describe("medLabel", () => {
  it("names the form and count", () => {
    expect(medLabel({ form: "pills", quantity: 21 })).toBe("Pills × 21");
    expect(medLabel({ form: "syrup" })).toBe("Syrup");
    expect(medLabel({})).toBe("");
  });
});
