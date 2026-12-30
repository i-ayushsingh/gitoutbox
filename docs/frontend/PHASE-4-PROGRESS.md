# Phase 4 Progress — Frontend Modernization

- **Branch:** `next` (app version `0.2.2`, unchanged)
- **Baseline:** 0 Biome errors, 103 Biome warnings, 190 passing Rust tests, 3 legacy frontend test files, 3 Vitest test files, 0 npm vulnerabilities.
- **Current status:** Phase **4A–4E.7 complete**, **awaiting owner review** before Phase 4F.

| Subphase | Status | Summary | Doc |
| --- | --- | --- | --- |
| 4A — Foundation & Deps | Done | Verified stack, installed 7 exact compatible deps | [04A-foundation.md](04A-foundation.md) |
| 4B — Design System | Done | 4 themes, contrast fallbacks, Geist + JetBrains Mono, density/motion/text-scale, `BrandMark` | [04B-design-tokens.md](04B-design-tokens.md) |
| 4C — Component Library | Done | Accessible Radix + CVA primitives under `src/components/ui/` | [index.ts](../../src/components/ui/index.ts) |
| 4D — Application Shell | Done | Resizable/collapsible `LeftRail`, unified `OutboxView`, `StatusBar`, shortcuts | [04D-application-shell.md](04D-application-shell.md) |
| 4D.1–4D.4 — Visual Refinement | Done | 38-token layered depth, ambient wash, stronger typography, timeline spine, `DeliveryInspector` | [04D-visual-refinement.md](04D-visual-refinement.md) |
| 4D.5 & 4E.1–4E.6 — Explorer & Diff Viewer | Done | Refined shell + SVG workflow illustration, adaptive inspector, `ChangesView` tree/flat explorer, pure-std read-only `inspect_file_diff` backend, lazy-loaded zero-dep `DiffViewer`, 15 QA screenshots | [04E-diff-viewer.md](04E-diff-viewer.md) |
| 4E.7 — Independent Review & Polish | Done (pending review) | Fixed D1/D2/D4a/D4b/D5, adaptive filter dropdown, compact folder chains, split headers, 12/12 `diff_integration` + 21/21 Vitest tests, Outbox status audit, 5 updated QA screenshots | [04E7-verification.md](04E7-verification.md) |
| 4F — Drafts & Composers | Pending | Not started (next slice after owner review) | — |

## Resume Notes for Phase 4F

- Apply contained panel + floating inspector language to `DraftsView`, `ComposerDialog`, `BatchDraftDialog`, `EditDraftDialog`, and `ScheduleComposer`.
- Migrate remaining legacy modal `<div>` overlays and buttons to `src/components/ui/` primitives (clearing most of the remaining 82 Biome warnings).
- Keep `crates/gitoutbox-core` zero-dependency and preserve all Git safety invariants.
