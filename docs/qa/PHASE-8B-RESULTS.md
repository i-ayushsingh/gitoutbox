# GitOutbox — Phase 8B Results & Verification Evidence

**Branch / Base Checkpoint / Version:** `next` · `a28492d` + uncommitted Phase 8B changes · `v0.2.2` · SQLite schema **`V10`** · MIT license · zero-dependency pure-`std` `crates/gitoutbox-core`.
**Reference Hardware:** `AMD Ryzen AI 7 350 w/ Radeon 860M` · `23 GB RAM` · `Microsoft Windows 11 Home Single Language (Build 26300)` · `git version 2.56.1.windows.2`.
**Unrelated Files Preserved:** `skills-lock.json`, `assets/linkedin/*.png`.

---

## 1. Confirmed Defects Closed

| ID | Pri | Root Cause | Resolution | Evidence |
|---|---|---|---|---|
| **QA8-01** | **P1** *(upgraded)* | `execution.rs` wrote `push_outcome = "yes"` on manual overrides, conflating unverified manual resolution with remote verification. | **Schema V10** adds nullable `resolution_source` to `execution_attempts` and `delivery_jobs`; manual overrides write `push_outcome = "manual_override"` and `resolution_source = "manual_override"` while keeping `phase = "completed"`. Historical V9 rows backfill strictly from structured audit evidence (never fabricated). `DiagnosticsBundle` exposes `manual_override_resolutions` aggregate. | `phase8b_scheduler_stress.rs`, `phase7c_safety.rs`, `phase8b.spec.tsx`, screenshot `01` |
| **QA8-02** | **P1** *(upgraded)* | `DeliveryInspector.tsx` derived `pushedOutcomeText` solely from `item.status` (displaying `"Not pushed"` for `Paused` items with prior attempts). | Lifted `attempts` from `AttemptHistorySection` via `useRef` + `useCallback` (matching by `item.commit_hash`); never reports `"Not pushed"` for `manual_override`, `unknown`, or `yes` attempts. | `phase8b.spec.tsx`, screenshot `01` |
| **QA8-03** | **P2** | `ScheduleComposer.tsx` `summary` ignored final push timestamp & delay (`10:59 AM` vs `11:29 AM`). | Computed `summary` across all commit timestamps plus `pushTs` when `deliveryOp !== "default"`, displaying `2 commits + 1 push`, `Last`, `Span`, and `dayCount` identically in summary card, preview rows, and footer. | `phase8b.spec.tsx`, screenshot `03` |
| **QA8-04** | **P3** | Raw `manual_override` string exposed in dialog copy, textarea label, and user messages. | Replaced user-facing phrasing with `"manual resolution"` / `"activity history"`; retained `manual_override` strictly in structured JSON/DB provenance fields. | `phase7c_safety.rs`, `phase8b_scheduler_stress.rs`, `phase7c.spec.tsx`, `phase8b.spec.tsx`, screenshot `02` |
| **QA8-05** | **P3** | `tools/launch-sandbox.ps1` printed misleading `-KeepOnExit` retention copy. | Added `.gitoutbox-launcher-owned` marker; script deletes only self-created temp dirs when `-KeepOnExit` is omitted and **never** deletes user-supplied/unmarked dirs. | `tools/launch-sandbox.ps1` |
| **QA8-07** *(new!)* | **P1** | Inline `onAttemptsLoaded` arrow callback in `DeliveryInspector.tsx` triggered an infinite `get_execution_attempts` re-fetch loop (caught live by screenshot harness timeout). | Stored callback in `useRef` inside `AttemptHistorySection` and memoized with `useCallback` in `DeliveryInspector`. | `phase8b.spec.tsx`, instant capture of `screenshots-8b/01..03` |

---

## 2. Schema V10 Migration & Historical Fixture Evidence

- **Historical fixture provenance:** Authentic `v0.2.2` schema (`V3`: `SCHEMA_V1` + `migrate_v2` + `migrate_v3`) verified directly from local Git commit `bf326fc:src-tauri/src/db.rs` (read-only `git show`, never switching branches or touching user storage). No personal user DB was accessed.
- **Verified upgrade paths (`test-verified`):**
  - `V3 (v0.2.2 schema) → V10`: preserves repositories & settings, creates verified `VACUUM INTO` backup in `backups/`, `user_version == 10`.
  - `V9 → V10`: migrates `manual_override` attempt to `resolution_source = "manual_override"` and `push_outcome = "manual_override"`; leaves unattributed completed attempt `resolution_source = NULL` (zero fabricated provenance).
  - `V5 → V10`, `V4 → V10`, `V8 → V9 → V10` (`phase5ei_integration`, `phase5j_safety`, `phase6d_integration`): all passing.
  - Corrupt DB startup fails closed with file bytes completely untouched (`migration_v3_and_v9_to_v10_preserve_provenance_without_fabrication`).

---

## 3. Real Git Integration Matrix (`phase8b_git_matrix.rs` — 6/6 Passed)

All assertions verified independently via `git` CLI against disposable repos & local bare remotes:
- **Unborn repo:** pauses safely (`Commit created: no. Pushed: no.`) without corrupting HEAD; documented safe-pause boundary (root commit via snapshot temp-index not yet implemented).
- **Detached HEAD:** pauses safely (`Commit created: no.`), HEAD count unchanged.
- **Missing identity:** clean outcome without partial mutation.
- **Unicode repo/file paths, spaces, binary, CRLF, ignored, rename, delete:** `.gitignore` excluded, binary diff returns `DiffStatus::Binary`.
- **Explicit-OID push:** pushes approved `C1` exclusively while newer `C2` remains local; non-fast-forward rejection classified `ConfirmedRejection` (never forced, remote tip preserved); unavailable remote leaves local `HEAD` intact.
- **Hooks, external mutation & merge conflicts:** failing `pre-commit` hook blocks commit (no `--no-verify`); external working-tree mutation pauses via fingerprint mismatch without overwriting user bytes; `MERGE_HEAD` pauses immediately.
- **Windows junction escape (`mklink /J`):** **both** `inspect_file_diff` and `SnapshotStore::capture_for_item` block traversal outside the repository root; outside secret file preserved intact.
- **Linked worktree & ordinary repo:** read-only inspection works on linked worktree; unrelated ordinary file commits cleanly without affecting sibling worktree.

---

## 4. Scheduler, Recovery, DST & Concurrency (`phase8b_scheduler_stress.rs` — 5/5 Passed)

- **DST gap & overlap (independent of host IST timezone):** parameterized `resolve_local_datetime_in_tz` tested with `SyntheticDstTz` confirms spring-forward `gap_adjusted` (`+30 min`) and fall-back `overlap_first`.
- **`QA8-01` provenance end-to-end:** manual override sets `phase = "completed"`, `push_outcome = "manual_override"`, `resolution_source = "manual_override"`, clean user-facing message, `count_manual_override_attempts() == 1`.
- **Concurrent `remove_repository` vs `claim_next_due_delivery_job`:** strict transactional serialization invariant verified (never `(Some(_), Ok(()))`); cross-repo locks remain non-blocking.
- **Restart after commit before push:** `committing`/`pushing` reconciliation preserves `commit_outcome == "yes"` and confirmed `post_commit_head` without downgrading.
- **Interrupted `snapshots/tmp/` write:** partial `.part` file never corrupts `snapshots/blobs/` during GC (`deleted_blobs == 0`).

---

## 5. Measured Windows Release Benchmarks (`phase8b_bench.rs`, `--release`)

| Benchmark | Samples | Median | Worst | Phase 8A Target | Status |
|---|---:|---:|---:|---:|---|
| `repo_status_100_files` | 3 | **109.4 ms** | 113.6 ms | ≤ 250 ms | **PASS** |
| `repo_status_1000_files` | 3 | **121.7 ms** | 136.1 ms | ≤ 1,000 ms | **PASS** |
| `repo_status_10000_files` | 1 | **130.2 ms** | 130.2 ms | ≤ 5,000 ms | **PASS** |
| `diff_50_lines` | 3 | **310.3 ms** | 328.4 ms | ≤ 50 ms | **MISS** *(constant ~310 ms git spawn floor)* |
| `diff_1000_lines` | 3 | **314.9 ms** | 349.2 ms | ≤ 250 ms | **MISS** *(constant ~310 ms git spawn floor)* |
| `diff_20000_lines` | 3 | **326.7 ms** | 351.2 ms | ≤ 1,000 ms | **PASS** |
| `db_outbox_query_100_rows` | 3 | **0.3 ms** | 0.3 ms | — | **PASS** |
| `db_outbox_query_1000_rows` | 3 | **2.4 ms** | 2.5 ms | ≤ 100 ms | **PASS** |
| `db_outbox_query_10000_rows` | 3 | **14.3 ms** | 19.1 ms | ≤ 500 ms | **PASS** |
| `db_activity_query_100_rows` | 3 | **0.1 ms** | 0.2 ms | — | **PASS** |
| `db_activity_query_1000_rows` | 3 | **0.5 ms** | 0.5 ms | ≤ 100 ms | **PASS** |
| `db_activity_query_10000_rows` | 3 | **0.4 ms** | 0.4 ms | ≤ 500 ms | **PASS** |
| `snapshot_capture_50_files_10MB` | 3 | **8,540.9 ms** | 8,689.9 ms | ≤ 2,000 ms | **MISS** *(4.3× over budget — investigate in 8C)* |
| `snapshot_compare_50_files_10MB` | 3 | **24.7 ms** | 29.8 ms | ≤ 1,000 ms | **PASS** |
| Cold/warm startup, idle CPU/RAM (incl. WebView2), shutdown | — | *Unmeasured* | — | ≤ 3.0s / 1.5s / <1% / ≤ 180MB / ≤ 2.0s | **Deferred to 8C interactive native run** |

---

## 6. Targeted Test, CI & Screenshot Evidence

- **`cargo test` (targeted Phase 8B):** `phase5ei_integration` **7/7**, `phase5j_safety` **6/6**, `phase6d_integration` **6/6**, `phase7c_safety` **5/5**, `phase8b_git_matrix` **6/6**, `phase8b_scheduler_stress` **5/5**.
- **`cargo clippy -p gitoutbox-core -p gitoutbox --all-targets --no-deps -- -D warnings`:** **0 warnings**.
- **Vitest + Biome + Build:** `phase7c.spec.tsx` **4/4**, `phase8b.spec.tsx` **4/4**, `biome check` clean on touched files, `npm run build` succeeded.
- **CI updated (`.github/workflows/ci.yml`):** added full `npm audit`, Windows `cargo fmt --all -- --check`, strict `-D warnings` on Windows Clippy, and `cargo check -p gitoutbox --bin gitoutbox --features test-isolation`.
- **Browser mocked-IPC screenshots (`screenshots-8b/`, production CSP header enforced):**
  - `01-qa801-qa802-recovery-status.png` — `Pushed to remote: Manually resolved (remote unverified)`.
  - `02-qa804-clean-manual-dialog.png` — zero raw `manual_override`; clean audit prompt & disabled submit button.
  - `03-qa803-complete-push-summary.png` — full agreement across summary, preview, and footer (`2 commits + 1 push · 2h 30m across 1 day · Last 12:09 PM`).
- **Native Windows runtime status:** Automated `test-isolation` sandbox startup, exclusive Windows lock (`os error 32`), and lock recovery verified in Phase 7C (`PROD_UNCHANGED=True`). Interactive desktop walkthrough (folder picker, tray, quit warning, DPI scaling, live WebView2 CSP console, startup/RAM/WebView2 measurements) remains a **short manual checklist for Phase 8C**.

---

## 7. Remaining Risks, Performance Follow-Ups & Phase 8C Scope

1. **Performance optimizations to investigate in 8C (measurement-justified):**
   - `snapshot_capture_50_files_10MB` = **8.54 s** (4.3× over 2.0 s target; check per-file `sync_all` / temp-file fsync / SQLite batching).
   - `diff_50_lines` = **310 ms** flat (consolidate redundant `git` subprocess spawns per diff preview).
2. **Short manual native Windows checklist (8C):** onboarding, folder picker, diff scroll, draft + snapshot commit + bare push, restart persistence, recurring exhaustion, tray hide/restore, quit dialog, diagnostics export, DPI `100/125/150/200%`, WebView2 RAM/CPU & startup timing.
3. **Full workspace regression (deferred to 8C per plan):** run full `cargo test --workspace`, `npm run check`, `npm audit` after 8C polish/perf fixes.
4. **Remaining P3 polish:** 6 pre-existing `BatchCommitBuilder.tsx` Biome a11y drag-handler warnings; `Date.now()` clock freezing in 5 legacy FE specs; themes/density/text-scale visual sweep; optional unborn-repo root commit support (currently safe-paused).
5. **Release readiness:** Not yet recommended for public release until the interactive native checklist, performance follow-ups (`snapshot_capture` & `diff` spawn overhead), and Phase 8C full regression complete.
