# Phase 4D.1–4D.4 — Visual Refinement Report

Status: **Awaiting owner visual approval** before starting Phase 4E.

## 1. Visual Problems Identified in Initial Phase 4A–4D
- Uniform near-flat dark canvas where navigation, workspace, and delivery rows lacked tonal separation.
- Undersized headings and uniform typography hierarchy across page title, brand, nav, and row subjects.
- Prominent recovery warning banner dominated the top of every screen.
- Repository list used identical `FolderGit2` icons, making collapsed navigation hard to distinguish.
- Outbox lacked a contextual detail inspector, chronological visual spine, and balanced wide-screen composition.
- Awkward status bar copy (`1 attention`).
- Visual QA also caught two bugs fixed during Phase 4D.4: inconsistent attention counts (`App.tsx` counted `Paused` only while `OutboxView` counted `Paused || Failed`) and abrupt branch pill clipping without ellipsis.

## 2. Design Decisions Changed
- Expanded `docs/design/themes.json` from 35 to **38 semantic token roles** (`sidebar-secondary`, `workspace`, `control`) with distinct tonal steps across Graphite, OLED (true black preserved), and Light.
- Refined Graphite primary action colors (`#4E62D8` / hover `#566BE0` / pressed `#4255C2`) so `on-action` maintains WCAG AA contrast (`5.17:1` default, `4.59:1` hover).
- Added restrained depth: 1px hairline borders, inner top highlights (`--surface-highlight`), soft floating shadows on menus/dialogs/inspectors, and subtle periwinkle ambient wash in navigation.
- Upgraded typography scale (26px page title, 24px repo heading, 18px inspector heading, 17px brand, 14px nav/body, selective JetBrains Mono) and radius hierarchy (`4/6/8/10/12/14/16px`).
- Redesigned `LeftRail` with `WORKSPACE` group header, elevated active pill, ambient brand wash, and 2-letter repository monograms with tooltips in collapsed mode.
- Moved recovery attention out of the global top banner into an integrated Outbox header pill and status bar badge (`1 needs attention` / `2 need attention`).
- Redesigned `OutboxView` inside a contained rounded panel with inset segmented filters, left date column, vertical timeline spine with status icon nodes, responsive right-aligned metadata, and explicit loading/error/empty states.
- Added `DeliveryInspector` (`src/components/layout/DeliveryInspector.tsx`): floating right-side panel on `≥1100px` and slide-over overlay below `1100px`, showing only existing IPC data (subject/body, status, repo + copy path, branch, scheduled time, delivery mode, commit hash + copy, recovery details, bounded scrollable included-files list with rename `from` paths). Esc closes and restores focus.
- Removed duplicate repo/branch header in `RepoView` / `ChangesView` via `hideRepoIdentity` prop while leaving full Changes View reconstruction to Phase 4E.

## 3. Approved Decisions Preserved
- Graphite default, OLED, Light, System themes; Comfortable/Compact density; System/Full/Reduced/Off motion; 90–125% text scale; offline Geist Sans & JetBrains Mono; `assets/brand/v2/{dark,light}.svg`; Lucide icons; existing IPC contracts; keyboard shortcuts; zero-dependency `gitoutbox-core`; MIT license; v0.2.2.

## 4. Reference Principles Incorporated
- **ChronoTask:** Floating right-side inspector with structured icon+label property rows and generous spacing.
- **Dark dashboard:** Layered dark tonal surfaces and soft inner top highlights (no irrelevant charts/KPIs).
- **Quantix:** Confident typography hierarchy, refined active nav pill, restrained ambient periwinkle wash (no heavy glow/gradients).
- **Vetted:** Contained workspace surface, left-column date timeline grouping, clear navigation-to-content separation (strongest structural inspiration).
- **Developer workspace:** Compact technical metadata presentation, monogram identity markers, and clean region separation (no unsupported native blur/transparency).

## 5. Files Modified / Created
- Updated: `docs/design/themes.json`, `docs/design/README.md`, `.agents/skills/gitoutbox-design/SKILL.md`, `index.html`, `src/styles.css`, `src/design-system/tokens/themes.css`, `src/design-system/icons/BrandMark.tsx`, `src/components/ui/button.tsx`, `src/components/ui/states.tsx`, `src/components/layout/LeftRail.tsx`, `src/components/layout/StatusBar.tsx`, `src/components/layout/OutboxView.tsx`, `src/components/RepoView.tsx`, `src/components/ChangesView.tsx`, `src/app/App.tsx`, `tests/shell.spec.tsx`.
- Created: `src/components/layout/DeliveryInspector.tsx`, `docs/frontend/04D-visual-refinement.md`.

## 6. Verification & Accessibility
- Contrast check (sRGB WCAG math): `on-action/action` = `5.17:1` (Graphite/OLED), `5.64:1` (Light); `on-action/action-hover` = `4.59:1` (Graphite/OLED), `6.78:1` (Light). Tertiary text on `active`/`selected` uses primary `text` fallback token.
- Keyboard/focus: Inspector open/close tested with `Escape`, focus restoration, `aria-pressed`, `role="tablist"`/`tab`, `role="complementary"`, and explicit `type="button"` on all new controls.
- Forced colors: `@media (forced-colors: active)` outlines retained.
- `npm run check`: run results recorded in final report after polish fixes.
- Visual QA: **Browser mocked-IPC screenshots** (NOT native Tauri WebView2 runtime-verified).

## 7. Bundle Size (Before 4D.1 → After 4D.4)
- `index.html`: `2.32 kB` (`0.90 kB` gz) → `2.32 kB` (`0.89 kB` gz)
- CSS: `70.05 kB` (`14.65 kB` gz) → `82.25 kB` (`16.17 kB` gz)
- JS: `681.93 kB` (`195.40 kB` gz) → `699.47 kB` (`198.89 kB` gz)
- Biome warnings: **84 → 83** (0 errors, 0 warnings in all new/modified Phase 4D.1–4D.4 files).

## 8. Screenshots Captured (`scratch/screenshots-4d4/`)
1. `01-graphite-outbox-1440x900.png`
2. `02-graphite-inspector-1440x900.png`
3. `03-graphite-recovery-1440x900.png`
4. `04-graphite-populated-1440x900.png`
5. `05-oled-compact-1440x900.png`
6. `06-light-comfortable-1440x900.png`
7. `07-collapsed-nav-1280x800.png`
8. `08-narrow-800x560.png`
9. `09-wide-1920x1080.png`
10. `10-empty-repos-1280x800.png`
11. `11-repo-changes-1280x800.png`
12. `12-text-scale-125-1440x900.png`

## 9. Remaining Limitations & Deferred Features
- Native Tauri WebView2 runtime verification (DPI scaling 100–200%, tray state sync, live drag resize) still pending owner check.
- Full `ChangesView` reconstruction, diff viewer (`R02`), Drafts (`R03`/`R04`), and dialogs remain deferred to Phase 4E–4H.
- Single JS chunk advisory (>500 kB) remains; lazy route/dialog splitting recommended in Phase 4E–4H.
- Remaining 83 Biome warnings live in unmigrated Phase 4E–4H files and `tests/templates.test.ts`.
