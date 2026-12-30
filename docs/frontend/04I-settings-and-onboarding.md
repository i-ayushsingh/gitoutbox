# Phase 4I — Settings, Onboarding, Command Palette & Defect Resolution

Status: Completed (`npm run check` passing, `browser mocked-IPC verified` for key screens; native WebView2 verification deferred).

## Phase 4I.0 — Defect Resolution

- **P0 single-draft scheduling crash (`ScheduleComposer.tsx`):** Opening `ScheduleComposer` with 1 draft previously threw `Cannot read properties of undefined (reading 'title')` on the first frame because `orderedDrafts` was only synced inside `useEffect`. Fixed by syncing `orderedDrafts` synchronously when `open` / `draftsIdentityKey` changes and rendering an actionable local error dialog if opened with zero drafts.
- **P1 narrow scheduling layout (`ScheduleComposer.tsx`):** Replaced `useRef` + `useEffect(..., [])` with a callback ref (`panelEl`) and added `narrow` (`< 780px`, tabbed), `medium` (`780–1039px`, 2-column), and `wide` (`>= 1040px`, 3-column) tiers so `860×760` never clips.
- **Future default windows (`scheduleUtils.ts`):** Added `computeDefaultScheduleAnchor` and `getDefaultMultiDayStartDate` so Multi-day starts tomorrow once today's `09:00–17:00` window has ended, with midnight/month/year/leap-day rollover handled.
- **Preview-to-persistence parity (`ScheduleComposer.tsx`):** Added `previewSignature` matching the exact current inputs and `orderedDrafts` ID order so `Confirm` is disabled whenever the preview is stale.
- **Delivery mode transparency (`ScheduleComposer.tsx`):** Explicitly states `Inherited from app default (Settings → Scheduling)` with a `Change in Settings` button that navigates to `Settings > Scheduling` without mutating global preferences.
- **Multi-day labels & Variable spacing copy (`ScheduleComposer.tsx`):** Added visible `Date`, `Start time`, `End time`, and `Drafts` labels; simplified Variable spacing copy with the layout seed tucked inside a collapsible `Spacing details` disclosure while keeping `Regenerate` visible.
- **Outbox selector consistency (`OutboxView.tsx`):** Extracted shared `getOutboxDayBounds`, `isItemInToday`, `isItemUpcoming`, and `isItemNeedsAttention` helpers with controlled-clock support.
- **Honest Push pending recovery (`DeliveryInspector.tsx`):** Stopped claiming `"No — push-only retry safe"` unconditionally on `PushPending` (since backend timeouts vs confirmed rejections share the same status). Now shows `"Unknown — verify remote or retry push"` and advises verifying remote state or retrying push without re-committing.
- **Status labels & Activity date-range filter:** Added `formatStatusLabel` (`PushPending` → `Push pending`, `push_failed` → `Push failed`, `commit_only` → `Commit only`, `push_at_end` → `Push at end`) across Outbox, Inspector, Calendar, List, Drafts, and Settings. Added date-range filtering (`All loaded dates`, `Today`, `Last 7 days`, `Last 30 days`, and `Custom range`) to `ActivityView.tsx` while keeping the 300-event scope explicit.
- **Missing surface token fix (`themes.css`, `styles.css`):** Visual screenshot QA caught that `--color-panel` and `--color-inspector` were undefined across themes (making `ScheduleComposer` single-draft side panel transparent!). Defined both aliases to `var(--color-surface)` in `themes.css` and `@theme` in `styles.css`, fixing `ScheduleComposer`, `ActivityView`, `ComposerDialog`, and `DraftsView`.

## Phase 4I.1–4I.4 — Settings, Time Format & Onboarding

- **Time format preference (`themeEngine.tsx`, `scheduleUtils.ts`):** Added `timeFormat: "system" | "12h" | "24h"` (`gitoutbox.time_format`) and appearance-only `resetAppearanceDefaults()` (never touches repos, drafts, or schedules). Applied across Outbox, Timeline, Calendar, List, DeliveryInspector, ScheduleComposer, DraftsView, ActivityView, and StatusBar.
- **Settings (`src/components/SettingsView.tsx`):** Reconstructed into a searchable desktop split layout with 11 real categories: `General`, `Appearance` (visual theme preview cards, density, text scale, motion, time format, appearance-only reset), `Repositories` (searchable list, add/open/explorer/copy/refresh/remove with working-tree preservation confirmation), `Git`, `Scheduling` (global delivery defaults, missed policy, live scheduler controls, retry info), `Notifications`, `Safety` (read-only mandatory invariants, no disable switches), `Keyboard shortcuts` (shared registry, searchable), `Data & storage`, `Diagnostics` (sanitized summary + Radix `Dialog` log viewer), and `About` (`v0.2.2`, MIT, manual release check, approved GitHub links).
- **Onboarding (`src/components/OnboardingFlow.tsx`):** Reconstructed into an optional 3-step flow (`Welcome` with theme picker, `Environment check` non-blocking on missing global identity, optional `First repository` native picker). Reopenable from Help and Settings.

## Phase 4I.5–4I.6 — Command Palette, Toasts & Legacy Cleanup

- **Command Palette (`src/components/layout/CommandPalette.tsx`):** Lightweight local `Ctrl+K` palette built on existing Radix `Dialog` (zero new dependencies), wired through `useShellShortcuts.ts` with editable/IME/modal guards.
- **Shared shortcuts registry (`src/features/shortcuts/shortcuts.ts`):** Single source of truth for `LeftRail`, `SettingsView`, and `CommandPalette`.
- **Feedback toasts (`src/components/ui/toast.tsx`):** Lightweight non-blocking toast stack for transient confirmations (`copied`, `saved`, `refreshed`), never replacing persistent critical warnings/errors.
- **Unused legacy modals removed:** Verified zero active imports across `src/` and `tests/`, then removed `src/components/BatchDraftDialog.tsx` and `src/components/TemplateEditorDialog.tsx` (eliminating 17 legacy Biome warnings).
