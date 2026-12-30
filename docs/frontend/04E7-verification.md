# Phase 4E.7 — Independent Diff Review, Safety Verification & Visual Polish

- **Branch:** `next` (base commit `f22d9bc`, all edits unstaged/uncommitted)
- **App version:** `0.2.2` (MIT license, zero-dependency `crates/gitoutbox-core`)
- **Status:** Complete — ready for owner review before Phase 4F

> **Verification terminology:** `test-verified` = automated Rust/Vitest/legacy tests executed locally; `browser mocked-IPC verified` = Chromium Playwright rendering with mocked Tauri IPC; `code-verified` = source inspection only; `runtime-verified` = exercised in the running native Tauri desktop app.

---

## 1. Confirmed Defects & Fixes

| ID | Severity | Area | Finding | Fix & Verification |
| --- | --- | --- | --- | --- |
| D1 | High (Security) | `crates/gitoutbox-core/src/diff.rs:362` | Renamed entries validated `entry.path` with `reject_symlink_or_junction`, but did not validate `entry.original_path`. | Added `reject_symlink_or_junction(repo_root, orig)` before passing `original_path` into Git diff inspection. (`code-verified`, path traversal tests pass; Windows junction symlink test still manual/untested.) |
| D2 | High (UX / Correctness) | `src/features/diff-viewer/DiffViewer.tsx` | Active comparison baseline button (`Unstaged` / `Staged` / `All vs HEAD`) lacked clear active highlight synced to effective `diff.comparison_source`. | Highlighted active button using `activeBaseline = compareSource ?? diff?.comparison_source`. (`browser mocked-IPC verified` in `02-unified-diff-active-baseline.png`.) |
| D4a | Medium (UX) | `src/features/diff-viewer/DiffViewer.tsx` | Irrelevant layout/navigation controls (`Unified`/`Split`, `Prev`/`Next`, `Wrap`, `Whitespace`) remained visible on binary, oversized, unsupported, missing, empty, and error views. | Gated those controls behind `hasRenderableDiff`; only `Copy file path` remains on fallback views. (`test-verified` in `tests/diff-viewer.spec.tsx`, `browser mocked-IPC verified` in `05-binary-fallback-geist.png`.) |
| D4b | Medium (Typography) | `src/features/diff-viewer/DiffViewer.tsx` | `font-[family-name:var(--font-mono)]` wrapped the whole scroll area, causing `EmptyState`, `ErrorState`, and `LoadingState` headings to render in JetBrains Mono instead of Geist Sans. | Scoped JetBrains Mono strictly to the code hunks container; UI states inherit Geist Sans. (`browser mocked-IPC verified` in `01-compact-filters-and-chains.png` & `05-binary-fallback-geist.png`.) |
| D5 | Medium (Correctness) | `crates/gitoutbox-core/src/diff.rs:215` | Line-ending detection on raw unified diff output included Git's LF headers (`@@ ... @@`, `---`/`+++`), causing pure CRLF tracked files to report `"mixed"`. | Added `detect_diff_content_line_ending(&raw_text)` inspecting strictly `+`/`-`/` ` content lines inside hunks. (`test-verified` by `crlf_tracked_diff_reports_crlf_not_mixed`.) |

### Additional Focused Visual Polish Implemented
- **Adaptive single-row explorer filters (`src/components/ChangesView.tsx`):** `ResizeObserver` switches to compact mode (`explorerWidth < 400`) showing `All` + a `Filter` `DropdownMenu` with status counts so `Renamed` never wraps onto a second row. (`test-verified`, `browser mocked-IPC verified`.)
- **Compact single-child directory chains (`src/components/ChangesView.tsx`):** `collapseSingleChildDirs` merges chains such as `crates/gitoutbox-core/src` and `features/diff-viewer` while keeping directory checkboxes and expand/collapse buttons intact. (`test-verified`, `browser mocked-IPC verified`.)
- **Split diff polish (`src/features/diff-viewer/DiffViewer.tsx`):** Added sticky `ORIGINAL` / `MODIFIED` column header strip and distinct `border-[var(--color-border)]` center divider; each side keeps `min-w-0 flex-1 overflow-x-auto` so long lines stay horizontally scrollable within their 50/50 column without breaking alignment. (`browser mocked-IPC verified` in `03-split-diff-long-lines.png`.)

### Minor Residual Backend Notes (Not Changed — Out of Scope / Low Risk)
- `run_git_readonly_bounded` stops accumulating stdout past `2 MiB` (draining remaining output cleanly to avoid pipe deadlock without unbounded allocation), though a hostile multi-100 MiB diff continues running until exit or the `15s` timeout.
- `src-tauri/src/lib.rs:462` tray **Quit confirmation** query checks `WHERE status IN ('Scheduled', 'Running', 'PushPending')` (omits `'Paused'`), which is semantically consistent with its prompt: `"Scheduled work is active. Exiting GitOutbox will pause scheduled commits until the app runs again."`

---

## 2. Read-Only Backend Safety Verification

| Property | Implementation | Status |
| --- | --- | --- |
| Registered repo identity enforcement | `inspect_file_diff` resolves `repository_id` from SQLite (`src-tauri/src/commands.rs:997`) | `code-verified` |
| Repo-relative path validation | Rejects absolute paths, `..` traversal, `.git` paths, NUL bytes | `test-verified` (`rejects_traversal_absolute_git_dir_and_missing_files`) |
| Symlink / junction rejection | `reject_symlink_or_junction` called on both `entry.path` (line 310) and `entry.original_path` (line 362) | `code-verified` (Windows junction fixture not automated) |
| External diff / textconv suppression | `--no-ext-diff`, `--no-textconv`, `--no-color`, `--literal-pathspecs` | `test-verified` (`disables_external_diff_helper`) |
| No index / worktree mutation | Read-only Git subcommands + bounded `File::open` only | `test-verified` (`modified_staged_and_unstaged_diff_preserve_repo_state`) |
| Resource caps & concurrency | `1 MiB` untracked read, `2 MiB` raw stdout, `4000` lines, `15s` timeout, `MAX_CONCURRENT_DIFF_PREVIEWS = 4` (`src-tauri/src/commands.rs:893`) | `test-verified` (oversized untracked); concurrency/timeout `code-verified` |

---

## 3. Diff Correctness & Phase 4E Test Coverage Mapping

| Scenario | Test Name & Source | Status |
| --- | --- | --- |
| Modified, staged, unstaged, partially staged, repo unchanged | `modified_staged_and_unstaged_diff_preserve_repo_state` (`crates/gitoutbox-core/tests/diff_integration.rs:56`) | Automated & verified |
| Deleted file preview | `deleted_file_preview` (`diff_integration.rs:98`) | Automated & verified |
| Untracked, empty, CRLF, no trailing newline | `untracked_empty_crlf_and_no_newline` (`diff_integration.rs:115`) | Automated & verified |
| CRLF tracked file reports `crlf` (not `mixed`) | `crlf_tracked_diff_reports_crlf_not_mixed` (`diff_integration.rs:280`) | Automated & verified |
| Multiple hunks & exact match to `git diff --numstat` | `diff_counts_and_lines_match_git_numstat_with_multiple_hunks` (`diff_integration.rs:245`) | Automated & verified |
| Renamed file with modification | `renamed_file_with_modification_preserves_paths_and_diff` (`diff_integration.rs:294`) *(fixed test fixture from 2-line file below Git's 50% similarity threshold to 8-line file with 1 edited line)* | Automated & verified |
| Binary, non-UTF-8, oversized untracked | `binary_non_utf8_and_oversized_untracked_files` (`diff_integration.rs:137`) | Automated & verified |
| Unicode, spaces, leading-hyphen paths | `unicode_spaces_and_leading_hyphen_paths` (`diff_integration.rs:160`) | Automated & verified |
| Path traversal, absolute path, `.git`, missing file | `rejects_traversal_absolute_git_dir_and_missing_files` (`diff_integration.rs:181`) | Automated & verified |
| Unborn repository (no initial commit) | `unborn_repository_supports_staged_and_untracked_diff` (`diff_integration.rs:209`) | Automated & verified |
| External diff helper disabled | `disables_external_diff_helper` (`diff_integration.rs:226`) | Automated & verified |
| 1,000-line diff + 50,000-char line | `large_1000_line_diff_and_long_line_perf` (`diff_integration.rs:322`) | Automated & verified |
| Separate inspect click vs draft checkbox | `separates clicking a file to inspect from clicking its checkbox to select` (`tests/diff-viewer.spec.tsx:85`) | Automated & verified |
| Assigned locked files inspectable, not selectable | `locks assigned files from selection while still allowing inspection` (`tests/diff-viewer.spec.tsx:133`) | Automated & verified |
| Unified/Split toggle + binary/oversized/missing fallbacks + hidden controls | `supports Unified/Split toggle and binary/oversized/missing fallbacks in DiffViewer` (`tests/diff-viewer.spec.tsx:178`) | Automated & verified |
| Compact single-child directory chains | `collapses single-child directories into compact chains` (`tests/diff-viewer.spec.tsx:218`) | Automated & verified |
| Stale diff response dropped on rapid switching | `drops stale diff responses when switching files rapidly` (`tests/diff-viewer.spec.tsx:246`) | Automated & verified |
| Lossless, bounded tokenizer & `wordDiff` | `keeps tokenizer and wordDiff lossless and bounded on long lines` (`tests/diff-viewer.spec.tsx:348`) | Automated & verified |
| Outbox `All active` excludes `Completed` | `excludes Completed items from Outbox All active filter and counts` (`tests/diff-viewer.spec.tsx:366`) | Automated & verified |
| Compact filter dropdown filtering & return to `All` | `supports filtering by change type and returning via the All tab` (`tests/changes.spec.tsx`) | Automated & verified |
| Windows symlink / junction escape | — | Missing (manual/elevated env) |
| Oversized tracked stdout (> 2 MiB) & 15s timeout kill | — | Partially covered (`code-verified`) |
| Concurrent preview semaphore saturation (> 4 parallel) | — | Code-verified only |
| Native WebView2 IPC end-to-end interactions | — | Manual checklist below |

---

## 4. Outbox Status Consistency Audit

- **SQLite persisted statuses (`src-tauri/src/db.rs`):** `'Draft'`, `'Scheduled'`, `'Paused'`, `'Running'`, `'PushPending'`, `'Completed'`, `'Skipped'` (plus transient recovery states `'Validating'`, `'Staging'`, `'Committing'`, `'Pushing'`). Execution failures persist as `'Paused'` with `last_error` populated — `'Failed'` is not persisted as a DB status.
- **`list_all_scheduled_items` (`src-tauri/src/db.rs:1217`):** Queries `WHERE qi.status IN ('Scheduled', 'Paused', 'Running', 'PushPending')` — excludes `'Completed'`, `'Draft'`, and `'Skipped'`.
- **Frontend consistency:**
  - `ACTIVE_OUTBOX_STATUSES` (`src/components/layout/OutboxView.tsx:35`) matches active delivery states plus defensive transient states and `'Failed'`.
  - `pausedCount` (`src/app/App.tsx:146`), `LeftRail` `outboxAttentionCount` (`App.tsx:477`), `StatusBar` (`StatusBar.tsx:33`), and `OutboxView` `Needs attention` filter (`OutboxView.tsx:230,262`) all share the identical predicate `i.status === "Paused" || i.status === "Failed"`.
  - Failed/paused items remain discoverable and actionable across Outbox (`All active` + `Needs attention`), `LeftRail` badge, `StatusBar`, and Activity history.
- No status-filtering defect found; zero behavioral changes needed.

---

## 5. Measured Performance Observations

- **Rust `large_1000_line_diff_and_long_line_perf` (unoptimized `debug` build):** `1150.52 ms` for a 1,000-line TypeScript file with 500 modified lines + one 50,000-char line (`add=501`, `del=500`, `hunks=1`). Well within the 5s test budget and `15s` subprocess timeout.
- **Tokenizer & inline diff bounds (`code-verified` + `test-verified`):**
  - `src/features/diff-viewer/syntaxHighlight.ts:193` skips lexing for lines longer than `500` chars (`lang === "plain" || line.length === 0 || line.length > 500`), falling back losslessly to plain text.
  - `src/features/diff-viewer/wordDiff.ts:11` caps inline prefix/suffix character diffing at `MAX_INLINE_CHARS = 320`, preventing quadratic UI stalls on long lines.
- **Production bundle (`vite build`):** `dist/assets/DiffViewer-BPWHayJ5.js` is `19.65 kB` (`6.07 kB` gzip), lazy-loaded on demand. `dist/assets/index-Ix0G0dfy.js` is `715.57 kB` (`203.83 kB` gzip).

---

## 6. Verification Results

| Command | Result |
| --- | --- |
| `npm run check` (`typecheck`, `lint`, `format:check`, `test`, `build`) | Exit `0` — `tsc` clean, Biome `0 errors` / `82 warnings` (0 in Phase 4D.5–4E.7 files), Biome format `68/68 clean`, legacy `3/3` passed, Vitest `7 files / 21 tests passed`, Vite built in `959ms` |
| `cargo test -p gitoutbox-core --test diff_integration -- --nocapture` | Exit `0` — `12 passed; 0 failed` in `3.58s` |
| `cargo fmt --all -- --check` | Exit `0` |
| `cargo clippy --workspace --all-targets --no-deps` | Exit `0`, `0 warnings` (verified prior to test-only edit in `diff_integration.rs`) |
| Prior full workspace test run (`src-tauri` + `gitoutbox-core`) | `gitoutbox-core` unit `101 passed`, `repo_integration` `8 passed`, `src-tauri` `81 passed` (`45` unit + `1` bin + `17` `phase4_integration` + `18` `phase5_integration`); rerun full workspace if any non-test Rust code changes next |

---

## 7. Updated Screenshots (Browser Mocked-IPC Verified)

Captured at `1440×900` under `scratch/screenshots-4e7/` and visually inspected:
1. `01-compact-filters-and-chains.png` — single-row `All 6` + `Filter` dropdown, compact directory chains (`assets/brand`, `crates/gitoutbox-core/src`, `features/diff-viewer`), Geist Sans empty-state heading.
2. `02-unified-diff-active-baseline.png` — highlighted `All vs HEAD` active baseline button, syntax highlighting, word diff.
3. `03-split-diff-long-lines.png` — sticky `ORIGINAL` / `MODIFIED` headers, distinct center divider, horizontal containment per column.
4. `04-text-scale-125.png` — 125% text scale readability and truncation handling.
5. `05-binary-fallback-geist.png` — Geist Sans `Binary file` fallback with irrelevant layout/nav controls hidden.

---

## 8. Remaining Limitations & Deferred Checks

These items are **deferred / not verified** and must not be represented as passed:

1. **Windows junction verification:** `reject_symlink_or_junction` is implemented for both `entry.path` and `entry.original_path` (`code-verified`), but no automated Windows junction/reparse-point fixture test was executed.
2. **Native WebView2 diff workflow verification:** Automated native Tauri WebView2 testing against an isolated `%APPDATA%` profile and disposable repository was not executed in this session.
3. **Release-build diff performance profiling:** Only unoptimized `debug`-build timing was measured (`1150.52 ms` for `large_1000_line_diff_and_long_line_perf`); release-build profiling on large repositories remains deferred.
4. **Remaining 82 Biome warnings:** `npm run lint` reports `0 errors` and `82 warnings`, all in legacy views/dialogs scheduled for migration in Phase 4F+ (`0` warnings in Phase 4D.5–4E.7 files).
5. **Initial JavaScript chunk optimization:** `dist/assets/index-*.js` is `715.57 kB` (`203.83 kB` gzip), above Vite's default 500 kB chunk-size warning (`DiffViewer` is already lazy-loaded at `19.65 kB` / `6.07 kB` gzip).
6. **Long-line scrolling and wrapping verification:** Each split column uses `min-w-0 flex-1 overflow-x-auto` (`code-verified` / `browser mocked-IPC verified` static capture), but interactive horizontal scrollbar usability, keyboard panning, and line-wrap toggling on very long lines in native WebView2 remain deferred.

### Native Tauri Manual Checklist (Before Release)
1. Launch GitOutbox against a disposable repo with modified, staged, partially staged, renamed, deleted, untracked, and binary files.
2. Confirm native `inspect_file_diff` IPC returns accurate hunks for `Unstaged`, `Staged`, and `All vs HEAD`.
3. Confirm click-to-inspect vs checkbox-to-select, explorer resizing, persistence across restarts, and rapid repo switching (no cross-repo content leak).
4. Verify keyboard navigation (arrows, Enter, Space, shortcuts), long-line scrolling/wrapping, 125% text scale, Graphite/OLED/Light/System themes, and narrow-window layout in WebView2.
5. Verify a Windows junction/symlink inside a disposable repo is rejected safely.

---

## 9. Readiness for Phase 4F

- **Ready for Phase 4F (Drafts & Composers):** Yes — visual direction and Phase 4E implementation approved for continued development.
- **No Phase 4F changes started.** No production icons modified, no version change, no push/merge/tag performed.
