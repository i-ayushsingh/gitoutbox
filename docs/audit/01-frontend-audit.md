# 01 — Frontend Audit Report

**Scope:** Every source file in `src/` (22 `.ts`/`.tsx`/`.css` files + 3 PNG assets), `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, and `tests/*.test.ts`.  
**Verification status:** All findings below are `code-verified` from source inspection (contrast ratios computed mathematically from exact hex tokens). `npm run build` and `npm test` passed (`test-verified`); see [04-testing-and-quality.md](04-testing-and-quality.md).

---

## 1. Summary Table of Findings

| ID | Severity | Status | Area | Summary | Complexity | Deps |
|---|---|---|---|---|---|---|
| `FE-01` | P1 | verified problem | IPC | `count_draft_items` arg mismatch (`repository_id` vs `repositoryId`) masked by silent catch → repo removal modal always shows `0`. | S | — |
| `FE-02` | P1 | verified problem | Data/UI | `ActivityView` event types & categorization drifted from Rust (`push_started`/`push_deferred`/`push_retry` render as green "Push Completed"). | S | — |
| `FE-03` | P1 | verified problem | UX | `ChangesView` lacks an **"All"** filter tab; once filtered by type, user cannot clear filter without remounting. | S | — |
| `FE-04` | P1 | verified problem | Sync | Zero Tauri `emit()`/`listen()` events across entire repo; UI goes stale as background scheduler ticks every 5s. | L | BE event emitters |
| `FE-05` | P1 | verified problem | Safety UX | `DraftsView` bulk **Run Now** ignores item status; bulk **Delete** has no confirmation; errors swallowed to `console.error`. | S | `FE-14` |
| `FE-06` | P1 | verified problem | A11y | Zero modal accessibility (`role="dialog"`, `aria-modal`, focus trap, Esc close, focus restore) across all 7 modals & context menu. | M | `FE-14` |
| `FE-07` | P1 | verified problem | Contrast | WCAG AA failures: `--color-faint` `#616773` is **2.90–3.37:1** on dark surfaces; white on `--color-accent` `#5e81f4` is **3.55:1**. | S | — |
| `FE-08` | P1 | verified problem | Focus | `ui.tsx:42` `Button` (`focus-visible:outline-none`) and inputs (`outline-none`) strip the global `:focus-visible` ring. | S | — |
| `FE-09` | P2 | verified problem | Architecture | Monolithic `SettingsView.tsx` (888 non-blank / 958 total lines) mixing 8 tabs, update fetch, scheduler poll, export modal, and primitives. | M | `FE-14` |
| `FE-10` | P2 | verified problem | Architecture | `App.tsx` co-locates `NoReposEmptyState`, `TodayView`, `AllQueuesView`, dead `Placeholder`, and repo-removal modal. | S | — |
| `FE-11` | P3 | optional improvement | Architecture | `GitCheckScreen.tsx` is a 4-line pass-through wrapper for `OnboardingFlow`. | S | — |
| `FE-12` | P2 | verified problem | Dead code | Unused props on `SettingsView`, unwired `onNavigateToTemplates` on composer dialogs, dead `{saving && null}` in `RepoView.tsx:326`. | S | — |
| `FE-13` | P2 | verified problem | Modularity | Large inline components: `DraftsView` (520 non-blank), `ScheduleComposer` (479), `RepoView` (408), `ActivityView` (366). | M | `FE-02` |
| `FE-14` | P2 | verified problem | Reuse | 7 hand-rolled modal overlays (`bg-black/40` vs `/50`, no shared `Dialog`/`ConfirmDialog`). | M | — |
| `FE-15` | P2 | verified problem | Duplication | Duplicated template selection, var-warning JSX, variable help lists, clipboard copy timers, checkboxes, search inputs, date helpers, hardcoded `v0.2.2`. | M | — |
| `FE-16` | P2 | verified problem | UX | Native browser `alert()` used in `SettingsView.tsx:259,270,277,865`. | S | — |
| `FE-17` | P3 | optional improvement | Density | Card-inside-card styling in `DraftsView`, `ActivityView`, `TemplatesView`, `OnboardingFlow` drifts from desktop-ui row-density spec. | M | — |
| `FE-18` | P1 | verified problem | State | Manual refresh callbacks leave `TodayView`, `AllQueuesView`, `DraftsView`, `ActivityView`, and paused banner stale; `bannerDismissed` never resets on new pauses. | L | `FE-04` |
| `FE-19` | P2 | verified problem | State | `AppPreferences` duplicated between `localStorage` and SQLite in `SettingsView.tsx`; save failures silently swallowed. | S | — |
| `FE-20` | P2 | verified problem | State | `autoUpdateCheck` / `notifyUpdate` unwired; update check uses `tag !== "v0.2.2"` instead of semver comparison. | S | — |
| `FE-21` | P2 | verified problem | State | Prop drilling & redundant IPC fetches in `App.tsx`; `SettingsView` independently re-fetches repos/queues/events. | M | `FE-18` |
| `FE-22` | P2 | potential risk | State | `LAST_VIEW_KEY` restored without allowlist validation; `handleClearCache` only deletes that key. | S | — |
| `FE-23` | P2 | verified problem | Bug | Left-rail **"Refresh Status"** only reloads `queueItems`, not `RepoView`'s git status or `assignedFiles`. | S | — |
| `FE-24` | P2 | verified problem | Bug | `OnboardingFlow.tsx:29-40`: infinite retry loop if `api.gitCheck()` rejects while on step 2. | S | — |
| `FE-25` | P2 | verified problem | Bug | `SettingsView.tsx:161-178`: infinite retry loop on Git tab if `api.gitCheck()` rejects. | S | — |
| `FE-26` | P2 | verified problem | Bug | `DraftsView.tsx`: `selectedIds` persists across tab/search filters, so bulk actions can target hidden items; `allVisibleSelected` check flawed. | S | — |
| `FE-27` | P2 | verified problem | Race | Async `useEffect` IPC calls lack cancellation/request-token guards; `ScheduleComposer.tsx:213` unguarded `drafts[a.item_index].id`. | S | — |
| `FE-28` | P2 | verified problem | Errors | Pervasive silent `.catch()` handlers across `App`, `RepoView` (clearing `assignedFiles`!), `ScheduleComposer`, `ActivityView`, `SettingsView`. | M | — |
| `FE-29` | P2 | verified problem | Types | Loose `string` types in `src/lib/ipc.ts` hide status drift (`DraftsView` checks unused `Validating`/`Staging`/`Committing`/`Pushing`/`Executing`/`Failed`/`Archived`). | S | — |
| `FE-30` | P3 | optional improvement | Dead code | 7 unused IPC wrappers in `src/lib/ipc.ts` (`getStatus`, `getQueueItem`, `checkFileConflicts`, `listScheduledItems`, `executeBatch`, `retryPausedItems`, `captureFingerprints`). | S | — |
| `FE-31` | P2 | verified problem | Errors | Unhandled promise rejections on `removeQueueItem`, `unscheduleItems`, template CRUD, and `navigator.clipboard.writeText`. | S | `FE-16` |
| `FE-32` | P2 | verified problem | UX | `DraftsView` bulk actions lack confirmation, status filtering, per-item error collection, and disabled-button tooltips. | S | `FE-14` |
| `FE-33` | P2 | verified problem | Validation | `ScheduleComposer` lacks `NaN` guards in `daysInput`, `intervalMinutes >= 1` JS check, preview error display, and day-config preservation. | S | — |
| `FE-34` | P2 | verified problem | Bug | `DraftsView.tsx:147-155` passes `item.scheduled_time \|\| item.updated_at` to `getDateGroup`, making `"Pending Schedule"` unreachable. | S | — |
| `FE-35` | P2 | verified problem | Dead code | `DraftsView` computes `"archived"` tab count without rendering the tab. | S | `FE-29` |
| `FE-36` | P2 | verified problem | Typography | Declared `Inter` and `JetBrains Mono` are not bundled or loaded anywhere; silently falls back offline. | S | — |
| `FE-37` | P3 | optional improvement | Typography | Monospace wordmark in `LeftRail.tsx:83`, `text-[9px]` micro labels, non-standard `py-0.2` in `DraftsView.tsx:239`. | S | — |
| `FE-38` | P2 | verified problem | Styling | Hardcoded `bg-white`, `bg-black/40` vs `/50`, mixed `bg-[var(--color-*)]` instead of Tailwind v4 `@theme` utility classes. | S | — |
| `FE-39` | P3 | optional improvement | Assets | 1.34 MB PNG brand assets (`gitoutbox-app-icon.png` is 810.77 kB for a 20×20px icon; 2 other PNGs unused). | S | — |
| `FE-40` | P2 | verified problem | Layout | Fixed `LeftRail` (`w-56`) + always-open `RepoView` Inspector (`w-72`) = 512px fixed; squeezes main panel to 341–388px at 900px / 150% Windows scaling. | M | — |
| `FE-41` | P2 | potential risk | Layout | `LeftRail.tsx:165-169` context menu has no viewport clamping near bottom edge. | S | — |
| `FE-42` | P3 | optional improvement | UX | `select-none` on entire `DraftsView`/`ActivityView`/`SettingsView` blocks copying hashes, errors, paths, and logs. | S | — |
| `FE-43` | P1 | verified problem | A11y | Clickable `<div>` rows (`ChangesView.tsx:222`) with decorative `<span>` checkboxes lack keyboard/ARIA semantics; `X` buttons lack `aria-label`. | M | — |

---

## 2. Detailed Evidence for Highest-Priority Findings

### `FE-01` — `count_draft_items` IPC parameter mismatch (P1, verified problem)
- **Files:** `src/lib/ipc.ts:127-128`, `src-tauri/src/commands.rs:146-149`, `src/app/App.tsx:198-205`
- **Evidence:** Rust declares `#[tauri::command] pub async fn count_draft_items(db: State<'_, Db>, repository_id: i64)` without `rename_all = "snake_case"`. Tauri 2 requires camelCase `repositoryId`. Frontend sends `{ repository_id }`. `App.tsx` catches the rejection and silently defaults to `{ draftCount: 0, scheduledCount: 0 }`.
- **Impact:** Removing a repository with queued commits warns of `0` items before `ON DELETE CASCADE` deletes them.
- **Fix:** Add `rename_all = "snake_case"` on Rust side; surface errors instead of returning `0` in `App.tsx`.

### `FE-02` — `ActivityView` event mapping mismatch (P1, verified problem)
- **Files:** `src/components/ActivityView.tsx:26-85`, `src-tauri/src/execution.rs:144-373`, `src-tauri/src/lib.rs:108-174`
- **Evidence:** `INTERNAL_EVENT_TYPES` lists 5 event names that don't exist in Rust (`staged_verified`, `preflight_passed`, `commit_created`, `db_save`, `lock_acquired`). Meanwhile `type.includes("push") || msg.includes("pushed")` matches `push_started`, `push_deferred`, and `push_retry` — labeling all three **"Push Completed"** with a green badge. `completed` doesn't match `type.includes("executed")` so it falls through to `"System Activity"`.
- **Fix:** Share exact backend `event_type` constants as a TypeScript union and map each explicitly.

### `FE-03` — `ChangesView` missing "All" filter tab (P1, verified problem)
- **Files:** `src/components/ChangesView.tsx:134-138` (verified directly)
- **Evidence:** Only `Object.keys(TYPE_META)` (`Untracked`, `Modified`, `Deleted`, `Renamed`) are rendered, calling `setFilter(t)`. There is no `"All"` tab and clicking the active tab does not clear it.
- **Fix:** Add an `"All"` `FilterTab` resetting `filter` to `"all"` (and/or toggle off when clicking the active tab).

### `FE-04` & `FE-18` — Zero backend-to-frontend event subscription (P1, verified problem)
- **Files:** Entire `src/` and `src-tauri/src/` (`0` matches for `listen(` and `emit(`)
- **Evidence:** Only `SettingsView.tsx:187` polls (every 3s, Scheduler tab only). The Tokio scheduler ticks every 5s and tray menu pauses/resumes scheduler silently. `TodayView`, `AllQueuesView`, `DraftsView`, `ActivityView`, and the paused banner do not update automatically.
- **Fix:** Emit `queue-updated`, `activity-updated`, and `scheduler-state-changed` from Rust; consume centrally in frontend (via TanStack Query invalidation or a thin React Context store).

### `FE-06`, `FE-08`, `FE-43` — Accessibility & keyboard navigation gaps (P1, verified problem)
- **Files:** All 7 modal overlays, `src/components/ui.tsx:42`, `src/components/ChangesView.tsx:102,222`, `src/components/ScheduleComposer.tsx:322-441`, `src/components/SettingsView.tsx:853,917`
- **Evidence:** Zero `aria-`, `role=`, `onKeyDown`, `Escape`, `tabIndex`, or `htmlFor` across `src/`. `Button` actively applies `focus-visible:outline-none`, cancelling the global `:focus-visible` rule in `src/styles.css:53-57`.
- **Fix:** Introduce accessible `Dialog` primitive (Radix UI Dialog or thin custom primitive — see [08-dependency-evaluation.md](08-dependency-evaluation.md)), remove `outline-none` suppressions, use native `<button>`/`<input type="checkbox">` or full ARIA keyboard roles in list rows.

### `FE-07` — Design token WCAG AA contrast failures (P1, verified problem)
- **Files:** `src/styles.css:5-19`
- **Measured ratios:**

| Pair | Hex | Ratio | WCAG AA (4.5:1) |
|---|---|---|---|
| `--color-text` / `--color-bg` | `#e6e8ec` / `#0e0f12` | 15.62:1 | Pass |
| `--color-muted` / `--color-surface-2` | `#8b909b` / `#1c1f26` | 5.15:1 | Pass |
| **`--color-faint` / `--color-bg`** | `#616773` / `#0e0f12` | **3.37:1** | **FAIL** |
| **`--color-faint` / `--color-surface`** | `#616773` / `#16181d` | **3.13:1** | **FAIL** |
| **`--color-faint` / `--color-surface-2`** | `#616773` / `#1c1f26` | **2.90:1** | **FAIL** |
| **`--color-accent-fg` / `--color-accent`** | `#ffffff` / `#5e81f4` | **3.55:1** | **FAIL** |
| `--color-ok` / `--color-bg` | `#4a9d6a` / `#0e0f12` | 5.77:1 | Pass |
| `--color-warn` / `--color-bg` | `#c7973f` / `#0e0f12` | 7.23:1 | Pass |
| `--color-danger` / `--color-surface` | `#cf5c5c` / `#16181d` | 4.51:1 | Pass (borderline) |

- **Fix:** Raise `--color-faint` to `>= #7a818f` and either darken `--color-accent` or switch `--color-accent-fg` to dark (`#0e0f12` on `#5e81f4` = 5.40:1).

---

## 3. Existing Frontend Strengths

- **Fast, clean TypeScript + Vite 8 build:** `tsc --noEmit && vite build` passes in 768 ms.
- **Tailwind v4 `@theme` tokens** already centralized in `src/styles.css`.
- **Top-level `ErrorBoundary`** (`src/components/ErrorBoundary.tsx`) present.
- **Clean helper isolation** for `src/lib/selection.ts` and `src/lib/templates.ts` with headless unit tests.
- **`ScheduleComposer` lifecycle safety:** uses an `active` cancellation flag (`ScheduleComposer.tsx:167-237`) and has SSR hook-order regression tests.
- **Dark-first minimal aesthetic** aligned with desktop utility goals (no flashy gradients/glassmorphism).

---

## 4. Rendering, Animation, & States Summary

- **Loading/Error/Empty states:** `ChangesView` has good loading spinner and error empty state; `ActivityView`, `ScheduleComposer` preview, `TodayView`, `AllQueuesView`, and `SettingsView` swallow errors silently (`FE-28`).
- **Animations & transitions:** Minimal CSS `transition-colors duration-150` and `animate-spin` only. Zero coordinated animations, zero `prefers-reduced-motion` rules.
- **Virtualization:** None present. `ChangesView`, `DraftsView`, and `ActivityView` render full arrays into the DOM (see [07-performance-audit.md](07-performance-audit.md)).
- **Theme support:** Dark-only (`html { color-scheme: dark; }`); no Light / System / OLED mode exists today.
- **Frontend tests:** Only 3 headless `tsx` scripts (see [04-testing-and-quality.md](04-testing-and-quality.md)); zero component, hook, interaction, a11y, or E2E tests.
