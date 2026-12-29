# 07 — Performance Audit Report

> **Honesty note:** Only build/bundle/asset sizes below are **measured**. Runtime CPU, RAM, startup time, WebView2 overhead, and large-repo timings were **not measured** in Phase 0 (no Tauri runtime launched) and are labeled **theoretical / potential risk**.

---

## 1. Measured Findings (from `npm run build` on 2026-12-29)

| Artifact | Raw Size | Gzip Size | Notes |
|---|---:|---:|---|
| `dist/index.html` | `0.56 kB` | `0.36 kB` | Minimal shell |
| `dist/assets/index-eWdLr6q3.js` | `378.64 kB` | `103.71 kB` | Lean SPA bundle (React 19 + Lucide + app) |
| `dist/assets/index-I6Q6PeaA.css` | `32.58 kB` | `6.57 kB` | Tailwind v4 compiled CSS |
| `dist/assets/gitoutbox-app-icon-rE5FAoNh.png` | **`810.77 kB`** | — | Rendered at 20×20px (`LeftRail.tsx:82`) & 56×56px (`OnboardingFlow.tsx:76`) |
| `dist/assets/gitoutbox-primary-transparent-DRAUxeYf.png` | **`317.13 kB`** | — | Exported from `src/lib/brand.ts`, **never used** |
| `dist/assets/gitoutbox-horizontal-transparent-Dq7SAxlF.png` | **`209.17 kB`** | — | Exported from `src/lib/brand.ts`, **never used** |
| **Total PNG brand assets** | **`1,337.07 kB`** | — | **3.5× larger than the JS bundle!** |

- Frontend build time: **`768 ms`** (Vite 8.3.6, 2,086 modules).
- `gitoutbox-core` test run: **`11.65 s`** (94 unit `8.89 s` + 8 integration `2.76 s`).

### `PERF-03` — P2 — `verified problem` (measured) — Unoptimized & unused PNG assets bloat dist by 1.34 MB
- **Evidence:** `npm run build` output above + `src/lib/brand.ts:1-9`.
- **Recommended solution:** Resize `gitoutbox-app-icon.png` to 128×128/256×256 PNG/WebP (~15–25 kB) and remove unused logo re-exports from `src/lib/brand.ts`. Keep originals in repo root `assets/`.
- **Complexity:** S | **Dependencies:** None.

---

## 2. Verified Architectural Performance Issues (`code-verified`)

| ID | Severity | Status | Evidence | Impact & Solution | Complexity |
|---|---|---|---|---|---|
| `PERF-01` | P2 | verified problem | `src-tauri/src/db.rs:2017-2165` — **zero secondary indexes** on `queues(repository_id)`, `queue_items(queue_id)`, `queue_items(status, scheduled_time)`, `queue_item_files(path)`, `activity_events(ts/repo/item)`. | Every 5s scheduler tick (`get_due_items`) and conflict check full-scans tables. Add V4 migration indexes. | S |
| `PERF-02` | P2 | verified problem | `src-tauri/src/db.rs:509,1178,1864` & `execution.rs:334-342` — **N+1 file queries** per queue item. | 100 queued items = 101+ SQLite queries per list call (and `execute_batch` loads full items just for `max(scheduled_time)`). Batch via `IN (...)` or `LEFT JOIN`. | S |
| `PERF-04` | P2 | verified problem | `src-tauri/src/lib.rs:492-505` (`on_window_event(Resized)`), `src-tauri/src/db.rs:849-1015` (global Mutex held across N×`git hash-object`), `src-tauri/src/commands.rs` (all 43 async commands blocking Tokio). | Resizing window hits SQLite mutex on every pixel event; scheduling 57 items freezes all DB access across the app. Cache tray prefs in `AtomicBool`; release DB mutex before Git I/O; use `spawn_blocking`. | M |

---

## 3. Theoretical / Unmeasured Risks (Require Benchmarking Before Acting)

1. **Startup time & WebView2 memory:** Not measured. Keep `window.start_minimized` behavior checked (currently hides window after creation at `lib.rs:466-469`, may flash briefly).
2. **Background CPU usage:** 5s SQLite poll (`lib.rs:475`) is likely negligible once `PERF-01` indexes exist; **do not** introduce a `notify` filesystem watcher purely for idle CPU savings unless polling proves costly (in fact, idle filesystem watchers can *increase* activity in noisy repos like `node_modules/`).
3. **Git subprocess spawn frequency on Windows:** `execute_item` spawns ~10–15 sequential `git.exe` processes per commit plus `N`×`git hash-object` and `N`×`git ls-files`. On Windows (`CreateProcess` overhead ~10–50 ms each), scheduling/executing a 500-file commit could take tens of seconds. Batching `git hash-object --stdin-paths` and `git ls-files --stage -z` (single subprocess each!) would cut this dramatically **without** adding `gix`.
4. **Large repositories (10,000+ changed files) & large queues (10,000 items):** No virtualization exists in `ChangesView`, `DraftsView`, or `ActivityView`; rendering thousands of DOM nodes will lag. Benchmark before adding `@tanstack/react-virtual`.
5. **Unbounded DB growth:** `activity_events` and completed `queue_items` have no retention policy (`DB-05`).
6. **SettingsView re-renders:** 958-LOC component polls scheduler every 3s on Scheduler tab, re-rendering entire view (`FE-09`).
