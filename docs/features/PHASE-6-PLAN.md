# GitOutbox — Phase 6 Feature Development Plan

**Status:** Phase 6A–6D complete — see [PHASE-6-FINAL-REPORT.md](PHASE-6-FINAL-REPORT.md).
**Branch / Baseline:** `next` · `v0.2.2` · Commit `22651d2` · MIT license · pure-`std` `crates/gitoutbox-core`.
**Authoritative Inputs:** [AGENTS.md](../../AGENTS.md), [GitOutbox-PRD.md](../product/GitOutbox-PRD.md), [ROADMAP.md](../product/ROADMAP.md), [DECISIONS.md](../product/DECISIONS.md), [PHASE-5-FINAL-REPORT.md](../architecture/PHASE-5-FINAL-REPORT.md).

---

## 1. Roadmap & PRD Reconciliation (`R01`–`R10` + Post-Release)

Every planned feature classified against the actual codebase at commit `22651d2`:

| Area / ID | Feature | Classification | Evidence / Gap Summary |
| --- | --- | --- | --- |
| **R01** | Register multiple local repos, show active path & branch | **Complete** | Implemented in `repositories.rs`, `LeftRail`, `RepoView`; `repo:status` emitted on inspect. |
| **R01** | Show configured remote & pending-work impact on repo removal | **Partially implemented** | `list_remotes` exists (sanitized URLs), but repo header omits remote summary and remove dialog does not show affected `delivery_jobs` / `recurring_rules` / snapshot counts. |
| **R02** | Explorer (`untracked`/`modified`/`deleted`/`renamed`), read-only diff viewer, keyboard nav | **Complete** | Phase 4E/4E.7 + `diff_integration` (12/12) + lazy `DiffViewer` split. |
| **R03** | Build, edit, discard drafts; templates; multi-file groups; visual commit builder; overlap detection | **Complete** | Phase 4F + `BatchCommitBuilder` + `CommitMessageEditor` + ownership checks. |
| **R03** | **Duplicate draft** action | **Missing** | Explicitly listed in PRD `R03` and `ROADMAP.md`; absent from `DraftsView.tsx` and `commands/drafts.rs`. |
| **R04** | Immutable local snapshots, compare vs disk (diff), revise, scheduling block, GC | **Complete** | Phase 5D/5E/5J (`snapshot_store.rs`, `snapshot_exec.rs`, `SnapshotPanel.tsx`). |
| **R05** | Independent commit/push jobs, batch push-at-end, existing-commit push, outgoing disclosure | **Partially implemented** | Full backend + `DeliveryWorkflowDialogs.tsx` exist in **Jobs & Rules**, but `ScheduleComposer.tsx` still targets legacy `schedule_items` only; unifying both flows avoids split mental models. |
| **R06** | All 4 scheduling modes (`Exact`, `Interval`, `Window`, `Multi-day`), `Even`/`Variable`/`Shuffle`, missed-run policies, recurring rules, OS DST & sleep/wake | **Partially implemented** | All 4 modes + `recurring_rules` + `ClockDriftMonitor` implemented. Gaps: explicit draft selection/ordering for recurring rules, midnight-crossing window preview note, and unified `timeFormat` (`12h`/`24h`) display. |
| **R07** | Unified cross-repo Outbox (`Timeline`, `Calendar`, `List`, `Jobs & Rules`), search, pause/resume/cancel | **Partially implemented** | Implemented, but `StatusBar` tracks only legacy `pendingCount`; Outbox vs Jobs & Rules duplicate search bars; cross-repo bulk actions lack eligible vs excluded counts; `reschedule_delivery_job` lacks a UI dialog. |
| **R08** | Activity history, `execution_attempts`, rotating 5×2 MB redacted logs, diagnostics bundle export | **Complete** | Phase 4H + 5E/5H/5J (`logging.rs`, `diagnostics.rs`, `Settings > Diagnostics`). |
| **R09** | Four-theme redesign, onboarding, `Ctrl+K` palette, toasts, typed events | **Complete** | Phase 4A–4J.1 + 5H (`events.ts`). Native Windows WebView2 scaling/tray QA deferred to Phase 8. |
| **R10** | Atomic `V3→V8` migrations, `VACUUM INTO` backup, legacy draft labeling | **Complete** | Verified synthetically (`phase5cd`/`5ei`/`5j`); authentic pre-Phase-5 binary DB fixture test deferred to Phase 8. |
| **Stretch** | Hunk-level assignment / partial-file staging | **Deferred to a later phase** | Per PRD §7 ("Implement full-file selection first"). |
| **Stretch** | User-configurable validation gates & arbitrary DAG chains | **Deferred to a later phase** | Current commit→push single-dependency DAG covers `R05`. |
| **Post-Release** | Companion CLI (`gitoutbox` CLI) & draft-only local MCP server | **Deferred to a later phase** | Per PRD §7 & `DECISIONS.md` #3 ("After the desktop release"). Note: *only* optional Phase 6 scoping decision below (§5). |
| **Post-Release** | Optional built-in AI assistance | **Deferred to a later phase** | Per `DECISIONS.md` #3 (after CLI/MCP, must remain offline-usable). |
| **Post-Release** | macOS & Linux platform ports | **Deferred to a later phase** | Per `DECISIONS.md` #5 (Windows first). |

---

## 2. Remaining Phase 6 Requirements

Only PRD-backed gaps that are **not** already finished in Phases 4–5:

1. **Unified delivery workflows (`R05`, `R06`):**
   - Integrate delivery-mode choices (`commit_only`, `commit_later`, `commit_now`, `commit_now_push_now`, `commit_now_push_later`, `independent`, `batch_push_at_end`) directly into `ScheduleComposer.tsx` and draft actions so users have one cohesive scheduling entry point.
   - Add a **Reschedule delivery job** dialog wired to existing `reschedule_delivery_job` IPC.
   - Surface midnight-crossing window explanations and DST preview notes inside `ScheduleComposer`.
   - Support **explicit draft pinning & consumption ordering** for recurring rules (optional explicit queue list alongside existing FIFO oldest-approved-draft default).
2. **Draft & repository management (`R01`, `R03`):**
   - **Duplicate draft** command & UI action (copies message, branch, and non-conflicting files — clears snapshot/schedule metadata safely and flags any path ownership conflicts instead of silently duplicating ownership).
   - **Repository header remote summary** (sanitized URL + default remote name via existing `list_remotes`).
   - **Safe repository removal impact dialog** showing affected `queue_items`, active `delivery_jobs`, `recurring_rules`, and snapshot storage bytes before confirmation (never deletes repo files).
3. **Outbox unification & bulk parity (`R07`):**
   - Eligible vs excluded count preview for bulk Outbox actions (reschedule, pause/cancel, retry).
   - Unified `Check remote` action inside `DeliveryInspector` / `AttemptHistorySection` for push-pending/uncertain items linked to a `delivery_job`, plus explicit remote check for legacy `PushPending` items (using `verify_remote_commit_status`).
4. **External AI / CLI / MCP:**
   - **Authoritative PRD boundary:** Per [GitOutbox-PRD.md §7](../product/GitOutbox-PRD.md), CLI and draft-only MCP are **post-desktop-release** work (not Phase 6 release blockers). They are excluded from Phase 6 implementation by default to protect delivery scope and Phase 7/8 Windows hardening. See Decision #3 in §5 if the owner wants to pull a minimal read/draft-only CLI prototype forward.

---

## 3. Phase 5 Carry-Forward Triage

| Carry-Forward Issue | Severity | Assigned Phase | Specific Fix |
| --- | :---: | :---: | --- |
| **Scheduled job status-bar consistency** (`StatusBar.tsx` reads only legacy `pendingCount`) | **P1** | **Phase 6B** | Pass combined active count + next delivery timestamp sourced from non-overlapping legacy items + `delivery_jobs` (never double-counted). |
| **Active vs unresolved job counters** (Outbox header, sidebar badges, tab counts) | **P1** | **Phase 6B** | Unify shared `summarizeDeliveryCounts()` selector covering `scheduled`, `waiting_dependency`, `running`, `paused`, `uncertain` across `App`, `LeftRail`, `OutboxView`, and `StatusBar`. |
| **Uncertain push verification & recovery safety** | **P1** | **Phase 6B** | Wire read-only `Check remote` directly into `DeliveryInspector` / `AttemptHistorySection` (and legacy `PushPending` items); keep `"Retry push"` gated until remote check completes or user confirms rejection/pre-send failure. |
| **Explicit recurring draft selection** | **P2** | **Phase 6C** | Add optional `recurring_rule_drafts(rule_id, queue_item_id, position)` table (Schema `V9`, additive) allowing users to explicitly select & order approved drafts per rule, falling back to oldest-approved FIFO when empty. |
| **Delivery dialog padding and layout** (`DeliveryWorkflowDialogs.tsx`) | **P2** | **Phase 6B** | Polish padding, footer separation, styled select controls matching design tokens, and responsive narrow-viewport stacking. |
| **Duplicate Jobs & Rules search/filter controls** | **P2** | **Phase 6B** | Lift search query from `DeliveryJobsPanel` into `OutboxView`'s single header search bar so there is never a second stacked `Filter jobs…` input. |
| **Consistent date and time formatting** | **P2** | **Phase 6B** | Replace raw `new Date(...).toLocaleString()` in `DeliveryJobsPanel.tsx`, `DeliveryWorkflowDialogs.tsx`, and `AttemptHistorySection.tsx` with shared `formatDateTime(ts, timeFormat)` respecting `12h`/`24h` preferences. |
| **Remaining typed IPC migration** (`Result<T, String>` → `Result<T, AppError>`) | **P2** | **Phase 6D** *(or 6C tail)* | Migrate domain-by-domain backend commands (`delivery`, `recurrence`, `drafts`, `scheduling`, `execution`, `repo`, `system`, `diagnostics`) to `Result<T, AppError>` and simplify `parseAppError` in `src/lib/ipc.ts`. |
| **6 pre-existing Biome drag warnings** (`BatchCommitBuilder.tsx`) | **P3** | **Phase 6B** *(opportunistic)* | Only address if touching `BatchCommitBuilder.tsx`; never weaken lint rules or break keyboard alternatives. |
| **Native Windows WebView2 interactive QA** | **P1** | **Phase 8** *(or pre-Phase-6 smoke)* | Execute checklist from `PHASE-5-FINAL-REPORT.md §8` in isolated `%APPDATA%` session (tray, second instance, OS quit dialog, live hooks/signing). |
| **Explicit WebView2 CSP (`SEC-01`)** | **P1** | **Phase 7** | Replace `"csp": null` in `tauri.conf.json` with verified explicit CSP. |
| **Authentic `v0.2.2` binary DB upgrade fixture** | **P2** | **Phase 8** | Validate against a sanitized real `v0.2.2` DB snapshot. |

---

## 4. Proposed Phase 6 Execution Sequence (3 Focused Prompts)

Optimized for **3 cohesive implementation prompts** minimizing churn and keeping each checkpoint buildable and testable:

### Group 6B — Consistency, Recovery UX & Control Polish *(Complexity: Medium)*
- **Dependencies:** Phase 5 checkpoint (`22651d2`).
- **Features & Carry-Forwards:**
  - Single-source delivery count selector (`summarizeDeliveryCounts`) synchronizing `LeftRail`, `OutboxView`, `DeliveryJobsPanel`, and `StatusBar` (zero double-counting between legacy items & `delivery_jobs`).
  - Remove duplicate `Filter jobs…` input by lifting `OutboxView`'s single search query down into `DeliveryJobsPanel`.
  - Shared `formatDateTime` / `timeFormat` (`12h`/`24h`) across `DeliveryJobsPanel`, `DeliveryWorkflowDialogs`, and `AttemptHistorySection`.
  - Polish `DeliveryWorkflowDialogs.tsx` spacing, borders, select controls, and narrow-viewport layout.
  - Add **Reschedule delivery job** dialog wired to existing `reschedule_delivery_job`.
  - Wire read-only `Check remote` inside `DeliveryInspector` / `AttemptHistorySection` (including legacy `PushPending` remote check).
- **Backend changes:** Small additive command `check_remote_for_item(item_id)` reusing `gitoutbox_core::push::verify_remote_commit_status`. Zero schema changes.
- **Frontend changes:** `src/lib/deliveryCounts.ts` (new helper), `StatusBar.tsx`, `LeftRail.tsx`, `OutboxView.tsx`, `DeliveryJobsPanel.tsx`, `DeliveryWorkflowDialogs.tsx`, `DeliveryInspector.tsx`, `AttemptHistorySection.tsx`.
- **Acceptance criteria:**
  - Header, tab badges, sidebar, and `StatusBar` report identical active/unresolved counts across mixed legacy + `delivery_jobs` fixtures.
  - Only one search input appears on **Jobs & Rules**.
  - Switching `12h`/`24h` in Settings updates every job, dialog preview, and attempt timestamp.
  - `Check remote` runs cleanly on both `delivery_jobs` and legacy `PushPending` without mutating local commits.
  - Rescheduling a `pending` or `paused` job updates persisted `scheduled_time` and refreshes views via typed event.

### Group 6C — Unified Workflows, Draft Duplication, Repo Impact & Recurring Draft Pinning *(Complexity: High)*
- **Dependencies:** Group 6B.
- **Features & Carry-Forwards:**
  - **Duplicate draft** (`R03`) with explicit conflict disclosure (never duplicates active file ownership; clears snapshot/schedule state).
  - **Unified `ScheduleComposer` delivery modes** (`R05`/`R06`): integrate `commit_only` / `independent` / `commit_now_push_later` / `batch_push_at_end` entry points directly from Drafts and Repo views, plus midnight-crossing window explanation & DST notes.
  - **Explicit recurring draft selection & ordering** (`recurring_rule_drafts`, additive Schema `V9`, optional FIFO fallback when no drafts are pinned).
  - **Repository management enhancements** (`R01`): sanitized remote URL summary in repo header + remove-repo confirmation dialog displaying exact affected counts (`queue_items`, active `delivery_jobs`, `recurring_rules`, snapshots).
  - **Outbox bulk action parity** (`R07`): show eligible vs excluded item counts before confirming bulk pause, cancel, reschedule, or retry.
- **Backend changes:** Additive Schema `V9` (`recurring_rule_drafts` table + index inside single-tx migration), `duplicate_queue_item`, `get_repository_removal_impact`, `set_recurring_rule_drafts` / `list_recurring_rule_drafts`.
- **Frontend changes:** `DraftsView.tsx`, `ScheduleComposer.tsx`, `RepoView.tsx`, `LeftRail.tsx` (remove dialog), `OutboxView.tsx` (bulk summary), `DeliveryWorkflowDialogs.tsx` (draft pinning UI inside `RecurringRuleDialog`).
- **Acceptance criteria:**
  - Duplicating a draft copies message/branch and blocks overlapping active ownership with a clear explanation (never silently drops files).
  - Removing a repo accurately reports affected jobs/rules/snapshots and never touches repo files on disk.
  - Recurring rule with pinned drafts consumes them in user-specified order and never consumes unpinned/consumed drafts.
  - `V8 → V9` migration is transactional, backs up with `VACUUM INTO`, and preserves all existing data.
  - Bulk Outbox actions show exact eligible/excluded counts and preserve completed commits when cancelling dependent pushes.

### Group 6D — Typed IPC `AppError` Migration & Phase 6 Verification *(Complexity: Medium–High)*
- **Dependencies:** Group 6C.
- **Features & Carry-Forwards:**
  - Migrate Tauri IPC commands from `Result<T, String>` to structured `Result<T, AppError>` across all command modules (`delivery`, `recurrence`, `drafts`, `scheduling`, `execution`, `repo`, `system`, `diagnostics`).
  - Update `src/lib/ipc.ts` and error-rendering call sites to consume structured `{ code, message, commit_created, pushed, safe_next_step }` directly (keeping unit test coverage for `parseAppError`).
  - Add IPC contract parity test asserting every registered command, required field, and error envelope shape.
  - Run full quality gates (`cargo fmt`, `cargo clippy`, `cargo test --workspace`, `npm run check`, `npm audit`, `npm run build`), capture final Phase 6 screenshots (including Light theme and narrow `860×780`), and write `docs/features/PHASE-6-FINAL-REPORT.md`.
- **Backend changes:** Command return types (`AppResult<T>`) + `#[derive(Serialize)]` contract verification tests.
- **Frontend changes:** `src/lib/ipc.ts`, streamlined error presentation across dialogs/views, `tests/ipc-contract.spec.ts`.
- **Acceptance criteria:**
  - Every mutating/execution IPC command returns structured `{ code, message, commit_created, pushed, safe_next_step }` on error.
  - Zero raw SQL/credential leakage in error payloads.
  - All Rust, Vitest, legacy JS, lint, format, audit, and build gates pass.
  - `crates/gitoutbox-core` remains zero-dependency (pure `std`).

---

## 5. Decisions Requiring Product-Owner Approval

| # | Decision | Recommended Default | Rationale |
| --- | --- | --- | --- |
| **1** | **Duplicate draft conflict policy (`6C`):** Should duplicating a draft whose files are already owned create an empty/unassigned draft copy, or warn and require picking non-conflicting files first? | **Warn & open Composer pre-filled** (require explicit file resolution before saving). | Preserves strict single-owner file assignment invariant; avoids creating broken empty drafts. |
| **2** | **Recurring rule draft pinning (`6C`):** When a pinned draft list finishes, should the rule pause (`completed`/`empty`) or fall back to oldest unconsumed FIFO drafts? | **Stop & show "No pinned drafts remaining"** when explicit pinning is enabled; keep FIFO only when no drafts were pinned. | Predictable user control — never unexpectedly dispatches an unapproved draft. |
| **3** | **External CLI & local MCP timing:** Keep CLI/MCP post-desktop-release per PRD §7, or pull a read/draft-only prototype into Phase 6E? | **Keep deferred (post-desktop-release)** until Phases 7–8 Windows safety & WebView2 QA pass. | Protects focus and keeps attack surface minimal before `SEC-01` CSP hardening. |
| **4** | **Full `AppError` IPC break (`6D`):** Switch all IPC commands to structured `Result<T, AppError>` in one pass in 6D, or keep legacy `String` compatibility on `queue_items`? | **Switch all in 6D** (internal desktop IPC only; no external API callers exist yet). | Eliminates dual error parsing before Phase 7 security audit and future CLI/MCP contracts. |
| **5** | **Pre-Phase-6 native smoke test:** Run the deferred Phase 5 Windows WebView2 interactive smoke checklist before `6B`, or batch it into Phase 8? | **Run a short 10-minute smoke check before `6C`** (especially tray quit, second instance, and live snapshot commit). | Catches any platform-specific WebView2 regression early before piling on Schema `V9` + unified `ScheduleComposer`. |
