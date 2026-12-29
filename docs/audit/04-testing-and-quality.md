# 04 — Testing, Quality & CI/CD Audit Report

**Verification status:** Commands below were actually executed on 2026-12-29 on branch `next` @ `bf326fc`. CI/CD and Dependabot findings are `code-verified` from `.github/`.

---

## 1. Executed Baseline Verification Results

| Check | Command | Outcome | Notes |
|---|---|---|---|
| Frontend build + TS check | `npm run build` | **PASS** (`test-verified`) | `tsc --noEmit && vite build` in `768 ms`, 2086 modules transformed. |
| Frontend tests | `npm test` | **PASS** (`test-verified`) | Runs 3 `tsx` scripts; **`npx` downloaded `tsx@4.23.16` at runtime** (missing from `devDependencies`!). |
| `gitoutbox-core` unit tests | `cargo test -p gitoutbox-core --no-fail-fast` | **PASS** (`test-verified`) | **94/94 passed** in `8.89 s`. |
| `gitoutbox-core` integration tests | `repo_integration.rs` (via above) | **PASS** (`test-verified`) | **8/8 passed** in `2.76 s`. |
| `gitoutbox-core` doc tests | (via above) | **PASS** (`test-verified`) | 0 tests. |
| `gitoutbox-core` clippy | `cargo clippy -p gitoutbox-core --all-targets --no-deps` | **WARN** (`test-verified`) | 1 warning: `clippy::unnecessary_map_or` at `crates/gitoutbox-core/src/change.rs:116`. |
| Workspace formatting | `cargo fmt --all -- --check` | **FAIL** (`test-verified`) | Exit code 1 — **14 Rust files** fail formatting; internal trailing whitespace warning at `src-tauri/src/lib.rs:473`. |
| `src-tauri` tests / clippy (GNU) | `cargo test -p gitoutbox` | **BLOCKED (env)** | Default `stable-x86_64-pc-windows-gnu` lacks `dlltool.exe` and `windres`. |
| `src-tauri` tests / clippy (MSVC) | `cargo +stable-x86_64-pc-windows-msvc test -p gitoutbox` | **BLOCKED (env)** | `link.exe` not found (VS C++ Build Tools missing / not on `PATH`). |

---

## 2. Existing Test Inventory

| Layer | Location | Count | What It Covers |
|---|---|---:|---|
| Rust unit (`change.rs`) | `crates/gitoutbox-core/src/change.rs` | 8 | porcelain v2 `-z` parsing (untracked, modified, deleted, renamed, Unicode, headers/ignored) |
| Rust unit (`git.rs`) | `crates/gitoutbox-core/src/git.rs` | 7 | git check/version, basic URL sanitization, `MERGE_HEAD` detection, invalid dir |
| Rust unit (`executor.rs`) | `crates/gitoutbox-core/src/executor.rs` | 44 | path validation, v1 fingerprints, pre-staged checks, staging, commit, push, verification |
| Rust unit (`scheduler.rs`) | `crates/gitoutbox-core/src/scheduler.rs` | 25 | exact/window/interval/multi-day, deterministic PRNG, 57 & 250 item scale |
| Rust unit (`template.rs`) | `crates/gitoutbox-core/src/template.rs` | 10 | variable expansion, single-file detection, unknown vars |
| Rust integration (`core`) | `crates/gitoutbox-core/tests/repo_integration.rs` | 8 | real temp repos: status, renames, `git mv`, Unicode, merge marker |
| Rust unit (`src-tauri`) | `src-tauri/src/lib.rs` | 2 | `ExecutionLocks` same-repo serialization & cross-repo independence *(not executed here due to linker)* |
| Rust integration (`src-tauri`) | `src-tauri/tests/phase2_integration.rs` | 1 | inspect → persist commit group *(not executed here)* |
| Rust integration (`src-tauri`) | `src-tauri/tests/phase4_integration.rs` | 17 | crash recovery, `push_at_end`, retry exhaustion, fingerprint E2E, static reset grep *(not executed here)* |
| Rust integration (`src-tauri`) | `src-tauri/tests/phase5_integration.rs` | 18 | scheduler tick, missed-schedule policies, branch/fp pause, deferred push, ownership *(not executed here)* |
| Frontend logic/SSR | `tests/{composer,templates,selection}.test.ts` | 3 files | `ScheduleComposer` `renderToString` hook stability, template expansion, repo selection isolation |

**Total automated tests in source:** 140 Rust tests + 3 TS scripts. (102 Rust + 3 TS executed & passed in this environment; 38 `src-tauri` tests blocked by missing linker.)

---

## 3. Testing & Quality Findings

| ID | Severity | Status | Summary | Evidence | Complexity |
|---|---|---|---|---|---|
| `CI-01` | P1 | verified problem | Missing CI lint, format, security, link-check, and cross-OS core jobs. | `.github/workflows/ci.yml:1-52` has no `cargo fmt --check`, `cargo clippy -D warnings`, `cargo audit`/`deny`, ESLint/Prettier, markdown link check, or `ubuntu-latest` core test. | M |
| `CI-02` | P1 | verified problem | CI runs on `main` only (not `next` or `v*` tags); no release workflow (`tauri build` / checksums / GitHub Releases). | `.github/workflows/ci.yml:4-7`. No `v0.2.2` git tag exists despite release commit `eec6bd6`. | M |
| `TQ-01` | P2 | verified problem | `npm test` invokes `npx tsx` without `tsx` in `devDependencies` (non-reproducible, breaks offline). | `package.json:11` + `npm warn exec ... tsx@4.23.16`. | S |
| `TQ-02` | P2 | verified problem | Zero frontend component/interaction/a11y/IPC-mock/E2E tests. | No Vitest, React Testing Library, axe-core, Playwright, or WebDriverIO in `package.json`. | L |
| `CI-03` | P2 | potential risk | No desktop E2E tests covering tray, close-to-tray, notifications, autostart, or Windows scaling. | Only manual QA previously. | L |
| `CI-05` | P2 | verified problem | 5 stale remote Dependabot branches (`2026-07-14`); `.github/dependabot.yml` covers `/src-tauri` only (not root workspace / `crates/gitoutbox-core`); aggressive major bumps merged in grouped PRs (`TS 7`, `Vite 8`, `React 19`). | `git branch -a`, `.github/dependabot.yml:13-20`, `package.json`. | S |
| `TQ-03` | P2 | verified problem | 14 Rust files fail `cargo fmt --check`, plus 1 clippy warning (`change.rs:116`). Missing `.editorconfig`, `.gitattributes`, `rustfmt.toml`, ESLint, Prettier, `deny.toml`, `justfile`. | Executed check + root directory inspection. | S |
| `CI-04` | P3 | optional improvement | `.github/workflows/ci.yml:15-39` caches raw `target/` instead of `Swatinem/rust-cache@v2`; floating action tags instead of SHA pins. | `.github/workflows/ci.yml`. | S |

---

## 4. Notable Test Blind Spots (Verified in Existing Tests)

1. **`phase5_integration.rs:423-478` (`push_at_end_semantics_deferred_push`)** sets `id2.scheduled_time = 1001` before the second tick, masking `BE-03` (deferred push firing immediately when `id2` is still in the future!).
2. **`phase4_integration.rs:344-365` (`verify_staged_fingerprints_e2e_renamed`)** never asserts that `baseline.txt` was deleted or `git status` is clean, masking `GS-01`!
3. **`phase4_integration.rs:262-269` (`execution_paths_contain_no_broad_reset_cleanup`)** scans `src/execution.rs` and `src/commands.rs`, missing `crates/gitoutbox-core/src/executor.rs:383` (`git reset HEAD --`).
4. **Zero IPC contract tests** — `count_draft_items` parameter casing bug (`BE-02`/`FE-01`) would be caught immediately by a Rust/TS command-signature check.
5. **No `core.autocrlf`, hostile filename, subprocess timeout, or post-commit persistence-failure tests** (full list in [03-git-safety-audit.md](03-git-safety-audit.md)).
