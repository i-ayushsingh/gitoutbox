# Phase 0.5B — Regression Verification Report

**Date:** 2026-12-29  
**Branch:** `next` @ `bf326fc`  
**Method:** Read-only code inspection + controlled disposable-repo CLI experiments (`git version 2.56.1.windows.2`). Zero real user repositories touched.

---

## Classification Summary

| Finding ID | Priority | Classification | Summary & Evidence | Revised Severity |
|---|---|---|---|---|
| `GS-01` | P0 | **REPRODUCED (code + test audit)** | `src-tauri/src/execution.rs:104` builds `assigned_paths` from `file.path` only, dropping `file.original_path`. `phase4_integration.rs:344-365` (`verify_staged_fingerprints_e2e_renamed`) only asserts commit hash non-empty, `Completed`, and commit count == `2` — never asserting `baseline.txt` deletion or clean `git status`! Meanwhile `db.rs:1735-1742` *does* include `original_path`, causing recovery mismatch. | **P0 (confirmed)** |
| `GS-02` / `BE-04` | P0 | **CODE-VERIFIED ONLY** | `crates/gitoutbox-core/src/git.rs:54-79` calls `cmd.output()` with only `CREATE_NO_WINDOW`. No `Stdio::null()`, no `GIT_TERMINAL_PROMPT=0`, no `GCM_INTERACTIVE=never`, no `LC_ALL=C`, no `GIT_OPTIONAL_LOCKS=0`, no timeout, no stderr truncation. `executor.rs:378-399` (`unstage_paths`) invokes `Command::new("git")` directly bypassing `run_git`. | **P0 (confirmed)** |
| `GS-03` | P0 | **CODE-VERIFIED ONLY** | `executor.rs:231` (`hash-object`) and `executor.rs:305` (`ls-files --stage`) omit `--`. `executor.rs:457` (`add --`) omits `--literal-pathspecs`. Special filenames (`--stdin`, `[1]`, `:(glob)...`) can act as flags or globs. | **P0 (confirmed)** |
| `GS-04` | P0 | **CODE-VERIFIED ONLY** | `execution.rs:174-175` returns `Err("Commit was created ({commit_hash}) but commit hash persistence failed: {e}")`, which `execution.rs:253` routes into `paused_error` (`execution.rs:60-65`), unconditionally appending `"Commit created: no. Pushed: no."`. Also `executor.rs:378-399` (`unstage_paths`) ignores exit code and uses `git reset HEAD --`. `phase4_integration.rs:262-269` only scans `execution.rs` and `commands.rs`, missing `executor.rs:383`. | **P0 (confirmed)** |
| `BE-01` | P0 | **CODE-VERIFIED ONLY** | All 43 `pub async fn` commands in `src-tauri/src/commands.rs` and `tick_scheduler` (`lib.rs:473-484`) execute synchronous `Mutex::lock()`, SQLite I/O, and `Command::output()` directly on Tokio worker threads without `spawn_blocking`. | **P0 (confirmed)** |
| `BE-02` / `FE-01` | P1 | **REPRODUCED (contract inspection)** | `src-tauri/src/commands.rs:146-149` defines `count_draft_items(db, repository_id: i64)` **without** `#[tauri::command(rename_all = "snake_case")]`. `src/lib/ipc.ts:127-128` sends `{ repository_id }`. `src/app/App.tsx:200-204` swallows error and falls back to `0`. | **P1 (confirmed)** |
| `BE-03` / `GS-07` | P1 | **REPRODUCED (code + test audit)** | `execution.rs:256-261` sets deferred `push_at_end` items to `PushPending` when future items exist. On the next tick, `execution.rs:211-243` (`push_only_recovery`) does **not** check `has_future_push_at_end_items` and pushes immediately! `phase5_integration.rs:423-478` (`push_at_end_semantics_deferred_push`) masked this by setting `id2.scheduled_time = 1001` before the second tick! Also `execution.rs:219` runs worktree fingerprint & pre-staged checks for `Operation::PushOnly`, and `db.rs:1946-1983` omits `target_branch` filter and ancestor verification. | **P1 (confirmed)** |
| `GS-05` | P1 | **CODE-VERIFIED ONLY** | `db.rs:1701,1749` (`reconcile_running_item`) calls `execution_mode_requires_push(&context.item.execution_mode)` directly without resolving legacy `"commit"` against global `settings.execution_mode`. `executor.rs:563-568` (`get_head_commit_paths`) omits `--root` (breaks on root commit recovery). | **P1 (confirmed)** |
| `GS-06` | P1 | **NOT REPRODUCED (`core.autocrlf`/`.gitattributes`) / INCORRECT AUDIT ASSUMPTION** | Controlled empirical test in Git `2.56.1.windows.2`: **(a)** `core.autocrlf=true` with CRLF file: `git hash-object -- crlf.txt` == `git hash-object --path=crlf.txt -- crlf.txt` == `git ls-files --stage` (`c0d0fb45...`). **(b)** `.gitattributes` `*.special text eol=lf`: both equal `c0d0fb45...`. Git infers `--path` from the filename argument automatically! *(Passing `--path=<path>` explicitly remains harmless defensive hygiene; symlinks/submodules still differ and are unaddressed.)* | **P2 (downgraded — symlinks/LFS/mode only)** |
| `GS-08` | P1 | **CODE-VERIFIED ONLY** | `git.rs:241-256` (`detect_operation`) omits `REBASE_HEAD`, `AUTO_MERGE`, `sequencer/`, `index.lock`, `am` vs `rebase`, and `--git-common-dir`. `change.rs:51-85` drops `u` (unmerged conflict) records. | **P1 (confirmed)** |
| `GS-09` | P1 | **CODE-VERIFIED ONLY** | `git.rs:224` uses `rev-parse --abbrev-ref HEAD` (returns `"HEAD"` on detached HEAD, fails on unborn repo returning `None`). | **P1 (confirmed)** |
| `GS-10` | P1 | **CODE-VERIFIED ONLY** | `git.rs:105-115` (`sanitize_token`) uses `after.find('@')` instead of `rfind('@')` bounded before `/`, `?`, `#`; misses query-string tokens and `Authorization:` headers. `executor.rs:519` runs bare `git push`. | **P1 (confirmed)** |

---

## Key Audit Corrections Discovered

1. **`GS-06` (`core.autocrlf` & `.gitattributes`):** The Phase 0 audit assumed `git hash-object <path>` returned raw worktree hashes ignoring `core.autocrlf=true` and `.gitattributes`. Empirical verification on Git `2.56.1.windows.2` proved **both match the staged index hash identically**. No speculative `v2:` fingerprint schema migration is needed in Phase 0.5 — we will only add `--path=<path> --` as explicit hygiene where safe and focus on `verify_staged_fingerprints` fail-closed handling and `original_path` verification.
2. **Existing test blind spots confirmed verbatim:**
   - `src-tauri/tests/phase4_integration.rs:344-365` (`verify_staged_fingerprints_e2e_renamed`) fails to assert `baseline.txt` deletion or clean `git status`.
   - `src-tauri/tests/phase4_integration.rs:262-269` (`execution_paths_contain_no_broad_reset_cleanup`) fails to scan `crates/gitoutbox-core/src/executor.rs`.
   - `src-tauri/tests/phase5_integration.rs:423-478` (`push_at_end_semantics_deferred_push`) mutates `id2.scheduled_time = 1001` before tick #2, masking `BE-03`.
