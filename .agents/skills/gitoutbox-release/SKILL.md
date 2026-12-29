---
name: gitoutbox-release
description: >-
  Release readiness, version parity, Windows packaging prerequisites, changelog,
  artifact verification, and SmartScreen/signing checklist for GitOutbox.
---

# GitOutbox Release

## Activation Criteria
Activate when preparing a release checklist, updating versions, checking Windows installer builds, or reviewing release readiness. Do **not** execute or publish a release without explicit user approval.

## Relevant Locations
- Version files: `package.json`, `src-tauri/Cargo.toml`, `crates/gitoutbox-core/Cargo.toml`, `src-tauri/tauri.conf.json`, `src/components/LeftRail.tsx`, `src/components/SettingsView.tsx`
- `CHANGELOG.md`
- `docs/build.md`, `docs/SMARTSCREEN_GUIDE.md`
- `.github/workflows/ci.yml`

## Required Prior Knowledge
- Windows build prerequisites: Node.js `v20+`/`v22+`, Rust (`stable-x86_64-pc-windows-msvc`), VS 2022 Build Tools (`VCTools` + Windows SDK `10.0.26100.0`), WiX Toolset (auto-fetched by Tauri for MSI).
- Current binaries are **unsigned** — Windows SmartScreen displays an unrecognized-app prompt (documented in `docs/SMARTSCREEN_GUIDE.md`).

## Release Checklist
1. **Version parity:** Verify all 6 version references match the target semver tag (`vX.Y.Z`), plus `Cargo.lock`/`package-lock.json`.
2. **Changelog:** Move `## Unreleased` entries into `## [X.Y.Z] - YYYY-MM-DD` in `CHANGELOG.md`.
3. **Automated gates:** Confirm `npm run check`, `npm audit --omit=dev`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets --no-deps`, and `cargo test --workspace --no-fail-fast` pass.
4. **Windows packaging:** Run `npx tauri build` on Windows MSVC; verify MSI and NSIS artifacts exist under `src-tauri/target/release/bundle/`.
5. **Artifact & checksums:** Record SHA-256 checksums for installers.
6. **Manual desktop smoke check (`runtime-verified`):** Fresh install, upgrade over previous version DB, onboarding, tray close/minimize/pause/quit warning, notification delivery, Explorer open, scaling (100/125/150/200%), uninstall.
7. **Known limitations:** Document unsigned binary/SmartScreen status, Windows-only scope, and any unresolved issues honestly.

## Constraints
- Never publish tags/releases automatically or without explicit authorization.
- Never claim production readiness from unit tests alone.

## Verification Commands
- `npm run check`
- `cargo test --workspace --no-fail-fast`
- `npx tauri build` *(only when explicitly building release installers)*

## Common Mistakes
- Forgetting to tag the release commit (e.g. `v0.2.2` had a release commit without a local tag).
- Leaving stale version strings in `LeftRail.tsx` or `SettingsView.tsx` (breaks update check comparison).
- Shipping without testing DB upgrade over the prior release schema.

## Completion Checklist
- [ ] Version parity verified across all 6 files
- [ ] Automated gates green
- [ ] Manual desktop smoke checklist documented
- [ ] Signing/SmartScreen & known limitations noted
