---
name: gitoutbox-architecture
description: >-
  Enforce GitOutbox architectural boundaries, Tauri IPC ownership, workspace
  separation, and dependency policy. Use when designing features, moving logic
  between layers, adding IPC commands, or evaluating new dependencies.
---

# GitOutbox Architecture

## Activation Criteria
Activate when adding or moving code across `src/`, `src-tauri/`, and `crates/gitoutbox-core/`, adding Tauri commands, or proposing new crates/packages.

## Relevant Locations
- `AGENTS.md` — authoritative safety & architecture contract
- `docs/product/GitOutbox-PRD.md`, `DECISIONS.md`, `ROADMAP.md`
- `crates/gitoutbox-core/` — pure-`std` Git, safety, scheduler, template logic
- `src-tauri/src/` — `commands.rs`, `db.rs`, `execution.rs`, `lib.rs`, `main.rs`
- `src/` — `app/`, `components/`, `lib/ipc.ts`, `lib/selection.ts`, `lib/templates.ts`

## Required Prior Knowledge
- Existing architecture (v0.2.2 + Phase 0.5): 2-member Cargo workspace (`gitoutbox-core`, `src-tauri`), React 19 + TS + Tailwind v4 SPA, SQLite WAL persistence via `rusqlite`.
- Planned future architecture (not yet implemented): immutable draft snapshots (`R04`), independent `push-later` (`R05`), Tauri event sync (`FE-04`/`FE-18`), `db.rs` domain split (`BE-06`), single-instance plugin (`BE-05`).

## Procedure
1. Place pure Git parsing, path checks, fingerprints, scheduling math, and templates in `gitoutbox-core`.
2. Keep `src-tauri` responsible for SQLite persistence, repository locks, tray lifecycle, notifications, and `spawn_blocking` IPC wrappers.
3. Keep React responsible strictly for presentation, interaction, and IPC invocation.
4. Before adding any dependency, verify it solves a confirmed problem, check React 19 / TS 7 / Vite 8 / Tauri 2 compatibility, and check `docs/audit/08-dependency-evaluation.md`.

## Constraints
- Never add dependencies to `crates/gitoutbox-core` without explicit approval.
- Never put scheduler-critical Git execution or durable state truth in React.
- Never claim planned features exist today.

## Verification Commands
- `cargo test -p gitoutbox-core --no-fail-fast`
- `npm run check`

## Common Mistakes
- Importing Tauri/SQLite/Tokio types into `gitoutbox-core`.
- Duplicating backend state in `localStorage` instead of SQLite.
- Forgetting `#[tauri::command(rename_all = "snake_case")]` on multi-word IPC parameters.

## Completion Checklist
- [ ] Layer boundaries respected
- [ ] `gitoutbox-core` remains zero-dependency
- [ ] IPC parameter casing matches `src/lib/ipc.ts`
- [ ] Existing vs planned architecture kept distinct
