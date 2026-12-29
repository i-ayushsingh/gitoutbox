# 02 — Backend, Database & Runtime Audit Report

**Scope:** `Cargo.toml`, `crates/gitoutbox-core/Cargo.toml`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, all 5 files in `src-tauri/src/` (`main.rs`, `lib.rs`, `commands.rs`, `db.rs`, `execution.rs`), and integration tests `src-tauri/tests/phase{2,4,5}_integration.rs`.  
**Verification status:** `code-verified` via read-only source inspection. Note: `src-tauri` could not be compiled/tested in this shell due to missing GNU `dlltool.exe`/`windres` and missing MSVC `link.exe` (see [04-testing-and-quality.md](04-testing-and-quality.md)).

---

## 1. Summary Table of Findings

| ID | Severity | Status | Area | Summary | Complexity | Deps |
|---|---|---|---|---|---|---|
| `BE-01` | P0 | verified problem | Async/Runtime | All 43 `async` Tauri commands + `tick_scheduler` run blocking SQLite/Mutex/Git subprocess I/O on Tokio worker threads (no `spawn_blocking`). | M | — |
| `BE-02` | P1 | verified problem | IPC | `count_draft_items` (`commands.rs:146-149`) missing `rename_all = "snake_case"`. | S | — |
| `BE-03` | P1 | verified problem | Scheduler | Deferred `push_at_end` items push immediately on the next 5s tick (`push_only_recovery` ignores `has_future_push_at_end_items`). | S | — |
| `BE-04` | P1 | verified problem | Timeouts | Zero timeouts/cancellation on any Git subprocess or `reg.exe`. | M | `BE-01` |
| `BE-05` | P1 | verified problem | Lifecycle | No single-instance guard (`tauri-plugin-single-instance` absent); two instances race on same SQLite DB & Git repos. | S | — |
| `DB-01` | P1 | verified problem | SQLite | Missing `busy_timeout`, `quick_check`, and pre-migration backup in `Db::open`. | S | — |
| `DB-02` | P1 | verified problem | Concurrency | Global SQLite `Mutex<Connection>` held across filesystem canonicalization & Git subprocesses in `schedule_items_with_fingerprints` and `update_queue_item_full`. | M | — |
| `DB-03` | P1 | verified problem | Reliability | 62 production `.lock().unwrap()` calls in `db.rs` (+ `lib.rs:24,74`); one panic poisons DB mutex permanently. | M | — |
| `SEC-01` | P1 | verified problem | Security | `"csp": null` in `src-tauri/tauri.conf.json:25` disables WebView Content Security Policy. | S | Verify asset URLs |
| `SEC-02` | P1 | verified problem | Security | `open_in_explorer` (`commands.rs:365-372`) passes unvalidated path to `explorer.exe`; `capture_fingerprints` (`commands.rs:511-525`) accepts arbitrary `repository_path`. | S | — |
| `BE-06` | P2 | potential risk | Architecture | `db.rs` is a 3,055-line god file (2,794 non-blank) mixing schema, CRUD, Git fingerprinting, and crash recovery. | M | — |
| `BE-09` | P2 | verified problem | Errors | Every command returns `Result<T, String>` instead of structured error codes. | M | FE update |
| `BE-10` | P2 | verified problem | Validation | Missing validation on `limit` (negative = unlimited), templates, queue item messages/enums, `from_time.zip(to_time)`, `reschedule_item`, `add_repository` canonicalization. | M | — |
| `BE-11` | P2 | verified problem | Scheduler | `tick_scheduler` (`lib.rs:251`) doesn't resolve legacy `"commit"` mode against global `execution_mode`. | S | — |
| `BE-12` | P2 | verified problem | Scheduler | `handle_missed_schedules` runs on startup even when `SCHEDULER_PAUSED` is true. | S | — |
| `BE-13` | P2 | verified problem | State | Missing `WHERE status IN (...)` guards on several DB transitions; stale `last_error` not cleared; `complete_all_push_pending` doesn't verify commit ancestry. | M | — |
| `BE-14` | P2 | potential risk | Clock/Sleep | Sleep/wake bypasses `handle_missed_schedules` (only runs at startup); clock jump backwards stalls backoff; no backend TZ/DST awareness. | M | — |
| `BE-16` | P2 | verified problem | Errors | `lib.rs:106,123,146` and `execution.rs:62,221,238,307-331` swallow critical DB write failures before logging/notifying. | S | — |
| `BE-17` | P2 | verified problem | Error UX | Error UX §34 gaps in `execute_batch` failures and misleading `"Item remains PushPending or is paused"` message (`execution.rs:220-221`). | S | `BE-09` |
| `BE-19` | P2 | verified problem | Logging | No structured rotating file logging or diagnostics export; single `eprintln!` (`lib.rs:183`) is discarded on Windows GUI builds. | M | — |
| `BE-20` | P2 | verified problem | Memory | `ExecutionLocks` `HashMap` never evicts removed repositories. | S | — |
| `BE-21` | P2 | verified problem | Lifecycle | Tray Quit exit warning (`lib.rs:432`) omits `'Running'` and `'PushPending'`, listing 4 unused statuses instead. | S | — |
| `BE-22` | P2 | potential risk | Recovery | `reconcile_running_item` ignores global `execution_mode`; `persist_commit_hash` failure falsely reports `"Commit created: no"`. | S | — |
| `DB-04` | P2 | verified problem | SQLite | Migrations in `db.rs:2017-2039` are not wrapped in transactions; crash mid-V3 bricks startup. | S | — |
| `DB-05` | P2 | verified problem | SQLite | No retention/pruning policy for `activity_events` or `Completed`/`Skipped` `queue_items`. | S | — |
| `DB-06` | P2 | potential risk | SQLite | `activity_events.queue_item_id` lacks FK / historical snapshot on deleted items. | S | — |
| `SEC-03` | P2 | potential risk | Security | `git::sanitize` misses query-string tokens, multi-`@` URLs, `Bearer` headers, and stdout. | S | — |
| `BE-07` | P3 | optional improvement | Architecture | Extract `scheduler_loop.rs` and `locks.rs` from `lib.rs`. | S | — |
| `BE-08` | P3 | optional improvement | Cleanup | Unused dead helpers in `db.rs` (`get_or_create_default_queue`, `capture_fingerprints`, `reconcile_on_startup`). | S | — |
| `BE-15` | P3 | optional improvement | Scheduler | `reschedule_item` rejects `PushPending`; `redistribute` doesn't cap huge gaps. | S | — |
| `BE-18` | P3 | optional improvement | Commands | `retry_paused_items` lacks repo-lock consolidation and §34 summary. | S | — |
| `BE-23` | P3 | optional improvement | IPC | Consider `specta`/`tauri-specta` or `ts-rs` later for generated TS bindings. | M | — |
| `DB-07` | P3 | optional improvement | SQLite | Dead `queues` columns, missing `CHECK` constraints, duplicated conflict SQL (4×), `unchecked_transaction()`. | S | — |

---

## 2. Database Schema Inventory (`src-tauri/src/db.rs:2017-2165`)

**Versioning:** `PRAGMA user_version` (V1: tables + 5 builtin templates, V2: unique indexes + dedup, V3: `pre_commit_head` column).  
**PRAGMAs set (`db.rs:1897-1900`):** `journal_mode = WAL`, `foreign_keys = ON`. **Missing:** `busy_timeout`, `quick_check`.

| Table | Purpose | Secondary Indexes |
|---|---|---|
| `repositories` | Registered local repos (`path` UNIQUE) | Implicit unique on `path` |
| `queues` | Repo queue metadata (4 columns unused) | **None** (`repository_id` unindexed) |
| `queue_items` | Durable commit/schedule queue (`status`, `scheduled_time`, `pre_commit_head`, `commit_hash`, `retry_count`, `last_error`) | **None** (`queue_id`, `status`, `scheduled_time` unindexed!) |
| `queue_item_files` | Assigned files & fingerprints | UNIQUE `(queue_item_id, path)` |
| `commit_templates` | Reusable message templates | UNIQUE `(name)` |
| `activity_events` | Execution log (no FKs on `queue_id`/`queue_item_id`) | **None** |
| `settings` | Key/value JSON preferences | PK `(key)` |

**SQL Injection Check:** All queries use bound parameters (`?`/`?N`). Zero SQL injection vulnerabilities found.

---

## 3. Scheduler State Machine (Actual vs Spec)

- **Actual DB strings (no Rust `enum` or SQL `CHECK`):** `Draft`, `Scheduled`, `Running`, `PushPending`, `Completed`, `Paused`, `Skipped`.
- **Gap vs spec:** `Validating`, `Staging`, `Committing`, `Pushing` are collapsed into `'Running'` (`db.rs:1256`), yet the tray Quit check (`lib.rs:432`) queries those 4 unused names instead of `'Running'` and `'PushPending'` (`BE-21`).
- **Deferred `push_at_end` bug (`BE-03`):** `execution.rs:256-261` sets committed items to `PushPending` when `has_future_push_at_end_items` is true, but on the next 5s tick, `push_only_recovery` (`execution.rs:210-243`) does **not** check `has_future_push_at_end_items`, pushing immediately!
- **Scheduler supervision:** Single `tokio::time::sleep(5s)` loop (`lib.rs:473-484`) with no cancellation token and no panic recovery. A panic (e.g., `&hash[..7]` at `lib.rs:223,300` or poisoned `Db` mutex) silently kills scheduling until restart.
- **`on_window_event(Resized)` (`lib.rs:492-505`):** Calls `db.get_app_preferences()` (acquiring global SQLite mutex + JSON deserialization) on **every resize event**!

---

## 4. Concurrency, Locking & Panic Surface

- **Lock ordering:** `ExecutionLocks` (per-repo) is always acquired outside `Db.0` (global SQLite mutex); `Db.0` never acquires `ExecutionLocks`. **No AB-BA deadlock exists.**
- **Contention risk (`DB-02`):** Holding `Db.0` across `std::fs::canonicalize`, `inspect_repository`, and N×`git hash-object` blocks all UI queries and resize events across all repos.
- **Panic surface:** 62 `.lock().unwrap()` calls in production `db.rs`; `lib.rs:24,74` `.lock().unwrap()`; `lib.rs:223,300` `&hash[..7]` slice; `commands.rs` and `execution.rs` have **0** `unwrap()`/`expect()`.
- **Autostart (`commands.rs:656-683`):** Uses Windows `reg.exe ADD/DELETE` directly (no `tauri-plugin-autostart`), doesn't verify drift on startup, swallows `DELETE` failure, doesn't pass `--autostart` flag.
- **Single-instance (`BE-05`):** Absent — launching twice runs two independent schedulers against the same DB and repos.

---

## 5. IPC Contract Verification

- **42 of 43 commands:** Parameter casing matches `src/lib/ipc.ts`.
- **1 breaking mismatch (`BE-02`):** `count_draft_items` (`commands.rs:146-149`) missing `rename_all = "snake_case"`.
- **Non-breaking precision drift:** `status`, `execution_mode`, `level`, `change_type` are untyped `String` in Rust; `computeSchedule.seed` is `Option<u64>` vs JS `number` (precision loss > `2^53 - 1`).

---

## 6. Security Review

- **`SEC-01` (P1):** `"csp": null` in `src-tauri/tauri.conf.json:25` completely disables WebView CSP.
- **`SEC-02` (P1):** `open_in_explorer` runs `explorer.exe <path>` with no directory/registered-repo check; `capture_fingerprints` accepts arbitrary `repository_path` with no repo-identity or status check.
- **`SEC-03` (P2):** `git::sanitize` misses multi-`@`, query-string tokens, `Bearer` headers, and stdout.
- **Strengths:** Capabilities minimal and scoped to `["main"]` (`src-tauri/capabilities/default.json`); all Git calls use argument arrays (no shell); zero telemetry; `CREATE_NO_WINDOW` set.
