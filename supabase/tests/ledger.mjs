// Disposable PostgreSQL via PGlite. Never connects to a hosted or production database.
// Run: MYPRO_PGLITE=/path/to/@electric-sql/pglite/dist/index.js node supabase/tests/ledger.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const { PGlite } = await import(
  process.env.MYPRO_PGLITE || "@electric-sql/pglite"
);
const db = new PGlite();
const file = (p) =>
  readFileSync(new URL("../migrations/" + p, import.meta.url), "utf8");
const run = (s) => db.exec(s),
  q = async (s, p = []) => (await db.query(s, p)).rows;
const val = async (s, p = []) => Object.values((await q(s, p))[0])[0];
const A = "00000000-0000-4000-8000-000000000001",
  B = "00000000-0000-4000-8000-000000000002";
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const R = id(11),
  P = id(12),
  Q = id(13),
  I = id(14),
  E = id(15),
  R2 = id(16),
  X = id(17);
const as = async (u) => {
  await run("reset role; set role authenticated");
  await q("select set_config('request.jwt.claim.sub',$1,false)", [u]);
};
const admin = () => run("reset role");
const write = (action, id, body = {}) =>
  val("select ledger_write($1,$2,$3::jsonb)", [
    action,
    id,
    JSON.stringify(body),
  ]);
const today = await val(
  "select ((now() at time zone 'Asia/Kolkata')::date+7)::text",
);
const entry = (kind, amount, extra = {}) => ({
  kind,
  amount_paise: amount,
  occurred_at: "2026-01-01T00:00:00+05:30",
  person: "Test Person",
  category: "",
  note: "",
  source: "manual",
  status: "confirmed",
  reference_id: null,
  iou_id: null,
  due_on: null,
  ...extra,
});
const principal = entry("receivable", 10000, { due_on: today });
const repayment = (amount, extra = {}) =>
  entry("repayment_in", amount, { iou_id: R, ...extra });
const balance = async (r) =>
  Number(
    await val(
      "select amount_paise-coalesce((select sum(amount_paise) from ledger_entries p where p.iou_id=e.id and p.status='confirmed'),0) from ledger_entries e where id=$1",
      [r],
    ),
  );
const scheduled = async (r) => {
  await admin();
  const n = await val(
    "select count(*)::int from notification_jobs where ledger_iou_id=$1 and status='scheduled'",
    [r],
  );
  await as(A);
  return n;
};
let passed = 0;
async function check(name, fn) {
  await fn();
  console.log("PASS", name);
  passed++;
}
try {
  await run(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create table auth.users(id uuid primary key,email text);
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  grant usage on schema auth,public to anon,authenticated,service_role;
  grant execute on function auth.uid() to anon,authenticated,service_role;
  alter default privileges in schema public grant select,insert,update,delete on tables to anon,authenticated,service_role;`);
  await run(
    file("0001_init.sql").replace(
      'create extension if not exists "pgcrypto";',
      "-- gen_random_uuid is built in",
    ),
  );
  await run(file("0002_rls.sql"));
  await run(file("0034_notification_delivery.sql"));
  await run(file("0041_ledger.sql"));
  await run(file("0042_ledger_pocket.sql"));
  await q(
    "insert into auth.users values($1,'test-a@example.invalid'),($2,'test-b@example.invalid')",
    [A, B],
  );
  await as(A);
  await check("create principal and three durable reminder jobs", async () => {
    assert.equal(await write("create", R, principal), R);
    assert.equal(await balance(R), 10000);
    assert.equal(await scheduled(R), 3);
  });
  await check(
    "idempotent retry and duplicate fingerprint/reference rejection",
    async () => {
      assert.equal(await write("create", R, principal), R);
      await assert.rejects(
        () => write("create", X, principal),
        /already exists/,
      );
      await assert.rejects(
        () => write("create", R, { ...principal, amount_paise: 200 }),
        /already used/,
      );
      await write(
        "create",
        I,
        entry("income", 100, { reference_id: "UPI123" }),
      );
      await assert.rejects(
        () =>
          write("create", E, entry("expense", 200, { reference_id: "upi123" })),
        /unique|duplicate/,
      );
      assert.equal(await scheduled(R), 3);
    },
  );
  await check(
    "partial payment, overpayment rollback and exact settlement",
    async () => {
      await write("create", P, repayment(3000));
      assert.equal(await balance(R), 7000);
      assert.equal(await scheduled(R), 3);
      await assert.rejects(
        () => write("create", Q, repayment(7001)),
        /exceeds/,
      );
      assert.equal(await balance(R), 7000);
      await write("create", Q, repayment(7000));
      assert.equal(await balance(R), 0);
      assert.equal(await scheduled(R), 0);
    },
  );
  await check(
    "editing linked transaction reopens, reduces and resettles; invalid edits roll back",
    async () => {
      await write("edit", Q, repayment(6500));
      assert.equal(await balance(R), 500);
      assert.equal(await scheduled(R), 3);
      await assert.rejects(() => write("edit", Q, repayment(7100)), /exceeds/);
      assert.equal(await balance(R), 500);
      await assert.rejects(
        () => write("edit", R, { ...principal, amount_paise: 9000 }),
        /exceeds/,
      );
      await assert.rejects(
        () => write("edit", R, { ...principal, kind: "payable" }),
        /do not match/,
      );
      await write("edit", Q, repayment(7000));
      assert.equal(await scheduled(R), 0);
    },
  );
  await check(
    "delete linked repayment restores balance and reminders; IOU cannot strand repayments",
    async () => {
      await assert.rejects(() => write("delete", R), /repayments first/);
      await write("delete", Q);
      assert.equal(await balance(R), 7000);
      assert.equal(await scheduled(R), 3);
      await write("delete", P);
      assert.equal(await balance(R), 10000);
    },
  );
  await check(
    "link and unlink ordinary transaction, including correct direction",
    async () => {
      await write("create", E, entry("income", 2000));
      await assert.rejects(
        () => write("edit", E, entry("repayment_out", 2000, { iou_id: R })),
        /match/,
      );
      await write("edit", E, repayment(2000));
      assert.equal(await balance(R), 8000);
      await write("edit", E, entry("income", 2000));
      assert.equal(await balance(R), 10000);
    },
  );
  await check(
    "confirmed-only balance; review confirmation checks overpayment",
    async () => {
      await write("create", P, repayment(11000, { status: "needs_review" }));
      assert.equal(await balance(R), 10000);
      await assert.rejects(() => write("edit", P, repayment(11000)), /exceeds/);
      await write("delete", P);
    },
  );
  await check(
    "cross-owner reads/writes and ledger direct insert are blocked",
    async () => {
      await as(B);
      assert.equal(await val("select count(*)::int from ledger_entries"), 0);
      await assert.rejects(() => write("edit", R, principal), /not found/);
      await assert.rejects(() => write("create", X, repayment(100)), /match/);
      await assert.rejects(
        () =>
          q(
            "insert into ledger_entries(id,user_id,kind,amount_paise,occurred_at,person) values($1,$2,'income',1,now(),'test')",
            [X, B],
          ),
        /permission denied/,
      );
      await as(A);
    },
  );
  await check(
    "DB rejects non-integer paise and orphan/wrong-person repayment",
    async () => {
      await assert.rejects(
        () => write("create", X, entry("expense", 1.2)),
        /integer paise/,
      );
      await assert.rejects(
        () => write("create", X, repayment(100, { person: "Other" })),
        /match/,
      );
    },
  );
  await check(
    "due-date changes cancel old jobs and reschedule at 09:00 IST",
    async () => {
      const nextDue = await val("select ($1::date+1)::text", [today]);
      await write("edit", R, { ...principal, due_on: nextDue });
      await admin();
      const active = await q(
        "select ledger_due_on::text as day, (due_at at time zone 'Asia/Kolkata')::time::text as clock from notification_jobs where ledger_iou_id=$1 and status='scheduled' order by due_at",
        [R],
      );
      assert.equal(active.length, 3);
      assert.ok(
        active.every((j) => j.day === nextDue && j.clock === "09:00:00"),
      );
      assert.equal(
        await val(
          "select count(*)::int from notification_jobs where ledger_iou_id=$1 and ledger_due_on=$2 and status='scheduled'",
          [R, today],
        ),
        0,
      );
      await as(A);
    },
  );
  await check(
    "already overdue IOU queues just one reminder and settlement prevents worker claim",
    async () => {
      const overdue = await val(
        "select ((now() at time zone 'Asia/Kolkata')::date-4)::text",
      );
      await write("create", X, entry("receivable", 500, { due_on: overdue }));
      assert.equal(await scheduled(X), 1);
      await write("create", P, entry("repayment_in", 500, { iou_id: X }));
      await admin();
      const job = await val(
        "select id from notification_jobs where ledger_iou_id=$1",
        [X],
      );
      assert.equal(
        (await q("select * from claim_notification_job($1)", [job])).length,
        0,
      );
      await as(A);
      await write("delete", P);
      await write("delete", X);
    },
  );
  await check(
    "deletion cancels jobs; payable repayment direction is inverse",
    async () => {
      await write("delete", R);
      assert.equal(await scheduled(R), 0);
      await write("create", R2, entry("payable", 1000, { due_on: today }));
      await write("create", Q, entry("repayment_out", 1000, { iou_id: R2 }));
      assert.equal(await balance(R2), 0);
      assert.equal(await scheduled(R2), 0);
    },
  );
  await check("undated IOUs and clearing dates cancel reminders",async()=>{
    await write("create",X,entry("receivable",1200));
    assert.equal(await scheduled(X),0);
    await write("edit",X,entry("receivable",1200,{due_on:today}));
    assert.equal(await scheduled(X),3);
    await write("edit",X,entry("receivable",1200));
    assert.equal(await scheduled(X),0);
    await assert.rejects(()=>write("create",P,entry("expense",100,{due_on:today})),/check constraint/);
    await write("delete",X);
  });
  await check("delivered reminder actions are owner-scoped, snooze is idempotent, settle stops jobs",async()=>{
    const due=await val("select ((now() at time zone 'Asia/Kolkata')::date-2)::text");
    await write("create",X,entry("receivable",1000,{due_on:due}));
    await write("create",P,entry("repayment_in",200,{iou_id:X}));
    await admin();
    const job=await val("select id from notification_jobs where ledger_iou_id=$1 and status='scheduled'",[X]);
    const delivered=async(job)=>{
      await q("insert into notifications(id,user_id,title,kind,body) select $1,$2,'Test','ledger_nudge',payload->>'body' from notification_jobs where id=$1",[job,A]);
      await q("update notification_jobs set status='sent',notification_id=$1,due_at=now()-interval '1 second' where id=$1",[job]);
    };
    await delivered(job);
    const action=(job,a)=>val("select ledger_reminder_action($1,$2)",[job,a]);
    await as(B);assert.equal((await action(job,"done")).status,"obsolete");
    await as(A);assert.equal((await action(job,"snooze")).status,"snoozed");
    assert.equal((await action(job,"snooze")).status,"obsolete");
    assert.equal(await scheduled(X),1);
    await admin();
    const next=await val("select id from notification_jobs where ledger_iou_id=$1 and status='scheduled'",[X]);
    await delivered(next);await as(A);
    const done=await action(next,"done");assert.equal(done.status,"settled");assert.equal(done.repayment_id,next);
    assert.equal(await balance(X),0);assert.equal(await scheduled(X),0);
    await write("delete",next);assert.equal(await balance(X),800);
    assert.equal((await action(next,"done")).status,"obsolete");
    await write("delete",P);await write("delete",X);
  });
  await check("Daybook backup preserves original rows and owner isolation; transfer and classification are explicit",async()=>{
    const legacy=id(91), transfer=id(92); await as(A);
    await write("create",legacy,entry("expense",12345,{category:"Coffee",person:"Unspecified merchant"}));
    await admin();const before=await val("select to_jsonb(e) from ledger_entries e where id=$1",[legacy]);
    await run(file("0047_ledger_daybook.sql"));
    assert.deepEqual(await val("select payload from mypro_ledger_backup.daybook_snapshot where id=$1",[legacy]),before);
    assert.deepEqual(await val("select to_jsonb(e)-'classification' from ledger_entries e where id=$1",[legacy]),before);
    await as(A);await assert.rejects(()=>val("select count(*) from mypro_ledger_backup.daybook_snapshot"),/permission denied/);
    await write("edit",legacy,entry("expense",12345,{category:"Coffee",person:"Unspecified merchant",classification:"Food & drinks"}));
    assert.equal(await val("select classification from ledger_entries where id=$1",[legacy]),"Food & drinks");
    await write("create",transfer,entry("transfer",50000,{person:"Bank to wallet"}));
    assert.equal(await val("select kind from ledger_entries where id=$1",[transfer]),"transfer");
    await as(B);assert.equal(await val("select count(*)::int from ledger_entries where id=$1",[transfer]),0);
    await as(A);await write("delete",transfer);await write("delete",legacy);
  });
  console.log(`${passed} PostgreSQL checks passed.`);
} finally {
  await db.close();
}
