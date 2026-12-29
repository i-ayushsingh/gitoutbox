# Phase 0.5D — Recovery and Index Preservation

**Date:** 2026-12-29  
**Branch:** `next` @ `bf326fc`  
**Addressed findings:** `GS-04` (P0), `GS-05` (P1), `BE-22` (P2).

---

## Changes Made

1. **`src-tauri/src/execution.rs`**
   - Introduced `CommitFailure::{NotCreated, Created { hash, reason }, Uncertain}` and `paused_commit_failure`.
   - `stage_and_commit` now snapshots `pre_staged` assigned paths before `stage_assigned_paths` so rollback on `verify_staged_paths` / `verify_staged_fingerprints` failure **only** unstages newly staged candidates — never user pre-staged work.
   - Rollback `unstage_paths` errors are appended to the returned error message instead of silently swallowed.
   - When `create_commit` returns `Err`, GitOutbox re-inspects `HEAD` vs `pre_head`:
     - If `HEAD != pre_head` → reports `Commit created: yes (<hash>)` (e.g., post-commit hook or hash-read error).
     - If `HEAD == pre_head` → reports `Commit created: no`.
     - If `get_head_hash` fails → reports `Commit created: unknown` (never falsely claims `"no"`).
   - When `persist_commit_hash` fails after commit creation → routes through `CommitFailure::Created` (`Commit created: yes (<hash>)`).
   - Updated `execute_batch` failure messages to distinguish `NotCreated`, `Created`, and `Uncertain` accurately.
   - `paused_error` / `paused_commit_failure` now report if `db.pause_execution` itself fails.
2. **`crates/gitoutbox-core/src/executor.rs`**
   - Routed `unstage_paths` through `git::run_git_checked` with `--literal-pathspecs`, checking exit status instead of swallowing errors, and using `git --literal-pathspecs rm --cached --` when HEAD is unborn.
   - Added empty/whitespace message guard directly inside `create_commit`.
   - Added `--root` to `get_head_commit_paths` (`git diff-tree --root --no-commit-id --name-status -r -M -z HEAD`) so root/initial commit recovery attributes paths accurately.
3. **`src-tauri/src/db.rs`**
   - `reconcile_running_item` now resolves legacy `"commit"` mode against global `self.get_execution_mode()`.
   - `reconcile_all_on_startup` and `reconcile_on_startup` now cover `('Running', 'Validating', 'Staging', 'Committing', 'Pushing')`.
4. **`src-tauri/tests/phase4_integration.rs`**
   - Extended `execution_paths_contain_no_broad_reset_cleanup` to also check `crates/gitoutbox-core/src/executor.rs` for `reset --hard`, `reset --merge`, and `reset --keep`.

## Verification Note
Tested alongside Phase 0.5E in the workspace test run below.
