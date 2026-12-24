import { describe, expect, it } from "vitest";
import type { HealthRecordRow } from "@mypro/shared";
import { editBadge, medLabel, sortRecords, statusLabel, episodeDay, continuationProblem, timeline } from "./healthModel";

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
    expect(editBadge(rec({ ended_on:"2026-11-28", editable_until: new Date(NOW + 6.5 * 24 * HOUR).toISOString() }), NOW).label).toBe(
      "Editable · 7d left",
    );
    expect(editBadge(rec({ ended_on:"2026-11-28", editable_until: new Date(NOW + 5 * HOUR).toISOString() }), NOW).label).toBe(
      "Editable · 5h left",
    );
    expect(editBadge(rec({ ended_on:"2026-11-28", editable_until: new Date(NOW - 1).toISOString() }), NOW)).toEqual({
      editable: false,
      label: "Locked",
    });
    expect(editBadge(rec({ ended_on:"2026-11-20", editable: false }), NOW).label).toBe("Locked");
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

describe("episode semantics", () => {
  it("ongoing never locks even with stale legacy deadline", () => {
    expect(editBadge(rec({ editable:false, editable_until:"2026-11-01T00:00:00Z" }), NOW)).toEqual({editable:true,label:"Editable while ongoing"});
  });
  it("locks at the exclusive deadline, not one millisecond early",()=>{
    const r=rec({ended_on:"2026-11-20",editable_until:new Date(NOW).toISOString()});
    expect(editBadge(r,NOW-1).editable).toBe(true);
    expect(editBadge(r,NOW).editable).toBe(false);
  });
  it("uses inclusive calendar days",()=>{
    expect(episodeDay("2026-11-30","2026-11-30")).toBe(1);
    expect(episodeDay("2026-03-07","2026-03-09")).toBe(3);
  });
  it("uses episode timeline latest date, not original start, to validate continuation",()=>{
    const r=rec({updates:[{...rec({id:"first"}),update_on:"2026-11-28",episode_position:1},{...rec({id:"last"}),update_on:"2026-11-30",episode_position:2}]});
    expect(timeline(r).length).toBe(2);
    expect(continuationProblem("2026-11-29",r,"2026-12-01")).toMatch(/precede/);
    expect(continuationProblem("2026-12-02",r,"2026-12-01")).toMatch(/today/);
    expect(continuationProblem("2026-11-30",r,"2026-12-01")).toBeNull();
    expect(continuationProblem("2026-11-30",{...r,ended_on:"2026-12-01"},"2026-12-01")).toMatch(/recovery/);
  });
});
