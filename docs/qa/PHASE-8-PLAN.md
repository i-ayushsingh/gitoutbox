# GitOutbox — Phase 8A QA Audit, Testing Strategy & Release-Readiness Plan

**Status:** Phase 8A, 8B, and 8C complete — see [PHASE-8-FINAL-REPORT.md](PHASE-8-FINAL-REPORT.md) for final before/after performance measurements, native resource probe, full regression results (`269` Rust + `86` Vitest), remaining manual checklist, and go/no-go recommendations.
**Branch / Checkpoint / Version:** `next` · commit `a28492d` (Phase 7 checkpoint) + uncommitted Phase 8B changes · `v0.2.2` · SQLite schema `V10` · MIT license · pure-`std` zero-dependency `crates/gitoutbox-core`.
**Unrelated Working-Tree Files Preserved:** `skills-lock.json`, `assets/linkedin/*.png`.
**Authoritative Inputs:** [AGENTS.md](../../AGENTS.md), [GitOutbox-PRD.md](../product/GitOutbox-PRD.md), [DECISIONS.md](../product/DECISIONS.md), [ROADMAP.md](../product/ROADMAP.md), [PHASE-6-FINAL-REPORT.md](../features/PHASE-6-FINAL-REPORT.md), [PHASE-7-FINAL-REPORT.md](../security/PHASE-7-FINAL-REPORT.md), [.github/workflows/ci.yml](../../.github/workflows/ci.yml).

---

## 1. Overall QA Readiness Assessment

GitOutbox has **strong automated core/backend/component foundations** (`252` passing Rust tests, `82` Vitest tests + `3` legacy suites, `0` Clippy warnings, `0` TS errors, `0` Biome errors, `0` npm vulnerabilities as of Phase 7C checkpoint `a28492d`), **but is NOT yet ready for public Windows distribution** because:
1. **Interactive native Windows WebView2 E2E** (folder picker, real IPC under enforced CSP, tray hide/restore, quit confirmation, DPI scaling, restart persistence) has not been executed end-to-end.
2. **Real Git edge-case gaps** remain unverified (submodules, linked worktrees, Windows junctions/reparse points, >260-char paths, real hooks/signing failure, concurrent external Git mutations).
3. **No authentic pre-Phase-5 `v0.2.2` binary SQLite DB** upgrade has been executed (only synthetic `V3`/`V4`/`V5`/`V8 → V9` fixtures exist).
4. **No measured performance baseline** exists yet on named Windows reference hardware.
5. **Four UX/correctness defects** were confirmed from the Phase 7C screenshot audit (Section 2).

---

## 2. Phase 7C Screenshot Audit (Source-Verified)

| ID | Finding | Root Cause Classification | Exact Source Evidence | Severity | Fix Direction |
|---|---|---|---|---|---|
| **QA8-01** | Manually resolved attempts show `Pushed: yes` despite unconfirmed remote verification. | **Confirmed production defect** (data-model/display conflation) | `src-tauri/src/execution.rs:1422` writes `push_outcome = "yes"` on `manual_override`; `src/features/delivery/AttemptHistorySection.tsx:191` prints `Pushed: {a.push_outcome}` literally. | **P2** | Distinguish manually resolved overrides from remotely verified pushes in UI (`Pushed: Manual (unverified)`) and consider storing `resolution_source` explicitly instead of conflating with verified `"yes"`. |
| **QA8-02** | Paused delivery displays completed attempts with apparently conflicting `Pushed to remote: No` info. | **Both mock-induced & production UX gap** | Screenshot `03` attached completed attempts to a `Paused` mock item. **In production:** `src/components/layout/DeliveryInspector.tsx:134-142` derives `pushedOutcomeText` solely from `item.status` (returning `"No"` for `Paused`), ignoring `item.commit_hash` and attempt history. | **P2** | Reconcile `DeliveryInspector` push status wording with attempt history (never display `"No"` when an attempt has `push_outcome` in `yes` or `unknown`). |
| **QA8-03** | Batch preview includes final push at `11:29 AM`, but summary ends at `10:59 AM` and omits push delay. | **Confirmed production defect** | `src/components/ScheduleComposer.tsx:434-445` & `1541` compute `first`, `last`, `duration`, `dayCount`, and delivery count from commit `preview` timestamps only, ignoring `pushTs = lastCommitTs + pushTimeOffsetMins * 60` when `deliveryOp !== "default"`. | **P2** | Include `pushTs` in `summary` (`last`, `duration`, `dayCount`, e.g., `2 commits + 1 push · 2h 30m`) whenever `deliveryOp !== "default"`. |
| **QA8-04** | Manual resolution dialog/labels expose internal `manual_override` identifier. | **Confirmed production copy defect** | `src/features/delivery/AttemptHistorySection.tsx:268, 292` and `src-tauri/src/execution.rs:1417` surface raw `manual_override` to users. | **P3** | Keep `manual_override` strictly as machine/JSON audit metadata; show human-readable phrasing (`"manual resolution"`, `"marked pushed without remote verification"`) in UI and messages. |

---

## 3. Feature & Requirement Coverage Matrix

Legend — **Auto:** automated test exists; **Native:** exercised in real Tauri WebView2 window.

| Feature Area | Impl | Auto Coverage | Native Evidence | Key Missing Edge Cases | Phase 8 Target | Pri |
|---|---|---|---|---|---|---|
| First launch & onboarding | Done | `phase4ij.spec.tsx` | None | Fresh empty sandbox, Git missing, Git identity missing, skip/resume | 8B manual | P1 |
| Repo registration & removal | Done | `phase6bc`, `phase7b_security` | None | Native folder picker, moved/deleted repo, removal during active job | 8B | P1 |
| Repo switching & refresh | Done | `shell.spec`, `changes.spec` | None | Stale async status race, rapid switching with large trees | 8B | P2 |
| File tree & selection | Done | `changes.spec`, `selection.test` | None | 1k/10k files, hidden selection indicator, Unicode/space paths | 8B | P2 |
| Working-tree diff viewer | Done | `diff_integration` (12), `diff-viewer.spec` | None | Very long lines wrapping, native scroll perf, Windows junctions | 8B | P2 |
| Snapshot compare & revise | Done | `phase5cd`, `phase5ei`, `phase5d-snapshots.spec` | None | Corrupted/missing blob recovery, mode change, LFS pointer UX | 8B | P1 |
| Draft CRUD & duplication | Done | `drafts.spec`, `phase4f.spec`, `phase6d` | None | Duplicate on non-checked-out branch (native), delete active ownership | 8B | P1 |
| Conventional / freeform & templates | Done | `composer.test`, `templates.test`, `phase4f` | None | Unexpanded variable warnings, long commit body truncation | 8C | P3 |
| Batch commit builder | Done | `phase4f.spec` | None | Keyboard-only full workflow, 6 Biome a11y warnings, 57+ files | 8C | P2 |
| Scheduling modes & distributions | Done | `gitoutbox-core::scheduler`, `phase4gh`, `phase4j1` | None | **DST spring-forward/fall-back** (host TZ is IST w/o DST!), midnight wrap | 8B | P1 |
| All 7 delivery workflows | Done | `phase5ei`, `phase5j`, `phase6bc`, `phase6d` | None | Native end-to-end commit+push sequence across app restart | 8B | P1 |
| Existing local commit push | Done | `phase5ei`, `gitoutbox-core::push` | None | Outgoing commit disclosure when branch diverged / offline | 8B | P1 |
| Independent commit & push / batch-end | Done | `phase5j`, `phase7c.spec` | None | Summary span excludes push delay (**QA8-03**), native execution | 8B | P2 |
| Recurring rules (FIFO & selected) | Done | `phase5j`, `phase6bc`, `phase6d` | None | Exhaustion + assign-drafts + resume across restart (native) | 8B | P1 |
| Outbox (Timeline/Calendar/List/Jobs) | Done | `phase4gh`, `phase6bc`, `phase6d` | None | 1k/10k rows perf, filtered vs global count clarity | 8B/8C | P2 |
| Bulk actions & rescheduling | Done | `phase6d`, `phase7c_safety`, `phase7c.spec` | None | Partial-failure mixed repo selection, native focus restore | 8B | P2 |
| Activity history | Done | `activity.spec`, `phase7c` | None | 1k/10k events perf, credential redaction on copy/export | 8B | P2 |
| Recovery & remote verification | Done | `phase5j`, `phase7c_safety`, `phase7c.spec` | None | **QA8-01**, **QA8-02**, **QA8-04**; push timeout simulation | 8B | P1 |
| Notifications | Done | Partial mock | None | Real Windows toast delivery & preference gating | 8B manual | P2 |
| Settings & persistence | Done | `theme.spec`, `phase4ij`, `phase7b.spec` | None | Native restart persistence of all preferences + time format | 8B manual | P2 |
| Diagnostics & exports | Done | `phase7b_security` | Partial (sandbox dir) | Native export dialog, overwrite refusal, redacted excerpt check | 8B | P2 |
| Keyboard shortcuts & palette | Done | `shell.spec`, `phase4ij` | None | Full keyboard-only journey without mouse, focus trap exit | 8C | P2 |
| Tray, startup, shutdown, single-instance | Done | `phase7b`/`7c` sandbox lock | Partial (`share_mode(0)`) | Interactive tray hide/restore, quit warning dialog, crash recovery | 8B manual | P1 |

---

## 4. Real Git Workflow Test Strategy (Disposable Repos & Bare Remotes)

All tests use disposable temp dirs, `core.autocrlf` explicitly controlled per case, synthetic `user.name`/`user.email`, and local bare remotes — **never** personal repos.

- **Must-verify additions (Phase 8B Rust integration suite `phase8b_git_matrix.rs`):**
  1. **Unborn repo / empty history** → snapshot commit + push creates remote branch cleanly.
  2. **Detached HEAD** → preflight pauses safely (`symbolic-ref` fails), never commits.
  3. **Missing/invalid Git identity** → preflight/commit fails clearly (`Commit created: no. Pushed: no.`).
  4. **Partially staged same file** (staged hunk A + unstaged hunk B) → unrelated staged content pauses normal execution; snapshot temp-index preserves real index byte-for-byte.
  5. **Binary, Unicode filename/repo path, spaces, CRLF/LF, ignored files** → exact staging & diff fidelity.
  6. **Long Windows paths (>260 chars)** → graceful error or success without silent truncation/panic.
  7. **Submodules & linked worktrees** → confirm safe inspection or explicit unsupported pause (never mutate `.git/modules` or sibling worktrees).
  8. **Windows junction / reparse point inside repo** → create via `cmd /c mklink /J` in temp dir; verify `diff` and `snapshot_store` reject traversal outside repo root.
  9. **Merge/rebase/conflict markers & external repo move/delete** → immediate pause; zero auto-reset/checkout.
  10. **Concurrent external Git commit/index edit** → fingerprint/parent check pauses safely without absorbing foreign changes.
  11. **Hooks & signing** → failing `pre-commit` hook blocks commit (`Commit created: no`); no `--no-verify`.
  12. **Remote rejection & unavailable remote** → non-FF classified `ConfirmedRejection` (never forced); offline/unreachable classified safely without losing local commit.
- **Preservation assertions on every test:** Compare `git diff --cached --raw`, `git status --porcelain=v2 -z` (for unrelated paths), `git rev-parse HEAD`, and byte content of dirty working-tree files before vs after.

---

## 5. Scheduler & Recovery Test Strategy

- **Deterministic/fault-injection gaps to close in Phase 8B:**
  - **DST gap & overlap tests:** Test `resolve_local_datetime` against explicit timezone offset transitions (or parameterized `chrono::TimeZone` helper) so DST gaps (`gap_adjusted`) and fall-back overlaps (`overlap_first`) are test-verified even on non-DST Windows hosts (e.g., IST `UTC+05:30`).
  - **Clock jump & sleep/wake simulation:** Inject wall-clock deltas into `ClockDriftMonitor` (+6m forward, -10m backward, +120s sleep gap) verifying policy handling (`ask`/`skip`/`redistribute`/`run_immediately`) and zero duplicate execution.
  - **Concurrent manual vs scheduled execution:** Thread-barrier test running `execute_item_with_store` against `tick_scheduler` and `claim_next_due_delivery_job` on the same item/repo.
  - **Restart between commit & push:** Simulate crash with `commit_outcome='yes'`, `phase='committed'` / `pushing` → verify reconciliation releases push without recommitting.
  - **Repository removal racing execution:** Concurrent `remove_repository` vs job claim → must preserve DB integrity and never orphan running work.
  - **Multiple repos executing concurrently:** Verify per-repo locks do not serialize unrelated repos and never deadlock.
  - **Push timeout & duplicate retry prevention:** Simulate ambiguous timeout → verify `uncertain` status blocks `retry_push_delivery_job` until remote check or audited manual resolution.
  - **Interrupted snapshot write:** Inject partial file in `snapshots/tmp/` → verify startup/GC cleanup leaves zero corruption in `snapshots/blobs/`.

---

## 6. Native Windows E2E Strategy

- **Installed automation tooling audit (current machine):**
  - `tauri-driver`: **MISSING**
  - `msedgedriver`: **MISSING**
  - `chromedriver`: **MISSING**
  - `playwright`: **MISSING**
  - `python`: Windows Store alias only (not a real Python interpreter)
  - Node.js / PowerShell / Cargo / MSVC / WebView2: **Available**
- **Feasibility recommendation:** Do **not** install heavyweight WebDriver/Playwright dependencies for Phase 8B. Combine:
  1. **Automated Rust sandbox harness** (zero new deps): verify `test-isolation` binary startup, exclusive lock, lock recovery, invalid path refusal, `PROD_UNCHANGED`, and **release-build check** proving a binary built *without* `--features test-isolation` completely ignores `GITOUTBOX_TEST_APP_DATA_DIR`.
  2. **Manual interactive Windows checklist inside `tools/launch-sandbox.ps1`** (with isolated `%TEMP%` sandbox, disposable repo + local bare remote, synthetic identity):
     - Native startup, Graphite/OLED/Light rendering under production CSP (zero DevTools console CSP errors).
     - Native folder picker → register repo → inspect diff → create draft → capture snapshot.
     - Schedule snapshot commit → mutate working tree → verify scheduled commit contains snapshot content & real index/worktree preserved.
     - Explicit-OID push to local bare remote → restart app → verify persisted queue/activity state.
     - Create & exhaust `selected` recurring rule → verify `Resume` disabled until draft assigned.
     - Second-instance launch rejection inside same sandbox.
     - Tray hide/restore & quit warning dialog with active job.
     - Diagnostics export (verify redacted, zero repo file content, refuses DB overwrite).
     - Clean exit → verify production `%APPDATA%\app.gitoutbox.desktop` untouched.

---

## 7. Database Migration & Data Integrity Plan

- **Current state:** `V1`–`V9` atomic migrations with `VACUUM INTO` pre-migration backup and `PRAGMA quick_check`. Authentic pre-Phase-5 `v0.2.2` binary SQLite DB is **not** currently present in the repo (`tools/demo-data/` produces synthetic data only).
- **Phase 8B verification:**
  1. Clearly label fixtures as **synthetic** (`V3`/`V4`/`V5`/`V8 → V9`) vs **authentic** (if product owner supplies a scrubbed `v0.2.2` copy — never modify the original).
  2. Verify interrupted migration rollback (`V4 → V9` injected failure in `V7`/`V8`/`V9` leaves DB at original version + intact verified backup).
  3. Verify backup restoration & corrupt DB startup error handling (clear actionable message, no silent overwrite/reset).
  4. Verify missing snapshot blob detection (blocks scheduling/execution, offers explicit revision).
  5. Verify shared blob reference safety across two repos/drafts (deleting one repo/draft keeps shared blob intact; GC only removes unreferenced blobs past grace period).
  6. Verify existing scheduled jobs, `consumption_mode='fifo'` recurring rules, templates, and preferences survive `V8 → V9` intact.

---

## 8. Performance & Resource Baseline (Proposed Targets — No Measurements Yet)

Measure on named Windows reference hardware (record CPU, RAM, SSD, OS build, Git version, Debug vs Release build) using repeatable disposable fixtures:

| Scenario | Workload | Measurement Method | Proposed Acceptance Budget (Target) |
|---|---|---|---|
| Cold / warm startup | Empty DB & 500-item DB | PowerShell wall-clock to window ready + first paint | Cold ≤ 3.0s · Warm ≤ 1.5s (Release) |
| Idle CPU / RAM | Running in background / tray for 5 min | `Get-Process` WS / CPU delta sampling | Idle CPU < 1% avg · RAM ≤ 180 MB |
| Repo refresh | 100 / 1,000 / 10,000 changed files | Rust `Instant` timing in integration bench | 100: ≤ 250ms · 1k: ≤ 1.0s · 10k: ≤ 5.0s |
| Diff viewer | Small (50L), medium (1kL), large (20kL/binary) | Core `inspect_file_diff` + UI render timing | Small ≤ 50ms · Medium ≤ 250ms · Large capped gracefully ≤ 1.0s |
| Outbox & Activity list | 100 / 1,000 / 10,000 rows | DB query timing + UI filter/scroll check | Query ≤ 100ms (1k), ≤ 500ms (10k); no UI freeze |
| Snapshot capture/compare | 50 files (10 MB total) | Rust `Instant` timing | Capture ≤ 2.0s · Compare ≤ 1.0s |
| Shutdown | With pending & idle jobs | Quit-to-process-exit timing | ≤ 2.0s |

*All numbers above are **proposed targets**, not measured results. Actual measurements will be recorded in Phase 8B.*

---

## 9. UX, Accessibility & Visual QA Plan (Phase 8C)

- **Themes & scaling matrix:** Graphite, OLED, Light, System; Comfortable & Compact density; `90%`, `100%`, `110%`, `125%` text scale; Windows DPI `100%`, `125%`, `150%`, `200%`; narrow (`860×780`) and wide (`1920×1080`) windows.
- **Checks:** Full keyboard-only navigation & focus restoration after closing dialogs/inspectors; dialog scrolling & zero clipping; screen-reader names/roles/live regions; disabled/loading/empty/error states; long repo/branch/filename truncation + `sanitizeDisplayText`; reduced-motion respect; **fix or justify the 6 remaining `BatchCommitBuilder.tsx` Biome a11y warnings**.
- **Check `tools/launch-sandbox.ps1`:** Fix confusing `-KeepOnExit` flag wording (currently says "Sandbox retained" even when flag is absent).

---

## 10. Test Quality & CI Audit

| Finding | Evidence | Recommendation |
|---|---|---|
| Source-string-only assertions | `src-tauri/tests/phase4_integration.rs:401-411` uses `include_str!` | Keep as lightweight regression check; ensure behavior tests cover every listed invariant. |
| Static config file checks only | `tests/phase7b.spec.tsx:55-84`, `phase7b_security.rs:307-321` | Pair with manual native WebView2 CSP console verification in Phase 8B. |
| Real wall-clock usage in FE tests | `Date.now()` in `diff-viewer`, `phase4gh`, `phase4ij`, `phase4j1`, `shell` specs | Freeze clock (`vi.setSystemTime`) where assertions cross day/minute boundaries. |
| Mock fixture vs backend divergence | Screenshot `03` (`Paused` + `completed` attempts); `DraftsView` `null` snapshot mock | Use contract-derived helper builders matching real Rust DTO shapes. |
| Windows CI gaps | `.github/workflows/ci.yml`: no `-D warnings` on Windows Clippy, no full `npm audit`, no `--features test-isolation` compile check | Add `--features test-isolation` build check, `cargo fmt --check` parity, and `npm audit` in Phase 8B/8C. |
| Missing Windows-specific tests | No `mklink /J` junction test, no >260-char path test, no parameterized DST test | Add to `phase8b_git_matrix.rs` and `scheduler_runtime` unit tests. |

---

## 11. Consolidated Defect & Risk Register

### Confirmed Defects
| ID | Pri | Component | Summary | Regression Coverage |
|---|---|---|---|---|
| **QA8-01** | **P2** | `execution.rs`, `AttemptHistorySection.tsx` | Manual override records/displays `Pushed: yes`, conflating unverified override with confirmed remote push. | Test manual override displays distinct status & never claims verified remote proof. |
| **QA8-02** | **P2** | `DeliveryInspector.tsx` | `pushedOutcomeText` ignores `commit_hash`/attempt history and displays `"No"` for `Paused` items. | Component test for `Paused` item with prior confirmed/override attempt. |
| **QA8-03** | **P2** | `ScheduleComposer.tsx` | Summary `last`, `duration`, `dayCount`, and count ignore final push timestamp & delay. | Vitest asserting `2 commits + 1 push` and `11:29 AM` / `2h 30m` span. |
| **QA8-04** | **P3** | `AttemptHistorySection.tsx`, `execution.rs` | Raw internal `manual_override` string exposed in user-facing labels/copy. | UI assertion confirming friendly copy while JSON metadata keeps `manual_override`. |
| **QA8-05** | **P3** | `tools/launch-sandbox.ps1` | Confusing `-KeepOnExit` message/behavior (always retains sandbox regardless of flag). | Manual script verification. |
| **QA8-06** | **P3** | `BatchCommitBuilder.tsx` | 6 pre-existing Biome a11y drag-handler warnings. | `npm run lint` (0 errors / resolve or explicitly document). |

### Unverified Risks (Require Phase 8B Verification)
| ID | Pri | Area | Risk | Verification Method |
|---|---|---|---|---|
| **R8-01** | **P1** | Native Windows E2E | Interactive WebView2 CSP, native dialogs, tray, quit warning, restart persistence untested live. | Sandbox manual checklist (Section 6). |
| **R8-02** | **P1** | Release build gating | Untested that release binary *without* `test-isolation` ignores `GITOUTBOX_TEST_APP_DATA_DIR`. | Build release binary & smoke-check env var ignored. |
| **R8-03** | **P1** | DST transitions | Host TZ (`IST`) lacks DST; `gap_adjusted` / `overlap_first` paths lack automated proof. | Parameterized TZ unit tests in `scheduler_runtime.rs`. |
| **R8-04** | **P1** | Authentic `v0.2.2` DB upgrade | Only synthetic historical schema fixtures tested. | Upgrade scrubbed real `v0.2.2` DB copy if provided. |
| **R8-05** | **P2** | Real Git edge cases | Submodules, linked worktrees, Windows junctions (`mklink /J`), >260-char paths, live hooks/signing. | `src-tauri/tests/phase8b_git_matrix.rs`. |
| **R8-06** | **P2** | Performance baseline | No measured Windows timings at 100/1k/10k scale. | Phase 8B timed benchmark harness on named hardware. |
| **R8-07** | **P2** | Scheduler concurrency | Concurrent manual vs scheduled execution, restart between commit & push, fault-injected snapshot tmp. | `src-tauri/tests/phase8b_scheduler_stress.rs`. |

---

## 12. Phase 8B & 8C Execution Plan

### Phase 8B — Deep Integration, Native Sandbox QA, Performance & Priority Fixes
1. Fix **QA8-01**, **QA8-02**, **QA8-03**, **QA8-04**, **QA8-05** (+ any P0/P1 defects uncovered).
2. Add **`src-tauri/tests/phase8b_git_matrix.rs`** (unborn, detached HEAD, missing identity, partial stage, binary/Unicode/CRLF/ignored, junctions via `mklink /J`, long paths, submodules/worktrees, hooks/signing fail, concurrent external change, bare-remote rejection/offline).
3. Add **`src-tauri/tests/phase8b_scheduler_stress.rs`** (parameterized DST gap/overlap, clock jumps/sleep-wake, manual vs scheduled race, commit-then-restart recovery, repo removal race, multi-repo concurrency, snapshot tmp fault injection).
4. Execute **authentic DB upgrade** (if scrubbed `v0.2.2` DB provided) + backup restore / corrupt DB / missing blob / shared blob GC tests.
5. Run **CI hardening** (add `--features test-isolation` build check & `npm audit` / Windows `cargo fmt --check` to `ci.yml`).
6. Verify **release build ignores `GITOUTBOX_TEST_APP_DATA_DIR`**.
7. Record **measured Windows performance baseline** (Section 8) on named hardware.
8. Complete **interactive native sandbox checklist** (Section 6) and log pass/fail evidence.

### Phase 8C — Polish, Accessibility, Final Regression & Release Readiness
1. Close remaining P2/P3 defects & address **QA8-06** (6 Biome warnings in `BatchCommitBuilder.tsx` where safe without redesign).
2. Verify themes (Graphite/OLED/Light/System), density, text scaling (`90–125%`), Windows DPI (`100–200%`), narrow/wide windows, keyboard-only navigation, reduced motion.
3. Freeze flaky `Date.now()` clocks in FE tests where appropriate.
4. Run final full workspace verification (`cargo fmt`, `cargo clippy`, `cargo test --workspace`, `npm run check`, `npm audit`, `npm audit --omit=dev`).
5. Produce `docs/qa/PHASE-8-FINAL-REPORT.md` with honest release-readiness go/no-go decision (hand-off to Phase 9 Distribution).

---

## 13. Decisions Requiring Product-Owner Approval

1. **`manual_override` storage representation (`QA8-01`):** Keep `push_outcome = "yes"` in DB and change UI label only, **or** add a `V10` column `resolution_source TEXT` (cleanest audit semantics — *recommended*).
2. **Release-build testing & authentic DB fixture:** Confirm whether you can supply a scrubbed pre-Phase-5 `v0.2.2` `gitoutbox.db` copy for `R8-04`, and whether to complete the interactive Windows sandbox checklist manually or approve adding `tauri-driver` + `msedgedriver` later.
3. **Submodules & linked worktrees (`R8-05`):** Confirm desired behavior is **safe read-only pause with explicit message** (no submodule/worktree mutation support in v1 — *recommended*).
4. **CI strictness:** Confirm upgrading Windows `cargo clippy` in `.github/workflows/ci.yml` to `-D warnings` (now clean at `0` warnings).
