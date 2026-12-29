---
name: gitoutbox-database
description: >-
  SQLite schema, connection, locking, migration safety, compatibility, backup,
  and concurrency rules for GitOutbox (`src-tauri/src/db.rs`).
---

# GitOutbox Database

## Activation Criteria
Activate when editing `src-tauri/src/db.rs`, SQLite queries, schema migrations, retention logic, or upgrade compatibility tests.

## Relevant Locations
- `src-tauri/src/db.rs` — `Db`, migrations (`PRAGMA user_version` V1–V3), CRUD, conflict checks, reconciliation
- `src-tauri/tests/phase{2,4,5}_integration.rs`
- `tools/demo-data/` — isolated dev/QA seed generator (never run against real user DBs during tests)

## Required Prior Knowledge
- Current schema (7 tables, `PRAGMA user_version = 3`): `repositories`, `queues`, `queue_items` (incl. `pre_commit_head`), `queue_item_files`, `commit_templates`, `activity_events`, `settings`.
- PRAGMAs enabled in `Db::open`: `busy_timeout = 5s`, `journal_mode = WAL`, `foreign_keys = ON`, `PRAGMA quick_check`.
- Known debt (Phase 5): `db.rs` is monolithic (`BE-06`), `schedule_items_with_fingerprints` holds mutex across Git I/O (`DB-02`), migrations not yet wrapped in transactions (`DB-04`), missing secondary indexes (`PERF-01`), N+1 file queries (`PERF-02`), no retention pruning (`DB-05`), remaining internal `.lock().unwrap()` sites (`DB-03`).

## Procedure
1. Use `self.conn()?` instead of `self.0.lock().unwrap()`.
2. Use bound parameters (`?` / `?N`) on every query — never interpolate strings into SQL.
3. Wrap new migrations inside an explicit transaction including the `PRAGMA user_version = N` bump, and create a backup before destructive/complex upgrades.
4. Preserve compatibility with `v0.2.2` databases (`R10`); legacy drafts without snapshot bytes must remain readable and clearly distinguished.
5. Verify state-transition updates constrain `WHERE status IN (...)` and clear `last_error` on completion.
6. Test against in-memory or `std::env::temp_dir()` SQLite files only.

## Constraints
- Never modify existing `v0.2.2` schema incompatibly without an upgrade path and rollback/backup test.
- Never change `journal_mode` or add external DB engines without explicit justification.
- Remember SQLite transactions cannot roll back external Git commits — always reconcile Git state independently.

## Verification Commands
- `cargo test -p gitoutbox --lib`
- `cargo test -p gitoutbox --test phase4_integration`
- `cargo test -p gitoutbox --test phase5_integration`

## Common Mistakes
- Forgetting `target_branch` in `has_future_push_at_end_items`.
- Leaving `stmt`/`conn` guards alive across helper calls that re-acquire `self.0`.
- Treating `LIMIT -1` as bounded (always clamp caller limits).

## Completion Checklist
- [ ] Bound SQL parameters only
- [ ] `v0.2.2` backward compatibility preserved
- [ ] Transaction boundaries verified
- [ ] Temp/in-memory DB test added for schema/query change
