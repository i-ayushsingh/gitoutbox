# 09 — Technical Debt Register

Consolidated inventory of structural, code-quality, hygiene, and governance debt found during Phase 0 (`code-verified` and `test-verified`).

---

## 1. Oversized / Overloaded Files (Non-Blank LOC)

| File | Non-Blank LOC | Debt / Responsibilities Mixed Together |
|---|---:|---|
| `src-tauri/src/db.rs` | `2,794` *(3,055 total)* | Schema/migrations, 7 domain CRUDs, Git canonicalization/fingerprinting (`DB-02`), crash recovery (`BE-06`), 62 `.lock().unwrap()` calls (`DB-03`), duplicated conflict SQL (4×). |
| `crates/gitoutbox-core/src/executor.rs` | `1,104` | Path validation, v1 fingerprints, pre-staged checks, staging, commit, push, index verification, `unstage_paths`, 44 unit tests with leaking `temp_repo()`. |
| `crates/gitoutbox-core/src/scheduler.rs` | `985` | PRNG, 4 schedule modes, 25 tests (well-focused, could split tests if desired). |
| `src/components/SettingsView.tsx` | `888` *(958 total)* | 8 tabs, Git check loop (`FE-25`), scheduler 3s poll, GitHub update fetch (`FE-20`), `localStorage`/SQLite split (`FE-19`), export logs modal, `alert()`, 6 inline primitives (`FE-09`). |
| `src-tauri/src/commands.rs` | `623` | 43 `async` blocking IPC commands (`BE-01`), validation gaps (`BE-10`), `reg.exe` autostart, `explorer.exe` (`SEC-02`), uniform `Result<T, String>` (`BE-09`). |
| `src-tauri/src/lib.rs` | `522` | `ExecutionLocks` (leak `BE-20`), `now_secs`, missed-schedule policy (`BE-12`), `tick_scheduler` (`BE-11`), tray/window lifecycle (`BE-21`), trailing whitespace error at line 473. |
| `src/components/DraftsView.tsx` | `520` | Grouping bug (`FE-34`), dead statuses/tabs (`FE-29`, `FE-35`), unsafe bulk actions (`FE-05`, `FE-32`), hidden-selection bug (`FE-26`), card-in-card layout. |
| `src/app/App.tsx` | `518` | Shell, state orchestration, 3 views (`TodayView`, `AllQueuesView`, `NoReposEmptyState`), dead `Placeholder`, inline repo-removal modal (`FE-10`). |
| `src/components/ScheduleComposer.tsx` | `479` | 4 mode forms, date helpers, preview IPC, unguarded `drafts[a.item_index].id` (`FE-27`), `NaN` risks (`FE-33`). |

---

## 2. Duplicated Logic & Components

1. **7 hand-rolled modal overlays** with inconsistent backdrop/radii and zero a11y (`FE-14`, `FE-06`).
2. **Template selection + `LAST_TEMPLATE_KEY`** duplicated in `ComposerDialog.tsx` and `BatchDraftDialog.tsx` (`FE-15`).
3. **Variable help arrays** duplicated in `TemplatesView.tsx` and `TemplateEditorDialog.tsx` (`FE-15`).
4. **Copy-to-clipboard + transient `"Copied!"` timer** duplicated in 4 files (`FE-15`).
5. **Status badges, custom checkboxes, search inputs** duplicated across views (`FE-15`).
6. **`dateToLocalStr` / `getTodayStr`** duplicated inside `ScheduleComposer.tsx` (`FE-15`).
7. **Hardcoded `v0.2.2`** duplicated across `LeftRail.tsx`, `SettingsView.tsx` (3×), `package.json`, both `Cargo.toml`s, `tauri.conf.json`.
8. **File-conflict SQL query** duplicated 4× in `src-tauri/src/db.rs` (`DB-07`).
9. **3 drifted copies of GitOutbox skills** across `.agents/skills/`, `.opencode/skills/`, and `Internal development workspace/` (`DOC-08`).
10. **Two overlapping Python icon scripts** (`crop_and_generate_icons.py` vs `optimize_icons.py`) with different fill ratios (`0.92` vs `0.85`) (`DOC-10`).

---

## 3. Dead Code & Unused Surface

- **`Placeholder` component** in `src/app/App.tsx:537-557` (unreachable for all `View` values).
- **`GitCheckScreen.tsx`** (4-line pass-through wrapper).
- **Unused props** on `SettingsView`, unwired `onNavigateToTemplates` on `ComposerDialog`/`BatchDraftDialog`, dead `{saving && null}` in `RepoView.tsx:326` (`FE-12`).
- **7 unused IPC wrappers** in `src/lib/ipc.ts` (`FE-30`).
- **Unused `"archived"` tab count** & legacy status strings (`Validating`/`Staging`/`Committing`/`Pushing`/`Executing`/`Failed`/`Archived`) in `DraftsView.tsx` (`FE-29`, `FE-35`).
- **Unused dead Rust helpers** in `db.rs` (`get_or_create_default_queue`, non-strict `capture_fingerprints`, `reconcile_on_startup`) (`BE-08`).
- **4 unused columns** on SQLite `queues` table (`DB-07`).
- **2 unused PNG exports** (`526 kB` combined) in `src/lib/brand.ts` (`FE-39`, `PERF-03`).
- **Unused mobile icons** (`src-tauri/icons/android/`, `ios/`) in a Windows-only app (`DOC-11`).
- **300s backoff arm** in `lib.rs:200-204` is unreachable because push retries pause at `next >= 3` (`execution.rs:235`).

---

## 4. Formatting, Tooling & Hygiene Debt

- **14 Rust files** fail `cargo fmt --all -- --check`, plus internal trailing whitespace error at `src-tauri/src/lib.rs:473` (`TQ-03`).
- **1 clippy warning** in `crates/gitoutbox-core/src/change.rs:116` (`clippy::unnecessary_map_or`).
- **Missing root configs:** `.editorconfig`, `.gitattributes`, `rustfmt.toml`, `clippy.toml`, `deny.toml`, ESLint, Prettier, `justfile` (`DOC-12`).
- **Mixed CRLF/LF line endings** across TS/RS/MD files (`DOC-12`).
- **`tsx` missing from `devDependencies`** (`TQ-01`).
- **5 stale remote Dependabot branches** (`CI-05`).
- **Missing `v0.2.2` git tag** (`DOC-05`).
- **12 broken `file:///c:/Projects/Gitlater/...` links** (`DOC-01`).
- **Untracked marketing drafts** (`assets/linkedin/gitoutbox-linkedin-hero.png`, `gitoutbox-linkedin-landscape-1200x627.png`).
