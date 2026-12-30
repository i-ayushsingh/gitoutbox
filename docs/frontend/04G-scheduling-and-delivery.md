# Phase 4G — Scheduling, Delivery Management, Calendar & List

- **Branch:** `next` (app version `0.2.2`, MIT license, zero-dependency `crates/gitoutbox-core`)
- **Status:** Complete (Phase 4G.1–4G.6) — ready for owner review before Phase 4I
- **Backend / dependency changes:** None (`0` new npm/Rust dependencies; zero backend changes needed — `api.computeSchedule`, `schedule_items`, and `reschedule_item` already provide authoritative calculation and atomic persistence)

## 1. Scheduling Capability Map (4G.1)
- **Authoritative calculation:** `api.computeSchedule` delegates directly to Rust `gitoutbox_core::scheduler` (zero drift between preview and persisted timestamps).
- **Modes preserved:** `exact`, `interval`, `window`, `multiday`.
- **Distribution:** `even` and deterministic seeded `variable` (explicit `Regenerate` button; seed never silently changes).
- **Ordering:** Manual Move up/down, Reset, and deterministic seeded `Shuffle` (preview and submission share the exact `orderedDrafts` array).
- **Delivery modes preserved:** `commit_only`, `commit_and_push`, `push_at_end` (with honest explanation that `push_at_end` may push other outgoing commits on the branch).
- **Safety:** `update_queue_item_full_checked` (Phase 4F.8) preserves stored fingerprints on message-only edits and requires explicit confirmation for membership changes on `Scheduled` items.

## 2. Implemented Features
- **Shared utilities (`src/features/scheduling/scheduleUtils.ts`):** Strict local-time parsing (rejects overflow dates like Feb 30; handles leap years), timezone label, convenience presets (`In 15 min`, `In 30 min`, `In 1 hour`, `Tomorrow 9:00`), duration formatting, 42-cell month grid, 7-day week array, and deterministic seeded shuffle.
- **Individual & Multi-Draft Scheduler (`src/components/ScheduleComposer.tsx`):**
  - Single draft / reschedule: contextual right-side slide-over panel with convenience presets, local timezone disclosure, live summary, dirty confirmation, and duplicate-submit guard.
  - Multi-draft: dedicated 3-region planning workspace (`Drafts & ordering`, `Configuration`, `Live delivery preview`) switching to tabbed panes on narrow widths (`< 920px`).
  - Stale-response protection via monotonic `reqIdRef`.
  - Fixed midnight-rollover default bug caught by Vitest: when opening after 10 PM, `windowEnd` clamps to `"23:59"` on `windowDate` instead of wrapping to `01:xx` next day.
- **Outbox Timeline, Calendar & List (`src/components/layout/OutboxView.tsx`, `src/features/outbox/OutboxCalendarAndList.tsx`):**
  - Persisted `Timeline | Calendar | List` switcher (`gitoutbox.outbox_view`) sharing the exact filtered dataset, selection, and `DeliveryInspector`.
  - Lazy-loaded `OutboxCalendarAndList` chunk (`11.41 kB` / `2.94 kB` gz): Month & Week views, `Prev` / `Today` / `Next`, overflow `+N more`, and sortable compact List (explicitly notes sorting does not alter execution order).
- **Recovery Inspector (`src/components/layout/DeliveryInspector.tsx`):** Structured recovery panel for `Paused` / `PushPending` / error items showing **Commit created**, **Pushed to remote**, and **Safe next step** (prevents duplicate commit routing when `commit_hash` already exists).

## 3. Limitations & Deferred Work
- No recurring scheduling engine, working-day exclusion, multiple daily windows, independent push-later, or timezone/DST overhaul (deferred to Phase 5/6).
- Local desktop scheduler executes only while GitOutbox is running and the computer is awake.
- Native WebView2 runtime verification remains manual.
