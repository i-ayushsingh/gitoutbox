# Phase 0.5E — Git Subprocess Reliability

**Date:** 2026-12-29  
**Branch:** `next` @ `bf326fc`  
**Addressed findings:** `GS-02` (P0), `BE-04` (P0), `GS-08` (P1), `GS-09` (P1), `GS-10` (P1).

---

## Changes Made

1. **`crates/gitoutbox-core/src/git.rs`** (pure `std`, zero new dependencies)
   - Added `GitError::TimedOut { args, timeout_secs }`.
   - Replaced bare `cmd.output()` with `run_git_with_options(cwd, args, timeout, read_only)`:
     - `stdin(Stdio::null())`, `stdout(Stdio::piped())`, `stderr(Stdio::piped())`.
     - `GIT_TERMINAL_PROMPT=0` (prevents blocking terminal auth prompts while preserving GUI credential helpers & Git hooks) and `LC_ALL=C`.
     - `GIT_OPTIONAL_LOCKS=0` on read-only commands (`is_read_only_git_cmd`).
     - Separate stdout/stderr reader threads to prevent pipe buffer deadlocks.
     - Bounded timeouts via `Child::try_wait()` polling loop: **30 s** local, **120 s** network (`run_git_network_checked`). On timeout, terminates and reaps the child process (`kill()` + `wait()`) and joins reader threads before returning `GitError::TimedOut`.
     - Stderr capped at **16 KiB** with truncation notice; **stdout is never truncated** (preserves large `git status` lists).
   - Upgraded `sanitize` / `sanitize_token`: preserves newlines, bounds authority search before `/`, `?`, `#`, uses `rfind('@')` (fixes multi-`@` credential leaks), redacts sensitive query parameters (`token`, `access_token`, `private_token`, `oauth_token`, `password`, `key`), and redacts `Authorization:` headers.
   - Switched `get_current_branch` to `git symbolic-ref --quiet --short HEAD` (distinguishes detached HEAD from a branch named `"HEAD"`).
   - Expanded `detect_operation` (`REBASE_HEAD`, `AUTO_MERGE`, `rebase-apply/applying` as `"am"`, `sequencer/todo`, `sequencer/head`, `index.lock`) and checked `--git-common-dir` in `is_operation_in_progress` for linked worktrees.
2. **`crates/gitoutbox-core/src/executor.rs`**
   - Updated `push_current_branch` to use `git::run_git_network_checked` (120 s timeout).

## Tests Added & Verification (`test-verified`)

- `sanitize_redacts_multi_at_query_and_auth_header` (unit)
- `detect_operation_finds_extended_markers` (unit)
- Full workspace suite (`cargo test --workspace --no-fail-fast`): **190/190 PASS** (`0` failed, `0` ignored).
