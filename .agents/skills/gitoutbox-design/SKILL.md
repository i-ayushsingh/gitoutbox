---
name: gitoutbox-design
description: Apply the GitOutbox design system when creating or reviewing desktop layouts, navigation, themes, typography, shared controls, motion or accessibility.
---

# GitOutbox design

Read root AGENTS.md and docs/design/README.md. Load only the relevant section of screens.md, interaction.md, themes.json, contrast.md or verification.md in docs/design.

1. Identify the user task, existing behavior and relevant R01–R10 requirement. Check the GitOutbox frontend skill and use the safety skill for delivery operations.
2. Reuse semantic tokens (`themes.json`, 38 roles) and existing primitives with layered surface depth, restrained inner highlights, and subtle ambient accent lighting rather than flat uniform panels. Separate file inspection, selection, commit and push. Preserve keyboard paths and focus. Avoid empty panels and repeated primary actions.
3. Cover narrow widths, scaling, both densities, themes, reduced motion, empty and failure states. Apply contrast fallbacks. Avoid inactive future controls.
4. Run targeted behavioral tests and npm run check for implementation changes. Record what was exercised in browser mocks versus native Windows. Report any missing evidence.

Never infer delivery from an animation or local commit. Keep product direction in docs/product and visual details in docs/design. Do not copy full specs into agent rules.
