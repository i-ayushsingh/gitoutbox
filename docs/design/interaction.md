# Components and motion

## Component contracts

Build reusable controls only when a workflow needs them. Keep primitives in components/ui, shell and splitters in components/layout, shared Git and status displays in components/shared and workflow-specific behavior in features. Prefer native HTML controls where sufficient. Evaluate Radix and selected shadcn foundations for accessible behavior. Customize using semantic tokens. Introduce CVA, clsx and tailwind-merge only where variants need them. Verify compatibility before installation.

- Buttons support primary, secondary, outline, ghost, destructive, link and icon styles. Use one primary action per group. XS, small, default and large heights are 24, 28, 34 and 40px with horizontal padding 8, 10, 14 and 18px and icons 12, 14, 16 and 18px. Compact default height is 30. Set button type explicitly. Support hover, pressed, focus, disabled and loading without width jumps.
- Inputs keep visible labels and associated errors. Preserve values after failure. Support auto-growing textarea, indeterminate checkbox, radio groups, immediate preference switches, typeahead select, searchable combo, removable multi-select, constrained number input, manual date/time entry, segmented views, clearable search and native pickers.
- Lists share selection, navigation, empty states and row actions. Use stable IDs. Support shift range, Ctrl toggle, keyboard selection and a visible alternative to context menus. Separate selection from execution.
- Match body skeleton to initial content. Refresh in place. Distinguish empty, filtered empty, stale, partial failure, offline, read-only, permission required and error states. Empty content max 360px with 18px heading, 14px explanation, 12px gaps and 20px before the action.
- Use modal dialogs for focused workflows and alert dialogs for destructive confirmation. Name dialogs, set initial focus, contain it and return it after close. Escape dismisses where safe. Protect unsaved work. Popovers and menus should not trap focus like modals. Tooltips supplement accessible names.
- Target dialog widths in px are confirmation 400, simple input 420, repository 520, template 600, quick schedule 360, advanced 840–960, batch 900–1100, palette 640 and onboarding 680–800. Clamp to viewport. Keep actions reachable with a scrollable body. Switch to a full workspace when necessary.

## Motion

Use CSS for simple transitions and keyframes. Evaluate Motion for coordinated layout and exits. Prefer opacity and transforms, avoid animating entire lists and suspend nonessential work when minimized. No decorative loops. Duration tokens in ms are 0, 75, 100, 150, 180, 220, 280 and 320. Component timings below are permitted refinements.

| Curve | CSS |
|---|---|
| Standard | cubic-bezier(0.2,0,0,1) |
| Enter | cubic-bezier(0.16,1,0.3,1) |
| Exit | cubic-bezier(0.4,0,1,1) |
| Smooth | cubic-bezier(0.4,0,0.2,1) |
| Progress | linear |

| Interaction | Response |
|---|---|
| Button | Hover 100ms, press 75, release 100. Immediate focus. |
| Menu | Enter 140ms, exit 100. Move 3–4px and scale 0.98 to 1 from trigger. |
| Dialog | Enter 180ms, exit 130. Move 6px and scale 0.985 to 1. Dim backdrop without blur. |
| Sidebar | 200ms with fixed icon alignment and fading labels. |
| Inspector | Open 180–220ms, close 140–180. Skip repeated animation during file navigation. |
| Tabs | Indicator 150ms. Content responds immediately and retains scroll context. |
| Tooltip | Delay 450ms, nearby 100. Enter 100, exit 75. |
| Drafts and jobs | Emphasize a new row or changed time briefly. Show a check only after backend confirmation. |

Motion defaults to System. Full, Reduced and Off are explicit choices. Reduced removes movement and scaling. Off removes transition delays. Preserve progress and status text in every mode. Do not delay actions for animation.

## Feedback and input

Copy confirmation lasts 1.5s inline. Draft feedback may use a 3s toast. Scheduling and confirmed execution may use 4s notifications. Avoid duplicate foreground and desktop notifications. Keep validation inline, failures in Activity and uncertain outcomes persistent until reconciled. Announce meaningful status changes without repeatedly reading time counters.

Proposed Windows shortcuts are Ctrl+K palette, Ctrl+1/2/3 Outbox/Activity/Templates, Ctrl+N draft, Ctrl+Shift+N batch, Ctrl+O add repository, Ctrl+S save draft, Ctrl+F search, Ctrl+B sidebar, Ctrl+Shift+B inspector, Ctrl+, preferences, Ctrl+R refresh, Ctrl+A eligible selection and F1 help. Arrows navigate rows, Space toggles, Enter opens, Escape closes, Tab and Shift+Tab traverse. Scope shortcuts to supported actions. Respect typing, IME, native selection, modal priority and WebView2 reservations. Never bind unconfirmed publication.

For future drag operations evaluate dnd-kit. Show a handle on focus or hover, valid drop regions and insertion line. Explain blocked moves. Escape cancels. Provide keyboard and menu alternatives. Reordering approved work requires review when it changes execution.
