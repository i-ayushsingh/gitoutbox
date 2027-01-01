# Development Guide

Everything needed to build, understand, test, and package GitOutbox from source.

## Prerequisites

- **Node.js** `22+` (`npm` `10+`)
- **Rust** stable (`x86_64-pc-windows-msvc` for Windows packaging)
- **Visual Studio Build Tools 2022** (`VCTools` C++ workload + Windows SDK)
- **Git** `2.25+` on `PATH`

## Architecture Overview

GitOutbox is a three-layer desktop application:

```text
src/                     React 19 + TypeScript + Tailwind CSS v4 (presentation & interaction only)
  ├── app/               Main app shell, state wiring, global views
  ├── components/        Repo, Changes, Drafts, Outbox, Activity, Templates, Settings, Onboarding
  ├── design-system/     Theme engine (Graphite / OLED / Light / System), icons, tokens
  ├── features/          Delivery workflows, diff viewer, scheduling helpers
  └── lib/               Typed Tauri IPC client, selection, templates

src-tauri/               Tauri 2 + Rust + rusqlite (bundled SQLite WAL) + Tokio
  ├── src/commands/      Domain IPC handlers (repo, diff, drafts, scheduling, delivery, recurrence, diagnostics, system)
  ├── src/db/            Modular SQLite layer & atomic migrations (Schema V10)
  ├── src/execution.rs   Execution engine, staging verification, crash recovery
  ├── src/snapshot_store.rs  Content-addressed immutable draft snapshots
  ├── src/scheduler_runtime.rs  Clock drift / sleep-wake detection & recurrence materialization
  ├── src/logging.rs     5 × 2 MB rotating redacted file logger & diagnostics export
  ├── src/events.rs      Typed Tauri backend events
  ├── src/sandbox.rs     Compile-gated isolated QA sandbox (`test-isolation` / `qa-native`)
  └── src/validation.rs  Centralized IPC input, URL, OID, and export-path validation

crates/gitoutbox-core/   Zero-dependency pure-std Rust library
  └── src/               Git CLI wrappers, porcelain=v2 -z parsing, diff engine, push safety, scheduler math, templates
```

## Running Locally

```powershell
npm ci
npx tauri dev
```

## Automated Checks & Testing

All tests use disposable temporary repositories and SQLite databases—never personal repos or `%APPDATA%\app.gitoutbox.desktop\`.

```powershell
# Frontend (typecheck, Biome lint/format, Vitest + legacy TS suites, Vite build)
npm run check
npm audit --omit=dev

# Rust workspace (format, strict Clippy, unit & integration tests)
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --no-deps -- -D warnings
cargo test --workspace --no-fail-fast

# Repository hygiene check
powershell -ExecutionPolicy Bypass -File tools/repo-hygiene-check.ps1
```

### Isolated Native QA Builds

Native QA artifacts are strictly isolated in `target/qa-native/` with `--features qa-native`, which **requires** a validated `GITOUTBOX_TEST_APP_DATA_DIR` on every launch and aborts before accessing production storage:

```powershell
npm run qa:native:build
npm run qa:native
```

## Packaging Windows x64 Builds

Production, Preview, and QA builds each use dedicated `CARGO_TARGET_DIR` directories so they cannot overwrite each other:

| Channel | Target Directory | Config | Identifier |
|---|---|---|---|
| Production | `target/production/` | `src-tauri/tauri.conf.json` | `app.gitoutbox.desktop` |
| Preview | `target/preview/` | `src-tauri/tauri.preview.conf.json` | `app.gitoutbox.preview` |
| Native QA | `target/qa-native/` | `--features qa-native` | sandboxed only |

Build locally (artifacts written to gitignored `release-artifacts/`):

```powershell
# Production: NSIS setup.exe + standalone ZIP + SHA256SUMS.txt
powershell -ExecutionPolicy Bypass -File tools/release-build.ps1 -Channel production

# Preview (side-by-side build)
powershell -ExecutionPolicy Bypass -File tools/release-build.ps1 -Channel preview
```

Both scripts verify version parity, multi-resolution `icon.ico`, `--gitoutbox-build-info` flags, Windows PE metadata, standalone ZIP cleanliness, and SHA-256 checksums.

### CI & Draft Releases

- `.github/workflows/ci.yml` runs on pushes/PRs to `main` and `next`.
- `.github/workflows/release.yml` runs on manual `workflow_dispatch` or version tag push (`v*.*.*`), validates every gate, builds production artifacts, and creates a **draft** GitHub Release for manual review before publishing.
