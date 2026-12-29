# Phase 0.5G — Immediate Functional and Security Fixes

**Date:** 2026-12-29  
**Branch:** `next` @ `bf326fc`  
**Addressed findings:** `BE-02`/`FE-01` (P1), `BE-03`/`GS-07` (P1), `BE-10` (P2, `limit` clamp), `SEC-02` (P1), `FE-02` (P1), `FE-03` (P1), `FE-05`/`FE-32` (P1/P2), `FE-24` (P2), `FE-25` (P2), `FE-26` (P2), `FE-34` (P2), Tailwind v4 CSS scan warning.

---

## Backend & Security Fixes

1. **`count_draft_items` IPC contract (`BE-02` / `FE-01`):** Added `rename_all = "snake_case"` to `src-tauri/src/commands.rs:146-149` so `{ repository_id }` deserializes properly instead of silently failing to `0` in the repo-removal dialog.
2. **Deferred `push_at_end` & `PushOnly` preflight (`BE-03` / `GS-07`):**
   - `has_future_push_at_end_items` now filters by `target_branch` so future items on another branch never defer pushes on the current branch.
   - `execute_item` `push_only_recovery` checks `has_future_push_at_end_items` when `mode == "push_at_end" && status == "PushPending" && retry_count == 0`, keeping deferred items pending until the final item is due.
   - `preflight(..., Operation::PushOnly)` skips working-tree fingerprint, status, and pre-staged checks so subsequent edits do not break push-only retries; instead it verifies `git merge-base --is-ancestor <hash> HEAD`.
   - Fixed misleading `"Item remains PushPending or is paused."` message to `"Item has been paused."`.
   - Strengthened `phase5_integration.rs` `push_at_end_semantics_deferred_push` to tick a second time while `id2` is still in the future.
3. **`open_in_explorer` & `capture_fingerprints` validation (`SEC-02`):**
   - `open_in_explorer` canonicalizes path, requires `is_dir()`, and rejects any path not matching a registered repository in SQLite.
   - `capture_fingerprints` verifies `repository_path` matches the item's persisted repository and validates all `expected_index_paths` (including rename `original_path`).
4. **`list_activity_events` limit clamp (`BE-10`):** Clamped `limit` to `1..=1000` (preventing SQLite `LIMIT -1` unbounded queries).

## Frontend Correctness Fixes (No Redesign)

1. **`src/styles.css`:** Added `@source not "../docs";` to eliminate the Tailwind v4 CSS warning caused by scanning literal ``bg-[var(--color-*)]`` inside `docs/audit/`.
2. **`ChangesView.tsx` (`FE-03`):** Added `"All"` filter tab so users can clear type filters without remounting.
3. **`ActivityView.tsx` (`FE-02`):** Aligned `INTERNAL_EVENT_TYPES` and `getEventCategory` with actual Rust `event_type` values (`push_deferred`, `push_retry`, `push_started`, `push_succeeded`, `completed`, `missed_schedule_*`, `reconciliation_completed`, `retry_exhausted`).
4. **`DraftsView.tsx` (`FE-05`, `FE-26`, `FE-32`, `FE-34`):**
   - Grouped by `item.scheduled_time` directly so unscheduled drafts appear under `"Pending Schedule"`.
   - Cleared `selectedIds` on status-tab switch and fixed `allVisibleSelected` check.
   - Added `window.confirm` before bulk delete, restricted bulk **Run Now** to executable statuses (`Scheduled`, `Paused`, `PushPending`), added tooltip when disabled, and collected/surfaced per-item errors.
5. **`OnboardingFlow.tsx` & `SettingsView.tsx` (`FE-24`, `FE-25`):** Guarded `gitCheck()` effects with `!checkError` / `!gitCheckAttempted` to stop infinite IPC retry loops on failure.

## Deferred to Phase 3+
- `SEC-01` (`"csp": null` in `tauri.conf.json`): Requires live WebView2 runtime check of dev/prod asset origins and GitHub API update fetch before locking down.
- `FE-23` (left-rail Refresh Status wiring to `RepoView`), `FE-06`/`FE-07`/`FE-08` (Radix Dialog, contrast, focus rings), and `FE-04`/`FE-18` (Tauri events) remain tracked in the master roadmap.
