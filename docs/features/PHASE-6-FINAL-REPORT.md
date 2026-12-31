# GitOutbox — Phase 6 Final Report

**Status:** Phase 6A–6D complete. Stopped before Phase 7.
**Branch / Version:** `next` · `v0.2.2` · MIT license · zero-dependency pure-`std` `crates/gitoutbox-core`.
**Related Docs:** [PHASE-6-PLAN.md](PHASE-6-PLAN.md), [PHASE-5-FINAL-REPORT.md](../architecture/PHASE-5-FINAL-REPORT.md), [ROADMAP.md](../product/ROADMAP.md), [AGENTS.md](../../AGENTS.md).

---

## 1. Completed Phase 6 Functionality

### 6B — Consistency, Recovery & UI Polish
- **Unified delivery counters** ([deliveryCounts.ts](../../src/lib/deliveryCounts.ts)): `summarizeDeliveryCounts` deduplicates linked legacy `queue_items` and `delivery_jobs` via `managedItemIds`, exposes `independentJobs`, and computes `nextDeliveryTime` strictly from genuinely executable scheduled operations (`Scheduled` / `pending` — excluding `PushPending`, `waiting_dependency`, `paused`, `uncertain`, `failed`).
- **Outbox / Jobs & Rules synchronization** ([OutboxView.tsx](../../src/components/layout/OutboxView.tsx), [App.tsx](../../src/app/App.tsx), [StatusBar.tsx](../../src/components/layout/StatusBar.tsx)): Single search bar lifted to `OutboxView` (duplicate `Filter jobs…` removed), global vs filtered visible counts distinguished (`3 of 3 deliveries · 1 independent job`, `5 active global`).
- **In-place remote verification** ([DeliveryInspector.tsx](../../src/components/layout/DeliveryInspector.tsx), [AttemptHistorySection.tsx](../../src/features/delivery/AttemptHistorySection.tsx), [delivery.rs](../../src-tauri/src/commands/delivery.rs)): Added `check_remote_for_item` reusing `verify_remote_commit_status`; preserves uncertainty on inconclusive checks and never downgrades confirmed commits.
- **Job rescheduling & formatting polish** ([DeliveryWorkflowDialogs.tsx](../../src/features/delivery/DeliveryWorkflowDialogs.tsx), [DeliveryJobsPanel.tsx](../../src/features/delivery/DeliveryJobsPanel.tsx)): Added `RescheduleDeliveryJobDialog` wired to `reschedule_delivery_job` with dependency/overlap checks and no-op guard; consistent `formatDateTime(ts, timeFormat)` (`12h`/`24h`/`System`), readable status labels, and `px-5 py-4` horizontal dialog padding.

### 6C — Unified Workflows, Duplicate Draft, Repo Impact & Recurring Pinning
- **Unified `ScheduleComposer` delivery workflows** ([ScheduleComposer.tsx](../../src/components/ScheduleComposer.tsx)): Added `Delivery operation` selector supporting `Default`, `Independent commit & push jobs`, and `Commit multiple & push once at end` with remote selection, push delay, and timezone/DST/window notes. All 7 approved delivery modes remain accessible across `ScheduleComposer` and `IndependentDeliveryDialog` without duplicating dialogs.
- **Safe Duplicate draft** ([DraftsView.tsx](../../src/components/DraftsView.tsx), [ComposerDialog.tsx](../../src/components/ComposerDialog.tsx)): Opens a new draft (`existing: null`, never copying snapshot/attempts/schedule/commit/push/recurring state), flags active ownership conflicts, and disables saving until resolved.
- **Repository management & removal impact** ([RepoView.tsx](../../src/components/RepoView.tsx), [repositories.rs](../../src-tauri/src/db/repositories.rs), [App.tsx](../../src/app/App.tsx)): Repo header shows default remote name + sanitized URL; `get_repository_removal_impact` counts drafts, scheduled, active jobs, uncertain, running, recurring rules, snapshots, referenced bytes, and shared-aware reclaimable bytes; `remove_repository` refuses deletion when running or uncertain operations exist.
- **Bulk Outbox actions** ([OutboxView.tsx](../../src/components/layout/OutboxView.tsx)): Inline selection bar (`Reschedule`, `Pause`, `Resume`, `Retry`, `Cancel to draft`) with confirmation modals reporting selected/eligible/excluded counts, fully wrapped exclusion reasons, and affected dependent jobs.

### 6D — Review Fixes, Bulk Rescheduling & Complete Typed IPC
- **Bulk rescheduling** ([jobs.rs](../../src-tauri/src/db/jobs.rs), [delivery.rs](../../src-tauri/src/commands/delivery.rs), [DeliveryWorkflowDialogs.tsx](../../src/features/delivery/DeliveryWorkflowDialogs.tsx)): Added `bulk_reschedule_deliveries` IPC & `BulkRescheduleDialog` revalidating eligibility and dependency ordering in SQLite, preserving relative spacing, disabling minute-level no-op submissions, and reporting per-entry skips.
- **Exhausted selected-draft resume protection** ([schedules.rs](../../src-tauri/src/db/schedules.rs), [recurrence.rs](../../src-tauri/src/commands/recurrence.rs), [DeliveryJobsPanel.tsx](../../src/features/delivery/DeliveryJobsPanel.tsx)): Blocks resuming exhausted `selected` rules in both backend (`NO_SELECTED_DRAFTS`) and UI (`Resume` disabled, `Assign drafts` shown).

---

## 2. Schema V9 Details

Added in [migrations.rs](../../src-tauri/src/db/migrations.rs) (`CURRENT_SCHEMA_VERSION = 9`) inside the single atomic `BEGIN IMMEDIATE … COMMIT` transaction with `VACUUM INTO` pre-migration backup:
- `ALTER TABLE recurring_rules ADD COLUMN consumption_mode TEXT NOT NULL DEFAULT 'fifo' CHECK (consumption_mode IN ('fifo', 'selected'))` — existing rules safely remain `'fifo'`.
- `CREATE TABLE recurring_rule_drafts (id, rule_id, queue_item_id, position, created_at)` with `UNIQUE(rule_id, queue_item_id)`, `ON DELETE CASCADE`, and ordering/lookup indexes.
- `selected` rules consume strictly in `(position ASC, id ASC)` order and pause with `no_selected_drafts` when exhausted (never falling back to FIFO).

---

## 3. Typed IPC `AppError` Migration

- Migrated **every registered `#[tauri::command]` handler** across all 9 command modules (`delivery`, `diagnostics`, `diff`, `drafts`, `execution`, `recurrence`, `repo`, `scheduling`, `system`) from `Result<T, String>` to `AppResult<T>` (`Result<T, AppError>`).
- Serialized envelope: `{ code, message, commit_created, pushed, safe_next_step }` with credential and raw SQL sanitization in [error.rs](../../src-tauri/src/error.rs).
- Frontend ([ipc.ts](../../src/lib/ipc.ts)) updated with `isAppErrorEnvelope`, simplified `parseAppError` (safe `TRANSPORT_ERROR` / `unknown` fallback for unexpected transport errors only), and `formatAppError`.
- Automated contract test in [phase6d_integration.rs](../../src-tauri/tests/phase6d_integration.rs) verifies every frontend `invoke("…")` is registered in `src-tauri/src/lib.rs` and asserts zero `Result<…, String>` command signatures remain.

---

## 4. Confirmed Defects & Corrections

| # | Defect | Root Cause | Resolution |
|---|---|---|---|
| A | Window Even 2-draft screenshot showed `07:24` & `07:39` | Screenshot mock hardcoded `start + i * 900` (15m step) | Confirmed Rust `distribute_even` returns inclusive endpoints `[start, end]`; fixed mock & added Rust parity test. |
| B | Duplicate draft preview showed `main` while header/repo was `next` | `ComposerDialog.tsx` passed `branch` instead of `effectiveBranch` to `expandTemplate` & `CommitMessageEditor` | Computed `effectiveBranch = target?.initialBranch || branch || "main"` and used consistently across header, preview, and save payload. |
| C | Missing bulk rescheduling | Only Pause/Resume/Retry/Cancel existed | Added `bulk_reschedule_deliveries` Rust command + `BulkRescheduleDialog`. |
| D | `nextDeliveryTime` could pick `PushPending` or blocked jobs | `deliveryCounts.ts` tracked `PushPending` / `waiting_dependency` timestamps | Restricted `nextDeliveryTime` strictly to executable `Scheduled` / `pending` entries; added `independentJobs`. |
| E | Exhausted `selected` recurring rule could be resumed | `set_recurring_rule_status` and UI `Resume` didn't check eligible count | Enforced `NO_SELECTED_DRAFTS` in Rust and disabled `Resume` in UI. |
| F | Bulk reschedule no-op check missed minute rounding | Exact-second comparison vs `datetime-local` `:00` precision | Compared `Math.floor(ts / 60)` in `computeBulkReschedulePlan`. |
| G | Stale `user_version == 8` test assertions | `phase5ei_integration.rs:148` & `phase5j_safety.rs:416` hardcoded `8` | Updated both to `i64::from(migrations::CURRENT_SCHEMA_VERSION)`. |
| H | Truncated bulk exclusions & raw status strings | `truncate` class & raw `item.status` / `rule.status` | Switched to wrapped text + `formatStatusLabel` / capitalized badges. |

---

## 5. Automated Verification Results (`test-verified`)

All runs executed after the final source edits:

- **`cargo fmt --all -- --check`:** exit 0.
- **`cargo clippy --workspace --all-targets --no-deps`:** exit 0, 0 warnings.
- **`cargo test --workspace --no-fail-fast`:** **237 passed, 0 failed, 0 ignored**:
  - `gitoutbox_core` unit tests: **102**
  - `diff_integration`: **12**
  - `repo_integration`: **8**
  - `gitoutbox_lib` unit tests: **51**
  - `phase2_integration`: **1**
  - `phase4_integration`: **17**
  - `phase5_integration`: **18**
  - `phase5cd_integration`: **5**
  - `phase5ei_integration`: **7**
  - `phase5j_safety`: **6**
  - `phase6bc_integration`: **4**
  - `phase6d_integration`: **6**
- **`npm run check`:** exit 0 (`tsc --noEmit` 0 errors; `biome lint` 0 errors / **6 pre-existing** drag-handler warnings in `BatchCommitBuilder.tsx`; `biome format` clean; 3 legacy suites passed; **15 Vitest files / 73 tests passed**; Vite production build in **691ms**, main chunk `361.40 kB` / `103.20 kB` gzip).
- **`npm audit` & `npm audit --omit=dev`:** **0 vulnerabilities**.
- **`cargo build -p gitoutbox --bin gitoutbox`:** exit 0 (`0.68s`).

---

## 6. Screenshot & Native Verification Status

- **Browser mocked-IPC screenshots (`browser mocked-IPC verified`):** 10 targeted states inspected in `phase-6d-screenshots.md` artifact (2-draft Window Even inclusive endpoints, Duplicate draft branch preservation, Bulk Reschedule preview, wrapped exclusions, disabled Resume, unified Delivery operation, counter sync, crisp `DeliveryInspector` remote check result, populated `RepoView` file tree, and narrow `860×780` layout).
- **Native Windows smoke check (`runtime-verified` startup & single-instance only):**
  - Launched `target/debug/gitoutbox.exe`: stayed alive >3s with native window title `"GitOutbox"`.
  - Second launch exited cleanly (`EXIT_CODE=0`), confirming `tauri-plugin-single-instance` prevents duplicate instances.
  - **Blocker / boundary:** On Windows, Tauri resolves `FOLDERID_RoamingAppData` via Win32 API and ignores `APPDATA`/`LOCALAPPDATA` env-var overrides; interactive UI automation (repo registration, snapshot commit, scheduling restart persistence, tray hide/restore, quit dialog) cannot be driven safely from this headless shell. Deferred to Phase 8 dedicated Windows WebView2 QA.

---

## 7. Remaining Limitations & Carry-Forwards

| Item | Target Phase | Notes |
|---|---|---|
| Explicit WebView2 CSP (`"csp": null` in `tauri.conf.json`) | **Phase 7** | Security hardening (`SEC-01`). |
| Full interactive Windows WebView2 QA (tray, quit warning, live hooks/signing, 125% DPI) | **Phase 8** | Requires interactive Windows desktop session. |
| Authentic pre-Phase-5 `v0.2.2` binary DB upgrade test | **Phase 8** | Synthetic `V3`/`V4`/`V5`/`V8 → V9` paths are test-verified. |
| 6 pre-existing Biome drag-handler a11y warnings (`BatchCommitBuilder.tsx`) | **Phase 7/8** | Keyboard alternatives already exist. |
| Companion CLI & draft-only MCP server | **Post-Release** | Per PRD §7 and `DECISIONS.md` #3. |
| Hunk-level / partial-file staging | **Post-Release** | Full-file selection only in v1. |
