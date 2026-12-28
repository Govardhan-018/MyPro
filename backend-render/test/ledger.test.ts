import { describe, expect, it, vi } from "vitest";
import { LedgerService } from "../src/ledger/ledger.module";
const owner = { id: "user-a", token: "verified-jwt" } as any;
const id = "00000000-0000-4000-8000-000000000011";
const body = {
  id,
  kind: "income",
  amount_paise: 101,
  occurred_at: "2026-12-01T00:00:00+05:30",
  person: "Merchant",
};
const setup = () => {
  const rpc = vi.fn().mockResolvedValue({ data: id, error: null });
  const forUser = vi.fn(() => ({ rpc }));
  const service = new LedgerService({ forUser } as any);
  return { rpc, forUser, service };
};
describe("ledger API", () => {
  it("passes authenticated creates through the single RPC", async () => {
    const { service, rpc, forUser } = setup();
    expect(await service.create(owner, body)).toEqual({ id });
    expect(forUser).toHaveBeenCalledWith("verified-jwt");
    expect(rpc).toHaveBeenCalledWith("ledger_write", {
      p_action: "create",
      p_id: id,
      p_body: {
        kind: "income",
        amount_paise: 101,
        occurred_at: body.occurred_at,
        person: "Merchant",
        category: "",
        note: "",
        due_on: null,
        iou_id: null,
        source: "manual",
        reference_id: null,
        status: "confirmed",
      },
    });
  });
  it("accepts an explicit transfer and optional classification without changing the existing RPC gateway", async()=>{
    const {service,rpc}=setup();
    await service.create(owner,{...body,kind:"transfer",person:"Bank → wallet"});
    expect(rpc.mock.calls[0][1].p_body.kind).toBe("transfer");
    await service.create(owner,{...body,kind:"expense",classification:"Food & drinks"});
    expect(rpc.mock.calls[1][1].p_body.classification).toBe("Food & drinks");
  });
  it("rejects fractional, zero, negative and out-of-range paise before DB writes", () => {
    const { service, rpc } = setup();
    for (const amount_paise of [0, 1.1, -20, 1_000_000_000_001])
      expect(() => service.create(owner, { ...body, amount_paise })).toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });
  it("maps database duplicate and overpayment rejection to non-success", async () => {
    const { service, rpc } = setup();
    rpc.mockResolvedValueOnce({
      error: { code: "23505", message: "duplicate" },
    });
    await expect(service.create(owner, body)).rejects.toMatchObject({
      status: 409,
    });
    rpc.mockResolvedValueOnce({
      error: {
        code: "23514",
        message: "Repayment exceeds the outstanding amount",
      },
    });
    await expect(service.create(owner, body)).rejects.toMatchObject({
      status: 400,
      message: "Repayment exceeds the outstanding amount",
    });
  });
  it("reminder actions use the authenticated owner RPC and reject unsupported actions", async () => {
    const { service, rpc, forUser } = setup();
    rpc.mockResolvedValueOnce({ data: { status: "settled", repayment_id: id }, error: null });
    expect(await service.reminderAction(owner, id, { action: "done" })).toEqual({
      status: "settled",
      repayment_id: id,
    });
    expect(forUser).toHaveBeenCalledWith(owner.token);
    expect(rpc).toHaveBeenCalledWith("ledger_reminder_action", { p_job: id, p_action: "done" });
    await expect(service.reminderAction(owner, id, { action: "delete" })).rejects.toMatchObject({
      status: 400,
    });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("edits and deletes through the same RPC", async () => {
    const { service, rpc } = setup();
    const { id: _, ...fields } = body;
    await service.edit(owner, id, fields);
    await service.write(owner, "delete", id, {});
    expect(rpc.mock.calls.map((c) => c[1].p_action)).toEqual(["edit", "delete"]);
  });
});
