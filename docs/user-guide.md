# User Guide

Reference for daily workflows, scheduling, recovery, storage, privacy, and troubleshooting in GitOutbox `0.3.0`.

## Drafts & Immutable Snapshots

- **Drafts** group explicit relative file paths (including both paths for renames), a target branch, and a commit message. Overlapping paths across active drafts are flagged before scheduling.
- **Commit templates** expand `{filename}`, `{stem}`, `{extension}`, `{directory}`, `{path}`, `{repo}`, `{branch}`, and `{file_count}` locally.
- **Immutable snapshots** capture the approved file content when you schedule a draft so continuing to edit the same file in your editor does not silently change what gets committed. You can compare a snapshot against your current working tree, revise it (which creates a new approval), or discard it.
- Legacy drafts created before snapshots are clearly labeled and fall back to fingerprint checks.

## Scheduling Modes

1. **Exact time:** Assign a specific local date and time to each draft.
2. **Fixed interval:** Start at a chosen time and space commits evenly by a fixed gap (e.g., every 30 minutes).
3. **Daily active window:** Distribute drafts inside a single start–end window using **Even** spacing or **Variable** spacing (deterministic seeded PRNG respecting a minimum gap so you can review execution times visibly).
4. **Multi-day distribution:** Allocate drafts across multiple days, each with its own daily window.

Use **Shuffle** to generate a new seeded order before approving.

## Recurring Rules

Create recurring local-time schedules (`daily`, `weekdays`, `weekly`, or `custom_days`) with either:
- **FIFO mode:** Consumes the next available draft assigned to the repository.
- **Selected drafts mode:** Consumes an explicit ordered list of pinned drafts.

Previews show upcoming execution times in your OS local timezone, including daylight-saving (DST) adjustments. When no drafts remain, the rule pauses safely until you assign more.

## Commit & Push Behavior

Choose the right level of control per delivery:
- **Commit only:** Creates a local commit; never pushes implicitly.
- **Commit and push:** Commits and pushes immediately using your existing Git credentials.
- **Push at end:** Commits items in sequence and performs one push for the batch.
- **Independent commit & push / existing local commit:** Schedule push separately or schedule delivery of an already-committed local OID.

Pushes always target an explicit commit OID and a configured remote—GitOutbox never force-pushes.

## Recovery & Troubleshooting

- **Missed schedules** (PC asleep or app closed) follow your configured policy: `Run immediately`, `Skip`, `Ask` (pauses for review), or `Redistribute`.
- **Failed push retries:** When a commit succeeds but pushing fails (e.g., offline), the item becomes `PushPending`. GitOutbox waits **30s** after failure 1, **120s** after failure 2, and pauses on the **3rd failure** (`Needs Review`) without ever re-committing.
- **Fingerprint or snapshot mismatch:** If files change under a non-snapshot draft, or if a merge/rebase/cherry-pick/revert/bisect/`index.lock` is active, execution pauses cleanly.
- **Crash recovery:** On startup, GitOutbox inspects persisted `pre_commit_head` and actual repository `HEAD` before taking action—it never blindly repeats a commit.
- **Manual resolution vs remote verification:** Resolving an uncertain push without confirming the remote records `manual_override` (`Pushed: Manual (unverified)`) instead of falsely marking it verified.
- **Diagnostics:** Open **Settings → Diagnostics** to copy a redacted summary or export a sanitized JSON diagnostics bundle.

## Data Storage, Backups & Privacy

On Windows, all GitOutbox-owned data lives under:

| Path | Contents |
|---|---|
| `%APPDATA%\app.gitoutbox.desktop\gitoutbox.db` | SQLite database (WAL mode, schema `V10`) |
| `%APPDATA%\app.gitoutbox.desktop\backups\` | Verified `VACUUM INTO` backups created before schema upgrades |
| `%APPDATA%\app.gitoutbox.desktop\snapshots\` | Content-addressed immutable snapshot blobs |
| `%APPDATA%\app.gitoutbox.desktop\logs\` | Bounded rotating redacted logs (`5 × 2 MB`) |
| `%APPDATA%\app.gitoutbox.desktop\diagnostics\` | User-exported diagnostics bundles |
| `%LOCALAPPDATA%\app.gitoutbox.desktop\EBWebView\` | WebView2 browser profile cache |

- GitOutbox **never** collects or stores passwords, SSH keys, or OAuth tokens.
- Logs, errors, and diagnostics bundles redact tokens, query parameters, and auth headers before writing, and never include file contents or diffs.
- Removing a repository from GitOutbox only removes its tracking entry—your files and `.git/` history are never deleted.

## Frequently Asked Questions

**Does GitOutbox need to stay open?**
Yes. Closing the window minimizes it to the system tray by default so scheduled tasks keep running. Exiting from the tray pauses scheduling until next launch (a confirmation dialog warns if active work is queued).

**Can I use private repositories?**
Yes. GitOutbox invokes your local `git` CLI, so any repository you can commit and push from your terminal works with your existing credential helper or SSH agent.

**Why did a file change not appear as a rename?**
Git reports staged renames as `Renamed`. Unstaged moves appear as a `Deleted` + `Untracked` pair, which is the safest exact-path representation.

**Does GitOutbox support hunk-level staging?**
Not yet—staging currently operates on whole file paths only.
