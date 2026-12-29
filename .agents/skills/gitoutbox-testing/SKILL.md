---
name: gitoutbox-testing
description: >-
  Layered testing workflow for GitOutbox covering Rust core unit/integration
  tests, disposable Git repos, SQLite tests, Vitest/RTL frontend tests, and
  Windows desktop E2E verification expectations.
---

# GitOutbox Testing

## Activation Criteria
Activate when writing, migrating, or running tests, verifying bug fixes, performing QA, or preparing Definition-of-Done evidence.

## Relevant Locations
- `crates/gitoutbox-core/src/` & `crates/gitoutbox-core/tests/repo_integration.rs`
- `src-tauri/tests/phase{2,4,5}_integration.rs`
- `tests/` (existing `tsx` scripts + Vitest/RTL suite + `tests/helpers/` fixtures/mocks)
- `tools/demo-data/` (manual QA seeding only — pass `--db <temp.db>`)

## Layer Ownership
| Concern | Owning Layer |
|---|---|
| Status parsing, path checks, fingerprints, scheduler math, templates | `gitoutbox-core` unit + `repo_integration.rs` |
| Staging, recovery, push-at-end, locks, DB persistence, retries | `src-tauri` unit + `phase{2,4,5}_integration.rs` |
| Component behavior, IPC mocking, dialogs, filters, error states | Vitest + React Testing Library (`tests/`) |
| Tray, notifications, close-to-tray, CSP, Explorer, scaling | Manual / future Windows WebDriverIO E2E (`runtime-verified`) |

Browser builds never prove Tauri IPC, Git execution, tray, notifications, or lifecycle correctness.

## Procedure
1. Reproduce bugs with a failing regression test first where practical.
2. Create throwaway Git repos (`std::env::temp_dir()`) and bare local remotes — never touch personal repos or production `%APPDATA%` DBs.
3. Assert observable safety outcomes (working tree clean, exact committed paths, `original_path` deleted, no unrelated staged changes absorbed, accurate `Commit created: yes/no/unknown`).
4. Run targeted tests while iterating; run full suite once at verification time.
5. Report results with exact terminology: `runtime-verified`, `test-verified`, or `code-verified`.

## Constraints
- Never disable, delete, or weaken existing assertions to make tests pass.
- Never claim a test passed without executing it.
- Always clean up or isolate temp test state; avoid excessive snapshot tests.

## Verification Commands
- `cargo test --workspace --no-fail-fast`
- `npm test`
- `npm run check`

## Common Mistakes
- Asserting only commit count == 2 on a rename test without asserting original deletion and clean `git status`.
- Mutating `id2.scheduled_time` to due before testing deferred `push_at_end` behavior.
- Claiming `src-tauri` tests ran when linker/toolchain was blocked.

## Completion Checklist
- [ ] All assertions preserved
- [ ] Disposable repos & temp DBs only
- [ ] Exact command output and pass/fail counts recorded
- [ ] Correct verification terminology used
