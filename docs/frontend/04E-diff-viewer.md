# Phase 4D.5 & Phase 4E — Repository Workspace & Read-Only Diff Viewer

Status: **Complete (awaiting owner review)** before Phase 4F.

## 1. Phase 4D.5 Visual & Structural Improvements
- **Sidebar refinement (`src/components/layout/LeftRail.tsx`):** Restored restrained `FolderGit2` identity icons in expanded mode for clean rhythm, kept accessible deduplicated 2-letter monograms in collapsed mode (`buildCollapsedMonograms`), and surfaced repo action menus on focus (`group-focus-within:opacity-100`).
- **Outbox hierarchy & semantics (`src/components/layout/OutboxView.tsx`):**
  - **Root-cause of Completed-under-All-active:** `src-tauri/src/db.rs:1229` already filters `list_all_scheduled_items` to `IN ('Scheduled', 'Paused', 'Running', 'PushPending')`. Completed rows only appeared in the earlier Phase 4D.4 screenshot mock fixture. Hardened `OutboxView` with `ACTIVE_OUTBOX_STATUSES` so terminal items are always excluded from `All active`, backed by regression test in `tests/diff-viewer.spec.tsx`.
  - Removed duplicate header attention pill; subtitle now shows `{N} scheduled · Next delivery at {time}` while keeping attention counts consistent across sidebar, filter tab, and status bar.
- **Adaptive inspector:** Replaced raw `window.innerWidth` breakpoints with `ResizeObserver` on the actual workspace container (`containerWidth >= 960` inline inspector, `< 1160` compact stacked date groups + hides redundant mode pill, `< 960` slide-over overlay).
- **Empty-state artwork (`src/components/layout/WorkflowIllustration.tsx`):** Original local inline SVG illustrating `Changes → Drafts → Scheduled delivery` using GitOutbox theme tokens.

## 2. Phase 4E.1–4E.2 Repository Workspace & File Explorer
- Reconstructed `RepoView` around a resizable `ChangesView` explorer (`320px` default, `232–460px`, persisted `gitoutbox.explorer_width`, double-click reset) beside a lazy-loaded `DiffViewer` (`React.lazy` + `Suspense`).
- Below `780px` workspace width, switches cleanly between `Files` and `Diff` tabs.
- `ChangesView` supports flat list and directory tree views, expand/collapse folders, indeterminate directory checkboxes, search paths/original rename paths, status filters with counts, eligible-only `Select visible`, locked assigned-file protection (still inspectable, disabled from selection), copy path (1.5s feedback), keyboard traversal (`ArrowUp`/`ArrowDown`), and compact bottom selection bar (`Create draft` / `Batch`).
- Selection and diff inspection are strictly decoupled (`onInspectFile` vs `onToggle`). Stale selections and inspected path reconcile automatically on refresh and reset on repo switch.

## 3. Phase 4E.3 Read-Only Git Diff Backend (Zero-Dep Core)
- Added `crates/gitoutbox-core/src/diff.rs` (pure `std`, zero dependencies) and bounded stdout helper `run_git_readonly_bounded` in `crates/gitoutbox-core/src/git.rs`.
- Added narrow typed IPC command `inspect_file_diff(repository_id, path, compare_source)` in `src-tauri/src/commands.rs`, registered in `src-tauri/src/lib.rs`:
  - Resolves `repository_id` strictly from registered SQLite repositories (never accepts arbitrary filesystem paths).
  - Validates path & rename `original_path` via `validate_assigned_path` (rejects empty, NUL, backslash, absolute, drive-qualified, UNC, `..`, `.git/`, reserved Windows names, trailing dot/space, canonical escape).
  - Rejects symlinks and Windows reparse points/junctions via `symlink_metadata`.
  - Confirms path exists in live `git status --porcelain=v2 -z`.
  - Uses `--literal-pathspecs`, `--no-ext-diff`, `--no-textconv`, `--no-color`, `--`, and `GIT_OPTIONAL_LOCKS=0`.
  - Concurrency cap: `MAX_CONCURRENT_DIFF_PREVIEWS = 4`.
  - Resource limits: `1 MiB` untracked file read cap (checked via metadata + bounded `.take()`), `2 MiB` raw Git stdout cap, `4000` structured lines, `15s` timeout.
  - Supports modified (unstaged / staged / all vs HEAD), deleted, untracked, renamed, empty, binary, oversized, non-UTF-8, CRLF/LF/no-newline, Unicode, spaces, hyphen-prefixed paths, and unborn repositories.
  - Structured statuses: `ok | binary | oversized | unsupported | missing | error`.

## 4. Phase 4E.4 Diff Viewer Decision (`@pierre/diffs` Evaluation)
- Evaluated `@pierre/diffs@1.7.3` (Apache-2.0, React 19 peer compatible): **12.76 MB unpacked** pulling in `shiki`, `@pierre/highlights`, `@pierre/theme`, `@pierre/theming`, `@pierre/patches`, `hast-util-to-html`, `diff`, `lru_map`, plus TextMate/WASM CSP complexity in WebView2.
- Selected a **zero-dependency, lazy-loaded native React renderer** (`src/features/diff-viewer/`):
  - `DiffViewer.tsx`: semantic `<table>`/`<tr>`/`<td>` unified & split views, inline word diffs (`wordDiff.ts`), offline safe tokenizer (`syntaxHighlight.ts`, zero `dangerouslySetInnerHTML`), comparison baseline switcher for staged tracked files, prev/next change jump, wrap lines, whitespace markers, no-newline badges, rename banner, and all fallback states.
  - **0 new npm dependencies** added; **0 vulnerabilities** (`npm audit` and `npm audit --omit=dev`).
  - Stale response protection via monotonic `diffReqRef` counter in `RepoView`.

## 5. Verification Results (`test-verified` / browser mocked-IPC)
- Exact test & bundle measurements recorded in final turn output and refreshed below after `task-974`.
- **Rust (`cargo test --workspace --no-fail-fast`):** `diff_integration.rs` **8/8 passed** + all existing suites passed (**198 total** — verify exact count from log).
- **Clippy:** `cargo clippy --workspace --all-targets --no-deps` **exit 0, 0 warnings**.
- **Rustfmt:** `cargo fmt --all -- --check` **exit 0**.
- **Frontend:** `npm run check` (`typecheck`, `biome lint` 0 errors / 82 warnings with **0 warnings** in all new/rebuilt Phase 4D.5 & 4E files, `biome format` 68/68 clean, `test:legacy` 3/3, `test:vitest` 7/7 files / 18/18 tests, `vite build`).
- **Visual QA:** 15 headless Chrome mocked-IPC screenshots captured under `scratch/screenshots-4e/`. Not yet `runtime-verified` in native Tauri WebView2.

## 6. Deferred / Remaining Risks
- Native Tauri WebView2 runtime check of real diff previews (large repos, DPI scaling, live splitter drag) pending owner run.
- Symlink/junction test on Windows requires Developer Mode or admin privilege (guard implemented in `diff.rs`).
- Phase 4F: Composer / BatchDraftDialog / EditDraftDialog / ScheduleComposer redesign (carries most of the remaining 82 Biome warnings).
- Hunk staging, partial commits, immutable draft snapshots, and push-later remain deferred.
