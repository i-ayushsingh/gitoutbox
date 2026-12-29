---
name: gitoutbox-safety
description: >-
  Mandatory GitOutbox safety guardrails for repository inspection, staging,
  renames, fingerprints, branch/remote checks, commit recovery, index
  preservation, subprocess timeouts, and credential redaction.
---

# GitOutbox Safety

## Activation Criteria
Activate for any change touching `crates/gitoutbox-core/src/{git,change,executor}.rs`, `src-tauri/src/execution.rs`, `src-tauri/src/db.rs` recovery/scheduling paths, or Git safety tests.

## Relevant Locations
- `AGENTS.md` (14 invariants — highest project priority)
- `crates/gitoutbox-core/src/git.rs` — `run_git_with_options`, `sanitize`, `symbolic-ref`, `detect_operation`
- `crates/gitoutbox-core/src/executor.rs` — `validate_assigned_path`, `expected_index_paths`, `stage_assigned_paths`, `verify_staged_paths`, `verify_staged_fingerprints`, `unstage_paths`
- `src-tauri/src/execution.rs` — `CommitFailure`, `stage_and_commit`, `preflight`, `execute_item`, `execute_batch`
- `src-tauri/src/db.rs` — `reconcile_running_item`, `schedule_items_with_fingerprints`, `has_future_push_at_end_items`

## Required Prior Knowledge (Phase 0.5 Verified Lessons)
- `git diff --cached --name-only -z` respects `diff.renames=true` and omits a rename's `original_path`; always pass **`--no-renames`** in `get_staged_paths`.
- Always pass global **`--literal-pathspecs`** and **`--`** before paths in `add`, `ls-files --stage -z`, and `hash-object`.
- On Git `2.56.1.windows.2`, `git hash-object -- <path>` already applies `core.autocrlf=true` and `.gitattributes` `eol=lf` rules; symlinks/LFS/mode differences remain tracked under `GS-06`.
- `git diff-tree` needs **`--root`** to attribute paths on initial/root commits.
- Rollback must only unstage **newly staged** paths — never user pre-staged overlaps — and must report unstage errors instead of swallowing them.
- `CommitFailure` must distinguish `NotCreated`, `Created { hash, reason }`, and `Uncertain` — never report `"Commit created: no"` after `persist_commit_hash` or post-commit hook failures.
- All Git calls run with `Stdio::null()`, `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, `GIT_OPTIONAL_LOCKS=0` (read-only), dual stdout/stderr reader threads, 30s local / 120s network timeout with kill+reap, and 16 KiB stderr cap (stdout never truncated).

## Procedure
1. Identify the repository identity, assigned paths, `expected_index_paths` (both paths for renames), durable writes before/after mutation, and crash reconciliation behavior.
2. Fail closed on missing fingerprints, unmerged stage != `0`, detached HEAD, unsafe ops (`rebase-merge`, `rebase-apply/applying`, `rebase-apply`, `REBASE_HEAD`, `MERGE_HEAD`, `AUTO_MERGE`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `sequencer/*`, `BISECT_LOG`, `index.lock`), or ambiguous recovery.
3. Verify `PushOnly` retries skip worktree fingerprints and verify `merge-base --is-ancestor <hash> HEAD`.
4. Ensure every surfaced error states: what happened, whether a commit was created, whether anything was pushed, what GitOutbox did next, and the user's next action.

## Constraints
- Never `git add .` / `-A` / globs, never shell-concatenate commands, never `--no-verify`, never `--allow-empty`, never force-push, never stash/checkout/hard-reset user work, never collect credentials, never upload diffs/contents.

## Verification Commands
- `cargo test -p gitoutbox-core --no-fail-fast`
- `cargo test -p gitoutbox --test phase4_integration --no-fail-fast`
- `cargo test -p gitoutbox --test phase5_integration --no-fail-fast`

## Common Mistakes
- Dropping `original_path` on renames during preflight, staging, or verification.
- Using `rev-parse --abbrev-ref HEAD` instead of `symbolic-ref --quiet --short HEAD`.
- Running `sanitize` without bounding authority before `/`, `?`, `#` and using `rfind('@')`.
- Comparing `has_future_push_at_end_items` against `item.scheduled_time` instead of `now_secs()` in `push_only_recovery`.

## Completion Checklist
- [ ] All 14 invariants preserved
- [ ] Disposable temp repo regression test added for behavior change
- [ ] Spaces, Unicode, hyphen-prefixed, bracket, and rename paths considered
- [ ] Error truthfulness (`yes`/`no`/`unknown`) verified
