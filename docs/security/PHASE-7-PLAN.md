# GitOutbox — Phase 7 Defensive Security and Safety Plan

**Status:** Phase 7A, 7B, and 7C complete — see [PHASE-7-FINAL-REPORT.md](PHASE-7-FINAL-REPORT.md) for verified evidence, remaining Phase 8 QA items, and completion recommendation.
**Branch / Baseline:** `next` · `v0.2.2` · Commit `9fb2997` · MIT license · pure-`std` `crates/gitoutbox-core`.
**Authoritative Inputs:** [AGENTS.md](../../AGENTS.md), [GitOutbox-PRD.md](../product/GitOutbox-PRD.md), [DECISIONS.md](../product/DECISIONS.md), [ROADMAP.md](../product/ROADMAP.md), [PHASE-6-FINAL-REPORT.md](../features/PHASE-6-FINAL-REPORT.md).

---

## 1. Tauri & WebView Security

| Area | Current State (Evidence) | Risk | Planned Control | Priority |
|---|---|---|---|---|
| **Production CSP (`SEC-01`)** | `src-tauri/tauri.conf.json` has `"csp": null`. `index.html` contains one inline theme-bootstrap `<script>` and inline `<style>`. | Script injection / unrestricted resource loading in WebView2. | Move theme bootstrap to a bundled/public static script (or pin SHA-256 hash), remove inline `<style>`, and set explicit CSP: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`. Keep `devCsp` / dev origin (`http://localhost:5173`, `ws://localhost:5173`) strictly for development builds. | **P0** |
| **Capabilities & Permissions** | `src-tauri/capabilities/default.json` grants `core:default`, `dialog:default`, `dialog:allow-open`, `notification:default`. | Over-broad plugin permission surface (`dialog:default` exceeds directory-open). | Replace `dialog:default` with explicit least-privilege permissions (`dialog:allow-open` only unless save dialog is required); verify `notification` is scoped to send-only; keep zero `shell`/`fs`/`http` plugins exposed to JS. | **P1** |
| **IPC Authorization & Validation** | All registered commands return structured `AppResult<T>` (`Result<T, AppError>`, Phase 6D). `open_in_explorer` checks canonicalized registered repo path. `export_diagnostics_bundle` accepts arbitrary `output_path`. | Arbitrary file overwrite via diagnostics export; unvalidated `remote_name` / `target_branch` / `commit_oid` strings passed to Git commands. | Add shared Rust validators: `validate_remote_name` (exists in `list_remotes`, no leading `-`, no URL/whitespace), `validate_branch_name` (`check-ref-format` rules, no leading `-`), `validate_full_oid` (40/64 lowercase hex), and `validate_export_path` (disallow overwriting `.git`, repo files, or DB files; atomic temp write + rename). Verify `remove_repository`, `reschedule_*`, and snapshot commands enforce repo ownership. | **P1** |
| **External URL & Navigation** | Zero `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `eval`, `new Function`, or `window.open` found in `src/`. Two `target="_blank"` anchors exist in `src/components/SettingsView.tsx` (lines 1876, 1934). | WebView2 navigation away from local bundle to untrusted origin or missing `rel="noopener noreferrer"`. | Audit `SettingsView.tsx` anchors for `rel="noopener noreferrer"` and `https://` allowlist; attach a Tauri `on_navigation` guard blocking navigation outside `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost` (plus `http://localhost:5173` in debug dev only). | **P1** |
| **Repository-Controlled Content** | `syntaxHighlight.ts` never uses `dangerouslySetInnerHTML` and never fetches external grammars. Diff/commit/filename text renders through React text nodes. | Potential ANSI/BiDi/control-character spoofing in filenames, branches, or commit subjects. | Add a shared display-sanitization check/regression test covering BiDi override chars, ANSI escapes, and HTML/script payloads inside repo filenames, diffs, branch names, and commit messages. | **P2** |
| **Dev vs Prod Config** | Single `tauri.conf.json` serves dev and release. | Dev settings accidentally leaking into release installer. | Document and verify separate `devCsp` / build-time gating so release builds contain zero localhost allowances and zero test-override env hooks. | **P1** |

---

## 2. Git Operation Safety

Existing invariants to **preserve strictly**: no `git add .`/`-A`/globs; `git --literal-pathspecs` before subcommands; `--no-renames` exact staged-path verification; pre-staged unrelated work pauses rather than absorbing; no auto-checkout/reset/stash/force-push; pre/post fingerprints; `symbolic-ref` branch match; pause on merge/rebase/am/cherry-pick/revert/sequencer/bisect/`index.lock`; hooks & signing preserved (no `--no-verify`).

| Area | Planned Hardening | Priority |
|---|---|---|
| **Command Argument Handling** | Audit every `Command::new("git")` in `crates/gitoutbox-core` and `src-tauri/src/commands/delivery.rs` (`list_repo_branches`) to guarantee `--` separator before user/repo paths, `GIT_TERMINAL_PROMPT=0`, no leading `-` injection in `remote_name`/`branch`/`oid`, and bounded execution timeouts with child-process cleanup on timeout. | **P1** |
| **Repo & Branch Identity** | Enforce canonicalized repository path identity and `symbolic-ref` match across all execution, push, and fingerprint paths (including `check_remote_for_item` and `retry_push_delivery_job`). | **P1** |
| **Snapshot Execution Integrity** | Re-verify SHA-256 blob integrity, expected parent tree, and exact changed path set on every isolated temp-index materialization; confirm hook-modified content and incompatible transformations pause safely without corrupting real index. | **P1** |
| **Remote Destination Validation** | Reject `remote_name` not present in the registered repo's configured remotes; disallow inline URLs as remotes; confirm non-fast-forward rejections never retry with `--force`/`--force-with-lease`. | **P1** |
| **Untrusted Repositories** | Suppress external diff/textconv helpers, disable `core.fsmonitor` / `core.pager` / unsafe hooks only where read-only inspection is intended (`inspect_file_diff`, `list_remotes`, `list_local_commits`, `verify_remote_commit_status`). **Keep** user hooks and signing enabled during actual `commit` / `push` execution per Invariant #12. | **P1** |
| **Duplicate Prevention** | Re-verify atomic `delivery_jobs` claiming, `idempotency_key` uniqueness, and `has_active_delivery_job_for_item` mutual exclusion between legacy dispatch and `delivery_jobs`. | **P2** |

---

## 3. Filesystem & Database Safety

| Area | Planned Hardening | Priority |
|---|---|---|
| **Path Containment & Reparse Points** | Add Windows junction/symlink regression tests covering parent-directory symlinks, junction traversal inside a registered repo, and `snapshot_store.rs` `is_symlink_or_reparse` boundary checks on both capture and compare/diff paths. | **P1** |
| **Snapshot Storage & GC Boundaries** | Confirm `blob_path(sha256)` strictly enforces 64-hex ASCII names, `tmp/` cleanup only touches stale files inside `<app_data_dir>/snapshots/tmp/`, and `gc_orphans` holds `snapshot_gc_lock()` + verifies DB non-reference across **all** repositories before unlinking shared blobs. | **P1** |
| **Temp File Lifecycle** | Audit temp index files (`snapshot_exec.rs`) and snapshot temp files for guaranteed `Drop`/cleanup on panic, timeout, or error, plus startup sweep of orphaned GitOutbox temp files older than grace window. | **P2** |
| **Database Migration & Backup Integrity** | Verify `VACUUM INTO` pre-migration backup includes WAL contents, checks `PRAGMA quick_check` on backup before migrating, rejects unsupported newer `user_version`, and keeps `busy_timeout` + `foreign_keys = ON` on every connection. | **P1** |
| **Concurrent Updates & Deletion Safety** | Confirm `remove_repository` and `bulk_reschedule_deliveries` execute inside `BEGIN IMMEDIATE` transactions (preventing TOCTOU between impact check and delete, or concurrent reschedule vs claim). Confirm `remove_repository` never touches user working-tree files or `.git`. | **P1** |

---

## 4. Privacy & Diagnostics

| Area | Planned Hardening | Priority |
|---|---|---|
| **Credential & Token Redaction** | Extend redaction tests in `logging.rs` & `gitoutbox-core::git::sanitize` to cover Bearer tokens, `Authorization:` headers, GitHub/GitLab/Azure PAT prefixes (`ghp_`, `github_pat_`, `glpat-`), URLs with multiple `@`, query tokens (`?token=`, `?access_token=`), and Windows UNC/username paths in error excerpts. | **P1** |
| **Log Retention & Diagnostics Export** | Verify 5 × 2 MB bounded rotation under burst writes, confirm `export_diagnostics_bundle` excludes file contents, diffs, commit bodies, env vars, and credentials, and add explicit redaction of `log_excerpt` lines before writing. | **P1** |
| **Clipboard & Error Privacy** | Audit `navigator.clipboard.writeText` callers (`DraftsView` bulk JSON export, `DeliveryInspector`, `LeftRail`) to ensure zero credentials/auth headers/unsanitized remote URLs are copied. Verify `AppError::from_db_err` never exposes raw SQL statements. | **P2** |
| **Local-First Network Boundary** | Confirm zero telemetry, zero background update checks, zero external font/CSS/JS CDN requests, and zero outbound network calls except user-configured Git remote `ls-remote` / `push`. | **P1** |

---

## 5. Scheduler & Recovery Safety

| Area | Planned Hardening | Priority |
|---|---|---|
| **Manual `Confirm pushed` Guard** *(Phase 6 Carry-Forward)* | `execution.rs:1320` currently allows marking an uncertain push attempt `completed` / `push_outcome = "yes"` immediately. Require either a recorded `remote_check_present` verification OR an explicit `manual_override_reason` + secondary typed acknowledgment warning in both UI and Rust, clearly tagged in immutable attempt history (`resolution_source: "manual_override"`). | **P1** |
| **Recovery Authorization** | Confirm `confirm_not_committed` remains impossible whenever `commit_outcome == "yes"` or `post_commit_head.is_some()`; verify `resolve_uncertain_attempt` rejects invalid transitions and terminal attempts (`completed`). | **P1** |
| **Recurring Draft Consumption** | Verify `selected` rules never resume with `0` eligible drafts (`NO_SELECTED_DRAFTS`), never fall back to FIFO, and handle pinned drafts becoming deleted, non-`Draft`, branch-changed, or claimed by another active job. | **P1** |
| **Startup Reconciliation & Shutdown** | Verify restart inspects `pre_commit_head` / `HEAD` before any retry, releases stuck `waiting_dependency` pushes whose commit completed, blocks new job claims during `shutting_down`, and avoids auto-executing missed runs when policy is `ask`. | **P1** |

---

## 6. Phase 6 Carry-Forwards & Safe Isolated Testing Design

| Carry-Forward | Planned Resolution | Group |
|---|---|---|
| **Manual `Confirm pushed` after inconclusive verification** | Add required remote-check status or explicit manual-override acknowledgment + audit trail in `execution.rs` & `AttemptHistorySection.tsx`. | **7C** |
| **Bulk rescheduling no-op protection (backend parity)** | Add minute-level / unchanged-value check parity inside `Db::bulk_reschedule_deliveries` so repeated identical timestamps report `skipped` cleanly (already added for exact match in 6D; confirm UI + backend match). | **7C** |
| **Explicit push timestamp in delivery previews** | Display computed push timestamp (`lastCommit + pushDelay`) explicitly in `ScheduleComposer` preview when `independent` or `batch_push_at_end` is selected. | **7C** |
| **Remaining raw status labels** | Replace any remaining raw enum strings (`waiting_dependency`, `PushPending`, `skipped_empty`, `no_selected_drafts`) in `DeliveryInspector`, `DeliveryJobsPanel`, and `AttemptHistorySection` with shared readable labels. | **7C** |
| **Global vs visible count semantics** | Verify every Outbox view (`Timeline`, `Calendar`, `List`, `Jobs & Rules`) clearly labels filtered visible counts vs global active totals. | **7C** |
| **Isolated native testing environment** | Implement compile-gated test-only sandbox override (design below). | **7B** |

### Safe Test-Only Application Data Directory Override Design

**Problem observed in Phase 6D:** On Windows, Tauri resolves `app_data_dir()` via Win32 `SHGetKnownFolderPath(FOLDERID_RoamingAppData)` and ignores `APPDATA` / `LOCALAPPDATA` environment variables. A naive env-var override in release builds would risk hijacking production data.

**Safe Design (7B):**
1. **Compile-time gating:** Honor `GITOUTBOX_TEST_APP_DATA_DIR` **only** under `#[cfg(any(debug_assertions, feature = "test-isolation"))]`. Release builds without `test-isolation` ignore it completely (zero production behavior change).
2. **Strict path safety checks:**
   - Must be an absolute path resolving outside the real production `app_data_dir` (compare canonicalized paths; abort startup if equal or nested inside production app data).
   - Must either live under `std::env::temp_dir()` **or** contain an explicit empty marker file `.gitoutbox-test-sandbox` created by the test harness.
   - Must not be a symlink/reparse point pointing into production directories.
3. **Single-instance isolation:** When test sandbox mode is active, **skip** registering `tauri_plugin_single_instance` (or acquire a sandbox-scoped lock file `<sandbox>/.instance.lock` instead of the global `app.gitoutbox.desktop` mutex) so a test instance **cannot** attach to, focus, or exit a running production GitOutbox process.
4. **Centralized resolver:** Introduce `pub fn resolve_app_data_dir(app: &tauri::AppHandle) -> AppResult<PathBuf>` in `src-tauri/src/lib.rs` and route all 6 call sites (`lib.rs` setup & tick, `commands/drafts.rs`, `commands/execution.rs`, `commands/scheduling.rs`, `commands/diagnostics.rs`, `commands/system.rs`) through it so DB, snapshots, logs, and diagnostics all stay strictly inside the sandbox.
5. **Visual indicator:** Emit `sandbox_mode: true` in diagnostics and show a subtle `"Test sandbox"` badge in the window title when active so a sandboxed window can never be confused with production.

---

## 7. Implementation Plan (2 Focused Groups)

### Group 7B — Application Boundaries, IPC, Filesystem, Git, Database & Privacy Hardening
- **Priority:** P0 / P1 (must precede final QA & release hardening).
- **Dependencies:** Phase 6 checkpoint (`9fb2997`).
- **Scope:**
  - `SEC-01` explicit production CSP + dev CSP separation (`tauri.conf.json`, `index.html`, external theme bootstrap script).
  - Least-privilege `src-tauri/capabilities/default.json`.
  - Tauri `on_navigation` origin restriction + `SettingsView.tsx` anchor `rel="noopener noreferrer"` audit.
  - Shared input validators (`validate_remote_name`, `validate_branch_name`, `validate_full_oid`, `validate_export_path`) wired into `commands/delivery.rs`, `commands/diagnostics.rs`, `commands/repo.rs`.
  - Read-only Git hardening (suppress `core.fsmonitor` / `core.pager` / external diff / textconv during inspection while keeping hooks/signing active for commits & pushes).
  - Atomic `BEGIN IMMEDIATE` transaction wrapping for `remove_repository` (prevent TOCTOU with concurrent job creation/claim).
  - Safe compile-gated `GITOUTBOX_TEST_APP_DATA_DIR` resolver + sandbox-scoped single-instance isolation.
  - Enhanced redaction rules & tests (`logging.rs`, `gitoutbox-core::git::sanitize`) + BiDi/control-char display safety checks.
- **Relevant Files:** `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `index.html`, `public/theme-boot.js` *(new)*, `src-tauri/src/lib.rs`, `src-tauri/src/logging.rs`, `src-tauri/src/snapshot_store.rs`, `src-tauri/src/db/repositories.rs`, `src-tauri/src/commands/{delivery,diagnostics,drafts,execution,repo,scheduling,system}.rs`, `crates/gitoutbox-core/src/{git,diff,push}.rs`, `src/components/SettingsView.tsx`.
- **Existing Protections to Preserve:** Zero-dependency `crates/gitoutbox-core`, all 14 Git safety invariants, `AppResult<T>` typed IPC contracts, atomic `V3→V9` migrations with `VACUUM INTO` backups, isolated temp-index execution.
- **Defensive Acceptance Tests:**
  - CSP blocks inline `<script>` / external origins; app boots cleanly with theme flash prevention intact.
  - `validate_remote_name` / `validate_branch_name` / `validate_full_oid` reject leading `-`, shell metacharacters, inline URLs, and unknown remotes.
  - `export_diagnostics_bundle` rejects overwriting `.git`, repo files, or `gitoutbox.db` and writes atomically.
  - Windows symlink/junction tests confirm `snapshot_store` and `inspect_file_diff` never escape registered repo root.
  - Redaction tests verify PATs, Bearer tokens, multi-`@` URLs, query params, and SQL snippets never appear in logs, `AppError`, or diagnostics bundles.
  - `GITOUTBOX_TEST_APP_DATA_DIR` refuses production path, refuses unmarked non-temp dirs, keeps DB/logs/snapshots isolated, and ignores env var in release builds without `test-isolation`.
  - `on_navigation` blocks external navigation attempts.

### Group 7C — Execution Safety, Recovery, Scheduler Reliability, Carry-Forwards & Final Security Verification
- **Priority:** P1.
- **Dependencies:** Group 7B.
- **Scope:**
  - Guard `confirm_pushed` in `execution.rs` + `AttemptHistorySection.tsx` (require verified `remote_check_present` OR explicit manual-override acknowledgment + reason stored in immutable attempt history).
  - Verify `resolve_uncertain_attempt` state-machine matrix (block downgrading confirmed commits, block resolving terminal attempts, preserve full error/resolution trail).
  - Explicit push timestamp in `ScheduleComposer` preview for `independent` and `batch_push_at_end`.
  - Replace remaining raw status strings (`waiting_dependency`, `skipped_empty`, `no_selected_drafts`, `PushPending`) with readable labels across inspector/jobs/attempts.
  - Verify global vs filtered count labels across all 4 Outbox views and confirm bulk reschedule backend no-op/dependency parity.
  - Run comprehensive Phase 7 security test suite + full verification (`cargo fmt`, `cargo clippy`, `cargo test --workspace`, `npm run check`, `npm audit`, `npm audit --omit=dev`).
  - Run isolated native Windows smoke check **inside the new 7B sandbox override** (confirming zero files touched in production `%APPDATA%`!) covering startup, repo registration, snapshot commit, restart persistence, recurring draft selection, and single-instance isolation.
  - Write `docs/security/PHASE-7-FINAL-REPORT.md`.
- **Relevant Files:** `src-tauri/src/execution.rs`, `src-tauri/src/db/{attempts,jobs,schedules}.rs`, `src-tauri/src/scheduler_runtime.rs`, `src/features/delivery/{AttemptHistorySection,DeliveryJobsPanel,DeliveryWorkflowDialogs}.tsx`, `src/components/ScheduleComposer.tsx`, `src/components/layout/{DeliveryInspector,OutboxView}.tsx`, `src-tauri/tests/phase7_security.rs` *(new)*, `tests/phase7.spec.tsx` *(new)*, `docs/security/PHASE-7-FINAL-REPORT.md` *(new)*.
- **Defensive Acceptance Tests:**
  - `confirm_pushed` without remote check or explicit override reason is rejected by Rust.
  - `confirm_not_committed` stays blocked for confirmed commits; terminal attempts cannot be re-opened.
  - Concurrent `remove_repository` / scheduler claim / `bulk_reschedule_deliveries` execute safely without TOCTOU corruption.
  - Exhausted `selected` rule remains paused across restarts and rejects resume under all paths.
  - Native Windows smoke check verifies isolated DB/logs/snapshots exist solely in `<sandbox>` and zero writes occur in production `%APPDATA%`.
  - `ScheduleComposer` shows explicit push timestamp matching persisted push job `scheduled_time`.

---

## 8. Decisions Requiring Product-Owner Approval

| # | Decision | Options | Recommended Default |
|---|---|---|---|
| **1** | Theme bootstrap script under `SEC-01` CSP | **(a)** Move inline script to static `public/theme-boot.js` (`script-src 'self'`), or **(b)** pin SHA-256 hash in CSP | **(a)** Static `public/theme-boot.js` — easier to maintain without recomputing CSP hashes on edits. |
| **2** | Manual `Confirm pushed` after inconclusive remote check | **(a)** Allow manual override with required typed reason & explicit warning tagged `manual_override`, or **(b)** strictly forbid until `ls-remote` confirms presence | **(a)** Allow explicit audited override — supports air-gapped/offline or force-pushed-later real-world recovery without trapping users permanently. |
| **3** | `GITOUTBOX_TEST_APP_DATA_DIR` availability in builds | **(a)** Compile-gated behind `#[cfg(any(debug_assertions, feature = "test-isolation"))]`, or **(b)** allow env var in production release builds | **(a)** Compile-gated only — guarantees zero env-var redirection surface in shipped production binaries. |
| **4** | External `SettingsView.tsx` documentation links | **(a)** Open via explicit validated `https://` allowlist with `rel="noopener noreferrer"` (block in-app navigation), or **(b)** copy URL to clipboard only | **(a)** Validated `https://` allowlist with `rel="noopener noreferrer"` and in-app navigation blocked. |
