# 08 — Dependency Evaluation

Evaluation of **every** previously proposed frontend and backend technology against GitOutbox's **actual** codebase (`v0.2.2`, React `19.3.1`, TypeScript `7.0.2`, Vite `8.3.6`, Tailwind CSS `4`, Tauri `2`, Rust `1.99.1`, zero-dep `gitoutbox-core`).

> **Core rule:** Do **not** install a package just because it's absent. Add dependencies only when they solve a verified problem and after checking compatibility with React 19 / TS 7 / Vite 8 / Tauri 2.

---

## Classification Key
- **Already implemented** — in repo today.
- **Recommended now** — solves a verified P0/P1/P2 problem with high ROI (Phase 1–2).
- **Recommended later** — valuable when its corresponding feature phase starts (Phase 3–5).
- **Optional** — nice-to-have; viable alternatives exist (incl. zero-dep).
- **Unnecessary** — adds overhead without solving a real problem here.
- **Incompatible** — conflicts with architecture or toolchain today.
- **Requires further investigation** — compatibility with React `19.3` / TS `7.0` / Vite `8.3` / Tauri `2` must be tested in a sandbox branch first.

---

## 1. Frontend Dependencies

| Technology | Classification | Specific Problem / Rationale | Alternatives | Compat & Overhead Notes |
|---|---|---|---|---|
| **Tauri 2, React 19, TypeScript, Vite 8, Tailwind CSS 4, Lucide React** | **Already implemented** | Solid core stack; `npm run build` succeeds in 768 ms. | Keep | Note: `TS 7.0` / `Vite 8.3` / `React 19.3` are cutting-edge; tighten Dependabot major bumps (`CI-05`). |
| **`tsx`** (devDep) | **Recommended now** | `npm test` runs `npx tsx` and downloads it at runtime (`TQ-01`). | Node native TS strip-types | Tiny devDep; makes `npm test` reproducible & offline-safe. |
| **ESLint + Prettier** (or **Biome**) | **Recommended now** | Zero JS/TS lint/format config exists (`DOC-12`, `TQ-03`), yet `CONTRIBUTING.md` asks for Prettier. | **Biome** (single fast binary, covers lint + format) | Verify ESLint plugin compat with TypeScript `7.0`! Biome or Prettier-only may be smoother. |
| **Radix UI** (targeted primitives: `Dialog`, `ContextMenu`, `Tooltip`, `Tabs`, `Popover`) | **Recommended now** | Solves `FE-06` (zero modal a11y/focus trap/Esc across 7 hand-rolled modals), `FE-14`, `FE-41` (viewport-clamped context menu). | Custom `Dialog` (smaller, higher a11y bug risk) | Install **only** needed `@radix-ui/react-*` primitives; verify React `19.3` peer deps. |
| **`clsx` + `tailwind-merge`** | **Recommended now** | Needed if introducing reusable UI variants and migrating away from verbose `var(--color-*)` brackets (`FE-38`). | Template literals (`ui.tsx` today) | Zero-risk tiny helpers. |
| **`class-variance-authority` (CVA)** | **Optional** | Nice for typed button/badge variants alongside `clsx`/`tailwind-merge`. | Plain `Record<Variant, string>` (already clean in `ui.tsx:16-30`) | Very small, low maintenance. |
| **shadcn/ui** (copy-paste pattern) | **Optional** | Useful as reference patterns styled strictly to GitOutbox tokens — **not** default dashboard styling. | Direct Radix + GitOutbox `src/components/ui/` | No runtime dep (copied source). |
| **Vitest + React Testing Library + `@testing-library/user-event`** | **Recommended now** | Solves `TQ-02` — replaces ad-hoc `renderToString` scripts with real interaction, state, and regression tests. | Keep `tsx` only (can't test DOM interactions) | **Requires quick check** against Vite `8.3.6` + React `19.3.1` before locking version. |
| **Local fonts (`@fontsource/inter` / `@fontsource/jetbrains-mono` OR Geist Sans/Mono)** | **Recommended now** (decision) | Solves `FE-36` — declared fonts are not bundled, silently falling back offline. | Native Windows stack (`Segoe UI Variable` + `Cascadia Mono`) — **zero KB**! | Bundling fonts adds ~150–400 kB; decide between Geist, Inter+JB Mono, or native OS fonts. |
| **TanStack Query** | **Recommended later** | Solves `FE-04`/`FE-18`/`FE-21`/`FE-27`/`FE-28` cleanly (caching, request dedup, cancellation, error state, event-driven invalidation) once Tauri events exist. | Thin React Context + custom `useIpcQuery` hook | Wait until Phase 2/3 after `BE-01`/`BE-02` & Tauri events land. |
| **Zustand** | **Recommended later** | Clean client-only UI state (selected repo, panel visibility, command palette, active filters) once `App.tsx` is refactored. | React Context (sufficient for current 11 views) | Tiny (~1 kB gzip); introduce alongside shell redesign. |
| **Sonner** | **Recommended later** | Replaces native `alert()` (`FE-16`) and inconsistent inline notices/copied states with non-blocking desktop toasts. | Small custom toast provider (~60 lines) | Tiny; check React 19 compat. |
| **React Resizable Panels** | **Recommended later** | Directly helps `FE-40` (fixed 224px + 288px sidebars squeezing 900px / 150% scaling) and future diff viewer split panes. | CSS collapsible Inspector first | Introduce during Phase 3 workspace redesign. |
| **`cmdk`** | **Recommended later** | Delivers missing spec §35 `Ctrl+K` command palette. | Custom dialog + filter | Introduce alongside keyboard shortcuts phase. |
| **`react-hotkeys-hook`** | **Recommended later** | Delivers spec §35 global shortcuts cleanly while ignoring input focus. | Small `window.addEventListener('keydown')` hook | Optional vs tiny custom hook. |
| **Motion for React (`motion`)** | **Recommended later** | Useful for coordinated panel/reorder/state transitions (`prefers-reduced-motion` aware). | CSS transitions (fine for hover/focus/opacity) | Heavier bundle; don't install until redesign phase. |
| **React Hook Form + Zod** | **Optional / Recommended later** | Helpful for complex forms (`ScheduleComposer`, `TemplateEditor`, automation rules) and runtime IPC validation. | Explicit validation helpers (sufficient for current 4 forms) | **Check Zod v4 / RHF compat with TS 7.0**; remember Rust stays authoritative. |
| **`@dnd-kit`** | **Recommended later** | Delivers missing spec §4/§20 drag-and-drop queue reordering & file-to-draft drag. | Up/Down keyboard buttons first | Install only when building DnD feature. |
| **`@tanstack/react-virtual`** | **Recommended later** | Needed if benchmarking shows lag on 1,000+ changed files or queued commits. | Keep simple lists until measured | Don't add before profiling. |
| **`@tanstack/react-table`** | **Optional** | Only needed if Activity/History evolves into complex multi-column sortable/filterable grid. | Flat compact rows (better matches `desktop-ui` skill!) | Defer. |
| **`@pierre/diffs` + Shiki** | **Requires further investigation** | Candidate for future `ROADMAP.md` v0.3.0 visual Git diff viewer. | Simple unified diff renderer or `diff2html` | Check maturity, bundle size, Shiki grammar payload (offline!), and React 19 compat before adopting. |
| **CodeMirror 6** | **Unnecessary (for now)** | No code editing requirement exists today. | `<textarea>` | Revisit only if in-app editing is added. |
| **Monaco Editor** | **Unnecessary** | Massive bundle & memory cost for a tray utility without code editing. | None | Avoid. |
| **Storybook** | **Unnecessary (for now)** | Heavy dev dependency/build overhead for a ~15-component solo/small-team desktop app. | Component tests + live Tauri dev | Revisit only if design system grows much larger. |
| **Playwright** | **Recommended later** | Useful for fast browser-mode mocked-IPC UI/regression tests. | Vitest + RTL covers most early | Separate from native Tauri E2E. |
| **Tauri WebDriver (`@wdio/tauri-service`)** | **Recommended later** | Tests real tray, close-to-tray, notifications, autostart, Windows scaling (`CI-03`). | Manual QA checklist short-term | Needs `msedgedriver` / Windows CI runner setup. |
| **`axe-core` (`vitest-axe` / `@axe-core/playwright`)** | **Recommended later** | Automated regression guard for `FE-06`/`FE-07`/`FE-08`/`FE-43`. | Manual keyboard + contrast audit | Great CI guard once Vitest/Playwright lands. |
| **Knip** | **Optional** | Catches dead exports/files (`FE-11`, `FE-12`, `FE-30`, unused brand PNGs). | Periodic audit | Low-cost dev tool; test TS 7 compat. |
| **`date-fns`** | **Optional** | Could clean up manual date math in `ScheduleComposer.tsx` (`FE-15`, `FE-33`). | Native `Intl.DateTimeFormat` + small `dateUtils.ts` | Tiny if tree-shaken. |

---

## 2. Backend & Workspace Dependencies

| Technology | Classification | Specific Problem / Rationale | Alternatives | Compat & Overhead Notes |
|---|---|---|---|---|
| **Rust, Tokio, `rusqlite` (bundled), `serde`, `serde_json`, Git CLI** | **Already implemented** | Solid, proven core. | Keep | Note: ensure `src-tauri` CI tests run on Windows MSVC. |
| **`gitoutbox-core` zero-dependency stance** | **Preserve (keep zero deps!)** | Every `GS-01`–`GS-19` fix works in pure `std`. Fast Linux/macOS/Windows testing without native deps. | Don't add crates unless compelling | Highest architectural asset of the repo. |
| **`tauri-plugin-single-instance`** | **Recommended now** | Solves `BE-05` (P1) — prevents two GitOutbox instances racing on same SQLite DB & Git repos. | Custom OS mutex / lockfile | Official Tauri 2 plugin, tiny, zero friction. |
| **`thiserror`** (in `src-tauri` only) | **Recommended now** | Solves `BE-09` — clean structured error enum (`code`, `message`, `commit_created`, `pushed`, `next_action`) replacing raw `String` errors. | Manual `Display` + `Error` impl | Tiny proc-macro crate; keep out of `gitoutbox-core`. |
| **`tracing` + `tracing-subscriber` + `tracing-appender`** (in `src-tauri` only) | **Recommended now** | Solves `BE-19` (P2) & `DOC-06` — rotating local log files in Windows GUI builds where `eprintln!` is lost, plus structured spans & panic hook logging. | `tauri-plugin-log` | Keep `tracing` out of `gitoutbox-core`. Pair with secret sanitization layer (`GS-10`/`SEC-03`). |
| **`specta` + `tauri-specta`** | **Requires further investigation** | Would eliminate IPC drift permanently (`BE-02`/`FE-01`/`FE-29`, `BE-23`). | `ts-rs` OR lightweight contract test | Check exact compatibility with `tauri 2.12.7` + `serde` + Rust `1.99.1` before committing (v2 RC churn risk). |
| **`tokio-util`** (`CancellationToken`) | **Recommended later** | Clean cooperative shutdown of the background scheduler loop (`lib.rs:473-484`). | `std::sync::atomic::AtomicBool` + `tokio::sync::Notify` (zero new deps!) | Note: Tokio still cannot kill blocking Git subprocesses — `Command::spawn()` + timeout/kill (`GS-02`) is the real fix. |
| **`rusqlite_migration`** | **Optional** | Nicer ergonomics than hand-rolled `PRAGMA user_version` SQL, **but** wrapping existing V1–V3 steps in transactions (`DB-04`) is ~15 lines with zero new deps. | Transactional `user_version` in `db.rs` | Fine to adopt if schema grows rapidly. |
| **`jiff`** | **Recommended later** | Helpful if adding real timezone/DST-aware recurring schedules (`BE-14`, e.g., "every weekday 09:00 local"). | UTC epoch `i64` + frontend conversion (current) | Wait until recurring/TZ scheduling is prioritized. |
| **`uuid`** | **Optional** | Unique correlation IDs for operations/diagnostics. | SQLite autoincrement `id` + monotonic/hex ID | Not needed today; low cost if added for diagnostics. |
| **`notify`** (filesystem watcher) | **Unnecessary (for now)** | 5s SQLite tick is cheap once indexed; watching active repos risks waking on build artifacts/`node_modules`. | Manual Refresh + Tauri events + explicit refresh on window focus | Benchmark first before adding watcher complexity. |
| **`directories`** | **Unnecessary** | Tauri's `app.path().app_data_dir()` already handles platform directories; `dirs` is already a transitive dep. | Tauri Path API | Don't duplicate. |
| **`keyring`** | **Unnecessary (for now)** | GitOutbox Invariant 10 explicitly forbids collecting/storing credentials; uses existing Git auth helpers. | Existing Git credential helpers | Do **not** add unless product scope explicitly changes. |
| **`gix` (gitoxide)** | **Unnecessary (for now)** | Huge compile-time & complexity increase; CLI is the invariant source of truth (`AGENTS.md`). Batching `git hash-object --stdin-paths` solves performance cheaply first. | Batch Git CLI calls | Future selective optimization only if profiled. |
| **Dev/CI tools: `cargo-audit`, `cargo-deny`, `cargo-nextest`, `proptest`, `tempfile`, `insta`, `criterion`, `cargo-llvm-cov`, `cargo-fuzz`, `git-cliff`, `just`** | **Phased** | `cargo-audit` / `cargo-deny` → **Recommended now** (CI security gate `CI-01`). `tempfile` → **Recommended later** (replaces leaking `temp_repo()` `GS-19`). `proptest` (scheduler invariants!) → **Recommended later**. Rest → **Optional** as scale justifies. | Standard `cargo test` + `clippy` + `rustfmt` first | Zero runtime impact (dev/CI only). |
