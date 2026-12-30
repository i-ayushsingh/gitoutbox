# Phase 4B — Design System Foundation

Authoritative spec: [docs/design/README.md](../design/README.md), [themes.json](../design/themes.json), [contrast.md](../design/contrast.md), [interaction.md](../design/interaction.md).

## Structure

- `src/design-system/tokens/themes.css` — All **35 semantic token roles** for `graphite` (default), `oled`, and `light`, plus legacy aliases (`--color-bg`, `--color-surface-2`, `--color-muted`, `--color-faint`, `--color-accent-fg`, `--color-ok`, `--color-warn`, `--color-danger`) so unmigrated views automatically follow all four theme choices.
- `src/design-system/themes/themeEngine.tsx` — `AppearanceProvider` + `useAppearance()` managing:
  - Themes: `graphite`, `oled`, `light`, `system` (dark OS maps to `graphite`, light to `light`).
  - Density: `comfortable` (default), `compact`.
  - Motion: `system` (follows `prefers-reduced-motion`), `full`, `reduced`, `off`.
  - Text scale: `90`, `100` (default), `110`, `125`.
  - Persistence via `localStorage` (`gitoutbox.theme`, `gitoutbox.density`, `gitoutbox.motion`, `gitoutbox.text_scale`) with pre-paint bootstrap in `index.html` to eliminate theme flash.
  - Native `color-scheme` and `.dark` class synchronization; portals inherit theme attributes directly from `<html>`.
- `src/design-system/typography/` — Local variable font imports (`Geist Variable`, `JetBrains Mono Variable`) and [FONT_LICENSES.md](../../src/design-system/typography/FONT_LICENSES.md) (SIL OFL 1.1).
- `src/design-system/motion/index.ts` — Duration and easing constants aligned with `interaction.md`.
- `src/design-system/icons/BrandMark.tsx` — Renders `assets/brand/v2/dark.svg` on dark themes and `light.svg` on Light, paired with live `Geist Sans 600` wordmark when expanded (symbol-only when collapsed). Production executable/installer/tray icons were not modified.

## Contrast Fallbacks & High Contrast

CSS helper tokens and classes encode the fallbacks measured in `contrast.md`:
- `graphite`: `tertiary` on `active` → `text`; `line-number` on `diff-add` → `text`.
- `oled`: `tertiary` on `selected` → `text`; `line-number` on `diff-add` → `text`.
- `light`: `tertiary` on `active` → `text`; `warning` on `active` → `text`; `line-number` on `diff-remove` → `text`.
- `@media (forced-colors: active)` enforces visible `Highlight` focus outlines and active borders.

## Appearance Controls

Implemented in `Settings > Appearance` (`src/components/SettingsView.tsx`), wired directly to `useAppearance()`.
