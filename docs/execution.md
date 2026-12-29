# Background Execution Engine

The background execution engine manages the automated lifecycle of staging, committing, and pushing scheduled drafts.

---

## 1. Background Worker Loop

The executor loop is initialized when Tauri boots. It runs as a detached asynchronous task in Rust:
* **Tick Interval**: Every 5 seconds, the worker queries the SQLite database for any items in the `Scheduled` state whose `scheduled_time` is less than or equal to the current time.
* **Concurrency Locking**: To prevent conflicts in repositories (e.g. concurrent operations on the same working directory), the worker utilizes a global `ExecutionLocks` registry. It locks the repository ID during execution so that other background tasks or manual IPC commands for the same repository must wait.

---

## 2. Queue Item State Machine

Items transition through several distinct states durably recorded in SQLite:

```mermaid
stateDiagram-v2
    [*] --> Draft : Created
    Draft --> Scheduled : Scheduled via Composer
    Scheduled --> Running : Due for Execution
    Running --> Staging : Staging Files
    Staging --> VerifyIndex : Index Verification
    VerifyIndex --> Committing : Verification Succeeded
    VerifyIndex --> Paused : Verification Failed (Aborts)
    Committing --> Pushing : Commit Succeeded (Push required)
    Committing --> Completed : Commit Succeeded (Commit Only)
    Pushing --> Completed : Push Succeeded
    Pushing --> PushPending : Push Failed (Network error)
    PushPending --> Completed : Retry Succeeded
    PushPending --> Paused : Retry Exhausted (3 failures)
    Running --> Paused : Preflight Mismatch / Fingerprint Conflict
    Paused --> Scheduled : Rescheduled / Retried manually
    Completed --> [*]
```

* **Draft**: Created in the workspace. Staged files are assigned but not committed.
* **Scheduled**: Timestamps assigned; waiting for scheduled execution time.
* **Running**: Active execution phase.
* **PushPending**: Commit created successfully, but the push failed (e.g., offline). The item will attempt push-only retries.
* **Completed**: Successfully committed (and pushed, if configured).
* **Paused**: Execution halted due to preflight mismatch, fingerprint changes, or maximum retries exhausted. Requires developer review.

---

## 3. Preflight Checks

Before staging or committing, the executor runs several safety assertions:
1. **Repository Availability**: Verifies the repository path exists and is a valid Git directory.
2. **Current Branch Verification**: Checks that the active checkout branch matches the target branch of the scheduled item. If they differ, it pauses (it will never run checkouts automatically).
3. **Fingerprint Validation**: Compares the current workspace file content hashes against the hashes saved at scheduling time. Any mismatch causes the execution to pause to prevent committing unintended edits.
4. **Operation-in-Progress Detection**: Confirms there are no active merges, rebases, cherry-picks, reverts, or bisects in progress.
5. **Pre-staged Index Protection**: Confirms the staging area (index) contains no unrelated pre-staged files. If unexpected files are already staged, it pauses to avoid absorbing unrelated work.

---

## 4. Staging & Index Verification

Once preflight checks pass:
1. The executor runs `git --literal-pathspecs add -- <paths>` strictly for the explicit file paths assigned to the item (including both paths for renames).
2. It runs `git diff --cached --no-renames --name-only -z` to inspect the Git index.
3. It asserts that the files staged in the index match the expected paths exactly, then verifies post-stage fingerprints.
4. If there is a mismatch, only newly staged paths (never user pre-staged overlaps) are unstaged and the execution pauses.
5. On commit failure or post-commit persistence error, `CommitFailure` distinguishes `NotCreated`, `Created { hash }`, and `Uncertain` — never falsely claiming `"Commit created: no"`.

---

## 5. Retry and Backoff Algorithm

If a push fails after a commit is created (e.g. offline network):
* The item transitions to `PushPending` (push-only retry — never recommits).
* Retries wait **`30s`** after failure 1 and **`120s`** after failure 2 (`src-tauri/src/lib.rs`).
* On the **3rd failure**, execution halts, the item transitions to `Paused` (`Needs Review`), and a desktop notification is sent.
* Deferred `push_at_end` items remain `PushPending` while future `push_at_end` items on the same branch are still scheduled beyond `now`.
