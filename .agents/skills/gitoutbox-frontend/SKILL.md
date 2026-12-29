---
name: gitoutbox-frontend
description: >-
  React 19, TypeScript, Tailwind CSS v4, IPC, accessibility, state, and testing
  conventions for GitOutbox. Does not define the final Phase 3 design system.
---

# GitOutbox Frontend

## Activation Criteria
Activate when editing `src/`, `index.html`, `src/styles.css`, `tests/`, or frontend configs.

## Relevant Locations
- `src/app/App.tsx` — shell, navigation, repo state, global views
- `src/lib/ipc.ts` — typed `@tauri-apps/api` `invoke` wrappers
- `src/lib/selection.ts`, `src/lib/templates.ts`, `src/lib/brand.ts`
- `src/components/` — `ChangesView`, `DraftsView`, `ActivityView`, `RepoView`, `ScheduleComposer`, `SettingsView`, `OnboardingFlow`, `TemplatesView`, `ui.tsx`, `ErrorBoundary.tsx`
- `src/styles.css` — Tailwind v4 `@theme` tokens (`@source not "../docs";`)

## Required Prior Knowledge
- Stack: React `19.3.1`, TypeScript `7.0.2`, Vite `8.3.7`, Tailwind CSS `4`, Lucide React.
- Note: The **final visual identity and design system** (light/dark/system themes, offline fonts, WCAG AA token overhaul, modal primitives) belong to **Phase 3** — do not impose premature redesigns during unrelated fixes.
- Existing UI direction: quiet, compact, dark-first desktop utility (rows/separators over card-inside-card layouts, Lucide icons only, monospace only for paths/branches/hashes/commands).

## Procedure
1. Call Rust exclusively via `src/lib/ipc.ts` with argument names matching Rust `rename_all = "snake_case"`.
2. Guard async `useEffect` IPC calls with cancellation flags or request tokens; never trigger infinite retry loops on error.
3. Surface errors clearly instead of silently swallowing `.catch(() => {})` — especially for destructive actions, file assignment loading, and schedule previews.
4. Keep backend-durable preferences in SQLite (avoid `localStorage` drift).
5. Preserve keyboard focus visibility, add `aria-label` on icon-only buttons, and confirm destructive bulk actions.
6. Write targeted Vitest/RTL behavioral tests alongside UI bug fixes.

## Constraints
- No scheduler-critical Git execution in React.
- No global state library (Zustand/TanStack Query) or component library adoption until its approved phase.
- Preserve existing `Button`, `Badge`, `EmptyState`, and Tailwind v4 `@theme` tokens until Phase 3.

## Verification Commands
- `npm run check` (runs `typecheck`, `lint`, `format:check`, `test`, `build`)

## Common Mistakes
- Passing `item.scheduled_time || item.updated_at` to date grouping (hides `"Pending Schedule"`).
- Retaining hidden `selectedIds` across status-tab switches before bulk actions.
- Mapping `push_started`/`push_deferred`/`push_retry` to green `"Push Completed"`.

## Completion Checklist
- [ ] Loading, empty, and error states handled
- [ ] No silent `.catch()` hiding user-relevant failures
- [ ] `npm run check` passes
- [ ] No unrequested visual redesign
