# GitOutbox — Phase 8 Final QA & Release-Readiness Report

**Branch / Base Checkpoint / Version:** `next` · `a28492d` + uncommitted Phase 8B–8C changes · `v0.2.2` · SQLite schema **`V10`** · MIT license · zero-dependency pure-`std` `crates/gitoutbox-core`.
**Reference Hardware:** `AMD Ryzen AI 7 350 w/ Radeon 860M` · `23 GB RAM` · `Microsoft Windows 11 Home Single Language (Build 26300)` · `git version 2.56.1.windows.2`.
**Evidence Labels:** `code-reviewed` · `automated-test-verified` · `browser mocked-IPC verified` · `native runtime-verified` · `benchmark-measured` · `blocked` · `deferred`.

---

## 1. Executive Decisions

| Gate | Decision | Rationale |
|---|---|---|
| **1. Engineering checkpoint readiness** | **GO** | `269/269` Rust tests passing (`1` ignored benchmark), `86/86` Vitest + `3` legacy suites, `0` Clippy warnings (`-D warnings`), `0` TS/Biome errors, `0` npm vulnerabilities, `snapshot_capture` **11.0× faster** (`8,540.9 → 777.1 ms`), Schema `V10` verified. |
| **2. Phase 9 distribution preparation readiness** | **CONDITIONAL GO** | Ready to begin Windows installer/packaging/docs prep **in parallel with** completing the short human-driven interactive native WebView2 checklist (Section 6). |
| **3. Public release readiness** | **CONDITIONAL GO (native core workflow verified)** | The full 14-step core desktop workflow (bundled `http://tauri.localhost/` WebView2 + real SQLite V10 + real background scheduler + snapshot A vs disk B + unrelated staged intact + bare-remote push OID + restart persistence) is now **`native runtime-verified`** via CDP automation. Remaining before public release: manual OS folder-picker, quit-dialog/tray-restore click-through, DPI `100–200%`, and deciding whether to restore or keep the auto-migrated local `%APPDATA%` DB (see Section 8). |

---

## 2. Final Defect Register

| ID | Pri | Status | Resolution & Evidence |
|---|---|---|---|
| **QA8-01** | **P1** | **Closed** | Schema `V10` `resolution_source` separates local completion from remote verification; manual override stores `push_outcome = "manual_override"` and displays `Pushed: Manual (unverified)`. Historical V9 backfill never fabricates provenance (`phase8b_scheduler_stress.rs`, `phase8c_reliability.rs`, `phase8b.spec.tsx`). |
| **QA8-02** | **P1** | **Closed** | `DeliveryInspector` matches attempts by `item.commit_hash` and displays accurate push state (`Manually resolved (remote unverified)`, `Verified on remote`, `Unknown`, `Not pushed`) (`phase8b.spec.tsx`, screenshot `01`). |
| **QA8-03** | **P2** | **Closed** | `ScheduleComposer` summary, preview rows, and footer agree (`2 commits + 1 push · 2h 30m across 1 day · Last 12:09 PM`) (`phase8b.spec.tsx`, screenshot `03`). |
| **QA8-04** | **P3** | **Closed** | Dialog title updated to **`"Resolve without remote verification?"`**; raw `manual_override` removed from all user-facing UI/messages (`phase7c_safety.rs`, `phase8b.spec.tsx`, screenshot `02`). |
| **QA8-05** | **P3** | **Closed** | `tools/launch-sandbox.ps1` uses `.gitoutbox-launcher-owned` marker; only removes self-created temp dirs when `-KeepOnExit` is omitted. |
| **QA8-06** | **P3** | **Partially closed (6 → 3 warnings)** | Moved drag-source handlers off `<li>` and group card onto semantic `<button type="button" draggable>` handles (and `<article>` for group cards) in `BatchCommitBuilder.tsx`. The 3 remaining `lint/a11y/noNoninteractiveElementInteractions` warnings are pure HTML5 drop-zone handlers (`onDragOver`/`onDragLeave`/`onDrop`) on `<section>` (lines 338, 373) and `<article>` (line 827). No bogus `role="button"` and no blanket suppressions added; full keyboard alternatives remain intact. |
| **QA8-08** | **P0** | **Closed (`native runtime-verified` + test)** | **Caught by Phase 8D native WebView2 E2E!** `tick_scheduler` in `src-tauri/src/lib.rs` called `execute_item` and `execute_batch` without passing `SnapshotStore` (`store = None`), causing snapshot-backed legacy `Scheduled` items to fail silently with `SNAPSHOT_STORE_REQUIRED` and stay stuck as `Scheduled` forever. Fixed via `tick_scheduler_with_store` passing `snap_store.as_ref()` for both single and batch execution (`phase8c_reliability::tick_scheduler_with_store_commits_snapshot_a_and_preserves_disk_b` + live 14-step E2E). |
| **QA8-09** | **P2** | **Closed (fail-closed + chunked)** | `batch_check_unsupported_filters` and `batch_detect_file_modes` in `src-tauri/src/snapshot_store.rs` previously failed open on Git errors / malformed output and fed unchunked stdin into `check-attr`. Updated to safe 150-path chunks with strict NUL-terminated parsers (`parse_check_attr_filter_z`, `parse_ls_files_modes_z`) and `verify_metadata_unchanged`, failing closed on errors or truncated records. |
| **QA8-07** | **P1** | **Closed** | Infinite `get_execution_attempts` re-fetch loop caused by inline `onAttemptsLoaded` callback in `DeliveryInspector`; stabilized with `useRef` + `useCallback` (`phase8b.spec.tsx`, instant screenshot capture). |

---

## 3. Performance Optimization & Benchmark Results (`benchmark-measured`, `--release`)

### Snapshot Capture — Root Cause & Fix
- **Actual root cause:** `capture_for_item` in `src-tauri/src/snapshot_store.rs` spawned **2 sequential `git` subprocesses per file** (`git check-attr filter` + `git ls-files -s`), producing **102 subprocess spawns** for 50 files (~80 ms each on Windows ≈ **8,000 ms**).
- **Fix:** Replaced per-file calls with **1 batched `git check-attr -z --stdin filter`** + **1 chunked `git ls-files -s -z`** (4 total spawns regardless of file count up to 150 paths), plus `CREATE_NO_WINDOW` and read-only helper suppression. Kept **100% of `out.sync_all()`, atomic rename, SHA-256 verification, symlink/reparse checks, and HEAD/metadata re-checks**.

| Workload | Before Median | After Median | After Worst | n | Target | Result |
|---|---:|---:|---:|---:|---:|---|
| **`snapshot_capture_50_files_10MB_unique`** | **8,540.9 ms** | **777.1 ms** | 862.0 ms | 5 | ≤ 2,000 ms | **PASS (-90.9%, 11.0× faster!)** |
| `snapshot_capture_50_files_10MB_dedup` | — | **643.3 ms** | 659.9 ms | 5 | ≤ 2,000 ms | **PASS** |
| `snapshot_capture_1_file_4KB` | — | **519.5 ms** | 587.9 ms | 5 | — | Measured |
| `snapshot_capture_10_files_320KB` | — | **496.6 ms** | 544.5 ms | 5 | — | Measured |
| `snapshot_capture_100_small_files_100KB` | — | **711.5 ms** | 791.2 ms | 3 | — | Measured |
| `snapshot_capture_1_large_5MB` | — | **476.2 ms** | 501.2 ms | 3 | — | Measured |
| `snapshot_compare_50_files_10MB` | 24.7 ms | **29.2 ms** | 36.1 ms | 3 | ≤ 1,000 ms | **PASS** |
| `repo_status_100` / `1000` / `10000` | 109.4 / 121.7 / 130.2 ms | **128.2 / 121.9 / 131.9 ms** | 171.2 / 122.5 / 131.9 ms | 3/3/1 | ≤ 250 / 1k / 5k ms | **PASS** |
| `diff_50` / `1000` / `20000` lines | 310.3 / 314.9 / 326.7 ms | **335.7 / 371.8 / 361.2 ms** | 358.4 / 384.2 / 380.0 ms | 5/5/5 | ≤ 50 / 250 / 1000 ms | **MISS / MISS / PASS** |
| `db_outbox_query_100` / `1k` / `10k` | — | **0.3 / 2.4 / 14.3 ms** | 0.3 / 2.5 / 19.1 ms | 3/3/3 | — / ≤ 100 / ≤ 500 ms | **PASS** *(Phase 8B)* |
| `db_activity_query_100` / `1k` / `10k` | — | **0.1 / 0.5 / 0.4 ms** | 0.2 / 0.5 / 0.4 ms | 3/3/3 | — / ≤ 100 / ≤ 500 ms | **PASS** *(Phase 8B)* |

- **Diff viewer evidence note:** Adaptive polling (`1→2→5→10→20 ms`) was added to `git.rs`. On this Windows 11 host, a single `git.exe` spawn (`repo_status_100`) takes **~110–128 ms**, and `inspect_file_diff` runs 3 sequential spawns (`get_status`, `has_head_commit`, `git diff`) ≈ **335–372 ms** regardless of line count (`50` vs `20,000` lines). A `50 ms` subprocess-backed diff budget is physically below 1 single `git.exe` invocation on Windows. **Recommendation:** update provisional target to **≤ 250 ms (small/medium)** / **≤ 1,000 ms (20k)** after eliminating the redundant `has_head_commit` spawn in Phase 9, or leave explicit native measurement visible.

---

## 4. Native Windows Release Resource Measurements (`native runtime-verified`, `--features test-isolation`)

Measured using `target/release/gitoutbox.exe` inside a fresh isolated `%TEMP%` sandbox (`PROD_UNCHANGED=True`, `SANDBOX_HAS_DB=True`, `LOG=True`, `WV=True`). WebView2 child processes were filtered strictly by `--user-data-dir` matching `<sandbox>` (`6` attributable processes):

| Metric | Measured Value | Phase 8A Provisional Target | Status |
|---|---:|---:|---|
| **Cold startup** (fresh WebView2 profile + DB) | **3,637 ms** | ≤ 3,000 ms | Slightly over *(first-time Edge profile init)* |
| **Warm startup** (existing sandbox profile + DB) | **260 ms** | ≤ 1,500 ms | **PASS (5.8× faster)** |
| **Foreground idle CPU** (main process, 5s sample) | **0.000 s (0.0%)** | < 1% | **PASS** |
| **Main Rust/Tauri working set** | **29.6 MB** | — | Healthy |
| **Attributable WebView2 children (6 procs)** | **350.3 MB** | — | Standard Chromium/Edge baseline |
| **Combined working set (main + WebView2)** | **379.9 MB** | ≤ 180 MB | Over provisional target *(rebaseline WebView2 expectation to ~400 MB on Windows 11)* |
| **CloseMainWindow** | Minimized to tray (default `close_to_tray = true`) | — | Expected |

---

## 5. Git Preservation, Scheduler Concurrency & V10 Migration Evidence (`automated-test-verified`)

- **Fixture provenance correction:** The Phase 8B `V3` test fixture was **reconstructed from historical `v0.2.2` source (`bf326fc:src-tauri/src/db.rs`)** using `migrate_up_to(&conn, 3)` — not a personal/production database file.
- **V10 rollback & provenance (`phase8b_scheduler_stress.rs`, `phase8c_reliability.rs`):** Failed `V10` migration rolls back cleanly to `V9` with verified backup preserved; `manual_override` rows retain provenance and **never** upgrade to `remote_verified` or re-open; unattributed historical rows stay `resolution_source = NULL`.
- **Reliability & concurrency (`phase8c_reliability.rs` — 6/6):**
  - Simultaneous dual `tick_scheduler` calls → exact **1** commit.
  - Manual execution racing `tick_scheduler` → exact **1** commit.
  - `cancel_delivery_job` + `reschedule_delivery_job` racing `claim_next_due_delivery_job` → never cancels a running job.
  - Missed-schedule `ask` policy pauses safely; failed dependency commit blocks dependent push.
  - Batched `check-attr -z --stdin` **still rejects** `.gitattributes` `filter=lfs` pointers; invalid `gpg.program` signing failure pauses cleanly with `Commit created: no`.
- **Real Git matrix (`phase8b_git_matrix.rs` — 6/6):** Unborn repo safe pause, detached HEAD safe pause, missing identity, Unicode/spaces/binary/CRLF/ignored/rename/delete, explicit-OID push excluding newer commits, non-FF rejection never forced, failing `pre-commit` hook, external edit fingerprint pause, `MERGE_HEAD` pause, **Windows `mklink /J` junction escape blocked for both diff & snapshot**, linked worktree safety.
- **DST independent of host IST timezone:** `SyntheticDstTz` confirms spring-forward `gap_adjusted` and fall-back `overlap_first`.

---

## 6. Final Workspace Regression Counts

| Gate | Exact Result |
|---|---|
| `cargo fmt --all -- --check` | **Passed** |
| `cargo clippy --workspace --all-targets --no-deps -- -D warnings` | **Passed — 0 warnings** |
| `cargo test --workspace --no-fail-fast` | **269 passed, 0 failed, 1 ignored** *(`phase6bc_integration` updated from hardcoded `9` to `migrations::CURRENT_SCHEMA_VERSION` and re-verified cleanly; `bench_phase8b_suite` ignored)* |
| `cargo check -p gitoutbox --bin gitoutbox --features test-isolation` | **Passed** |
| `cargo check -p gitoutbox --release --bin gitoutbox` | **Passed** (53.05s) |
| `npm run check` (`tsc`, `biome lint`, `format:check`, `npm test`, `vite build`) | **Passed** — 0 TS errors, 0 Biome errors, **6 pre-existing Biome warnings** (`BatchCommitBuilder.tsx`), **18/18 Vitest files / 86/86 tests passed**, 3 legacy suites passed, Vite build **1.25s** (`index` 365.90 kB / 104.57 kB gzip) |
| `npm audit` & `npm audit --omit=dev` | **0 vulnerabilities** |

*(Detailed breakdown: `gitoutbox-lib` 54, `phase2` 1, `phase4` 17, `phase5` 18, `phase5cd` 5, `phase5ei` 7, `phase5j` 6, `phase6bc` 4, `phase6d` 6, `phase7b` 7, `phase7c` 5, `phase8b_git_matrix` 6, `phase8b_scheduler_stress` 5, `phase8c_reliability` 6, `gitoutbox-core` lib 102, `diff_integration` 12, `repo_integration` 8 = **269**.)*

---

## 7. Remaining Manual Interactive Native Checklist (Before Public Release)

Run `pwsh tools/launch-sandbox.ps1` (creates an isolated, launcher-owned disposable sandbox and never touches production `%APPDATA%`):

1. Register a disposable repo via native folder picker and inspect working-tree diff.
2. Create draft, capture snapshot containing content `A`, schedule commit, edit file to content `B`, verify scheduled commit contains `A` while working tree retains `B` and unrelated staged changes stay intact.
3. Push explicit commit OID to local bare remote; verify via `git rev-parse` in the bare remote.
4. Restart app and confirm persisted completion with zero duplicate commits.
5. Verify recurring rule exhaustion (`Resume` disabled until drafts assigned), tray hide/restore, quit confirmation dialog, diagnostics export (redacted), and clean sandbox deletion on exit.
6. Verify themes (Graphite/OLED/Light/System), density, text scale (`90–125%`), and Windows DPI (`100–200%`).

---

## 8. Phase 8D Closure — Native E2E, Diff Profiling, Resource Budget & Hardening

### A. Native Desktop Automation Setup & 14-Step Core E2E (`native runtime-verified`)
- **Tooling installed (isolated `%TEMP%\gitoutbox-e2e-tools`, zero repo/lockfile edits):**
  - `Microsoft Edge WebDriver 159.0.4402.78` (matching installed Edge/WebView2 `159.0.4402.78`).
  - `tauri-driver v2.2.0` (`cargo install tauri-driver --version "^2.0" --locked --root %TEMP%\gitoutbox-e2e-tools`).
  - `tauri-driver` returned `session not created: DevToolsActivePort file doesn't exist` when tested against the pre-`custom-protocol` binary.
  - **Working native automation path:** Direct **WebView2 Chrome DevTools Protocol (CDP)** over Node `v22.14.0` built-in `WebSocket` (`--remote-debugging-port=9229`) driving the **real bundled production `target/release/gitoutbox.exe` compiled with `--features "test-isolation,tauri/custom-protocol"`** inside an isolated `%TEMP%` sandbox.
- **14-step workflow result: PASS (`PROD_UNCHANGED=True`, `NODE_EXIT=0`):**
  1. Launched real bundled app in sandbox (`schema_version: 10`, `sandbox_mode: true`, `TEST SANDBOX MODE` log).
  2. Registered disposable repo via `add_repository` IPC (native OS folder picker is outside DOM scope).
  3. Dismissed onboarding (`Skip setup`), selected repo, opened Changes, clicked `feature.txt` in real WebView2 UI → verified **`NATIVE_DIFF_HAS_CONTENT_A: true`**.
  4. Created draft (`id: 1`) and captured immutable snapshot (`id: 1, rev: 1`) containing `CONTENT_A_SNAPSHOT`.
  5. Scheduled via `schedule_items` IPC (`dueTs = now + 2s`).
  6. Mutated disk `feature.txt` to `CONTENT_B_WORKING_TREE` before scheduler ticked.
  7. Real 5s background scheduler executed item (`5s: status=Running` → **`status=Completed`**, `commit_hash: 8b2e9162b6d4afe406fc1fcd48e96d9d8b4c46c1`).
  8. Independent `git show HEAD:feature.txt` = **`CONTENT_A_SNAPSHOT\nline two`**.
  9. Independent disk `feature.txt` = **`CONTENT_B_WORKING_TREE\nmodified later`**.
  10. Independent staged index = **`unrelated.txt`** containing **`UNRELATED_STAGED_VALUE`** untouched.
  11. Pushed explicit OID via `execute_push_existing_now` to disposable local bare remote.
  12. Independent bare-remote `git rev-parse refs/heads/main` matched `8b2e9162b6d4afe406fc1fcd48e96d9d8b4c46c1`.
  13. Restarted real process against same sandbox and waited `7.5s` (>1 scheduler tick).
  14. Verified `POST_RESTART_COUNT: 2`, `POST_RESTART_HEAD_MATCH: true`, `POST_RESTART_REMOTE_MATCH: true`.
  - **Filesystem containment bonus check:** `export_diagnostics_bundle` into internal sandbox root rejected safely (`"Refusing to write diagnostics into internal application storage outside diagnostics/."`).
  - **Screenshots inspected:** `screenshots-8d/01-native-onboarding.png` through `06-native-post-restart.png` (Activity clearly shows `Commit executed · 8b2e9162 · feat: native e2e snapshot A`).
- **Incident transparency note (important artifact hazard):** During iteration, running `cargo test -p gitoutbox --release --test phase8b_bench` **overwrote** `target/release/gitoutbox.exe` with default features (stripping `test-isolation` and `tauri/custom-protocol`). Before the binary-marker guard was added, one run (`task-3720`) hit `localhost refused to connect`, ignored `GITOUTBOX_TEST_APP_DATA_DIR`, safely created verified pre-migration backup `%APPDATA%\app.gitoutbox.desktop\backups\gitoutbox-v9-backup-1798689892.db`, and migrated the local DB `V9 → V10` with zero user-repo mutations. A hard guard now checks both `test-isolation` markers and the current `dist/index.html` entry bundle hash before launch; all subsequent runs reported `PROD_UNCHANGED=True`.

### B. Diff Performance Profiling & Optimization (`benchmark-measured`, `--release`)
- **Per-step Windows 11 Git CLI baseline (`n = 5`, `C:\Program Files\Git\cmd\git.exe`):**
  - Direct `git --version`: **`79.5–98.1 ms`**
  - `git -c core.fsmonitor=false -c core.pager=cat -c diff.external= --version`: **`80.4–86.4 ms`**
  - `git rev-parse --verify --quiet HEAD`: **`83.8–94.3 ms`**
  - `git status --porcelain=v2 --branch -z`: **`89.2–109.2 ms`**
  - `git diff --no-ext-diff --no-textconv --no-color --unified=3 HEAD -- <file>`: **`89.0–96.1 ms`**
- **Why single-path `git status -- <path>` was rejected:** Verified empirically that restricting `git status` to `-- b.txt` breaks rename detection (`2 R. ... b.txt\0a.txt` degrades into `1 A. ... b.txt`, losing `original_path`).
- **Fix applied:** Added `parse_status_with_head` (`change.rs`) and `get_status_with_head` (`git.rs`) passing `--branch` to read `# branch.oid (initial)` vs `<oid>` inside the **same single `status` call**, eliminating the redundant `has_head_commit` spawn (`diff.rs`) while keeping full rename accuracy and read-only helper suppression.

| Workload | Original Target | Phase 8C Median | Phase 8D Median | Phase 8D Worst | n | Change | Target Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `diff_50_lines` | ≤ 50 ms | 335.7 ms | **230.7 ms** | 252.4 ms | 5 | **-31.3%** | MISS *(physical floor: 2 `git.exe` spawns ≈ 180 ms)* |
| `diff_1000_lines` | ≤ 250 ms | 371.8 ms | **263.5 ms** | 272.7 ms | 5 | **-29.1%** | MISS *(+13.5 ms over 250 ms)* |
| `diff_20000_lines` | ≤ 1,000 ms | 361.2 ms | **260.7 ms** | 297.5 ms | 5 | **-27.8%** | **PASS** |
| `snapshot_capture_50_files_10MB_unique` | ≤ 2,000 ms | 777.1 ms | **624.9 ms** | 685.8 ms | 5 | **-19.6%** *(13.7× vs 8B)* | **PASS** |

### C. Background Resource Consumption (`native runtime-verified`, `16` logical CPUs, `--release --features "test-isolation,tauri/custom-protocol"`)
| Checkpoint | Main (WS / Private) | WebView2 6 Procs (WS / Private) | Combined (WS / Private) | CPU (10s, normalized) |
|---|---:|---:|---:|---:|
| **Settled startup** | 31.53 / 7.16 MB | 485.48 / 276.53 MB | **517.01 / 283.69 MB** | — |
| **Foreground idle (10s)** | — | — | — | Main **0.000%** · Children **0.039%** |
| **After 10 repo/diff/Settings/Outbox cycles** | 32.71 / 8.07 MB | 615.98 / 392.33 MB | **648.69 / 400.40 MB** | — |
| **Minimized to tray (`CloseMainWindow`)** | 32.47 / 7.66 MB | 487.84 / 259.42 MB | **520.31 / 267.08 MB** | Main **0.000%** · Children **0.117%** |

- **Observations:** Zero Rust/Tauri memory growth (`7.16 → 7.66 MB` private); WebView2 automatically reclaimed **`~133 MB` private bytes** when hidden to tray (`392.3 → 259.4 MB`). Provisional `180 MB` combined WS target remains **exceeded** due to EdgeWebView2 multi-process baseline (`267–284 MB` private resident). Quit-to-process-exit timing via tray menu click and a 5-minute soak remain **`deferred`** to manual interactive QA.

### D. Phase 8D Verification Counts
- `cargo fmt --all -- --check`: **PASS (`0`)**
- `cargo clippy --workspace --all-targets --no-deps -- -D warnings`: **PASS (`0` warnings)** *(fixed `\01` octal-escape warning in `phase8c_reliability.rs`)*
- `phase8c_reliability`: **11/11 passed** *(+4 snapshot batching tests: >150 paths/Unicode/pathspecs/mixed `100755`+`100644` modes, chunk-2 filter rejection, fail-closed NUL parser tests, external mutation rejection; +1 `tick_scheduler_with_store` regression test)*
- `gitoutbox-core`: **passed** (`repo_integration` 8/8, lib + `diff_integration`)
- `npm run check`: **PASS** — `0` TS errors, `0` Biome errors, **`3` Biome warnings** (down from `6`), **93/93 formatted**, **18/18 Vitest files / 86/86 tests passed**, **3/3 legacy suites passed**, Vite build **`1.10s`**.

---

## 9. Phase 8 Safety Patch — Permanent QA Artifact Isolation & Final Checkpoint

### A. Root Cause & Permanent Mitigation (Prod V9 → V10 Migration Incident)
- **What happened:** During Phase 8D iteration, running `cargo test -p gitoutbox --release --test phase8b_bench` overwrote `target/release/gitoutbox.exe` with default features (stripping `test-isolation` and `tauri/custom-protocol`). Before the string-marker guard was added, one run (`task-3720`) hit `localhost refused to connect`, ignored `GITOUTBOX_TEST_APP_DATA_DIR`, safely created a verified pre-migration backup (`%APPDATA%\app.gitoutbox.desktop\backups\gitoutbox-v9-backup-1798689892.db`), and migrated the local database from `V9` to `V10` with zero user-repository mutations. Both the `V9` backup and current `V10` database have been preserved untouched.
- **Permanent fix (no longer relies on string-marker scans):**
  1. **Dedicated Cargo target directories:** Native QA builds live exclusively under `target/qa-native/` (`CARGO_TARGET_DIR=target/qa-native`), separate from `target/debug/`, `target/release/`, and benchmark builds (`target/qa-bench/`). Rebuilding `target/release/gitoutbox.exe` with default features was verified not to alter `target/qa-native/release/gitoutbox.exe` (`SHA-256` unchanged).
  2. **Compile-time `qa-native` feature (`src-tauri/Cargo.toml`, `src-tauri/src/sandbox.rs`):** Enables `["test-isolation", "tauri/custom-protocol"]` and forces **`require_sandbox = true`**. Missing, empty, relative, symlink/reparse, or production-overlapping `GITOUTBOX_TEST_APP_DATA_DIR` values abort immediately with exit code `2` **before** `tauri::Builder`, WebView2, SQLite, or single-instance locks initialize.
  3. **Machine-readable build identity (`--gitoutbox-build-info [out_path]`):** Exits `0` immediately with JSON (`name`, `version`, `profile`, `test_isolation`, `custom_protocol`, `require_sandbox`, `schema_version`). Optional file output ensures reliable capture from Windows GUI-subsystem release binaries under both PowerShell and Node.
  4. **Manifest SHA-256 & freshness verification:** `tools/qa-build.ps1` writes BOM-free `target/qa-native/qa-build-manifest.json`; both `tools/launch-sandbox.ps1` and `tools/qa-native-e2e.mjs` verify path containment inside `target/qa-native/`, manifest SHA-256, `dist/index.html` entry bundle parity, and live `--gitoutbox-build-info` JSON before launch. Zero fallback to `target/release/` or `target/debug/`.

### B. Reproducible Native QA Automation (`tools/qa-build.ps1`, `tools/qa-native-e2e.mjs`)
```powershell
npm run qa:native:build   # builds dist/ + target/qa-native/release/gitoutbox.exe + manifest
npm run qa:native         # verifies guards + runs full 14-step isolated native E2E workflow
```
- **Isolation properties:** Disposable repo + local bare remote, synthetic Git identity, isolated `GITOUTBOX_TEST_APP_DATA_DIR` + `WEBVIEW2_USER_DATA_FOLDER`, OS-assigned ephemeral loopback CDP port (`127.0.0.1:0`), clears debug env vars after spawn, preserves caller-supplied `--sandbox-dir`, cleans up only launcher-owned temp dirs, zero runtime or dev dependencies added.
- **Interaction scope (accurate classification):**
  - **Native DOM interaction:** Onboarding (`Skip setup`), repository selection, `Changes` tab, clicking `feature.txt`, diff rendering (`CONTENT_A_SNAPSHOT`), `Outbox`, and `Activity`.
  - **Direct Tauri IPC invocation:** `get_diagnostics_summary`, `add_repository`, `create_queue_item`, `create_draft_snapshot`, `schedule_items`, `get_queue_item`, `execute_push_existing_now`.
  - **Independent Git CLI verification:** `rev-list`, `rev-parse`, `show HEAD:feature.txt`, disk content check, `diff --cached --name-only`, `show :unrelated.txt`, and bare-remote `rev-parse refs/heads/main`.
  - **Manual OS-level items (not automated):** Native Windows folder picker, tray icon click/restore & quit warning dialog timing, 5-minute idle soak, and DPI `100–200%` visual pass.

### C. Final Isolation & Workspace Regression Summary
- **Isolation matrix (all verified, `PROD_UNCHANGED=True`):**
  - Default `cargo build -p gitoutbox --release --bin gitoutbox` left `target/qa-native/release/gitoutbox.exe` SHA-256 unchanged (`test_isolation: false`, `custom_protocol: false`, `require_sandbox: false` on default release vs all `true` on `qa-native`).
  - Tampered/stale manifest SHA-256 rejected (`exit 1`).
  - Missing `target/qa-native/release/gitoutbox.exe` rejected (`exit 1`).
  - Missing, empty, relative, and production-overlapping `GITOUTBOX_TEST_APP_DATA_DIR` rejected by binary (`exit 2`, zero production storage access).
  - Maintained `npm run qa:native` 14-step workflow: **PASS (`exit 0`, `PROD_UNCHANGED=True`)**.
- **Workspace regression gates:**
  - `cargo fmt --all -- --check`: **PASS (`0`)**
  - `cargo clippy --workspace --all-targets --no-deps -- -D warnings`: **PASS (`0` warnings)**
  - `cargo test --workspace --no-fail-fast`: **`275` passed, `0` failed, `1` ignored** *(`phase5cd_integration::snapshot_rejects_lfs_pointer_and_unsafe_paths` caught path-validation ordering vs batched `check-attr`; fixed by validating all paths before spawning Git and re-verified `phase5cd_integration` 5/5 + `phase8c_reliability` 11/11; `phase8b_bench` ignored)*
  - `npm run check`: **PASS** (`0` TS errors, `0` Biome errors, `3` documented HTML5 drop-zone warnings in `BatchCommitBuilder.tsx`, `93/93` formatted, `18/18` Vitest / `86/86` tests, `3/3` legacy suites, Vite build `1.08s`)
  - `npm audit` & `npm audit --omit=dev`: **`0` vulnerabilities**
