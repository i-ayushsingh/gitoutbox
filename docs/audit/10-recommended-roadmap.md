# 10 — Recommended Modernization Roadmap

Phased, incremental plan preserving **zero-dependency `gitoutbox-core`**, Git safety invariants, and working releases between phases. **Do not advance to a later phase until the current phase's verification gate passes.**

---

## Phase 1 — Safety, Correctness & Runtime Stabilization *(No new UI framework churn)*

**Goal:** Eliminate all P0 and critical P1 bugs before redesigning anything.

1. **Git Safety P0s (`gitoutbox-core` + `execution.rs`):**
   - `GS-01`: Fix rename `original_path` handling across preflight, staging, verification, and crash recovery.
   - `GS-02` / `BE-04`: Add `Stdio::null()`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `LC_ALL=C`, `GIT_OPTIONAL_LOCKS=0`, timeouts, and stderr size cap in `run_git`.
   - `GS-03`: Add `--literal-pathspecs` and `--` to `hash-object`, `ls-files --stage -z`, and `add`.
   - `GS-04` / `BE-22`: Fix post-commit `"Commit created: no"` error truthfulness; make `unstage_paths` checked, unborn-safe, and non-destructive to user pre-staged overlaps; verify paths before fingerprints; extend static grep test to `executor.rs`.
2. **Git Safety P1s:**
   - `GS-05`: Resolve global `execution_mode` in `reconcile_running_item`; add `--root` to `get_head_commit_paths`.
   - `GS-07` / `BE-03`: Fix deferred `push_at_end` immediate-push bug; skip worktree fingerprint checks on `PushOnly`; verify commit ancestry in `complete_all_push_pending`; filter `has_future_push_at_end_items` by `target_branch`.
   - `GS-08`: Expand `detect_operation` (`REBASE_HEAD`, `AUTO_MERGE`, `sequencer/`, `index.lock`, `--git-common-dir`) and parse `u` conflict records.
   - `GS-09`: Switch branch check to `git symbolic-ref --quiet --short HEAD` with explicit detached/unborn errors.
   - `GS-10` / `SEC-03`: Fix `sanitize_token` (authority bounds, `rfind('@')`, query tokens, `Bearer` headers); guard against `+` push refspecs; classify non-retryable push rejections.
3. **Backend Runtime & DB P0/P1s (`src-tauri`):**
   - `BE-01`: Wrap blocking DB/Git IPC and scheduler work in `spawn_blocking`; cache tray prefs in atomics (fix `Resized` lock churn `PERF-04`).
   - `BE-02` / `FE-01`: Add `rename_all = "snake_case"` to `count_draft_items`.
   - `BE-05`: Add `tauri-plugin-single-instance` (only new runtime crate in Phase 1 besides `thiserror`/`tracing` if desired).
   - `DB-01`–`DB-04`: Add `busy_timeout`, `quick_check`, pre-migration backup, transactional migrations, poison-safe `Db::conn()` (remove 62 `.unwrap()`s), and release SQLite mutex before Git I/O.
   - `BE-21`: Fix tray Quit check (`Running`, `PushPending` instead of unused names).
   - `SEC-01` / `SEC-02`: Configure explicit CSP in `tauri.conf.json`; validate `open_in_explorer` and `capture_fingerprints`.
4. **Immediate Frontend Bug Fixes:**
   - `FE-02` (fix `ActivityView` event mapping), `FE-03` (add `"All"` tab in `ChangesView`), `FE-05`/`FE-32` (confirm bulk delete, filter bulk Run Now), `FE-23` (wire left-rail Refresh Status), `FE-24`/`FE-25` (stop infinite `gitCheck` retry loops), `FE-26` (clear hidden selections), `FE-34` (fix `Pending Schedule` grouping).
5. **Phase 1 Exit Gate:**
   - Restore MSVC linker (`link.exe` / VS Build Tools) locally so `cargo test -p gitoutbox` executes cleanly.
   - Add regression tests for every P0/P1 fix above (including rename E2E, hostile filenames, `PushOnly` after worktree edit, deferred `push_at_end`, `count_draft_items` IPC contract).
   - `cargo test --workspace`, `cargo clippy`, `npm run build`, and `npm test` all pass.

---

## Phase 2 — Engineering Foundation, CI/CD, Logging & Docs Hygiene

**Goal:** Make the repository safe, reproducible, observable, and contributor/agent-ready.

1. **Tooling & CI (`CI-01`, `CI-02`, `CI-05`, `TQ-01`, `TQ-03`, `DOC-12`):**
   - Add `tsx` to `devDependencies`; add `.editorconfig`, `.gitattributes`, `rustfmt.toml`, formatting/linting configs.
   - Run `cargo fmt --all` and fix `change.rs:116` clippy warning in one clean formatting commit.
   - Expand `.github/workflows/ci.yml` to run on `next` + `v*` tags, add `fmt`, `clippy -D warnings`, `cargo-audit`/`cargo-deny`, link checker, and `ubuntu-latest` core test job.
   - Add Windows installer release workflow (`.github/workflows/release.yml`) and prune 5 stale Dependabot branches.
2. **Backend Modularity & Observability (`BE-06`, `BE-09`, `BE-19`, `PERF-01`, `PERF-02`, `DB-05`, `GS-06`):**
   - Add `thiserror` structured error envelope (`§34` guaranteed) + `tracing`/`tracing-appender` rotating redacted logs + panic hook.
   - Split `db.rs` into domain modules; add V4 secondary indexes, batch file loading (remove N+1), and retention pruning.
   - Implement `v2:` fingerprints handling `core.autocrlf=true`, symlinks, and LFS/clean-filter semantics (`GS-06`) + batch `git hash-object --stdin-paths`.
   - Fix `GS-11`–`GS-17` (toplevel/ownership check, submodules, Windows reserved names & case-insensitive conflict check, hook stderr cap, fail-open helper removal).
3. **Docs & Ethics (`DOC-01`–`DOC-08`, `PROD-01`):**
   - Fix 12 broken `Gitlater` links, placeholder `SECURITY.md`/`CODE_OF_CONDUCT.md` contacts, SHA-1/retry/DB/React technical inaccuracies, and nonexistent `logs/` references.
   - Reframe Variable Spacing honestly (`PROD-01`) and add `"Ethics & Scope"` section in `README.md`.
   - Consolidate drifted `.agents`/`.opencode` skills and fix dangling internal doc links in `AGENTS.md`.
   - Optimize/prune 1.34 MB PNG assets (`PERF-03`).
4. **Phase 2 Exit Gate:**
   - Green CI on `next` (lint, fmt, audit, core on Linux + full workspace on Windows, frontend build/test).
   - Verified redacted log rotation in Windows release build.

---

## Phase 3 — Frontend Architecture, Design System & Real-Time Sync

**Goal:** Transform UI quality, accessibility, responsiveness, and state consistency without rewriting backend logic.

1. **Design Tokens & Accessibility (`FE-06`, `FE-07`, `FE-08`, `FE-36`, `FE-38`, `FE-43`):**
   - Fix WCAG contrast (`--color-faint`, `--color-accent-fg` on accent), decide offline font strategy (bundle Geist/Inter+JB Mono or native Windows stack), restore `:focus-visible` rings.
   - Introduce targeted Radix UI primitives (`Dialog`, `ContextMenu`, `Tooltip`) + `clsx` + `tailwind-merge` (optional CVA) to replace all 7 hand-rolled modals (`FE-14`) and viewport-clamp context menu (`FE-41`).
   - Add Vitest + React Testing Library (+ `axe-core` check) covering dialogs, `ChangesView`, `DraftsView`, and `ActivityView` (`TQ-02`).
   - Consider theme modes (Dark / Light / System / OLED) only once dark tokens pass WCAG AA.
2. **Real-Time State & Modularity (`FE-04`, `FE-09`, `FE-10`, `FE-13`, `FE-15`, `FE-18`, `FE-19`, `FE-21`):**
   - Emit Tauri events (`queue-updated`, `activity-updated`, `scheduler-state-changed`) from Rust; adopt **TanStack Query** for backend data & **Zustand** for client UI state (if scope justifies).
   - Eliminate `localStorage`/`SQLite` split on `AppPreferences` (`FE-19`).
   - Split `SettingsView.tsx`, `App.tsx`, `DraftsView.tsx`, `ScheduleComposer.tsx`, and consolidate duplicated helpers/constants; replace `alert()` with `Sonner` toasts (`FE-16`).
   - Evaluate `tauri-specta` / `ts-rs` compatibility on a spike branch before committing (`BE-23`).
3. **Layout Polish (`FE-17`, `FE-40`, `FE-42`):**
   - Fix 900px / 125%–150% Windows scaling (collapsible Inspector or `react-resizable-panels`, wrapping toolbars).
   - Restore `select-text` on hashes, paths, errors, and logs.
4. **Phase 3 Exit Gate:**
   - Zero horizontal scroll at 100%, 125%, 150% Windows scaling; keyboard-only flow verified; WCAG AA contrast verified; real-time updates verified in live Tauri app (`runtime-verified`).

---

## Phase 4 — Product Experience & Desktop Interactions

**Goal:** Deliver the highest-value UX upgrades on top of the stabilized foundation.

1. Keyboard shortcuts & `Ctrl+K` command palette (`cmdk` + `react-hotkeys-hook`, spec §35).
2. Drag-and-drop queue reordering & file-to-draft grouping (`@dnd-kit`, spec §4/§20).
3. Dedicated diff review viewer (evaluate `@pierre/diffs` + Shiki offline size & React 19 compat first) + one-click `"Refresh fingerprint"` flow after reviewing changes.
4. Independent **`push-later`** workflow (commit now, schedule push later) & sleep/wake missed-schedule detection (`BE-14`).
5. Desktop E2E smoke tests (`@wdio/tauri-service` on Windows CI) covering tray, close-to-tray, notifications, and recovery (`CI-03`).
6. Benchmark 10,000-file repo & 10,000-item queue; add `@tanstack/react-virtual` if measured needed.

---

## Phase 5 — Differentiating Ecosystem Features *(Post-Maturity)*

1. **Immutable draft snapshots** (preserve reviewed blobs/trees in isolated Git refs/objects so working-tree edits stop causing `Needs Review` pauses).
2. **Pre-execution verification hooks** (optional per-repo lint/test/typecheck gate before commit/push).
3. **Companion CLI (`gitoutbox-cli`)** reusing workspace crates.
4. **Local MCP server (draft-only by default)** allowing AI coding agents to inspect changes and propose logical commit groups into the human-reviewed Outbox queue — never auto-pushing.
5. **Cross-platform expansion (macOS / Linux)** replacing Windows-only `explorer.exe`/`reg.exe`.
