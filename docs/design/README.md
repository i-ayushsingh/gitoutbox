# GitOutbox design system

Phase 3J + 4D.1 refinement · Windows first · Approved direction through 3I, visually refined in Phase 4D.1–4D.4 (pending owner approval)

## Product and scope

Make the reviewed content, local commit and remote publication easy to distinguish. Preserve all seven product decisions in ../product/DECISIONS.md and trace changes against R01–R10 in ../product/GitOutbox-PRD.md. This specification describes the target interface. Ship controls only with functioning actions. Keep all existing workflows reachable while migrating. No account, remote fonts or telemetry.

The original interface stretched filenames across a whole workspace, repeated actions on every draft and kept showing instructions to switch to Drafts inside Drafts. Replace those patterns with file review, contextual actions and an inspector that yields space when empty. Keep search, change filters, templates, scheduling previews and native tray controls.

## Brand

Use the open-bottom enclosure and centered periwinkle square. See ../../assets/brand/v2. Use dark.svg on dark backgrounds, light.svg on light backgrounds, and black.svg or white.svg for single-color output. Keep proportions and clear space of at least half the center square on each side in layouts. Never stretch, glow or add a gradient. Use GitOutbox in a single foreground color, Geist Sans 600, beside the mark. Working tagline “Prepare. Organize. Deliver.” belongs in onboarding and communications. The wordmark is live type until final vector lockups are approved. Do not bake the tagline into the icon.

Use the full lockup in expanded navigation and onboarding, symbol alone when collapsed. Check 16/24/32 px exports on Windows light and dark taskbars. ICOs are candidates for Phase 9. Keep current installer and executable assets until native checks pass.

## Color

[Theme values](themes.json) · [Measured contrast](contrast.md)

Default Graphite (`#0B0C0E` canvas, `#121316` navigation, `#16171B` secondary navigation, `#101114` workspace, `#191A1E` panel surface, `#202126` elevated, `#26272D` control, `#2C2E35` hover, `#30323B` active, `#637BFF` brand). Offer OLED, Light and System. System follows Windows light or dark, mapping dark to Graphite. Persist explicit choice. `themes.json` defines 38 semantic token roles per theme. Pair tonal surface steps with 1px hairline borders, restrained inner top highlights, soft elevated shadows, and a subtle periwinkle ambient wash in the navigation header. Avoid heavy glassmorphism, neon glow, or nested decorative cards. Focus is immediate with a visible offset against its surrounding surface.

For normal text use at least 4.5:1 and essential UI indicators and large text at least 3:1. To avoid the failures in the measurements, use primary text for tertiary content on selected, hover and active backgrounds, primary text for line numbers on tinted rows and light-theme warning labels on active rows. Keep the semantic icon. Check all rendered pairs, including transparent layers and forced colors. Disabled styling is reserved for genuinely inactive actions.

| Git state | Role and marker |
|---|---|
| Added / modified / deleted | success A / warning M / error D |
| Renamed / copied | info R / processing C |
| Untracked / conflicted / ignored | untracked U / conflict ! / neutral dash |

Always pair color with a label or symbol. Draft uses neutral file, scheduled accent clock, validating and executing processing spinner, local commit teal commit, push pending info upload, delivered success check, paused warning pause, blocked conflict alert, failure error cross, unknown warning question, cancelled and skipped neutral with separate labels. Distinguish local commit from publication even when collapsed.

## Type and icons

Bundle local WOFF2 fonts with licensing notices in Phase 4. Geist Sans falls back to Segoe UI Variable and sans-serif. JetBrains Mono falls back to Cascadia Mono and monospace. Use mono for code, branches, hashes, paths, template variables and diagnostics. Commit subjects use sans. Use tabular numerals for times, counts and durations. Retain the filename when shortening paths. Provide full path and copy actions on focus as well as hover. Expand ambiguous hashes and copy full IDs.

| Role | Size / line px | Weight |
|---|---|---|
| Display / page | 28/36 · 26/34 | 600 |
| Workspace / dialog / section | 24/32 · 20/28 · 18/26 | 600 |
| Brand wordmark | 17/24 | 600 |
| Body | 14/21 | 400 or 500 |
| Navigation | 14/20 | 500 |
| Buttons / label | 13/20 · 13/18 | 500 |
| Secondary / metadata / tooltip | 13/19 · 12/18 | 400 |
| Caption | 11/16 | 500 |
| Technical / code | 13–14/21 | 400 |

Reserve 700 for exceptional emphasis. Use Lucide outline icons. Metadata 12px, compact actions 14, buttons and files 16, sidebar 17, dialog actions 18, section illustrations 24, empty states 32–40. Stroke 1.75 except 1.5 for files and illustrations. Provide accessible names and generous hit areas. Hide decorative SVGs from assistive technology. Use restrained file-type symbols with a generic fallback. Prefer Inbox, History, Files, FolderGit2 and Settings2 for main navigation. Verify exports before adopting.

## Geometry

Use the spacing scale 0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 px. Use 1px single dividers. Phase 4D.1 radii: 4 for indicators, 6 for badges, 8 for small controls, 10 for menus, 12 for workspace panels, 14 for inspectors, 16 for dialogs/overlays and full for switches. Reserve subtle shadows and inner top highlights for contained/floating surfaces. Avoid nested decorative cards.

| Region | Default px | Range px |
|---|---:|---|
| Title if custom | 36 | 32–40 |
| Sidebar | 232 | 192–320 or 52 collapsed |
| Workspace heading | 52 | 44–56 |
| Tabs | 40 | 36–44 |
| File explorer | 280 | 200–420 |
| Inspector | 340 | 280–480 |
| Status | 26 | 24–32 |

Initial window 1280×800, minimum target 800×560 logical px. Fit the available work area. Restore bounds safely after monitor changes. Below 900 show one primary pane, 900–1099 use a rail and overlay inspector, 1100–1279 narrow secondary panes, 1280–1599 use flexible panes, 1600+ show relevant panels. Preserve usable diff width by collapsing secondary panes before clipping content. At 1440 the nominal diff is 588px before dividers, or 928px with the composer closed. Use unified diff when split becomes unreadable.

| Control | Comfortable / compact px |
|---|---|
| Sidebar / file rows | 36/30 · 32/26 |
| Outbox / table rows | 44/34 · 40/32 |
| Button / input | 34/30 · 36/32 |
| Toolbar / tabs | 44/36 · 40/34 |

Comfortable is default. Density controls toolbar height, resolving the earlier 40px general estimate. Treat heights as minimums when content scales. Panels scroll independently. Keep headers and primary actions reachable. Confine horizontal scrolling to content such as code. Splitters support pointer drag, keyboard adjustment, double-click reset and persisted dimensions. Focus mode hides secondary panels temporarily.

## Read next

- [Screens and journeys](screens.md)
- [Components and behavior](interaction.md)
- [Verification and tool choices](verification.md)
