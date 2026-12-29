# GitOutbox — Confirmed Product Decisions

**Source:** [GitOutbox-PRD.md](GitOutbox-PRD.md) (Phase 1 · 29 December 2026)  
**Status:** Authoritative for all subsequent modernization phases (Phase 2–10).

---

## Seven Confirmed Decisions

| # | Area | Confirmed Decision | Implications |
|---|---|---|---|
| 1 | **Scope** | Focused Git workflow and delivery manager | Keep the user's editor, terminal, and coding agent. Leave branch creation, merging, rebasing, conflict editing, and PR management to existing tools. |
| 2 | **Scheduling** | Preserve and improve every existing scheduling mode | Retain Exact time, Fixed interval, Daily active windows, and Multi-day distribution (even & seeded variable spacing + Shuffle), individual pushes, push-at-end batches, and all four missed-run policies. Frame variable spacing strictly around visible delivery times and user control — never as simulating human activity (`PROD-01`). |
| 3 | **AI** | External agents through CLI and MCP first, optional built-in AI later | Start with draft-only local MCP/CLI writes disabled by default; require human review before execution. The full desktop workflow must remain usable without AI. |
| 4 | **Privacy** | Fully local, offline-capable, no GitOutbox account or cloud sync | No telemetry, no source uploads, no credential collection. Remote Git operations are limited to user-authorized destinations. |
| 5 | **Platforms** | Windows first, macOS and Linux after maturity | Prioritize Windows desktop reliability, WebView2 policy, scaling (100–200%), and installer/upgrade verification before cross-platform expansion. |
| 6 | **Next major release** | Core workflows, complete redesign and safety improvements | Target `R01`–`R10`, full visual redesign, immutable draft snapshots, independent commit/push scheduling, and safe crash/upgrade recovery. Version number TBD. |
| 7 | **License** | Entire project remains open source under MIT | Keep all core, desktop, and future CLI/MCP components under the MIT license. |

---

## Open Decisions (Deferred to Assigned Phases)

Per [GitOutbox-PRD.md §10](GitOutbox-PRD.md):
- **Phase 3:** Validate the workspace layout with real mixed-change examples.
- **Phase 5:** Compare immutable snapshot storage strategies, retention defaults, and handling for symlinks, Git LFS, file modes, and large binaries (unsupported cases must be visible before scheduling).
- **Phase 8:** Document supported Windows versions and reference hardware; assign the next release version after scope and compatibility review.
