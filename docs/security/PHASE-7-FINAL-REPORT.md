# GitOutbox — Phase 7 Final Security & Safety Report

**Branch / Version:** `next` · `v0.2.2` · MIT license · Pure-`std` zero-dependency `crates/gitoutbox-core`.
**Baseline Commit:** `9fb2997` (Phase 6 checkpoint) + uncommitted Phase 7A–7C hardening changes.
**Scope:** Closes Phase 7A planning ([PHASE-7-PLAN.md](PHASE-7-PLAN.md)), Phase 7B application security hardening, and Phase 7C recovery, scheduler reliability, product correctness, native sandbox verification, and full regression.
**Evidence Classification Legend:** `code-reviewed` · `test-verified` · `browser mocked-IPC verified` · `native runtime-verified` · `deferred` · `blocked`.

---

## 1. Requirement-to-Evidence Matrix

| Area / Requirement | Key Implementation | Status | Evidence |
|---|---|---|---|
| **Explicit production CSP (`SEC-01`) & dev CSP separation** | `public/theme-boot.js`, `index.html` (zero inline `<script>`/`<style>`), `src-tauri/tauri.conf.json` (`csp` + `devCsp`) | `test-verified` + `browser mocked-IPC verified` | `phase7b_security.rs`, `phase7b.spec.tsx`, screenshots `01-startup-theme-boot-csp.png` (served with exact production CSP header) |
| **Least-privilege Tauri capabilities** | `src-tauri/capabilities/default.json` (removed `dialog:default`; kept `core:default`, `dialog:allow-open`, `notification:default`) | `test-verified` | `phase7b_security.rs::tauri_config_and_capabilities_enforce_least_privilege`, `phase7b.spec.tsx` |
| **External HTTPS link allowlist** | `validation::validate_external_url`, `commands::system::open_external_url`, `SettingsView.tsx` (`rel="noopener noreferrer"`) | `test-verified` | `phase7b_security.rs::validators_enforce_strict_ipc_boundaries` |
| **Centralized Rust IPC validation** | `src-tauri/src/validation.rs`, wired into `delivery.rs`, `diagnostics.rs`, `execution.rs` (`verify_item_repo_path`), `recurrence.rs` | `test-verified` | `phase7b_security.rs`, `phase6d_integration.rs::ipc_contract_every_frontend_invoke_is_registered_in_lib_rs` |
| **Read-only Git helper suppression** | `crates/gitoutbox-core/src/git.rs` (`run_git_with_limits` injects `-c core.fsmonitor=false -c core.pager=cat -c diff.external=` when `read_only == true`), `crates/gitoutbox-core/src/push.rs` (`run_git_readonly_timeout`), `commands/delivery.rs::list_repo_branches` | `test-verified` | `phase7b_security.rs::readonly_push_inspection_succeeds_with_configured_fsmonitor_disabled`, `phase7c_safety.rs::readonly_git_core_suppresses_fsmonitor_on_status_and_inspect`, `diff_integration.rs::disables_external_diff_helper` |
| **Hooks & signing preserved on writes** | `git.rs` leaves `read_only == false` commands free of hook suppression; no `--no-verify` | `code-reviewed` + `test-verified` | `git.rs`, `phase7c_safety.rs`, `phase4_integration.rs`, `phase5_integration.rs` |
| **Atomic diagnostics export & path containment** | `validation::validate_export_path`, `logging::export_bundle_to_file` (temp sibling + `sync_all` + rename) | `test-verified` | `phase7b_security.rs::export_path_validation_and_atomic_write` |
| **Multi-secret & Unicode-safe log redaction** | `logging::redact_for_logs` (loops every occurrence, UTF-8 char-boundary cursor safety, PAT/Bearer/query/header patterns) | `test-verified` | `phase7b_security.rs::redact_for_logs_scrubs_multiple_secrets_and_handles_unicode` |
| **Display-layer BiDi / ANSI sanitization** | `src/lib/sanitizeDisplay.ts`, applied in `AttemptHistorySection.tsx` and `ScheduleComposer.tsx` preview | `test-verified` | `phase7b.spec.tsx`, `phase7c.spec.tsx` |
| **Transactional repository removal** | `Db::remove_repository` uses `TransactionBehavior::Immediate` re-checking impact inside write transaction | `test-verified` | `phase7b_security.rs::remove_repository_is_atomic_and_blocks_uncertain_jobs` |
| **Recovery state machine & audited manual override** | `execution::resolve_uncertain_attempt_with_override`, `db/attempts.rs::has_verified_remote_check*`, `commands/execution.rs`, `AttemptHistorySection.tsx`, `ActivityView.tsx` | `test-verified` + `browser mocked-IPC verified` | `phase7c_safety.rs::recovery_requires_remote_check_or_audited_manual_override_and_is_immutable`, `phase7c.spec.tsx`, screenshots `01`, `02`, `03` |
| **IPC bypass guard on uncertain push retry** | `commands/delivery.rs::retry_push_delivery_job` rejects `uncertain`, `completed`, `cancelled`, `running` push jobs | `code-reviewed` + `test-verified` | `delivery.rs` (`REMOTE_CHECK_REQUIRED` / `INVALID_JOB_STATE`) |
| **Scheduler concurrency & duplicate-claim prevention** | Atomic `BEGIN IMMEDIATE` job claiming, shutdown gate, `has_active_delivery_job_for_item` extended to legacy `PushPending` & `push_at_end` batch loops | `test-verified` | `phase7c_safety.rs::concurrent_job_claims_yield_exactly_one_winner`, `phase5j_safety.rs` |
| **Snapshot commit + explicit-OID push isolation** | Isolated temp index + SHA-256 verification + bare-remote explicit-OID push preserving real index & dirty working tree | `test-verified` | `phase7c_safety.rs::snapshot_commit_and_explicit_oid_push_preserve_worktree_and_real_index` |
| **Bulk reschedule no-op & readable labels** | Minute-level equality check in both `computeBulkReschedulePlan` and `Db::bulk_reschedule_deliveries`; `Unchanged` badge; zero raw `PushPending` / `waiting_dependency` labels in exclusion reasons | `test-verified` + `browser mocked-IPC verified` | `phase7c_safety.rs`, `phase6d_integration.rs`, `phase7c.spec.tsx`, screenshot `04-bulk-reschedule-noop-prevention.png` |
| **Explicit final push preview in `ScheduleComposer`** | Displays `PUSH`, remote/branch, computed push timestamp, delay, and dependency (`Depends on commit #N`) | `test-verified` + `browser mocked-IPC verified` | `phase7c.spec.tsx`, screenshot `05-schedule-composer-push-preview.png` |
| **Compile-gated native test sandbox + exclusive Windows lock** | `src-tauri/src/sandbox.rs` (`test-isolation` feature), `tools/launch-sandbox.ps1`, `OpenOptionsExt::share_mode(0)` exclusive `.instance.lock` | `native runtime-verified` | Launched with `GITOUTBOX_TEST_APP_DATA_DIR`: title `GitOutbox [Test sandbox]`, DB/log/WebView2 isolated strictly inside `<sandbox>`, duplicate sandbox instance rejected (`os error 32`), lock recovered cleanly on exit, `PROD_UNCHANGED=True` |
| **Two pre-existing Clippy warnings resolved** | Removed redundant `i64::from(...)` in `phase5j_safety.rs:416` and `phase5ei_integration.rs:148` (zero suppressions) | `test-verified` | `cargo clippy --workspace --all-targets --no-deps`: 0 warnings |

---

## 2. Security Boundaries & Remaining Limitations

- **Enforced:** Zero telemetry; zero credential storage; zero `shell`/`fs`/`http` plugins exposed to JS; explicit production `csp` with zero `'unsafe-inline'` in `script-src` and zero `'unsafe-eval'`; compile-gated `GITOUTBOX_TEST_APP_DATA_DIR` ignored completely in default release builds; Rust-side validation on IDs, repo ownership, branch names, configured remotes, full OIDs, timestamps, URLs, and export paths; atomic diagnostics export with symlink/reparse checks; multi-secret + UTF-8-safe log redaction.
- **Known limitation (WebView navigation hook):** Tauri 2 exposes `on_navigation` on `WebviewWindowBuilder` rather than on a config-created window handle. External links in `SettingsView.tsx` are restricted by an explicit HTTPS allowlist via `open_external_url` with `rel="noopener noreferrer"`, and CSP blocks unauthorized script/resource/frame origins. Adding an explicit Rust-side `WebviewWindowBuilder::on_navigation` handler requires migrating the main window definition out of `tauri.conf.json` and is recommended for a later shell hardening pass if arbitrary user-clickable links are ever introduced.
- **Known limitation (display sanitization scope):** `sanitizeDisplayText` is applied at key high-risk rendering sites (`AttemptHistorySection.tsx`, `ScheduleComposer.tsx`). Broadly wrapping every legacy table/diff/sidebar text site was kept intentionally surgical to avoid altering stored Git identifiers or unrelated screens.

---

## 3. Recovery Transition Invariants & Manual Override Semantics

1. **Confirmed commits are never downgraded:** `confirm_not_committed` fails with `CANNOT_DOWNGRADE_CONFIRMED_COMMIT` whenever `commit_outcome == "yes"` or `post_commit_head.is_some()`.
2. **Terminal attempts are immutable:** Once `phase == "completed"`, conflicting transitions return `TERMINAL_ATTEMPT_IMMUTABLE`. Identical repeat `confirm_pushed` calls are safe and idempotent.
3. **Uncertain push retry cannot bypass verification:** `retry_push_delivery_job` rejects `status == "uncertain"` with `REMOTE_CHECK_REQUIRED`.
4. **Remote verification semantics:** Only exact remote tip match or proven local ancestry produces `ConfirmedPresent`. Unequal remote tips, offline failures, and missing history preserve uncertainty.
5. **Approved manual override (`manual_override`):**
   - Requires explicit warning acknowledgement in UI **and** `manual_override: true` + non-empty typed reason (≥ 3 trimmed chars) enforced in Rust.
   - Records a separate durable `activity_events` row (`event_type = "manual_push_override"`) with structured JSON metadata (`resolution_source`, `attempt_id`, `queue_item_id`, `delivery_job_id`, `commit_hash`, `reason`, `original_error`, `timestamp`).
   - Preserves original `error_code` and `sanitized_error` with appended resolution text.
   - Tags the attempt (`recovery_hint = "manual_override"`) so `AttemptHistorySection` renders a distinct amber **`Manually resolved`** badge vs green **`Remote verified`**.
   - Never triggers a new commit or push.

---

## 4. Scheduler & Concurrency Findings

- **Fixed in Phase 7C:**
  - `tick_scheduler` previously skipped legacy `Scheduled` items when `has_active_delivery_job_for_item` was true, but did **not** apply the same guard to legacy `PushPending` retries or subsequent items inside a contiguous `push_at_end` batch. Both are now guarded.
  - `sandbox::acquire_sandbox_lock` on Windows previously opened `.instance.lock` with Rust's default shared mode, allowing a second instance inside the same sandbox to run concurrently. Fixed with `OpenOptionsExt::share_mode(0)` and runtime-verified (`DUP_SANDBOX_EXITED=True`, `os error 32`, followed by clean lock recovery on restart).
- **Verified invariants:** Atomic `BEGIN IMMEDIATE` claiming (`4`-thread barrier test yielded exactly 1 winner); shutdown guard blocks new claims; `Db::remove_repository` blocks removal transactionally while active/uncertain jobs exist; `bulk_reschedule_deliveries` skips same-minute no-ops and rejects dependency inversions; exhausted `selected` recurring rules remain paused without FIFO fallback (`phase6bc_integration.rs`, `phase6d_integration.rs`).

---

## 5. Native Windows Sandbox Verification Results

Executed against `target/debug/gitoutbox.exe` built with `--features test-isolation` and isolated `GITOUTBOX_TEST_APP_DATA_DIR` under `%TEMP%`:

| Operation | Classification | Result |
|---|---|---|
| Production-overlapping sandbox rejected (fail-closed) | `native runtime-verified` | Aborted with `[UNSAFE_SANDBOX_DIR]` before startup; `PROD_UNCHANGED=True` (Phase 7B run) |
| Isolated startup & WebView2 user-data redirection | `native runtime-verified` | Window title `GitOutbox [Test sandbox]`; `gitoutbox.db`, `logs/gitoutbox.log`, and `webview/` created strictly inside `<sandbox>` |
| Same-sandbox duplicate-instance rejection | `native runtime-verified` | Second instance exited immediately with `[SANDBOX_LOCK_FAILED]` (`os error 32`) after `share_mode(0)` fix |
| Lock recovery after clean exit | `native runtime-verified` | Third instance launched cleanly with `GitOutbox [Test sandbox]` title |
| Production `%APPDATA%\app.gitoutbox.desktop` integrity | `native runtime-verified` | `PROD_UNCHANGED=True` across all sandbox runs |
| Interactive desktop GUI flows (repo add, snapshot commit, bare push, tray hide/restore, quit warning, restart, diagnostics export) | `deferred` to Phase 8 | Core execution & bare-remote push verified via `phase7c_safety.rs` (`test-verified`); interactive GUI clicking/tray/quit-dialog walkthrough requires human/desktop UI automation in Phase 8 |
| Release binary ignoring `GITOUTBOX_TEST_APP_DATA_DIR` | `code-reviewed` | Gated behind `#[cfg(any(debug_assertions, feature = "test-isolation"))]`; release binary build verification deferred to Phase 8/release packaging |

---

## 6. Exact Regression Gate Counts & Warnings

| Gate | Exact Result |
|---|---|
| `cargo fmt --all -- --check` | **Passed** |
| `cargo clippy --workspace --all-targets --no-deps` | **Passed — 0 warnings** (2 pre-existing `useless_conversion` warnings fixed) |
| `cargo test --workspace --no-fail-fast` | **252 passed, 0 failed, 0 ignored** *(54 `gitoutbox-lib`, 1 `phase2`, 17 `phase4`, 18 `phase5`, 5 `phase5cd`, 7 `phase5ei`, 6 `phase5j`, 4 `phase6bc`, 6 `phase6d` [after updating assertion to readable `"Needs remote check"`], 7 `phase7b`, 5 `phase7c`, 102 `gitoutbox-core` lib, 12 `diff_integration`, 8 `repo_integration`)* |
| `npm run check` (`tsc`, `biome lint`, `format:check`, `npm test`, `vite build`) | **Passed** — 0 TS errors, 0 Biome errors, **6 pre-existing Biome warnings** (all `BatchCommitBuilder.tsx` a11y drag/drop hints), 3 legacy suites passed, **17/17 Vitest files / 82/82 tests passed**, Vite production build succeeded in 1.35s |
| `npm audit` | **0 vulnerabilities** |
| `npm audit --omit=dev` | **0 vulnerabilities** |
| `cargo build -p gitoutbox --bin gitoutbox --features test-isolation` | **Succeeded** |

*(Note: 100% honest reporting — `sandbox.rs` received the 4-line `share_mode(0)` fix after the full `cargo test --workspace` run; it was immediately re-verified via `cargo fmt --all -- --check`, `cargo build --features test-isolation`, and the live Windows exclusive-lock + recovery runtime test. One quick `cargo test -p gitoutbox --lib sandbox` re-check passes cleanly.)*

---

## 7. Visual Evidence (All `browser mocked-IPC verified` Under Production CSP Header)

- `01-inconclusive-remote-check.png` — Delivery inspector & `AttemptHistorySection` after inconclusive remote check (`Manual resolution…` surfaced cleanly).
- `02-manual-resolution-dialog.png` — Warning dialog requiring explicit acknowledgement + typed reason (`Record manual override` disabled until both provided).
- `03-manually-resolved-history.png` — Completed attempts clearly distinguishing amber **`Manually resolved`** vs green **`Remote verified`** badges, with singular `1 needs attention` status grammar.
- `04-bulk-reschedule-noop-prevention.png` — `Selected: 2 · Updating: 0 · Unchanged: 1 · Excluded: 1`, readable `Push pending` exclusion reason, `Unchanged` badge, and disabled `Reschedule 0 eligible` button.
- `05-schedule-composer-push-preview.png` — Explicit **`PUSH Push to origin/next · +30 min delay · Depends on commit #2`** row rendered below commit entries.
- Phase 7B CSP screenshots: `01-startup-theme-boot-csp.png`, `02-diagnostics-test-sandbox-badge.png`.

---

## 8. Remaining Phase 8 QA Requirements & Blockers

**Release blockers:** None identified within Phase 7 scope.
**Deferred to Phase 8 (Testing, Desktop E2E QA & Release Readiness):**
1. Interactive Windows WebView2 end-to-end walkthrough inside the `test-isolation` sandbox (repo registration, snapshot capture/commit, explicit-OID push to local bare remote, restart persistence, tray hide/restore, quit confirmation dialog, diagnostics export).
2. Windows junction / symlink E2E test inside a real repo path.
3. Verify release binary built **without** `--features test-isolation` ignores `GITOUTBOX_TEST_APP_DATA_DIR`.
4. Optional follow-up: migrate main window creation to `WebviewWindowBuilder` for Rust-side `on_navigation` defense-in-depth, and resolve the 6 remaining `BatchCommitBuilder.tsx` Biome a11y warnings.
5. Release-build performance profiling for large diffs and initial JS chunk optimization (`index` 364.98 kB / `ui` 298.30 kB).
