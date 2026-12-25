# Ledger — design contract (0041 + 0042)

- One owner-scoped ledger_entries table. Kinds: income, expense, receivable (money lent/owed to you), payable (money borrowed/owed by you), repayment_in, repayment_out. Principal and repayments never enter income, spending or net. Each repayment references exactly one same-owner IOU; direction must match. Outstanding = principal minus confirmed repayments; settled is derived, not independently writable.
- INR integer paise (bigint storage, per-entry max 1,000,000,000,000 paise; API safe integer). Aggregate with BigInt. IST calendar days/months, timestamp stored as timestamptz. Due date is a calendar date.
- All creates and edits pass through ledger_write, authenticated owner from auth.uid(). Per-owner transaction lock serializes validation, duplicate checking, relationships and reminder updates. RLS read only; no direct client writes. UUID is idempotency key; optional owner-unique normalized reference (UPI), exact duplicate detection for otherwise identical manual entries. Same UUID retry must be same content. Source is initially manual; review entries do not affect confirmed totals/balances/reminders. No importing or moving money.
- Editing/deleting a linked repayment recomputes the old/new IOU; overpayment, wrong direction, cross-owner link, changing/deleting IOU with incompatible existing repayments are rejected. Delete repayment first if deleting its IOU. No silent unlink or cascade.
- Existing notification_jobs durable queue (already drained by the enabled scheduler). Create one reminder at 09:00 IST the day before, due day, and day after; if already overdue, queue an immediate overdue reminder. No daily spam. Atomic cancel pending jobs on settlement/deletion/due-date change. Reopening restores applicable pending reminders; already delivered phases do not repeat. A notification already claimed by the delivery worker cannot be recalled. In Pocket Tickets, notifications identify the person (up to 80 characters) and direction, but never disclose amounts. Mark done and 10-minute Snooze go through the owner-scoped reminder RPC; duplicate/stale actions are no-ops.
- UI uses existing My Pro design tokens, desktop nav/mobile ring and notification deep links. Pocket Tickets dashboard displays spending, receive/pay balances, and one add button. History keeps search/filter/month controls, six-month income/expense and category reports, and money-in entry. Due dates are optional; undated IOUs have no reminders. Hide amounts also hides chart proportions and ticket payment progress; forms are explicit entry contexts.

## Verification (2026-12-25)

- Shared and notification tests: 23 passed (6 Ledger arithmetic/report tests; includes IST month rollover and large aggregate exactness).
- Render API: 4 tests passed (validation, one RPC, conflict and overpayment error handling).
- Mobile navigation and swipe: 14 tests passed (including eight-section ring).
- Disposable PGlite PostgreSQL: 12 scenarios passed using the actual 0041 migration and real 0034 notification queue schema, including partial settlement, rejected overpayment rollback, linked edit/delete, duplicate request/reference, cross-owner/direct-write protection, due-date rescheduling and cancellation before worker claim.
- Chromium fixture (synthetic, mocked API): nine assertions passed: 390px Activity and Reports overflow, 390px repayment sheet, hidden charts, settlement, add sheet, search, desktop Reports overflow and no runtime errors. Visual inspection confirmed opaque category ring, chart labels and dark/color theme.
- Frontend, Render and shared TypeScript checks passed. Production frontend build passed (existing Lottie eval warnings).
- Rollout: apply 0041 only after previous migrations, deploy core/web and verify with a synthetic IOU. Real hosted migration, actual scheduler push delivery and physical-device behavior are separate release gates. No production account data or live payments were used.

Test commands:
```sh
pnpm --dir shared test src/ledger.test.ts src/notify.test.ts
npm --prefix backend-render test -- test/ledger.test.ts
pnpm --dir frontend test src/components/MobileNavSheet.test.tsx src/lib/useTabSwipe.test.ts
# Install @electric-sql/pglite into an isolated directory; use its dist/index.js:
MYPRO_PGLITE=/path/to/pglite/dist/index.js node supabase/tests/ledger.mjs
```

## Pocket Tickets redesign (0042, Dec 25, 2026)

- Option B approved, with the pastel pigments reduced approximately 5%. Existing Color/Monochrome modes and tab navigation retained.
- The financial tables, reference uniqueness, arithmetic helpers, and single ledger_write mutation gateway remain intact. Migration 0042 relaxes only the IOU due-date constraint and adds the ledger reminder action state; no existing entry is rewritten. A quick expense with no merchant uses a neutral “Unspecified merchant” value; merchant/date/note can be edited in History.
- Quick-entry keyboard is local and immediately rendered; recently used categories/people are chips, custom names are inline. Save records exact integer paise; the last saved mode is remembered on-device. Undo deletes the new entry through ledger_write. IOU settlement records a separate repayment, not a transfer of funds.
- Swipe shares the habit engine: 8px direction lock, deliberate 85px release, vertical pan preserved, data-no-tab-swipe, pointer capture, transform-only per-frame painting. Left reveals edit/delete; right settles after an acknowledged write. Reduced motion disables count-ups and transitions.
- Notification actions share the durable queue, authentication, lock and paise validation. A delivered notification's owner, due date and displayed person/direction are rechecked before any action. Snooze is a single new scheduled job, not a device-only alarm; queued jobs stop on settlement. A push already in flight cannot be recalled.
- Release order: apply 0041 first if not already installed, then 0042; deploy Render/web, restart the local scheduler; rebuild/install Android for the new native notification category. No payment or Gmail import.
- Verification uses synthetic data: 14 disposable PostgreSQL scenarios, 309 frontend tests, 103 shared tests, backend tests, a 390 × 844 Chromium fixture with the real Ledger components and mobile navigation. Physical device push and 60 fps on target hardware require release verification.
- With a recent chip and remembered mode, ₹320 expense requires 6 taps, ₹1,200 receivable 7, and ₹450 payable 6. Switching mode adds one; choosing a due preset adds one. New names require typing. Backend/network response time and human typing speed are not part of the mocked UI timing.
- 390px browser assertions passed: immediate keypad, all three modes, remembered mode, Undo, partial repayment, vertical drag ignored, deliberate touch-right settle and Undo, touch-left Edit/Delete reveal, History/Reports, privacy toggle, reduced motion, no horizontal overflow and zero page errors. Gesture regression checks caught and corrected a bubbling lost-pointer-capture event during touch capture transfer.
