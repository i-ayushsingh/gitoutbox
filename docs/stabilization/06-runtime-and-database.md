# Phase 0.5F — Async Runtime and Database Stability

**Date:** 2026-12-29  
**Branch:** `next` @ `bf326fc`  
**Addressed findings:** `BE-01` (P0), `DB-01` (P1), `DB-03` (P1, runtime paths), `BE-11` (P2), `BE-20` (P2), `BE-21` (P2), `PERF-04` (P2), `GS-19` (P3).

---

## Changes Made

1. **`src-tauri/src/lib.rs`**
   - Moved `tick_scheduler` execution inside `tauri::async_runtime::spawn_blocking` inside the 5-second background loop (`BE-01`).
   - Added `CLOSE_TO_TRAY` and `MINIMIZE_TO_TRAY` `AtomicBool` caches initialized on startup and updated in `set_app_preferences`, eliminating SQLite mutex acquisition on every `WindowEvent::Resized` event (`PERF-04`).
   - Added `ExecutionLocks::remove_lock(repo_id)` and `impl Default for ExecutionLocks` (`BE-20`, clippy fix).
   - Updated `tick_scheduler` to resolve legacy `"commit"` mode against global `execution_mode` (`BE-11`) and guard short-hash slicing with `hash.get(..7).unwrap_or(hash.as_str())` (`GS-19`).
   - Fixed tray Quit active-work warning (`BE-21`) to check `('Scheduled', 'Running', 'PushPending')` instead of unused legacy status strings.
   - Replaced `db.0.lock()` in tray Quit and `ExecutionLocks::get_lock` `.unwrap()` with non-panicking handling (`db.conn()`, `unwrap_or_else(|e| e.into_inner())`).
2. **`src-tauri/src/commands.rs`**
   - Wrapped blocking Git/SQLite commands (`git_check`, `inspect_repository`, `get_status`, `schedule_items`, `execute_item`, `execute_batch`, `capture_fingerprints`, `retry_paused_items`) in `tauri::async_runtime::spawn_blocking` (`BE-01`).
   - Evicted removed repo lock via `locks.remove_lock(id)` in `remove_repository` (`BE-20`).
   - Updated `CLOSE_TO_TRAY` / `MINIMIZE_TO_TRAY` atomics in `set_app_preferences` (`PERF-04`).
3. **`src-tauri/src/db.rs`**
   - Added `Db::conn(&self)` returning `rusqlite::Result<MutexGuard<'_, Connection>>` instead of panicking on mutex poison (`DB-03`).
   - Added `conn.busy_timeout(Duration::from_secs(5))` and `PRAGMA quick_check` on `Db::open` (`DB-01`).
   - Cleared `last_error = NULL` in `complete_all_push_pending`.

## Deferred (Tracked, Not Added in 0.5F)
- **`BE-05` (`tauri-plugin-single-instance`):** Deferred to avoid introducing an unverified new runtime plugin during stabilization; `busy_timeout(5s)` reduces `SQLITE_BUSY` failures in the meantime.
- **`DB-02` (holding SQLite mutex during `schedule_items_with_fingerprints` Git I/O) & `DB-04` (transactional migrations):** Deferred to Phase 2 alongside splitting `db.rs` to keep 0.5F diffs minimal and low-risk.
- **Full `db.0.lock().unwrap()` sweep:** Key runtime methods converted to `self.conn()?`; remaining internal methods tracked for Phase 2 `db.rs` split.
