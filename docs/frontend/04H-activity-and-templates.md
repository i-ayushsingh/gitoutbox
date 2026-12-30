# Phase 4H — Activity History & Template Workspace

- **Branch:** `next` (app version `0.2.2`, MIT license, zero-dependency `crates/gitoutbox-core`)
- **Status:** Complete (Phase 4H.1–4H.5) — ready for owner review before Phase 4I
- **Backend / dependency changes:** None (`0` new npm/Rust dependencies)

## 1. Activity History & Diagnostics (`src/components/ActivityView.tsx`)
- Reconstructed on GitOutbox design-system tokens with contained panel + contextual right-side `ActivityInspector` (inline `>= 920px`, overlay on narrow).
- **Timeline & Logs tabs**, repository filter, category filter (`All`, `Executed`, `Scheduled`, `Failed`, `Skipped`, `System`), level filter (`all`, `info`, `warning`, `error`), search by message/commit/hash/repo.
- Uses **actual recorded event timestamps (`ts`)** exclusively and clearly discloses the 300-event API limit.
- **Diagnostic redaction (`sanitizeDiagnostic`):** Redacts URL userinfo tokens, `Authorization: Bearer/Basic` headers, and query-string secrets before rendering or copying.
- Accessible copy actions for commit hash and sanitized diagnostic details, plus open-repository navigation for existing repositories.

## 2. Template Management Workspace (`src/components/TemplatesView.tsx`)
- Searchable template list + contextual editor + live expansion preview using `src/lib/templates.ts` verbatim (consistent with Composer and Batch Commit Builder).
- **Cursor-position variable insertion** for all 8 supported variables: `{filename}`, `{stem}`, `{extension}`, `{directory}`, `{path}`, `{file_count}`, `{repo}`, `{branch}`.
- **Sample preview contexts:** Single modified file, Multiple source files (3), Documentation file, Root-level file, Extensionless file.
- Warns clearly on unknown `{vars}` and on single-file variables inside multi-file contexts.
- **Original Starter Templates gallery** (7 starters) with explicit **Use starter** action — never seeds or overwrites the user's SQLite templates automatically.
- Immutable template-name disclosure (points to `Duplicate` for renamed copies), Radix `AlertDialog` delete confirmation, and shared `DirtyConfirmDialog` protecting unsaved edits.

## 3. Verification Summary (Combined Phase 4G + 4H)
- **`npm run check` (`test-verified`):** Exit `0`
  - `tsc --noEmit`: clean
  - `biome lint`: `0 errors`, **`37 warnings`** (down from **`82 → 60 → 61 → 37`**!)
  - `biome format`: `76/76` clean
  - `test:legacy`: `3/3` passed
  - `test:vitest`: **`9` test files / `38` tests passed** (incl. `7` new tests in `tests/phase4gh.spec.tsx`)
  - `vite build`: succeeded in `425ms` with **zero chunk-size warnings**:
    - `index-DV0Yd7TJ.js`: **`474.56 kB` (`126.91 kB` gz)** (down from `744.80 kB`)
    - `ui-BP4uM6D6.js`: `296.63 kB` (`91.65 kB` gz)
    - `BatchCommitBuilder-DceYBAAT.js`: `40.53 kB` (`10.27 kB` gz, lazy)
    - `DiffViewer-DfBWxhjK.js`: `19.78 kB` (`6.12 kB` gz, lazy)
    - `OutboxCalendarAndList-DpGnhQHp.js`: `11.41 kB` (`2.94 kB` gz, lazy)
    - `index-COZ3-FsJ.css`: `96.30 kB` (`17.72 kB` gz)
- **Rust tests:** Unchanged since Phase 4F.8 (`206 passed; 0 failed`).
- **Screenshots:** 10 representative Phase 4G/4H screenshots (browser mocked-IPC verified) saved in `phase-4gh-screenshots.md`.
