# GitOutbox Roadmap

GitOutbox is a local-first, Windows-first Git workflow and delivery manager under the MIT license.

> **Authoritative detailed roadmap:** See [docs/product/ROADMAP.md](docs/product/ROADMAP.md) (Phase 0–10 + `R01`–`R10` traceability) and [docs/product/GitOutbox-PRD.md](docs/product/GitOutbox-PRD.md).

## Current Release (`v0.2.2` + Phase 0.5 Stabilization on `next`)
- Multi-repository management, `porcelain=v2 -z` change detection (untracked, modified, deleted, renamed), draft groups, batch creation, message templates.
- Four scheduling modes (Exact, Interval, Window, Multi-day), even and seeded variable spacing, Shuffle, and four missed-run policies.
- Safety gates: exact-path literal staging, `--no-renames` index verification, pre-staged protection, branch check (`symbolic-ref`), unsafe-op detection, subprocess timeouts, credential redaction, and crash recovery.
- System tray, Windows notifications, Windows autostart toggle (Registry Run key), local SQLite persistence.

## Next Major Release (Planned — Version TBD)
- **Visual diff review & redesigned UI** with system/light/dark themes, offline fonts, WCAG AA contrast, and accessible keyboard-first navigation.
- **Immutable draft snapshots** so continuing to edit working-tree files never silently alters approved drafts.
- **Independent commit & push scheduling** (`commit now`, `commit later`, `commit now + push later`, schedule existing local commit).
- **Safe database upgrades** from `v0.2.2`, real-time UI sync, rotating local logs, and WebView2 CSP hardening.

## Future (Post-Desktop Maturity)
- Companion CLI and draft-only local MCP server for AI coding agents (disabled by default; user review required).
- Optional built-in AI (never required for core workflows).
- macOS and Linux support after Windows reliability is repeatable.
