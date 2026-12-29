# 03 — Git Safety & Core Crate Audit Report

**Scope:** `crates/gitoutbox-core/Cargo.toml`, `crates/gitoutbox-core/src/{lib,change,executor,git,scheduler,template}.rs`, `src-tauri/src/execution.rs`, relevant recovery/conflict paths in `src-tauri/src/db.rs` and `lib.rs`, `src-tauri/tests/phase{2,4,5}_integration.rs`, `AGENTS.md`, `docs/git-safety.md`.  
**Verification status:** Findings are `code-verified` via read-only inspection. `gitoutbox-core` tests executed: **102/102 PASS** (`test-verified`). No destructive commands were run on this repository.

---

## 1. Detailed Findings (`GS-01` – `GS-19`)

| ID | Severity | Status | Area | Summary | Complexity |
|---|---|---|---|---|---|
| `GS-01` | P0 | verified problem | Renames / Staging | `original_path` dropped in `execution.rs:104`, `executor.rs:212-219,350-356`; unstaged renames commit copy & leave deletion behind, pre-staged `git mv` fails strict check, crash recovery mismatches 2 vs 1 path. | M |
| `GS-02` | P0 | verified problem | Subprocess / Hangs | `run_git` (`git.rs:55-79`) lacks `stdin(null)`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `LC_ALL=C`, `GIT_OPTIONAL_LOCKS=0`, timeouts, and stderr size cap. | M |
| `GS-03` | P0 | verified problem | Pathspecs | `hash-object` (`executor.rs:231`) and `ls-files --stage` (`executor.rs:305`) omit `--`; `add`/`hash-object`/`ls-files` omit `--literal-pathspecs`. Filenames like `--stdin`, `[1]`, `:(glob)...` act as flags/globs. | S |
| `GS-04` | P0 | verified problem | Errors / Index | `paused_error` (`execution.rs:61-66,253`) falsely says `"Commit created: no"` after `persist_commit_hash` / `get_head_hash` / post-commit hook failure; `unstage_paths` (`executor.rs:378-399`) swallows exit codes, breaks on unborn HEAD, can unstage user pre-staged overlaps, missed by static test. | M |
| `GS-05` | P1 | verified problem | Recovery | `reconcile_running_item` (`db.rs:1701,1749`) ignores global `execution_mode`, skips non-`Running` statuses, omits `--root` in `get_head_commit_paths` (`executor.rs:563`). | M |
| `GS-06` | P1 | verified problem | Fingerprints / LFS | `git hash-object <path>` returns raw worktree hash while index stores cleaned hash — breaks on Windows `core.autocrlf=true`, Git LFS, `.gitattributes`, symlinks; no file size/mode/type recorded; `verify_staged_fingerprints` skips `None` (`executor.rs:331`). | L |
| `GS-07` | P1 | verified problem | Push-Only / Batch | `PushOnly` retry runs worktree fingerprint & pre-staged checks (`execution.rs:122,137,219`); `complete_all_push_pending` skips ancestry check; `has_future_push_at_end_items` ignores `target_branch`. | M |
| `GS-08` | P1 | verified problem | Unsafe Ops | `detect_operation` (`git.rs:241-256`) misses `REBASE_HEAD`, `AUTO_MERGE`, `sequencer/`, `index.lock`, `am` vs `rebase`, and `--git-common-dir`; `change.rs:51-85` silently drops `u` (unmerged conflict) records. | S |
| `GS-09` | P1 | verified problem | Branch Gate | Uses `rev-parse --abbrev-ref HEAD` (`git.rs:224`) instead of `symbolic-ref --quiet --short HEAD`; detached HEAD returns `"HEAD"`, unborn repo returns `None` silently. | S |
| `GS-10` | P1 | verified problem | Remotes / Secrets | `sanitize_token` (`git.rs:110`) stops at first `@` (leaking multi-`@` tokens!), doesn't bound before `/`, misses query tokens/`Bearer` headers; bare `git push` obeys user `+` refspec / `push.default=matching`; non-ff errors retry 3×. | M |
| `GS-11` | P2 | potential risk | Ownership | `inspect_repository` (`git.rs:187-202`) doesn't verify `path == --show-toplevel`; `dubious ownership` (`safe.directory`) maps generically to `NotAWorkTree`. | S |
| `GS-12` | P2 | verified problem | Submodules | `change.rs:98` ignores `<sub>` field; `git hash-object` fails on submodule dirs; `git add` stages gitlinks silently. | S |
| `GS-13` | P2 | potential risk | Path Safety | `executor.rs:16-75` doesn't reject `.git/`, Windows reserved device names (`CON`/`NUL`/etc.), trailing dot/space, or backslashes. | S |
| `GS-14` | P2 | verified problem | Windows Case | SQLite conflict check (`db.rs:621`) is case-sensitive on NTFS; case-only renames (`Foo.rs` → `foo.rs`) unhandled/untested. | S |
| `GS-15` | P2 | potential risk | Hooks | Auto-mutating `pre-commit` hooks run after verification; `post-commit` failure triggers `GS-04`; no hook stderr cap. (`--no-verify` correctly NOT used.) | S |
| `GS-16` | P2 | verified problem | Status / Commit | `change.rs` maps `C`→`Renamed`, `T`/`A`→`Modified`, uses `from_utf8_lossy`; `create_commit` lacks direct empty-message/empty-index guard. | S |
| `GS-17` | P2 | potential risk | Fail-open helpers | Unused `check_pre_staged` (`executor.rs:415`) uses `unwrap_or_default()` (fail-open); `Fingerprint::from_stored` accepts empty/non-hex hashes. | S |
| `GS-18` | P3 | verified problem | Docs/Tests | `docs/git-safety.md` drifts from code (SHA-256, `symbolic-ref`, `REBASE_HEAD`); static grep test (`phase4_integration.rs:262-269`) misses `executor.rs:383`. | S |
| `GS-19` | P3 | optional improvement | Hygiene | `temp_repo()` in `executor.rs` leaks temp dirs; `lib.rs:226,307` slice `&hash[..7]` without `.get(..7)`. | S |

---

## 2. 16-Area Safety Coverage Matrix

| # | Area | Status | Findings |
|---|---|---|---|
| 1 | Repository ownership & trust | Gaps | `GS-11`, `GS-13` |
| 2 | Working tree preservation | Good | No stash/checkout/clean/restore anywhere (`GS-04` index only) |
| 3 | Index preservation | Gaps | `GS-01`, `GS-04`, `GS-17` |
| 4 | File fingerprint validation | Gaps | `GS-03`, `GS-06`, `GS-17` |
| 5 | Exact-path staging & verification | **Critical gaps** | `GS-01`, `GS-03`, `GS-04`, `GS-13`, `GS-14` |
| 6 | Branch validation | Gaps | `GS-09` |
| 7 | Remote validation | Gaps | `GS-07`, `GS-10` |
| 8 | Commit & push separation | Gaps | `GS-05`, `GS-07` |
| 9 | Interrupted operation recovery | Gaps | `GS-05`, `GS-08` |
| 10 | Duplicate execution prevention | Gaps | `GS-04`, `GS-05`, `GS-07` |
| 11 | Git hooks | Minor risks | `GS-02`, `GS-15` |
| 12 | Worktrees | Gaps | `GS-08`, `GS-11` |
| 13 | Submodules | Gaps | `GS-12` |
| 14 | Git LFS | Gaps | `GS-06` |
| 15 | Renames & deletions | **Critical gap** | `GS-01`, `GS-14`, `GS-16` |
| 16 | Unexpected repo state / subprocess env | **Critical gap** | `GS-02`, `GS-16` |

---

## 3. `AGENTS.md` 14 Safety Invariants Compliance

| # | Invariant | Status | Notes |
|---|---|---|---|
| 1 | Never `git add .` / `-A` / dir glob | **PASS** | Explicit path args only (`executor.rs:457`). |
| 2 | Stage only explicit assigned paths | **PARTIAL** | `GS-01`, `GS-03`. |
| 3 | Verify staged paths == assigned paths | **PARTIAL** | Runs after fingerprint check; no unstage on path mismatch; `GS-01`, `GS-04`. |
| 4 | Detect unrelated pre-staged paths; pause | **PARTIAL** | Production uses strict check, breaks on `git mv` renames (`GS-01`), overlaps unstaged (`GS-04`). |
| 5 | Never auto-checkout/reset/stash/force-push | **PARTIAL** | `unstage_paths` runs `git reset HEAD -- <paths>` (`GS-04`); bare `git push` obeys `+` refspec (`GS-10`). |
| 6 | Validate file fingerprints before execution | **PARTIAL** | Breaks on `autocrlf`/LFS/symlinks (`GS-06`); runs wrongly on `PushOnly` (`GS-07`). |
| 7 | Validate current branch == target branch | **PARTIAL** | Uses `rev-parse --abbrev-ref HEAD` (`GS-09`). |
| 8 | Pause on merge/rebase/cherry-pick/revert/unsafe op | **PARTIAL** | Misses `REBASE_HEAD`, `AUTO_MERGE`, `sequencer/`, `index.lock`, `u` conflicts (`GS-08`). |
| 9 | Commit only with assigned changes & non-empty msg | **PARTIAL** | Enforced in `execution.rs`, not in direct `executor::create_commit` (`GS-16`). |
| 10 | No credentials/tokens; sanitize logs/URLs | **PARTIAL** | `sanitize_token` leaks multi-`@`/query secrets (`GS-10`). |
| 11 | Never upload repo contents or diffs | **PASS** | Zero network code in core/execution. |
| 12 | Do not bypass Git hooks by default | **PASS** | Zero `--no-verify`. |
| 13 | Inspect repo on restart; never blindly rerun | **PARTIAL** | `GS-05` (ignores global mode, misses root `--root`). |
| 14 | Every error states what happened, commit created?, pushed? | **FAIL** | `GS-04` (`paused_error` falsely writes `"Commit created: no"` post-commit). |

---

## 4. Zero-Dependency Verdict for `gitoutbox-core`

**Keep `crates/gitoutbox-core` at ZERO dependencies.** Every finding `GS-01`–`GS-19` can be solved cleanly in pure `std` (e.g., `Command::spawn()` + `Child::try_wait()` timeout loop, `symbolic-ref`, `--literal-pathspecs`, `symlink_metadata()`), preserving fast native-free CI and unit testing on Linux/macOS/Windows.

---

## 5. High-Priority Missing Safety Test Scenarios

1. Unstaged & pre-staged `git mv` rename E2E asserting clean `git status`, both paths in `diff-tree -M`, and crash recovery.
2. Case-only rename (`Foo.txt` → `foo.txt`) & case-insensitive conflict detection on Windows.
3. Hostile filenames: `-n`, `--stdin`, `file[1].txt`, `a*.txt`, `:(top)foo`, Unicode/emoji.
4. Windows `core.autocrlf=true` with CRLF files; symlinks & broken symlinks; submodules; Git LFS clean filter.
5. Detached HEAD & unborn/empty repo initial commit + root-commit recovery.
6. `REBASE_HEAD`, `AUTO_MERGE`, `sequencer/`, stale `index.lock`, unmerged `u` entries, linked worktrees (`.git` file).
7. Hooks: failing `pre-commit`/`commit-msg`/`post-commit` (assert `"Commit created: yes"`), hanging hook timeout.
8. Credential prompt (`GIT_TERMINAL_PROMPT=0`) & GPG signing prompt timeout.
9. Push-only retry after worktree edits/deletes + unrelated staged file.
10. Crash recovery with global `execution_mode = "commit_and_push"` when item has `"commit"`.
11. `complete_all_push_pending` when user amended/dropped a `PushPending` commit.
12. Non-fast-forward push rejection (no retries), `+` forced refspec config, multi-`@`/query token sanitization, `safe.directory` error.
13. Simultaneous manual Run Now + `tick_scheduler` race; `persist_commit_hash` failure error truthfulness.
14. User pre-staged overlap + fingerprint mismatch (never unstage user work).
