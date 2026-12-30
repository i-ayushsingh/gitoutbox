# GitOutbox — Phase 5 Core Architecture Plan

**Status:** Phase 5A complete (audit & design only; no backend code changed).  
**Branch / Baseline:** `next` · `v0.2.2` · MIT license · pure-`std` `crates/gitoutbox-core`.  
**Authoritative Inputs:** [AGENTS.md](../../AGENTS.md), [DECISIONS.md](../product/DECISIONS.md), [ROADMAP.md](../product/ROADMAP.md), [GitOutbox-PRD.md](../product/GitOutbox-PRD.md).

---

## 1. Current Implementation Audit (Verified Facts)

### 1.1 Module Sizes & Coupling

| File | Lines | Current Role & Key Coupling Findings |
| --- | ---: | --- |
| `src-tauri/src/db.rs` | 4,258 | Monolithic persistence layer mixing types, SQLite open/PRAGMAs, schema/migrations, repository/queue/template/settings/activity CRUD, `schedule_items_with_fingerprints`, crash reconciliation, and 49 unit tests. Contains **294 `.unwrap()`** calls (mostly `self.0.lock().unwrap()`). |
| `crates/gitoutbox-core/src/executor.rs` | 1,488 | Pure-`std` staging, fingerprint, commit, and push execution logic (sound safety core — reuse). |
| `crates/gitoutbox-core/src/scheduler.rs` | 1,078 | Pure-`std` `Exact` / `Interval` / `Window` / `MultiDay` + `Even` / seeded `Variable` spacing (sound — reuse). |
| `src-tauri/src/commands.rs` | 1,031 | **45** Tauri IPC commands returning `Result<T, String>`; mixes DTO conversion, validation, lock/mutex calls, and `spawn_blocking` wrappers. |
| `crates/gitoutbox-core/src/diff.rs` | 876 | Bounded read-only Git diff inspection (Phase 4E — sound). |
| `src-tauri/src/execution.rs` | 730 | Commit/push orchestration, `CommitFailure` truthfulness (`NotCreated` / `Created` / `Uncertain`), per-repo locking (sound foundation). |
| `crates/gitoutbox-core/src/git.rs` | 655 | Git CLI inspection, `porcelain=v2 -z` parsing, URL/header redaction (sound — reuse). |
| `src-tauri/src/lib.rs` | 629 | App startup, `ExecutionLocks`, tray icon, `handle_missed_schedules` (runs raw SQL directly via `db.0.lock().unwrap()`), `tick_scheduler`, and `tokio::time::sleep` loop. |

### 1.2 Verified Gaps vs Working Foundations

| Area | Already Working (Reuse) | Missing / Defective (Phase 5 Targets) |
| --- | --- | --- |
| **SQLite Schema & Locking** | WAL mode, `foreign_keys=ON`, `busy_timeout=5s`, `PRAGMA quick_check`, `user_version` 1→3, `Db::conn()` poison-safe helper exists. | 294 `.unwrap()` calls bypass `Db::conn()`. `migrate()` is **not** transactional (`BEGIN IMMEDIATE ... COMMIT`). No pre-migration backup. Missing secondary indexes (`PERF-01`). N+1 file lookups in `list_all_scheduled_items` (`PERF-02`). `schedule_items_with_fingerprints` (`db.rs:1028`) holds SQLite mutex across Git I/O (`DB-02`). |
| **Drafts & Content Integrity** | Explicit path ownership, rename pair tracking, SHA fingerprints validated pre-execution & post-staging, `update_queue_item_full_checked` preserves fingerprints on message-only edit. | No immutable local draft snapshots (`R04`). Later working-tree edits pause execution rather than committing/comparing the reviewed snapshot. Symlink, Git LFS, and file-mode limits not surfaced pre-scheduling (`GS-06`). |
| **Execution & Recovery** | Exact staging with `--literal-pathspecs`, `--no-renames` check, pre-staged detection, branch `symbolic-ref`, unsafe-op markers, `pre_commit_head` startup reconciliation, `CommitFailure` 3-way outcome. | `commit` and `push` live inside one row/status lifecycle (`queue_items`), not separate durable jobs (`R05`). Uncertain push outcomes (timeout vs remote reject) share `PushPending`. No idempotency key per attempt. |
| **Scheduler & Lifecycle** | 4 modes, even & deterministic variable spacing, shuffle, 4 missed-run policies, persisted `scheduler_paused`, tray Pause/Resume. | No recurring schedules. No IANA timezone/DST-aware re-evaluation. No system sleep/wake drift detection (relies on startup-only `handle_missed_schedules`). No `tauri-plugin-single-instance` (`BE-05`). |
| **IPC, Events & Diagnostics** | 45 working commands, sanitized error text in `execution.rs`. | **Zero** Tauri `app.emit(...)` calls (`FE-04`/`FE-18`) — UI polls/refreshes manually. Errors are untyped `String`s. No rotating file log or sanitized diagnostics export bundle (`R08`, `BE-19`). |
| **Tests** | 206 passing Rust tests (101 core, 49 lib, 1 phase2, 17 phase4, 18 phase5, 12 diff, 8 repo) + 56 Vitest + 3 legacy JS suites. | Missing: `v0.2.2` DB upgrade fixture tests (`R10`), mid-migration rollback tests, snapshot GC/corruption tests, independent push-later crash tests, sleep/wake clock-jump tests, recurring TZ/DST tests. |

---

## 2. Roadmap Reconciliation

[ROADMAP.md](../product/ROADMAP.md) tracks backend/storage under **Phase 5** and independent delivery / TZ / duplication under **Phase 6**. For cohesive backend execution, this plan groups backend foundations, immutable snapshots, transactional execution, independent commit/push jobs, recurring/sleep-wake scheduling, and typed IPC/events into **Phase 5A–5J** (pulling the *backend contracts* for Phase 6 forward while leaving UI polish, `SEC-01` CSP hardening, release QA, and distribution in Phases 6–9).

`crates/gitoutbox-core` **remains zero-dependency (pure `std`)**. Timezone/DST offset calculation uses pure-`std` rules where feasible (or stays inside `src-tauri` if an IANA TZ database crate is ever approved in 5G).

---

## 3. Target Module Structure

```text
crates/gitoutbox-core/src/          # ZERO dependencies (pure std)
├── lib.rs
├── change.rs                       # Change types & porcelain=v2 parsing
├── diff.rs                         # Read-only bounded diff inspector
├── git.rs                          # Git CLI wrappers & credential redaction
├── executor.rs                     # Exact staging, fingerprints, commit, push
├── scheduler.rs                    # Exact/Interval/Window/MultiDay + pure-std recurrence rules
├── snapshot.rs                     # NEW (5D): Content-addressed blob framing, hash & verify helpers
├── template.rs                     # Commit message template expansion
└── error.rs                        # NEW (5B): CoreError enum (code + outcome + safe_next_step)

src-tauri/src/
├── lib.rs                          # Startup, single-instance guard, lifecycle wiring
├── main.rs
├── error.rs                        # NEW (5B): AppError (Serialize for IPC, code/message/commit/pushed/hint)
├── events.rs                       # NEW (5H): Typed Tauri event emitter + debounced invalidation
├── logging.rs                      # NEW (5H): Rotating sanitized file log + diagnostics bundle export
├── scheduler_runtime.rs            # NEW (5G): Ticker, sleep/wake monotonic drift check, missed/recurring loop
├── execution.rs                    # Transactional commit & push runners (5E, 5F)
├── snapshot_store.rs               # NEW (5D): Local immutable snapshot store + GC + quota checks
├── db/                             # Split from monolithic db.rs (5B, 5C)
│   ├── mod.rs                      # Db wrapper, poison-safe conn(), open(), integrity check
│   ├── migrations.rs               # Transactional migrations (v1..vN), pre-migration backup, fixture upgrade
│   ├── models.rs                   # Shared persistence structs
│   ├── repositories.rs
│   ├── queues.rs                   # Queue items, ownership, batched file queries
│   ├── snapshots.rs                # NEW (5D): Snapshot metadata rows & ref counts
│   ├── jobs.rs                     # NEW (5F): Independent commit_jobs / push_jobs tables
│   ├── schedules.rs                # NEW (5G): Recurring rules & next-run materialization
│   ├── templates.rs
│   ├── settings.rs
│   └── activity.rs
└── commands/                       # Split from monolithic commands.rs (5B, 5I)
    ├── mod.rs
    ├── repo.rs
    ├── drafts.rs
    ├── scheduling.rs
    ├── execution.rs
    ├── system.rs
    └── diff.rs
```

---

## 4. Subphase Architecture (`5B`–`5J`)

### 5B — Rust Modularization & Structured Errors
- **Scope:** Split `db.rs` (4,258 LOC) → `src-tauri/src/db/*` and `commands.rs` (1,031 LOC) → `src-tauri/src/commands/*` with zero behavior change. Introduce `CoreError` (`gitoutbox-core/src/error.rs`) and `AppError` (`src-tauri/src/error.rs`) carrying `{ code, message, commit_created: "yes"|"no"|"unknown", pushed: "yes"|"no"|"unknown", safe_next_step }`. Replace all 294 `.unwrap()` calls in production paths with `Db::conn()?` / structured errors. Move `handle_missed_schedules` raw SQL into `db/`.
- **Dependencies:** 5A.
- **Safety invariants:** Zero behavioral drift across existing Git/DB invariants; preserve all 45 existing IPC command names & arg signatures.
- **Targeted tests:** Existing 206 Rust tests unchanged; add `AppError` serialization & poison-lock unit tests.

### 5C — Database Architecture & Safe Migrations
- **Scope:** Wrap every migration step in an explicit `BEGIN IMMEDIATE ... COMMIT` transaction. Create automatic timestamped SQLite backup (`VACUUM INTO` or safe file copy + integrity check) before upgrading `user_version` on an existing DB (`R10`). Add V4 secondary indexes (`PERF-01`: `queue_items(status, scheduled_time)`, `queue_items(queue_id, status)`, `queue_item_files(queue_item_id)`, `activity_events(ts DESC)`). Eliminate N+1 file loading (`PERF-02`) with batched `IN (...)` lookups. Fix `DB-02`: release SQLite mutex **before** running Git fingerprint I/O in `schedule_items_with_fingerprints`, re-validating status/version atomically on write. Add single-instance lock (`tauri-plugin-single-instance`, `BE-05`).
- **Dependencies:** 5B.
- **DB/IPC changes:** Schema `v4` (indexes only, additive). Zero breaking IPC changes.
- **Safety invariants:** Failed migration rolls back completely leaving `v0.2.2` DB intact and backup untouched.
- **Targeted tests:** `v0.2.2` DB copy upgrade test (`R10`), simulated mid-migration fault rollback, concurrent scheduling/read lock contention test, batched query parity test.

### 5D — Immutable Draft Snapshots & Content Integrity
- **Scope:** Capture approved draft file contents as immutable local snapshots (`R04`) under `%APPDATA%/app.gitoutbox.desktop/snapshots/` (content-addressed SHA-256 blobs + manifest rows in SQLite). Store base `HEAD` oid, per-file path, `original_path`, `change_type`, mode, blob SHA-256, and byte size. Surface unsupported cases (symlinks, submodules, Git LFS pointers, oversized binaries) **before** scheduling (`GS-06`). Provide compare-to-working-tree, revise-snapshot (invalidating prior approval), and ref-counted GC for orphaned blobs.
- **Storage comparison:**
  - *Option A — SQLite BLOBs:* Single-file backup, simpler atomicity; bloats WAL/DB, slows `quick_check`.
  - *Option B — Content-addressed filesystem blobs + SQLite metadata (**Recommended**):* Deduplicates shared files, keeps SQLite fast, supports streaming verification and bounded size caps, avoids repo pollution (never writes `.git/` objects).
  - *Option C — Hidden Git refs/commits:* Risks mutating user's `.git/objects`, interacts with `git gc` and hooks. **Rejected** (violates minimal repo mutation).
- **Dependencies:** 5C.
- **DB/IPC changes:** Schema `v5` (`draft_snapshots`, `draft_snapshot_files`, nullable `snapshot_id` on `queue_items`; legacy `v0.2.2` drafts remain readable and labeled `No snapshot`). New additive IPC: `create_draft_snapshot`, `get_snapshot_status`, `compare_snapshot_to_worktree`, `revise_draft_snapshot`, `gc_snapshots`.
- **Safety invariants:** Later working-tree edits never silently overwrite an approved snapshot. Missing/corrupt snapshot blob fails closed before staging. Snapshots are never written into the user's repository or uploaded.
- **Targeted tests:** Snapshotting modified/added/deleted/renamed/unicode/CRLF files, post-approval disk edit detection, corrupt blob rejection, symlink/LFS/oversize pre-schedule rejection, GC keeps active refs and removes unreferenced blobs, legacy `v0.2.2` draft compatibility.

### 5E — Transactional Execution & Crash Recovery
- **Scope:** Add durable `execution_attempts` table with per-attempt `idempotency_key`, `pre_commit_head`, `post_commit_head`, `phase` (`preflight`, `staging`, `committing`, `committed`, `pushing`, `completed`, `paused`, `uncertain`), and `outcome`. Materialize commit content strictly from verified snapshot (or explicitly flagged legacy path). Distinguish `commit_created` (`yes`/`no`/`unknown`) and `pushed` (`yes`/`no`/`unknown`) cleanly across crashes. On push timeout / uncertain network drop, record `uncertain_push` and verify remote ref (`ls-remote` or explicit user prompt) before offering retry — never auto-recommit.
- **Dependencies:** 5D.
- **DB/IPC changes:** Schema `v6` (`execution_attempts`). IPC adds `get_execution_attempts`, `resolve_uncertain_attempt`.
- **Safety invariants:** Never `git add .`/`-A`; exact `--literal-pathspecs` + `--no-renames` check; preserve unrelated pre-staged files and working-tree edits; never force-push/reset/stash/`--no-verify`.
- **Targeted tests:** Crash simulation at every phase boundary, uncertain commit HEAD verification, uncertain push outcome preservation, idempotent retry preventing duplicate commits, unrelated working-tree/staged preservation.

### 5F — Independent Commit & Push Scheduling
- **Scope:** Separate durable `commit_jobs` and `push_jobs` (`R05`) supporting: commit now, commit later, commit now + push later, schedule commit & push independently, and schedule push of an existing local commit. Enforce DAG invariant: a `push_job` cannot run before its dependent commit exists locally (and `commit_only` never creates a `push_job`).
- **Dependencies:** 5E.
- **DB/IPC changes:** Schema `v7` (`delivery_jobs` with `job_kind IN ('commit','push')`, `depends_on_job_id`, `target_commit_oid`, `target_branch`, `remote_name`). Additive IPC: `schedule_commit_job`, `schedule_push_job`, `schedule_existing_commit_push`, `list_delivery_jobs`, `cancel_delivery_job`. Keep existing `queue_items` commands working as facades over `delivery_jobs` until UI migration completes.
- **Safety invariants:** Push only targets explicit verified remote/branch; never force-push; warn if pushing a commit also includes earlier unpushed local commits (`exact-range` honesty).
- **Targeted tests:** Commit-only creates zero push jobs; push-later blocks until commit succeeds; push of existing local commit works without modifying index/worktree; canceling push preserves completed local commit.

### 5G — Recurring Schedules, Timezone & Sleep/Wake Reliability
- **Scope:** Add `recurring_rules` (`daily`, `weekdays`, `weekly`, `custom_days`) with IANA/local timezone metadata and deterministic next-occurrence materialization (`scheduler_runtime.rs`). Use `std::time::Instant` vs `SystemTime` monotonic drift check on every tick to detect **sleep/wake** and **wall-clock jumps** (triggering `handle_missed_schedules` immediately instead of only at process startup). Respect DST spring-forward/fall-back deterministically with preview notes.
- **Dependencies:** 5F.
- **DB/IPC changes:** Schema `v8` (`recurring_rules`, `timezone` column on `delivery_jobs`). Additive IPC: `create_recurring_rule`, `list_recurring_rules`, `toggle_recurring_rule`, `delete_recurring_rule`, `preview_recurring_occurrences`.
- **Safety invariants:** Recurring rules **never** auto-generate fake/empty commits — a rule fires only for explicitly approved queued drafts. Missed runs obey the user's configured policy (`ask` recommended default for uncertain gaps).
- **Targeted tests:** Monotonic sleep/wake drift detection, clock rollback/jump handling, midnight/year/leap-day rollover, recurring rule pause/resume, DST gap/overlap determinism.

### 5H — Events, Logging & Diagnostics
- **Scope:** Implement typed Tauri backend event emitter (`events.rs`: `repo:status`, `queue:changed`, `job:updated`, `scheduler:state`, `activity:appended`) with light debouncing so React views stay live without polling (`FE-04`/`FE-18`). Add bounded rotating local file logger (`logging.rs`, e.g., 5 × 2 MB files under `%APPDATA%/app.gitoutbox.desktop/logs/`) using shared credential/path redaction. Add sanitized diagnostics bundle export (JSON/text summary + recent redacted log tail; zero diffs, file contents, or credentials).
- **Dependencies:** 5B–5G.
- **IPC changes:** Additive `export_diagnostics_bundle`, `get_log_directory`; typed Tauri events documented in `src/lib/events.ts`.
- **Safety invariants:** Zero telemetry; zero network calls; redaction applied *before* writing to disk logs or bundles.
- **Targeted tests:** Log rotation size cap, redaction of URLs/tokens/auth headers/query params, event payload sanitization & debounce unit tests.

### 5I — Typed IPC & Application Lifecycle
- **Scope:** Normalize command DTOs and return `Result<T, AppError>` consistently (with thin compatibility mapping for existing frontend consumers during transition). Generate/verify TypeScript IPC contract parity (lightweight contract test asserting command names & error shape). Harden startup/shutdown lifecycle: clean `CancellationToken` / atomic shutdown flag for background scheduler, flush pending logs/WAL checkpoint on exit, tray quit warning covering `Scheduled`/`Running`/`PushPending`/`uncertain_push`.
- **Dependencies:** 5H.
- **IPC changes:** Consistent `AppError` envelope; lifecycle `graceful_shutdown` hook.
- **Safety invariants:** Never kill an active `git commit` mid-write on tray Quit; warn user clearly.
- **Targeted tests:** Command contract parity test, clean shutdown while idle & while paused, tray-quit guard with active/uncertain jobs.

### 5J — Integration Testing & Final Verification
- **Scope:** Run full matrix (`npm run check`, `npm audit`, `cargo fmt`, `cargo clippy`, `cargo test --workspace`), `v0.2.2` real-copy DB upgrade test (`R10`), full disposable-repo end-to-end safety suite (including snapshots + independent push + crash recovery + sleep/wake), and native Windows WebView2 smoke verification if available. Update consolidated docs (`docs/architecture.md`, `docs/git-safety.md`, `docs/execution.md`, `docs/scheduler.md`, `docs/testing.md`, and `docs/architecture/PHASE-5-FINAL-REPORT.md`).
- **Dependencies:** 5B–5I.

---

## 5. Seven-Prompt Execution Sequence

| Prompt | Subphases | Goal |
| :---: | --- | --- |
| **1** | **5A** | Architecture audit & plan *(this document — complete)*. |
| **2** | **5B + 5C** | Modularize `db.rs`/`commands.rs`, `AppError`/`CoreError`, remove production `.unwrap()`, transactional migrations + backup + V4 indexes + `DB-02` lock fix + single-instance guard. |
| **3** | **5D** | Immutable local draft snapshots (`snapshot.rs`, `snapshot_store.rs`), symlink/LFS/size limits, GC, legacy draft compatibility. |
| **4** | **5E** | Durable `execution_attempts`, idempotency keys, snapshot-backed commits, uncertain commit/push crash recovery. |
| **5** | **5F + 5G** | Independent `commit`/`push` jobs (`delivery_jobs`), existing-commit push scheduling, recurring rules, TZ/DST, sleep/wake monotonic drift detection. |
| **6** | **5H + 5I** | Typed Tauri events, rotating redacted logs, diagnostics bundle export, typed IPC `AppError` parity, clean shutdown lifecycle. |
| **7** | **5J** | Full verification matrix, `v0.2.2` upgrade & safety regression pass, consolidated docs, Phase 5 final report. |

---

## 6. Major Risks & Mitigations

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Migration corrupts an existing `v0.2.2` DB (`R10`) | **P0** | Mandatory pre-migration backup + `BEGIN IMMEDIATE` transaction + `PRAGMA integrity_check` + real `v0.2.2` copy upgrade test. |
| Snapshot diverges from working tree or balloons disk | **P1** | Content-addressed SHA-256 blobs outside `.git/`, configurable max file/store cap (default 50 MB/file, 1 GB store), explicit pre-schedule rejection & ref-counted GC. |
| Ambiguous Git commit/push outcome causes duplicate commit | **P0** | Persist `pre_commit_head` + `idempotency_key` before commit; fail closed to `uncertain` until verified; never auto-recommit on push failure. |
| Refactoring `db.rs` introduces subtle regression | **P1** | Move code verbatim in 5B before changing semantics in 5C; keep all 206 baseline Rust tests passing at each step. |
| DST / sleep-wake triggers unexpected burst of runs | **P1** | Monotonic drift detection invokes `handle_missed_schedules` immediately; default safe policy stays visible (`ask` or current user preference). |
| Adding `tauri-plugin-single-instance` or TZ crate adds bloat | **P2** | Justify each crate explicitly; keep `gitoutbox-core` zero-dependency (`std` only). |

---

## 7. Decisions Requiring Product-Owner Input (With Recommended Defaults)

1. **Snapshot size limits & retention (`5D`):**
   - *Recommended default:* Max **50 MB** per file, **500 MB** total snapshot store warning (**1 GB** hard cap), auto-GC unreferenced blobs after **7 days** (or manual cleanup in Settings).
2. **Unsupported snapshot entries (`5D` — symlinks, submodules, Git LFS, mode-only):**
   - *Recommended default:* Fail closed and show explicit reason before scheduling; allow normal non-snapshot legacy drafts only with explicit label (never silently fake a snapshot).
3. **Uncertain push outcome handling (`5E`):**
   - *Recommended default:* Keep item paused in `uncertain_push` until user runs **Check remote** or confirms retry — never auto-retry a push whose prior attempt timed out silently without marking outcome unconfirmed.
4. **Timezone / DST dependency (`5G`):**
   - *Recommended default:* Support **local system timezone** (pure-`std` zero-dep) first; defer arbitrary cross-IANA timezone picker (which requires adding a TZ database crate like `chrono-tz`/`jiff`) unless explicitly requested.
5. **Default missed-schedule behavior on sleep/wake (`5G`):**
   - *Recommended default:* Preserve the user's configured policy (`run_immediately` / `skip` / `ask` / `redistribute`), and flag clock jumps > 5 min explicitly in Activity history.
6. **Single-instance guard crate (`5C` — `tauri-plugin-single-instance`):**
   - *Recommended default:* Approve adding `tauri-plugin-single-instance = "2"` to `src-tauri/Cargo.toml` (official Tauri plugin, prevents two instances corrupting locks/scheduling simultaneously; `gitoutbox-core` remains zero-dep).
7. **Rotating log retention (`5H`):**
   - *Recommended default:* Implement a minimal pure-`std` rotating file writer (`5 × 2 MB` files) inside `src-tauri/src/logging.rs` to avoid adding heavy `tracing-appender` dependencies unless structured spans are needed later.
