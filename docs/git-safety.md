# Git Safety Contract

GitOutbox operates under a strict, non-destructive safety contract designed to protect your repository state and prevent accidental commits or pushes of unintended code.

---

## 1. Safety Principles

1. **Your Workspace is Sacred**: GitOutbox will never auto-stash, auto-checkout, hard reset, or force-push. It adapts to your environment; it does not force your environment to adapt to it.
2. **Explicit Staging Only**: Staging operates on exact paths. It will never run broad commands like `git add .` or `git add -A`.
3. **Fail Closed**: Any validation mismatch, network failure, or preflight error results in immediate suspension of execution (no commit made, no push run, worker pauses).
4. **No Credential Harvesting**: GitOutbox uses your existing terminal Git authentication (e.g. SSH keys, credential helpers). It never collects, stores, or prompts for credentials.

---

## 2. Fingerprint Protection (Content Gates)

When you schedule a draft, GitOutbox computes a "fingerprint" of the files:
* For each assigned file, it records the file path, state (`Modified`, `Untracked`, `Deleted`, or `Renamed` with `original_path`), and the Git object hash via `git hash-object -- <path>` (SHA-1 in standard Git repos, SHA-256 in SHA-256 repos).
* When the schedule time is reached, GitOutbox re-calculates the fingerprints of the files in your workspace.
* **Invariant**: If any hash, path, or state differs, the workspace has changed since the schedule was created. GitOutbox immediately aborts, marks the item as `Paused` (`Needs Review`), and notifies you. This prevents you from accidentally committing changes you made after scheduling the item.

---

## 3. Staging and Index Verification (Double-Verification Gate)

Even though GitOutbox stages files by their explicit relative paths, there is a risk that unrelated changes could be staged (for example, due to Git hooks or unexpected file moves).

To protect against this, GitOutbox implements a **double-verification gate**:
1. Staged files are added via `git --literal-pathspecs add -- path1 path2 ...` (both paths for renames).
2. The executor immediately calls `git diff --cached --no-renames --name-only -z` to inspect the Git index.
3. **Verification Invariant**: The set of staged paths in the index must be **exactly equal** to the expected index paths in the queue item. If any extra file is found staged (or any assigned file is missing), GitOutbox unstages only the paths it newly staged (never pre-staged user overlaps) and pauses.
4. Post-stage content verification checks `git --literal-pathspecs ls-files --stage -z -- <path>` (stage `0` only) against expected fingerprints before committing.

---

## 4. Pre-Staged Protected States

If you are actively working in a repository, you might have changes staged in your index (`git add`ed but not committed) when a scheduled item becomes due.
* **Invariant**: If GitOutbox detects any pre-staged files in the repository during preflight checks, it immediately aborts and pauses.
* **Why**: This prevents GitOutbox from accidentally absorbing your active, staged changes into the scheduled background commit.

---

## 5. Branch and Merge Preflights

* **Branch Gate**: GitOutbox checks your active branch using `git symbolic-ref --quiet --short HEAD` (rejecting detached HEAD cleanly). If your workspace is on `feature-branch` but the scheduled item targets `main`, execution halts and pauses. GitOutbox will **never** checkout branches in your workspace.
* **Unsafe Operation Gate**: GitOutbox checks both `--git-dir` and `--git-common-dir` (for linked worktrees). If any of the following markers exist, execution is blocked:
  - `MERGE_HEAD` / `AUTO_MERGE` (Merge in progress)
  - `rebase-merge`, `rebase-apply`, or `REBASE_HEAD` (Rebase in progress)
  - `rebase-apply/applying` (`git am` in progress)
  - `CHERRY_PICK_HEAD` (Cherry-pick in progress)
  - `REVERT_HEAD` (Revert in progress)
  - `sequencer/todo` or `sequencer/head` (Multi-commit sequencer in progress)
  - `BISECT_LOG` (Bisect in progress)
  - `index.lock` (Active or stale index lock)
