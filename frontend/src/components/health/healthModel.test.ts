import { describe, expect, it } from "vitest";
import type { HealthRecordRow } from "@mypro/shared";
import { editBadge, medLabel, sortRecords, statusLabel, episodeDay, continuationProblem, timeline, accountToday, activeMedicines, medicationProblem, matchesEpisode } from "./healthModel";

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
  it("never expires, even with an older server's stale lock flags", () => {
    expect(editBadge(rec({ ended_on:"2026-11-20", editable:false, editable_until:new Date(NOW-HOUR).toISOString() }), NOW)).toEqual({editable:true,label:"Editable"});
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
    expect(editBadge(rec({ editable:false, editable_until:"2026-11-01T00:00:00Z" }), NOW)).toEqual({editable:true,label:"Editable"});
  });
  it("uses inclusive calendar days",()=>{
    expect(episodeDay("2026-11-30","2026-11-30")).toBe(1);
    expect(episodeDay("2026-03-07","2026-03-09")).toBe(3);
  });
  it("allows backdating inside the episode but rejects pre-start, future and post-recovery dates",()=>{
    const r=rec({updates:[{...rec({id:"first"}),update_on:"2026-11-28",episode_position:1},{...rec({id:"last"}),update_on:"2026-11-30",episode_position:2}]});
    expect(timeline(r).length).toBe(2);
    expect(continuationProblem("2026-11-29",r,"2026-12-01")).toBeNull();
    expect(continuationProblem("2026-11-27",r,"2026-12-01")).toMatch(/start/);
    expect(continuationProblem("2026-12-02",r,"2026-12-01")).toMatch(/today/);
    expect(continuationProblem("2026-11-30",r,"2026-12-01")).toBeNull();
    expect(continuationProblem("2026-11-30",{...r,ended_on:"2026-12-01"},"2026-12-01")).toBeNull();
    expect(continuationProblem("2026-12-01",{...r,ended_on:"2026-11-30"},"2026-12-01")).toMatch(/recovery/);
  });
});

describe("episode lifecycle regressions",()=>{
  it("uses IST at midnight independent of device timezone",()=>{
    expect(accountToday("Asia/Kolkata",new Date("2026-12-31T18:29:59Z"))).toBe("2026-12-31");
    expect(accountToday("Asia/Kolkata",new Date("2026-12-31T18:30:00Z"))).toBe("2027-01-01");
    expect(accountToday("invalid",new Date("2026-12-31T18:30:00Z"))).toBe("2026-12-31");
  });
  it("counts inclusive month, leap-year and New Year boundaries",()=>{
    expect(episodeDay("2024-02-28","2024-03-01")).toBe(3);
    expect(episodeDay("2026-12-31","2027-01-02")).toBe(3);
  });
  it("sorts by date and stable same-day insertion order",()=>{
    const r=rec({updates:[{...rec({id:"third"}),update_on:"2026-11-29",episode_position:3},{...rec({id:"first"}),update_on:"2026-11-28",episode_position:1},{...rec({id:"second"}),update_on:"2026-11-29",episode_position:2}]});
    expect(timeline(r).map(u=>u.id)).toEqual(["first","second","third"]);
  });
  it("prefills only active medicines and validates blank, future and reversed courses",()=>{
    const meds= [{name:"active",course_status:"active" as const},{name:"stopped",course_status:"stopped" as const,ended_on:"2026-11-30"},{name:"future",started_on:"2026-12-02"},{name:"expired",ended_on:"2026-11-29"}];
    expect(activeMedicines(meds,"2026-12-01").map(m=>m.name)).toEqual(["active"]);
    expect(medicationProblem([],"2026-12-01")).toBeNull();
    expect(medicationProblem([{name:" "}],"2026-12-01")).toMatch(/Name/);
    expect(medicationProblem([{name:"x",started_on:"2026-12-02"}],"2026-12-01")).toMatch(/dates/);
    expect(medicationProblem([{name:"x",started_on:"2026-11-30",ended_on:"2026-11-29"}],"2026-12-01")).toMatch(/dates/);
    expect(medicationProblem([{name:"x",course_status:"stopped"}],"2026-12-01")).toMatch(/ended/);
    expect(medicationProblem(Array.from({length:25},(_,i)=>({name:"Medicine "+i})),"2026-12-01")).toBeNull();
  });
  it("searches historical updates, doctors and medicines, not only the latest title",()=>{
    const r=rec({updates:[{...rec({name:"Old symptom",doctor:"Clinic",health_medications:[{name:"Synthetic medicine"}]}),update_on:"2026-11-28",episode_position:1}]});
    expect(matchesEpisode(r,"synthetic medicine")).toBe(true);
    expect(matchesEpisode(r,"CLINIC")).toBe(true);
    expect(matchesEpisode(r,"unrelated")).toBe(false);
  });
});
