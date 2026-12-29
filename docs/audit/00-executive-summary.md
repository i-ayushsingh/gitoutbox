# 00 — Executive Summary (Phase 0 Audit)

**Repository:** GitOutbox (`v0.2.2`, branch `next` @ `bf326fc`)  
**Audit Date:** 2026-12-29  
**Scope:** Read-only full-repository audit (Frontend, Backend/DB/Runtime, Git Safety, Testing/Quality/CI, Documentation/AI-Readiness, Features/Ethics, Performance, Dependencies, Technical Debt, Roadmap).

> **Verification Terminology**
> - `test-verified` — executed automated test command passed/failed in this environment.
> - `code-verified` — confirmed via direct source/config inspection.
> - `runtime-verified` — exercised in the live Tauri desktop app (**none** executed in Phase 0; read-only audit).

---

## 1. Repository Health Verdict

GitOutbox has a **strong architectural core** — pure-std zero-dependency `gitoutbox-core`, SQLite durable queue, argument-array Git execution, `porcelain=v2 -z` parsing, fail-closed `check_pre_staged_strict`, `pre_commit_head` crash attribution, and 102 passing core tests — paired with **several real P0/P1 correctness, safety, UX, and governance defects** that should be fixed **before** any major visual redesign or new feature dependencies.

**Overall readiness for modernization:** **Good foundation, fix-before-rebuild.** Do **not** install a large frontend/backend dependency suite until Phase 1 (P0/P1 safety, correctness, runtime, and CI stabilization) is complete.

---

## 2. Severity Rollup

| Area | P0 (Critical) | P1 (High) | P2 (Medium) | P3 (Low) | Report |
|---|---:|---:|---:|---:|---|
| Frontend & UI | 0 | 8 | 28 | 5 | [01-frontend-audit.md](01-frontend-audit.md) |
| Backend, DB & Runtime | 1 | 8 | 14 | 4 | [02-backend-audit.md](02-backend-audit.md) |
| Git Safety & Core | 4 | 6 | 7 | 2 | [03-git-safety-audit.md](03-git-safety-audit.md) |
| Testing, Quality & CI | 0 | 2 | 4 | 1 | [04-testing-and-quality.md](04-testing-and-quality.md) |
| Documentation & AI-Readiness | 0 | 4 | 5 | 3 | [05-documentation-audit.md](05-documentation-audit.md) |
| Product, Features & Ethics | 0 | 1 | 0 | 1 | [06-feature-inventory.md](06-feature-inventory.md) |
| Performance & Assets | 0 | 0 | 3 | 1 | [07-performance-audit.md](07-performance-audit.md) |

*(Some cross-cutting defects—such as `count_draft_items` casing mismatch, `csp: null`, and missing timeouts—appear in the relevant domain reports with domain-specific IDs and are deduplicated in the ranked list below.)*

---

## 3. Baseline Executed Build & Test Results

| Check | Command | Status | Result |
|---|---|---|---|
| Frontend type-check & build | `npm run build` (`tsc --noEmit && vite build`) | `test-verified` **PASS** | Built in `768 ms` (`dist/assets/index-*.js` `378.64 kB` / `103.71 kB` gzip; CSS `32.58 kB` / `6.57 kB` gzip; **PNG assets `1.34 MB`**). |
| Frontend tests | `npm test` | `test-verified` **PASS** | `composer.test.ts`, `templates.test.ts`, `selection.test.ts` all passed. **Note:** `npx` downloaded `tsx@4.23.16` at runtime because `tsx` is missing from `devDependencies`. |
| Rust core tests | `cargo test -p gitoutbox-core --no-fail-fast` | `test-verified` **PASS** | **102/102 passed** (94 unit + 8 integration in `repo_integration.rs`). 0 doc-tests. |
| Rust core clippy | `cargo clippy -p gitoutbox-core --all-targets --no-deps` | `test-verified` **WARN** | 1 warning: `clippy::unnecessary_map_or` at `crates/gitoutbox-core/src/change.rs:116`. |
| Rust formatting | `cargo fmt --all -- --check` | `test-verified` **FAIL** | Exit code 1 — **14 Rust files** unformatted, plus trailing whitespace error in `src-tauri/src/lib.rs:473`. |
| `src-tauri` tests / clippy (GNU) | `cargo test -p gitoutbox` (default `stable-x86_64-pc-windows-gnu`) | **BLOCKED (env)** | Missing `dlltool.exe` (windows-* crates) and `windres` (`tauri-winres`). |
| `src-tauri` tests / clippy (MSVC) | `cargo +stable-x86_64-pc-windows-msvc test -p gitoutbox` | **BLOCKED (env)** | `linker link.exe not found` (VS C++ Build Tools not installed / not on `PATH`). |

---

## 4. Existing Strengths Worth Preserving

1. **Zero-dependency pure-std `gitoutbox-core`** — fast to compile and test (102 tests run in ~11.6s) without Tauri/MSVC/native deps.
2. **Argument-array `std::process::Command`** everywhere — zero shell interpolation surface; `CREATE_NO_WINDOW` set on Windows.
3. **NUL-separated `git status --porcelain=v2 -z -uall -M` & `git diff --cached --name-only -z`** — immune to `core.quotepath` mangling and spaces/Unicode.
4. **Fail-closed `check_pre_staged_strict`** in production (`src-tauri/src/execution.rs:137`) + canonicalized repository identity gate (`identity_path`).
5. **No `--no-verify`, no `--allow-empty`, no `--force`, no `git add .`/`-A`, no stash/checkout** in execution code.
6. **Pre-commit HEAD persistence (`pre_commit_head`) + atomic `begin_execution` SQL guard** + per-repo `ExecutionLocks`.
7. **Deterministic seeded PRNG scheduler** (`crates/gitoutbox-core/src/scheduler.rs`) with 57-item and 250-item tests.
8. **Minimal Tauri 2 capabilities** scoped to `["main"]` (`src-tauri/capabilities/default.json`).
9. **Clean dark-first Tailwind v4 `@theme` design tokens** foundation (`src/styles.css`) and **zero telemetry / zero backdating** (confirmed zero `GIT_AUTHOR_DATE` / `GIT_COMMITTER_DATE` / `--date`).

---

## 5. Five Critical (P0) Issues Requiring Immediate Attention

1. **`GS-01` (P0)** — Renamed files omit `original_path` during preflight, staging, verification, and crash recovery mismatch (`src-tauri/src/execution.rs:104`, `crates/gitoutbox-core/src/executor.rs:212-219, 350-356`).
2. **`GS-02` (P0)** — Zero subprocess timeouts, no `stdin(Stdio::null())`, no `GIT_TERMINAL_PROMPT=0` / `GCM_INTERACTIVE=never` / `LC_ALL=C` / `GIT_OPTIONAL_LOCKS=0` (`crates/gitoutbox-core/src/git.rs:55-79`, `executor.rs:378-399`).
3. **`GS-03` (P0)** — Missing `--` pathspec separator and `--literal-pathspecs` in `hash-object`, `ls-files --stage`, and `add` (`crates/gitoutbox-core/src/executor.rs:231, 305, 457`).
4. **`GS-04` (P0)** — False `"Commit created: no"` on post-commit `persist_commit_hash` / `get_head_hash` / post-commit hook failures + flawed `unstage_paths` (`git reset HEAD`, swallows exit codes, can unstage user pre-staged overlaps) (`src-tauri/src/execution.rs:61-66, 158-176, 252-254`, `executor.rs:378-399`).
5. **`BE-01` (P0)** — All 43 `async` Tauri commands and `tick_scheduler` run synchronous SQLite/Mutex/Git subprocess I/O directly on Tokio worker threads without `spawn_blocking` (`src-tauri/src/commands.rs`, `src-tauri/src/lib.rs:473-484`).

---

## 6. Top 15 Improvements Ranked by Importance

| Rank | ID(s) | Severity | Summary | Complexity |
|---:|---|---|---|---|
| 1 | `GS-01` | P0 | Include `original_path` for renames across preflight, staging, verification, and crash recovery. | M |
| 2 | `GS-02` / `BE-04` | P0 | Add non-interactive env, `stdin(null)`, `LC_ALL=C`, `GIT_OPTIONAL_LOCKS=0`, timeouts, and stderr cap to all Git calls. | M |
| 3 | `GS-03` | P0 | Add `--literal-pathspecs` and `--` separator to `hash-object`, `ls-files --stage -z`, and `add`. | S |
| 4 | `GS-04` / `BE-22` | P0 | Fix post-commit `"Commit created: no"` truthfulness violation; make `unstage_paths` safe, checked, and unborn-aware; verify paths before fingerprints. | M |
| 5 | `BE-01` | P0 | Move blocking SQLite/Git work off Tokio worker threads via `spawn_blocking`; cache tray/window prefs in atomics. | M |
| 6 | `BE-02` / `FE-01` | P1 | Fix `count_draft_items` missing `rename_all = "snake_case"` so repo removal dialog reports real counts. | S |
| 7 | `BE-03` / `GS-07` | P1 | Fix `push_at_end` immediate-push bug, skip worktree fingerprint checks on `PushOnly` retry, and verify ancestor before `complete_all_push_pending`. | M |
| 8 | `BE-05` / `DB-01` | P1 | Add `tauri-plugin-single-instance`, SQLite `busy_timeout`, `quick_check`, and pre-migration backup. | S |
| 9 | `DB-02` / `DB-03` | P1 | Release global SQLite `Mutex` before Git/filesystem I/O; replace 62 production `.lock().unwrap()` calls with poison-safe `Db::conn()`. | M |
| 10 | `GS-05` / `GS-08` / `GS-09` | P1 | Resolve global `execution_mode` in `reconcile_running_item`, add `--root` to `diff-tree`, expand unsafe-op/conflict detection, switch to `symbolic-ref`. | M |
| 11 | `GS-06` | P1 | Fix fingerprint mismatches on `core.autocrlf=true`, symlinks, and Git LFS / clean filters (`v2:` format with size/mode/type). | L |
| 12 | `SEC-01` / `SEC-02` / `GS-10` | P1 | Replace `"csp": null` with explicit CSP; validate `open_in_explorer` & `capture_fingerprints`; fix `sanitize_token` multi-`@`/query leaks. | M |
| 13 | `FE-04` / `FE-18` / `FE-02` | P1 | Emit Tauri backend events (`queue-updated`, `activity-updated`, `scheduler-state-changed`) and fix `ActivityView` event mapping. | L |
| 14 | `FE-06` / `FE-07` / `FE-08` | P1 | Fix WCAG contrast failures (`--color-faint`, white-on-`#5e81f4`), restore `:focus-visible` rings, build accessible `Dialog` with focus trap & Esc. | M |
| 15 | `CI-01` / `CI-02` / `DOC-01`–`04` / `PROD-01` | P1 | Expand CI (`next`, tags, fmt, clippy, audit, release build), fix broken `Gitlater` links & doc inaccuracies, reframe "human rhythm" copy. | M |

---

## 7. Audit Document Index

- [00-executive-summary.md](00-executive-summary.md) — Health summary, baseline checks, top 15 priorities.
- [01-frontend-audit.md](01-frontend-audit.md) — Complete React/TS/Tailwind/UX/a11y audit (`FE-01`–`FE-43`).
- [02-backend-audit.md](02-backend-audit.md) — Rust, Tauri IPC, SQLite, scheduler, lifecycle, security (`BE-01`–`BE-23`, `DB-01`–`DB-07`, `SEC-01`–`SEC-03`).
- [03-git-safety-audit.md](03-git-safety-audit.md) — 16 safety areas, 14 invariants, 130-test inventory (`GS-01`–`GS-19`).
- [04-testing-and-quality.md](04-testing-and-quality.md) — Executed test results, gaps, CI/CD, Dependabot (`CI-01`–`CI-05`).
- [05-documentation-audit.md](05-documentation-audit.md) — Docs inventory, drift, duplication, AI-readiness (`DOC-01`–`DOC-12`).
- [06-feature-inventory.md](06-feature-inventory.md) — Implemented/partial/missing features & ethical framing (`PROD-01`–`PROD-02`).
- [07-performance-audit.md](07-performance-audit.md) — Measured bundle/asset sizes vs theoretical runtime risks (`PERF-01`–`PERF-04`).
- [08-dependency-evaluation.md](08-dependency-evaluation.md) — Individual classification of every proposed frontend & backend dependency.
- [09-technical-debt.md](09-technical-debt.md) — Consolidated debt register (monoliths, duplication, dead code, formatting, drift).
- [10-recommended-roadmap.md](10-recommended-roadmap.md) — Phased modernization plan with exit criteria and verification gates.
