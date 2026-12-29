---
name: gitoutbox-review
description: >-
  Evidence-based code review checklist for GitOutbox covering correctness, data
  preservation, Git safety, concurrency, security, performance, a11y,
  dependencies, documentation, and regression tests.
---

# GitOutbox Review

## Activation Criteria
Activate when reviewing PRs, auditing diffs, verifying phase completions, or checking readiness before handoff.

## Relevant Locations
- `AGENTS.md`, `docs/product/DECISIONS.md`, `docs/product/ROADMAP.md`
- `docs/audit/` (historical baseline) and `docs/stabilization/` (historical fixes)

## Review Checklist
- **Correctness:** Does behavior match requirements without silent failures or swallowed errors?
- **Data preservation:** Are user drafts, working-tree edits, and `v0.2.2` SQLite data safe?
- **Git safety:** Exact paths, `--literal-pathspecs`, `--no-renames` index verification, pre-staged protection, branch check (`symbolic-ref`), unsafe-op pause, error truthfulness (`yes`/`no`/`unknown`), no `--no-verify` / force-push / auto-stash?
- **Concurrency:** No blocking Git/SQLite on Tokio worker threads (`spawn_blocking`), no `Db` mutex held across unrelated slow I/O, no `ExecutionLocks` leaks, no AB-BA lock inversion?
- **Security:** Input validation on IPC args, `sanitize` applied to persisted errors/logs, no credential collection, minimal Tauri capabilities?
- **Performance:** No resize-path DB locking, no obvious N+1 regressions, stdout never silently truncated?
- **Maintainability:** Minimal surgical diff, no duplicated logic/dead code?
- **Accessibility:** Keyboard access, focus visibility, ARIA labels on icon buttons, destructive confirms?
- **Dependencies:** Zero deps preserved in `gitoutbox-core`? Every new package justified and version-compatible?
- **Documentation:** Relative links valid, version accurate, existing vs planned distinct, no `PROD-01` human-activity-simulation wording?
- **Regression coverage:** Meaningful tests added/run for the changed behavior?

## Constraints
- Require exact file path, line number, and concrete evidence for every finding.
- Classify findings as `P0`–`P3` and distinguish `verified problem`, `potential risk`, and `optional improvement`.
- Never present speculative issues as confirmed defects.

## Verification Commands
- `git diff --stat`
- `cargo clippy --workspace --all-targets --no-deps`
- `npm run check`

## Common Mistakes
- Marking a PR approved because it compiles without running relevant tests.
- Ignoring Windows-specific path/case/CRLF/locking differences.
- Treating historical `docs/audit/` items as unfixed without checking current code.

## Completion Checklist
- [ ] Every finding backed by file/line evidence
- [ ] Severity assigned honestly
- [ ] Verification gaps explicitly stated
