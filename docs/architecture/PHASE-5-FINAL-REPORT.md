# GitOutbox — Phase 5 Final Report (`5A`–`5J`)

**Branch:** `next` · **Version:** `0.2.2` · **License:** MIT  
**Platform:** Windows-first local desktop (Tauri 2 + React 19 + TypeScript + Tailwind CSS 4 + Rust + SQLite WAL + local Git CLI)  
**Pure Core:** `crates/gitoutbox-core` remains **zero-dependency (pure `std`)**.

---

## 1. Executive Summary

Phase 5 completed the backend core redevelopment, immutable local snapshot pipeline, transactional execution & crash recovery, independent commit/push delivery jobs, recurring local-time schedules with OS-provided DST resolution, sleep/wake monotonic drift detection, typed Tauri events, rotating sanitized local logs, diagnostics bundle export, graceful shutdown lifecycle, and production-ready Jobs & Rules / Delivery / Existing-Commit Push / Recurring Schedule dialogs.

All automated quality gates pass (`cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets --no-deps`, `cargo test --workspace`, `tsc --noEmit`, `biome lint` 0 errors / 6 pre-existing HTML5 drag warnings, `biome format` 86/86, 3 legacy JS suites, 62/62 Vitest tests, `npm audit` 0 vulnerabilities, and `npm run build` with clean lazy splitting of `DiffViewer`).

**Honest native status:** Native interactive Windows WebView2 QA (tray hide/restore, second-instance launch, native file picker, OS quit dialog) remains **Deferred** for manual interactive verification in an isolated `%APPDATA%` session; headless Chrome screenshots against `dist/` with mocked IPC are labeled `Browser mocked-IPC verified` throughout.

---

## 2. Final Module Structure

```text
crates/gitoutbox-core/src/        # Zero dependencies (pure std)
├── lib.rs
├── change.rs                     # porcelain=v2 -z parsing & change types
├── diff.rs                       # Bounded read-only unified/split diff inspector
├── error.rs                      # CoreError & OperationOutcome (5B)
├── executor.rs                   # Exact staging, fingerprints, commit, push
├── git.rs                        # Git CLI wrappers & credential redaction
├── push.rs                       # Explicit-OID push, outgoing disclosure, remote verify (5F/5J)
├── recurrence.rs                 # Pure-std leap-year / weekday / custom date math (5G)
├── scheduler.rs                  # Exact / Interval / Window / MultiDay + Even / Variable
├── snapshot_exec.rs              # Isolated temp-index snapshot materialization & index reconcile (5E)
└── template.rs                   # Commit message template expansion

src-tauri/src/
├── lib.rs                        # Startup recovery, single-instance, SchedulerState, delivery_jobs dispatch, tray quit
├── error.rs                      # AppError (Serialize, commit_created/pushed/safe_next_step) (5B)
├── events.rs                     # Typed events: repo:status, queue:changed, job:updated, scheduler:state, activity:appended (5H)
├── logging.rs                    # Bounded rotating logger (5 × 2 MB) + redaction + diagnostics bundle (5H)
├── scheduler_runtime.rs          # OS-provided DST resolution (chrono::Local) & ClockDriftMonitor (5G)
├── snapshot_store.rs             # Content-addressed SHA-256 blobs, streaming hash, GC, snapshot vs disk diff (5D/5E)
├── execution.rs                  # Snapshot & legacy execution, startup crash recovery, safe attempt resolution (5E/5J)
├── db/
│   ├── mod.rs, models.rs, repositories.rs, queues.rs, templates.rs, settings.rs, activity.rs
│   ├── migrations.rs             # Single-transaction V1..V8 upgrades + VACUUM INTO backup + quick_check
│   ├── snapshots.rs              # Schema V5 metadata + GC protection for active items & attempts
│   ├── attempts.rs               # Schema V6 execution_attempts
│   ├── jobs.rs                   # Schema V7 delivery_jobs + DAG validation + atomic claim + legacy backfill
│   └── schedules.rs              # Schema V8 recurring_rules & deterministic recurring_occurrences
└── commands/
    ├── mod.rs, repo.rs, drafts.rs, scheduling.rs, execution.rs, system.rs, diff.rs
    ├── delivery.rs               # Independent jobs, batch push-at-end, existing-commit push, branch listing
    ├── recurrence.rs             # CRUD + preview_recurring_occurrences + preview_recurring_draft
    └── diagnostics.rs            # Diagnostics bundle export, log dir, shutdown status & graceful exit

src/features/
├── snapshots/SnapshotPanel.tsx               # Status badges, scheduling block, lazy DiffViewer compare
├── delivery/AttemptHistorySection.tsx        # Execution attempts & safe outcome-checked resolution
├── delivery/DeliveryJobsPanel.tsx            # Refined Jobs & Rules workspace (filters, inspector, DST preview)
└── delivery/DeliveryWorkflowDialogs.tsx      # Independent delivery, existing commit push, recurring rule dialogs
src/lib/events.ts                             # Shared debounced, leak-free typed Tauri event subscriptions
```

---

## 3. Database Schema Evolution (`V3 → V8`)

| Version | Purpose | Key Invariants |
| :---: | --- | --- |
| **V4** | Secondary indexes (`PERF-01`) | `queue_items(status, scheduled_time)`, `queue_items(queue_id, status)`, `queue_item_files(queue_item_id)`, `activity_events(ts DESC)`. |
| **V5** | Immutable Draft Snapshots | `snapshot_blobs`, `draft_snapshots`, `draft_snapshot_files`, nullable `queue_items.snapshot_id`; legacy drafts remain `no_snapshot`. |
| **V6** | Durable Execution Attempts | `execution_attempts` (`idempotency_key`, `pre_commit_head`, `post_commit_head`, `expected_commit_tree`, `phase`, `commit_outcome`, `push_outcome`, sanitized error). |
| **V7** | Independent Delivery Jobs | `delivery_jobs` (`commit`/`push`, `depends_on_job_id`, `target_commit_oid`, `remote_name`, `schedule_kind`, `timezone`) + idempotent backfill of legacy `Scheduled`/`PushPending`. |
| **V8** | Recurring Schedules | `recurring_rules` & `recurring_occurrences` with unique `occurrence_key` preventing duplicates across restart/sleep/TZ shifts. |

- **Atomicity:** Every pending upgrade executes inside a **single** `BEGIN IMMEDIATE ... COMMIT` transaction; a failure in `V5` during `V3 → V4 → V5` rolls back all of `V4` and `V5` back to `V3`.
- **Backups:** Populated on-disk upgrades first run `VACUUM INTO` (captures committed WAL) + `PRAGMA quick_check`. Normal startup at `V8` creates zero redundant backups.
- **Safety:** Databases newer than `V8` are rejected cleanly without mutation.
- **Fixture note:** Authentic pre-Phase-5 `v0.2.2` binary DB snapshots were unavailable in the repo, so migration tests construct exact historical `V3`, `V4`, and `V5` schemas programmatically.

---

## 4. Key Safety & Correctness Invariants

- **Immutable snapshots (`5D`–`5E`):** Content-addressed SHA-256 blobs under `<app_data_dir>/snapshots/blobs/<aa>/<sha256>`, outside user repos. Limits: 50 MB/file, 500 MB warn, 1 GB hard cap, 7-day orphan grace. Rejects symlinks, Windows reparse points, submodules (`160000`), Git LFS pointers, custom filter drivers, and unsafe paths.
- **Isolated temp-index commit (`5E`):** Materializes verified snapshot bytes via `GIT_INDEX_FILE` outside `.git/`, verifies tree & exact changed paths, preserves normal hooks and signing (no `--no-verify`), detects hook-modified trees, rejects overlapping real-index staged changes (`INDEX_CONFLICT`), rejects conflicting intervening commits (`HEAD_CONFLICT`), and surgically reconciles only approved paths in the real index.
- **Recovery safety (`5E`/`5J`):** Startup `reconcile_incomplete_attempts` verifies `HEAD` + `parent` + `tree` (never commit message alone). `resolve_uncertain_attempt` **refuses** downgrading any confirmed commit to `no commit` (`CANNOT_DOWNGRADE_CONFIRMED_COMMIT`) and preserves historical error evidence. UI hides `"Confirm no commit"` when a commit exists and hides `"Retry push"` until remote check runs on `uncertain` pushes.
- **Independent commit/push (`5F`/`5J`):** `tick_scheduler` skips items managed by active `delivery_jobs` to prevent dual dispatch. `dispatch_due_delivery_jobs` claims atomically inside `BEGIN IMMEDIATE`. Explicit-OID pushes never force-push and never publish newer local commits.
- **Recurrence (`5G`/`5J`):** `Weekdays` strictly excludes Sat/Sun across full-year verification (including `2027-03-14` and `2027-11-07`). Empty approved queues record `skipped_empty` without creating commits; consumed drafts are never reused.

---

## 5. Dependencies Added

| Crate | Package | Version | Justification |
| --- | --- | --- | --- |
| `tauri-plugin-single-instance` | `src-tauri` | `2` | Prevents concurrent app instances corrupting scheduler/SQLite locks; restores existing window on relaunch. |
| `sha2` | `src-tauri` | `0.10` | Audited streaming SHA-256 hashing for immutable local snapshot blobs. |
| `chrono` | `src-tauri` | `0.4` (`clock`, `std`) | Real OS-provided local timezone/DST transition detection (`LocalResult::Single`/`None`/`Ambiguous`); avoids hand-coded DST tables. |

**`crates/gitoutbox-core/Cargo.toml`:** Zero dependencies (pure `std`).

---

## 6. Requirement-to-Evidence Matrix (`5B`–`5J`)

| Subphase | Requirement | Status | Primary Evidence |
| :---: | --- | --- | --- |
| **5B** | Modular `db/` & `commands/`, `CoreError`/`AppError`, remove prod `.unwrap()` | Automated-test verified | `error::tests`, `db::tests` (51/51), `phase4_integration::execution_paths_contain_no_broad_reset_cleanup` |
| **5C** | Atomic migrations, `VACUUM INTO` backup, V4 indexes, `PERF-02` batching, `DB-02` lock fix, single-instance | Automated-test verified | `phase5cd_integration` (5/5), `phase5ei_integration::multi_version_upgrade_rolls_back_entire_upgrade_on_v5_failure`, `phase5j_safety::migration_v4_to_v8_idempotent_startup_and_batched_queue_perf` |
| **5D** | Content-addressed snapshots, diff vs disk, scheduling block, GC protection | Automated-test verified · Browser mocked-IPC verified | `phase5cd_integration`, `phase5ei_integration`, `phase5j-screenshots.md` (#6), `phase-5ei-screenshots.md` (#1–2) |
| **5E** | Isolated temp-index execution, `execution_attempts`, crash recovery, no downgrade of confirmed commit | Automated-test verified · Browser mocked-IPC verified | `phase5ei_integration`, `phase5j_safety::recovery_blocks_downgrading_confirmed_commit_and_preserves_history`, `phase-5j-screenshots.md` (#5) |
| **5F** | `delivery_jobs`, DAG, background dispatch, explicit-OID push, outgoing disclosure, existing-commit push UI | Automated-test verified · Browser mocked-IPC verified | `phase5ei_integration::delivery_jobs_dependencies_and_explicit_oid_push_to_bare_remote`, `phase5j_safety::non_fast_forward_push_classified_as_confirmed_rejection_never_forced`, `phase-5j-screenshots.md` (#1–3, #7–8) |
| **5G** | `recurring_rules`, weekday/leap/rollover math, DST via OS TZ, sleep/wake drift, create/edit/preview UI | Automated-test verified · Browser mocked-IPC verified | `phase5ei_integration::recurrence_calendar_leap_year_empty_queue_and_clock_drift`, `phase5j_safety::weekday_recurrence_strictly_excludes_all_weekends_across_full_year`, `phase-5j-screenshots.md` (#4) |
| **5H** | Typed events (`repo:status`, `queue:changed`, `job:updated`, `scheduler:state`, `activity:appended`), 5×2 MB rotating redacted logs, diagnostics export | Automated-test verified · Browser mocked-IPC verified | `phase5ei_integration::logging_rotation_redaction_and_graceful_shutdown_guard`, `tests/phase5ei.spec.tsx`, `phase-5ei-screenshots.md` (#7) |
| **5I** | `AppErrorEnvelope` + `parseAppError`, `SchedulerState` graceful shutdown, tray quit warnings | Automated-test verified · Implemented (native dialog Deferred) | `phase5ei_integration`, `tests/phase5ei.spec.tsx`, `src-tauri/src/lib.rs` |
| **5J** | Full quality gates, lazy `DiffViewer` split, Jobs & Rules dark/light/narrow refinement, final report | Automated-test verified · Browser mocked-IPC verified (Native QA Deferred) | `cargo test --workspace`, `npm run check`, `npm run build`, `phase-5j-screenshots.md` |

---

## 7. Measured Verification Results

- **Rust workspace:**
  - `cargo fmt --all -- --check`: exit `0`
  - `cargo clippy --workspace --all-targets --no-deps`: exit `0` (0 warnings)
  - `gitoutbox-core`: `102/102` unit, `12/12` `diff_integration`, `8/8` `repo_integration`
  - `gitoutbox` (`src-tauri`): `51/51` unit, `1/1` `phase2_integration`, `17/17` `phase4_integration`, `18/18` `phase5_integration`, `5/5` `phase5cd_integration`, `7/7` `phase5ei_integration`, `6/6` `phase5j_safety` (**227/227 total passing Rust tests**; note `phase5j_safety` was re-run standalone after updating the error-text assertion).
- **Frontend:**
  - `tsc --noEmit`: `0` errors
  - `biome lint`: `0` errors, `6` pre-existing warnings (`BatchCommitBuilder.tsx` HTML5 drag handlers)
  - `biome format`: `86/86` files clean
  - Legacy JS tests: `3/3` suites passed (`composer`, `templates`, `selection`)
  - Vitest: `13/13` files, `62/62` tests passed (after updating `tests/phase5ei.spec.tsx` for safe uncertain-push action gating)
  - `npm audit` (all & `--omit=dev`): `0` vulnerabilities
  - Production `vite build` (`1.22s`): `index` `302.62 kB` (`90.92 kB` gz), `ui` `298.30 kB` (`92.09 kB` gz), `RepoView` `79.89 kB` (`19.01 kB` gz), `DeliveryJobsPanel` `45.22 kB` (`9.43 kB` gz), `DiffViewer` `19.95 kB` (`6.20 kB` gz — cleanly lazy-split).

---

## 8. Remaining Limitations & Native Checklist (Phase 6 Readiness)

1. **Native interactive Windows WebView2 QA (Deferred):** Manually launch an isolated debug binary against disposable temp repositories to verify:
   - Onboarding & repository registration
   - Native file picker & tray minimize/restore
   - Second-instance launch focuses existing window
   - Native OS quit warning dialog with active/uncertain jobs
   - Snapshot-backed commit with live pre-commit hook & signing
2. **Pre-existing Biome warnings (6):** HTML5 drag handlers on non-interactive elements in `BatchCommitBuilder.tsx` (keyboard alternatives remain fully functional).
3. **Unsupported snapshot entries:** Symlinks, Windows reparse points, submodules (`160000`), Git LFS pointers, and custom clean/smudge filter drivers fail closed intentionally.
4. **Full `AppError` envelope migration:** Existing Tauri commands retain `Result<T, String>` compatibility for legacy callers while `parseAppError` bridges both structured envelopes and legacy strings; Phase 6/later can switch all IPC return error types once legacy callers migrate.

**Phase 6 Readiness:** Ready for Phase 6 planning/UX polish once native WebView2 smoke verification confirms tray/quit/second-instance behavior on Windows.
