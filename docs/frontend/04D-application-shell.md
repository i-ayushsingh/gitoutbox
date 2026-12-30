# Phase 4D — Application Shell & Navigation

## Architecture

- `src/app/App.tsx` — Shell container with `ResizableGroup` splitter (`resizeTargetMinimumSize={{ coarse: 12, fine: 6 }}`), responsive `< 900px` temporary overlay drawer, accessible Radix `AlertDialog` for repository removal, paused recovery banner, error/notice banners, and existing view wiring.
- `src/components/layout/LeftRail.tsx` — Replaces old `src/components/LeftRail.tsx`.
  - Default `232px`, range `192–320px`, collapsed `52px`, double-click splitter resets to `232px`.
  - Persists width (`gitoutbox.sidebar_width`) and collapse state (`gitoutbox.sidebar_collapsed`).
  - Approved `BrandMark` header; permanent `v0.2.2` pill removed from sidebar (retained in `Settings > About`).
  - Primary nav: **Outbox** (`Inbox`), **Activity** (`History`), **Templates** (`Files`).
  - Searchable repository list with pending/attention badges and Radix `ContextMenu` + `DropdownMenu` actions (`Open in Explorer`, `Copy path` with 1.5s feedback, `Refresh status`, `Remove repository`).
  - Bottom utilities: `Add repository`, `Help` popover (keyboard shortcuts), `Settings` (`Settings2`). Scheduler toggle lives exclusively in `StatusBar` to avoid duplication.
- `src/components/layout/OutboxView.tsx` — Unifies former `Today` and `All Queues` into one **Outbox** destination with functional tabs (`All active`, `Today`, `Upcoming`, `Needs attention`), search, refresh, day-grouped rows, single-line `tabular-nums` timestamp column (`w-[96px]`), vertically aligned status column (`w-[88px]`), and click-to-open repository. Persisted `last_view` values `"today"` and `"queues"` migrate cleanly to `"outbox"`.
- `src/components/layout/StatusBar.tsx` — 26px persistent bottom bar showing real scheduler running/paused toggle (`getSchedulerPaused`/`setSchedulerPaused`), attention count trigger, active repository + branch (`mono`), pending count, and next scheduled local time.
- `src/components/layout/useShellShortcuts.ts` — `Ctrl+B` (toggle sidebar), `Ctrl+,` (Settings), `Ctrl+1/2/3` (Outbox/Activity/Templates), `Ctrl+F` (contextual search), `Escape` (overlay close via Radix). Guards IME composition, active dialogs, and editable inputs.
- `src/components/RepoView.tsx` — Compact repo/branch header bar, `Changes` / `Drafts` tabs, `onBranchChange` prop for `StatusBar`, and contextual selection inspector that yields space when no files are selected.

## Limitations & Handoff to Phase 4E

- `ChangesView` still renders its own secondary repo/branch header inside `RepoView`; Phase 4E should merge it cleanly while reconstructing the Changes view and adding file inspection separation (`R02`).
- Unmigrated views (`ChangesView`, `DraftsView`, `ActivityView`, `TemplatesView`, dialogs) inherit theme tokens via legacy aliases and retain the remaining 84 Biome warnings.
