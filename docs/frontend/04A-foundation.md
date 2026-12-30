# Phase 4A — Frontend Foundation & Dependency Decisions

## Verified Environment

- Node `v22.14.0`, npm `10.9.2`
- React `19.3.1`, TypeScript `7.0.2`, Vite `8.3.7`, Tailwind CSS `4`, Biome `2.6.12`, Vitest `5.1.2`
- `crates/gitoutbox-core` remains zero-dependency (untouched).

## Installed Dependencies (`--save-exact`)

| Package | Version | Justification |
| --- | --- | --- |
| `@fontsource-variable/geist` | `6.0.1` | Locally bundled Geist Sans variable font (offline, zero CDN requests) |
| `@fontsource-variable/jetbrains-mono` | `6.0.1` | Locally bundled JetBrains Mono variable font for paths, branches, hashes, times |
| `clsx` | `2.1.1` | Conditional class composition helper in `src/lib/utils.ts` |
| `tailwind-merge` | `3.7.3` | Conflict-free Tailwind CSS 4 utility merging in `cn()` |
| `class-variance-authority` | `0.7.1` | Typed variant matrices for `Button` and `Badge` |
| `radix-ui` | `1.10.1` | Unified React 19–compatible accessible primitives (Dialog, AlertDialog, DropdownMenu, ContextMenu, Popover, Select, Switch, Checkbox, Tabs, Tooltip, Separator) |
| `react-resizable-panels` | `4.28.2` | Keyboard- and pointer-accessible resizable sidebar splitter (`Group`/`Panel`/`Separator` v4 API) |

- Installed with zero `--force` / `--legacy-peer-deps` flags and **0 vulnerabilities** (`npm audit` and `npm audit --omit=dev`).
- Verified `react-resizable-panels` v4 and `radix-ui` unified namespace import syntax via Context7 MCP before implementation.

## Deferred Dependencies

- `motion` (`15.0.3`): Deferred until coordinated queue/list reorder animations are needed (Phase 4F/4G). Phase 4A–4D uses lightweight CSS transitions per [docs/design/interaction.md](../design/interaction.md).
- TanStack Query, Zustand, Monaco, `dnd-kit`, Pierre Diffs, Storybook: Deferred per phase plan.

## Bundle Impact (`vite build`)

| Asset | Baseline | Phase 4A–4D | Delta |
| --- | --- | --- | --- |
| `index.html` | `0.56 kB` (`0.36 kB` gzip) | `2.32 kB` (`0.90 kB` gzip) | `+1.76 kB` (pre-paint theme script) |
| CSS | `32.64 kB` (`6.59 kB` gzip) | `70.03 kB` (`14.64 kB` gzip) | `+37.39 kB` (`+8.05 kB` gzip) |
| JS | `380.03 kB` (`104.07 kB` gzip) | `681.89 kB` (`195.39 kB` gzip) | `+301.86 kB` (`+91.32 kB` gzip) |
| Local fonts (WOFF2) | — | Geist Latin `29.83 kB`, JetBrains Mono Latin `39.54 kB` (+ subsets) | Offline font bundle |

Vite reports a >500 kB single-chunk advisory for `index-*.js`. Lazy-loading `SettingsView` and heavy dialogs is a recommended follow-up during Phase 4E–4H.
