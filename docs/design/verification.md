# Phase 4 verification and tools

Use the existing React, Tauri, Tailwind, Lucide, Biome and Vitest setup. Use the local GitOutbox frontend, safety and testing skills as applicable. Optional frontend-design or UI/UX Pro Max can critique a screen against this spec. Context7 is optional for version-specific questions. Use a browser with mocked IPC for layout checks. Playwright MCP is optional if existing browser tools suffice. Figma MCP only makes sense with a Figma source. No new tools are required to integrate these documents.

| Area | Evidence to capture |
|---|---|
| R01–R03 | Two repositories with disjoint selections. Inspect one file without adding it. Create single and batch drafts, change template, cancel and recover inputs. |
| R04–R05 | When available, preserve a reviewed file through later edits. Commit A, schedule A, add B, confirm only approved history reaches a disposable remote. |
| R06–R08 | Exercise all existing scheduling modes, pause, sleep, restart, push failure and unknown outcome. Confirm pending, committed and delivered remain distinguishable. |
| R09 | Test 800×560, 1024×700, 1280×800, 1440×900 and 1920×1080. Exercise both densities, 90/100/110/125% text, four theme choices and reduced motion. Check 60 and 165Hz where available. |
| R10 | Upgrade a disposable copy of legacy data. Preserve jobs and clearly label drafts without snapshots. |
| Accessibility | Keyboard-only draft and schedule, Escape and focus restoration, named controls, visible focus, screen-reader status, forced colors and measured text and component contrast. |
| Windows | Verify 100/125/150/175/200% scaling, tray, notifications, monitor changes, offline startup and window restoration in actual Tauri. |

Start at 1280×800 with a representative 28-file mixed change set and six scheduled drafts. Check narrowest width and largest text early. Use no personal repositories. Separate simulated, native and untested outcomes. Preserve existing tests. Compare npm run check with the reported Phase 2 baseline of 103 warnings. Prioritize modal and row semantics and explicit button types. Do not suppress lint rules to improve counts. Record evidence per migrated screen.
