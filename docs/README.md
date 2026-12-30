# GitOutbox Documentation Index

Central navigation hub for product direction, architecture, engineering, safety, and historical records.

---

## Product & Roadmap
- [Product Requirements (PRD)](product/GitOutbox-PRD.md) — approved Phase 1 direction & `R01`–`R10`
- [Confirmed Product Decisions](product/DECISIONS.md) — 7 authoritative decisions
- [Master Modernization Roadmap](product/ROADMAP.md) — Phase 0–10 + `R01`–`R10` traceability
- [Public Roadmap](../ROADMAP.md) — concise public overview
- [Changelog](../CHANGELOG.md) — release history

## Design System (Phase 3J — Target Spec)
- [Design System](design/README.md) — brand, semantic color tokens, type, icons, geometry
- [Themes Reference](design/themes.json) · [Measured Contrast](design/contrast.md)
- [Screens & Journeys](design/screens.md) · [Components & Motion](design/interaction.md)
- [Phase 4 Verification](design/verification.md)

## Architecture & Core Systems
- [Architecture](architecture.md) — layers, workspace layout, IPC, SQLite schema, diagram
- [Git Safety Contract](git-safety.md) — invariants, fingerprints, exact staging, preflights
- [Execution Engine](execution.md) — worker loop, state machine, retries, crash recovery
- [Scheduler & Spacing Engine](scheduler.md) — Exact, Interval, Window, Multi-day, Shuffle

## Development, Testing & Release
- [Contributing Guide](../CONTRIBUTING.md) — setup, standards, PR guidelines
- [Build & Packaging Guide](build.md) — verified Windows MSVC setup & Tauri installers
- [Testing Strategy](testing.md) — layered unit, disposable repo, Vitest/RTL & desktop E2E
- [AI-Assisted Development](engineering/ai-development.md) — agents, skills, MCP readiness
- [Windows SmartScreen Guide](SMARTSCREEN_GUIDE.md) — unsigned binary first-launch guide
- [Demo Data Generator](../tools/demo-data/README.md) — isolated QA/dev database seeding

## Support & Governance
- [FAQ & Troubleshooting](faq.md)
- [Support](../SUPPORT.md)
- [Security Policy](../SECURITY.md)
- [Code of Conduct](../CODE_OF_CONDUCT.md)

## Historical Records *(Preserved As-Is)*
- **Phase 0 Audit:** [Executive Summary](audit/00-executive-summary.md) (`docs/audit/00–10`)
- **Phase 0.5 Stabilization:** [Progress](stabilization/PROGRESS.md) & [Final Verification](stabilization/08-final-verification.md) (`docs/stabilization/00–08`)
- **Phase 2 Engineering Foundation:** [Progress](engineering/PHASE-2-PROGRESS.md)
- **Phase 4 Frontend Reconstruction:** [Final Report](frontend/PHASE-4-FINAL-REPORT.md) · [Progress](frontend/PHASE-4-PROGRESS.md) · [4I Settings & Onboarding](frontend/04I-settings-and-onboarding.md) · [4J Verification](frontend/04J-frontend-verification.md)
