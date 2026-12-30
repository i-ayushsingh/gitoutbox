# Phase 4F — Draft Management, Commit Composer & Visual Commit Builder

- **Branch:** `next` (app version `0.2.2`, MIT license, zero-dependency `crates/gitoutbox-core`)
- **Status:** Complete (Phase 4F.1–4F.7) — ready for owner review before Phase 4G
- **Dependencies added:** None (`0` new runtime or dev npm dependencies; `0` new Rust crates)

> **Verification terminology:** `test-verified` = automated Rust/Vitest/legacy tests executed locally; `browser mocked-IPC verified` = headless Chrome screenshot captures with mocked Tauri IPC; `code-verified` = source inspection only; `runtime-verified` = exercised in the running native Tauri WebView2 app.

---

## 1. Existing IPC Capability Map & Backend Extension

| Capability | Existing IPC Command | Verified Semantics |
| --- | --- | --- |
| Single draft creation | `create_queue_item` (`src-tauri/src/commands.rs:310`) | Validates ownership conflicts, creates draft + files transactionally |
| Multi-file grouped batch creation | `batch_create_queue_items` (`src-tauri/src/commands.rs:329`, `db.rs:338`) | **Already supports arbitrary multi-file `BatchItem[]` groups** inside one SQLite transaction with cross-batch duplicate & ownership conflict checks |
| Draft message edit | `update_queue_item` (`commands.rs:398`) | Updates title and commit message |
| Full draft edit (message, branch, files) | `update_queue_item_full` (`commands.rs:409`, `db.rs:611`) | Transactional; allows `Draft` or `Scheduled` (recomputes fingerprints for `Scheduled`); rejects empty files and conflicting ownership |
| Draft deletion | `remove_queue_item` (`commands.rs:421`) | Removes draft/queue item from SQLite only; never modifies working tree |
| Template expansion | `src/lib/templates.ts` (mirrors `gitoutbox-core::template`) | Supports `{filename}`, `{stem}`, `{extension}`, `{directory}`, `{path}`, `{file_count}`, `{repo}`, `{branch}` |
| Scheduling entry points | `schedule_items` / `reschedule_item` / `unschedule_items` | Preserved unchanged (Phase 4G owns scheduling redesign) |

### Narrow Additive Backend Hardening
- **`src-tauri/src/db.rs` (`batch_create_queue_items`):** Added upfront validation rejecting blank `target_branch`, blank/whitespace `item.commit_message`, and empty `item.files` before beginning the SQLite transaction. Added two unit tests: `batch_create_multi_file_groups_atomic` and `batch_create_rejects_empty_group_or_blank_message_or_branch`. No new IPC command, no schema migration, no Git execution change.

---

## 2. Implemented Workspaces & Components

- **Drafts Workspace (`src/components/DraftsView.tsx`):** Contained panel with status filter tabs (`All`, `Drafts`, `Scheduled`, `Executing`, `Attention`, `Completed`, `Skipped`), search by message/branch/hash/path, multi-select bulk bar, responsive right-side `DraftInspector` (inline `>= 920px`, overlay on narrow widths), live diff inspection disclaimer (*shows current repository content, not an immutable draft snapshot*), and accessible Radix `AlertDialog` delete confirmation stating working-tree files are not deleted.
- **Shared Message Editor (`src/features/composer/commitMessage.ts`, `CommitMessageEditor.tsx`):**
  - **Freeform** and **Conventional Commits** (`feat`..`revert` + custom types, optional scope, `!` breaking toggle, body, `BREAKING CHANGE:` footer).
  - Safe mode switching: unparseable freeform text is never silently dropped.
  - Template picker with search, variable guide popover, explicit application, single-file variable warnings on multi-file commits, unresolved variable warnings, and live expanded preview matching persisted text.
  - Shared `DirtyConfirmDialog` (`Continue editing`, `Discard changes`, `Save` when valid).
- **Individual Commit Composer (`src/components/ComposerDialog.tsx`):** Contextual inline right-side panel on wide workspaces (`overlay` on narrow widths) preserving file selection and diff inspection while editing; sticky `Create draft`/`Save draft` footer; disabled with explanation when the last file is removed.
- **Visual Batch Commit Builder (`src/features/composer/grouping.ts`, `BatchCommitBuilder.tsx`):** Lazy-loaded (`35.21 kB` / `9.23 kB` gz) three-region workspace (`Unassigned`, `Commit groups`, `Inspector`) switching to tabbed panes on narrow widths (`< 960px`).
  - Deterministic grouping: `Manual`, `One per file` (duplicate-filename disambiguation), `By directory` (top-level dir; root → `(root)`), `By extension` (dotfiles → `(dotfiles)`, extensionless → `(no extension)`), `By change status`.
  - Non-destructive preview bar before applying auto-groups + replace confirmation when manual groups already exist.
  - Accessible HTML5 drag-and-drop with visible drop targets, `Escape` cancel, keyboard reorder buttons (`Move up`/`Move down`), `Move to…` menus, `Merge into…`, `Delete group` (returns files to unassigned), and `aria-live="polite"` announcements.
  - Single-membership invariant enforced in reducer; transactional save via `api.batchCreateQueueItems`; composition preserved on failure; `savingRef` duplicate-click guard; composition order explicitly labeled as not guaranteed execution order.
- **Draft Editing (`src/components/EditDraftDialog.tsx`):** Reconstructed on Radix `Dialog` + shared `CommitMessageEditor`, rename display, diff inspection trigger, accessible add/remove file management, `Scheduled` re-fingerprint warning, and dirty-state exit confirmation.

---

## 3. Verification Results

- **`npm run check` (`test-verified`):** Exit `0`
  - `tsc --noEmit`: clean
  - `biome lint`: `0 errors`, **`60 warnings`** (down from **82** warnings — eliminated **22** warnings)
  - `biome format`: `73/73` clean
  - `test:legacy`: `3/3` passed
  - `test:vitest`: **`8` files / `30` tests passed** (incl. 9 new tests in `tests/phase4f.spec.tsx` covering 5/50/200-file grouping & UI flows)
  - `vite build`: succeeded in `931ms`
    - `DiffViewer-BaJhQK42.js`: `19.74 kB` (`6.13 kB` gz, lazy)
    - `BatchCommitBuilder-BSdMombV.js`: `35.21 kB` (`9.23 kB` gz, lazy)
    - `index-Bh9ElMBT.js`: `743.27 kB` (`210.24 kB` gz; previously `715.57 kB` / `203.83 kB` gz)
- **`cargo fmt --all -- --check`:** Exit `0`
- **`cargo clippy --workspace --all-targets --no-deps`:** Exit `0`, `0` warnings
- **`cargo test --workspace --no-fail-fast` (`test-verified`):** Exit `0` — **`204 passed; 0 failed; 0 ignored`** (`47` `gitoutbox_lib` + `1` `phase2` + `17` `phase4` + `18` `phase5` + `101` `gitoutbox_core` + `12` `diff` + `8` `repo`)
- **Performance (`test-verified`):** `buildAutoGroups` + `builderReducer` + `validateBuilderState` for 5, 50, and 200 files completed in `1 ms` total inside Vitest.

---

## 5. Phase 4F.8 Refinements & Safety Verification

- **Scheduled item fingerprint safety (High — fixed):** `update_queue_item_full` in `src-tauri/src/db.rs` previously recomputed and overwrote every stored file fingerprint on `Scheduled` items even on message-only edits, silently approving working-tree changes. Added `update_queue_item_full_checked(..., confirm_refingerprint: bool)` (and optional `confirm_refingerprint` IPC parameter on `commands::update_queue_item_full`):
  - Message/branch-only edits on `Scheduled` items preserve every original stored fingerprint verbatim without re-reading disk.
  - File membership or metadata changes on `Scheduled` items fail safely unless `confirm_refingerprint = true`; even when confirmed, unchanged files retain their original stored fingerprints and only newly added / metadata-changed files are fingerprinted.
  - `EditDraftDialog.tsx` surfaces an explicit preservation notice for message-only edits and requires a confirmation checkbox for membership edits on `Scheduled` items.
- **Transactional batch & rollback coverage:** Added `batch_create_rolls_back_all_when_later_group_conflicts` and `scheduled_message_only_edit_preserves_fingerprints` in `src-tauri/src/db.rs`.
- **Reviewable automatic grouping preview (`BatchCommitBuilder.tsx`):** Replaced count-only banner with an expandable preview listing proposed group titles, file counts, expandable file membership, total proposed drafts, and existing manual assignments affected.
- **Deterministic message suggestions (`grouping.ts`):** Uses exact filenames, status, directory, file count, known docs/config filenames, and rename paths (`refactor: rename prev.rs to old.rs`) without classifying arbitrary root files as configuration.
- **Adaptive builder panels & UX consistency:** Collapsible `Unassigned` panel preserving a compact drop-target rail (`48px`), hidden empty inspector to avoid double empty states, calm untouched-group guidance before interaction/save attempt, clearer disabled button contrast (`button.tsx`), disabled-save explanations in footer, `max-w-lg` single-row `DirtyConfirmDialog` with full choice explanation, `"Drafts & Queue (N)"` combined tab label, and singular/plural attention badges.
- **Drag-and-drop & Tauri WebView2 finding:** `src-tauri/tauri.conf.json` omits `dragDropEnabled`, which defaults to `true` in Tauri v2 on Windows WebView2 and can intercept native OS file drops. Left unchanged per Phase 4F.8 scope; verify HTML5 DnD alongside keyboard alternatives (`Move to…`, `Move up/down`, `Merge`, `Remove`) during isolated native WebView2 QA. The 6 HTML5 drag-handler warnings (`onDragOver`/`onDrop` on `<section>`/`<li>`) remain honestly unsuppressed (`61` total Biome warnings, `0` errors).
- **Updated Phase 4F.8 verification:**
  - `npm run check`: Exit `0` (`tsc` clean, Biome `0 errors` / `61 warnings`, format `73/73` clean, `3/3` legacy, **`8` Vitest files / `31` tests passed**, Vite built in `754ms`; `BatchCommitBuilder` lazy chunk `40.76 kB` / `10.33 kB` gz, `DiffViewer` `19.75 kB` / `6.13 kB` gz, `index` `744.80 kB` / `210.69 kB` gz).
  - 7 refreshed Phase 4F.8 screenshots (browser mocked-IPC verified) in artifact `phase-4f8-screenshots.md`.

## 6. Remaining Limitations & Deferred Work

- **Native Tauri WebView2 QA:** Drag-and-drop, keyboard traversal, dirty-state prompts, and live IPC transactional batch saving in an isolated WebView2 session remain manual checks.
- **Remaining 60 Biome warnings:** 5 expected strict HTML5 `draggable` handler warnings in `BatchCommitBuilder.tsx` (kept honestly without rule suppression) plus legacy dialogs/views queued for Phase 4G+.
- **Initial JS chunk (`743.27 kB`):** Above Vite's 500 kB advisory warning; `DiffViewer` and `BatchCommitBuilder` are already lazy-loaded.
- **Deferred architecture (out of Phase 4F scope):** Durable crash recovery for unfinished compositions (Phase 5), immutable draft snapshots, external AI message generation, partial-file/hunk staging, and full scheduling redesign (Phase 4G).
