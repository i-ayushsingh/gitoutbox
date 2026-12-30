# AGENTS.md — GitOutbox

Local-first, Windows-first desktop Git workflow and delivery manager.
> "Review changes, build commits and schedule delivery from one local workspace."

This file is the single cross-agent architectural, safety, and workflow contract.
For approved product direction and next-release requirements (`R01`–`R10`), read:
- [docs/product/GitOutbox-PRD.md](docs/product/GitOutbox-PRD.md)
- [docs/product/DECISIONS.md](docs/product/DECISIONS.md) (7 confirmed decisions — authoritative)
- [docs/product/ROADMAP.md](docs/product/ROADMAP.md) (master Phase 0–10 roadmap)
- [docs/design/README.md](docs/design/README.md) (approved Phase 3J design system spec — implementation begins in Phase 4)

## Instruction Hierarchy
1. Direct user instructions
2. `AGENTS.md` (this file — architecture + Git safety invariants)
3. `docs/product/GitOutbox-PRD.md`, `DECISIONS.md`, `ROADMAP.md`
4. Project skills under `.agents/skills/gitoutbox-*/`
5. General coding guidelines

## Stack & Repository Layout
- **Frontend (`src/`):** React 19, TypeScript, Vite 8, Tailwind CSS 4, Lucide React — presentation & interaction only.
- **Desktop shell (`src-tauri/`):** Tauri 2, Rust, `rusqlite` (SQLite WAL), Tokio — IPC, tray, persistence, scheduling, execution locks.
- **Pure core (`crates/gitoutbox-core/`):** Zero-dependency pure-`std` Rust — Git CLI wrappers, `porcelain=v2 -z` parsing, safety checks, scheduler math, templates.
- **Docs (`docs/`):** Navigation index at [docs/README.md](docs/README.md).
- **Tests:** `tests/` (frontend), `crates/gitoutbox-core/tests/`, `src-tauri/tests/`.
- **Dev fixtures:** `tools/demo-data/` (development only; never target real user DBs).

## Architecture Boundaries
- React owns presentation and interaction only; no scheduler-critical Git execution lives in React.
- Rust owns repo inspection, Git execution, scheduling, fingerprints, retries, logging, locks, and tray lifecycle.
- `gitoutbox-core` **must remain zero-dependency (pure `std`)** unless explicitly approved with compelling justification.
- SQLite is the durable source of truth; an in-memory timer is never the only scheduler truth.
- Local Git CLI is invoked via `std::process::Command` with argument arrays — never shell string concatenation.

## Git Safety Invariants (Never Weaken)
1. Never `git add .`, `-A`, or a directory glob in scheduled execution.
2. Stage only explicit assigned paths (including both paths for renames) with `--literal-pathspecs`.
3. Verify staged paths (`--no-renames`) exactly match expected assigned paths before commit.
4. Detect unrelated pre-staged paths before executing; pause, never absorb.
5. Never auto-checkout, reset user work, stash user work, or force-push.
6. Validate file fingerprints before execution and after staging; mismatch → pause, commit nothing.
7. Validate current branch (`symbolic-ref`) == target branch; mismatch → pause, do not switch.
8. Pause immediately on merge/rebase/am/cherry-pick/revert/sequencer/bisect/`index.lock`.
9. Commit only with actual assigned changes and a non-empty message.
10. Never collect/store credentials. Sanitize URLs, query params, and auth headers before persisting/logging.
11. Never upload repository contents or diffs. Zero telemetry.
12. Do not bypass Git hooks by default (no `--no-verify`).
13. On restart, inspect actual repo state (`pre_commit_head` / HEAD) before deciding anything; never blindly repeat a commit.
14. Every error states: what happened, whether a commit was created (`yes` / `no` / `unknown`), and whether anything was pushed.

## Development & Verification Commands
```powershell
npm run dev                 # Vite dev server
npm run build               # Type-check + Vite production build
npm run typecheck           # tsc --noEmit
npm run lint                # Frontend lint
npm run format:check        # Frontend format check
npm test                    # Frontend tests
npm run check               # Full frontend check suite
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --no-deps
cargo test --workspace --no-fail-fast
```

## Testing & Verification Terminology
Always label claims accurately:
- `runtime-verified` — exercised in the running Tauri desktop application.
- `test-verified` — executed automated unit/integration/component/E2E test.
- `code-verified` — source and build inspection only.

Never claim `code-verified` as `test-verified` or `runtime-verified`. Never use personal repositories for tests; use disposable temp repos and SQLite DBs.

## Dependency & Documentation Policy
- Do not add runtime dependencies without a verified problem and explicit justification.
- Preserve existing scripts and lockfiles; check compatibility with React 19 / TS 7 / Vite 8 / Tauri 2 before adding devDeps.
- Keep docs synchronized with code (use relative links, distinguish existing vs planned behavior, preserve historical `docs/audit/` and `docs/stabilization/` records).
- Work with minimal surgical diffs; avoid unnecessary abstractions and repeated full builds during iteration.

## Phase 5 Execution Workflow (Lean)
- Read only relevant docs and source files (see [docs/architecture/PHASE-5-PLAN.md](docs/architecture/PHASE-5-PLAN.md)).
- Run targeted tests for each implementation subphase (`5B`–`5I`); defer full suites, audits, and consolidated reports to `5J`.
- Capture screenshots only when user-facing interfaces change.
- Avoid unrelated refactoring, duplicate reports, or automatic staging/committing/pushing.
- Keep `crates/gitoutbox-core` zero-dependency (`std` only) and preserve all Git safety invariants.

## Definition of Done
Relevant tests pass, formatting/lint checks pass, Git safety invariants remain intact, docs are updated if behavior/contracts changed, and verification claims use accurate terminology.

## Project Skills (Load On Demand)
- [gitoutbox-architecture](.agents/skills/gitoutbox-architecture/SKILL.md) — boundaries, IPC, workspace, deps
- [gitoutbox-safety](.agents/skills/gitoutbox-safety/SKILL.md) — exact staging, renames, recovery, timeouts, redaction
- [gitoutbox-rust](.agents/skills/gitoutbox-rust/SKILL.md) — Rust/Tokio/Tauri/clippy conventions
- [gitoutbox-frontend](.agents/skills/gitoutbox-frontend/SKILL.md) — React/TS/IPC/a11y conventions
- [gitoutbox-design](.agents/skills/gitoutbox-design/SKILL.md) — Phase 3J design system, themes, contrast, motion
- [gitoutbox-database](.agents/skills/gitoutbox-database/SKILL.md) — SQLite schema, locks, migrations, backups
- [gitoutbox-testing](.agents/skills/gitoutbox-testing/SKILL.md) — unit, disposable repo, component, E2E strategy
- [gitoutbox-review](.agents/skills/gitoutbox-review/SKILL.md) — evidence-based PR/diff review checklist
- [gitoutbox-documentation](.agents/skills/gitoutbox-documentation/SKILL.md) — doc ownership, links, version accuracy
- [gitoutbox-release](.agents/skills/gitoutbox-release/SKILL.md) — Windows packaging, version parity, checklist
