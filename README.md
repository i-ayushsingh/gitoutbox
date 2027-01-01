<p align="center">
  <img src="assets/gitoutbox-horizontal-transparent.png" alt="GitOutbox" width="380">
</p>

<h3 align="center">Prepare your commits now. Deliver them when you're ready.</h3>

<p align="center">
  <a href="https://github.com/i-ayushsingh/gitoutbox/releases"><img src="https://img.shields.io/badge/target%20release-0.3.0-2563eb" alt="Target release 0.3.0"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20x64-0078d4" alt="Windows x64">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-16a34a" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/local--first-no%20telemetry-475569" alt="Local-first, no telemetry">
</p>

<p align="center">
  <a href="https://github.com/i-ayushsingh/gitoutbox/releases"><strong>Releases</strong></a> ·
  <a href="docs/README.md"><strong>Documentation</strong></a> ·
  <a href="https://github.com/i-ayushsingh/gitoutbox/issues/new/choose"><strong>Report a Bug</strong></a> ·
  <a href=".github/CONTRIBUTING.md"><strong>Contribute</strong></a>
</p>

<p align="center">
  <img src="assets/screenshots/outbox.png" alt="GitOutbox Outbox showing scheduled commit and push deliveries" width="900">
</p>

---

## What is GitOutbox?

GitOutbox is a local-first Windows desktop app that acts as an outbox for your Git commits. You keep writing code in your usual editor and terminal; when you're ready to organize work, GitOutbox lets you inspect changes, group files into draft commits, and schedule when each commit and push should run.

It is built for developers who want cleaner, smaller commits and intentional delivery timing without juggling stashes, temporary branches, or manual reminders.

---

## How It Works

**Review → Compose → Deliver**

Suppose you just finished three unrelated changes in a project: a pagination bug fix, an API response cleanup, and a README update. Instead of committing everything at once or leaving it sitting unstaged:

1. **Review** the modified, added, deleted, and renamed files side by side with a built-in diff viewer.
2. **Compose** three separate draft commits—each with its own explicit file list, message (or reusable template), and optional immutable snapshot so later edits cannot silently change what you approved.
3. **Deliver** them on your terms: commit now, schedule commits across a window or multiple days, push immediately, or schedule the push separately.

---

## Key Capabilities

- **Visual change review:** Browse working-tree changes and read-only diffs across multiple registered local repositories.
- **Draft commits & batch builder:** Group explicit file paths into drafts, detect overlaps, and split large changes into organized commits.
- **Immutable snapshots:** Capture approved file contents at scheduling time so continuing to work on the same file does not silently alter a queued commit.
- **Commit templates:** Create reusable message templates with file and repository variables (`{filename}`, `{directory}`, `{branch}`, and more).
- **Flexible scheduling:** Run immediately, pick an exact time, space commits at fixed intervals, distribute them inside daily windows or across multiple days, or create recurring schedules.
- **Independent commit & push control:** Commit only, commit and push together, push a batch at the end, or schedule pushes for existing local commits.
- **Outbox & delivery tracking:** Pause, resume, reschedule, retry, or cancel queued work across all repositories from one view.
- **Recovery & execution history:** Local SQLite state survives restarts, reconciles interrupted runs against actual Git `HEAD`, and keeps a redacted activity timeline and rotating local logs.
- **Local-first by design:** Uses your existing Git CLI and credentials—no account, no cloud sync, and no telemetry.

---

## Quick Start

1. **Prerequisite:** Make sure [Git for Windows](https://git-scm.com/download/win) is installed and available on your `PATH`.
2. **Download:** Grab the latest published Windows x64 installer (`GitOutbox_<version>_x64-setup.exe`, per-user, no admin required) from the [GitHub Releases](https://github.com/i-ayushsingh/gitoutbox/releases) page *(note: `0.3.0` is prepared in this repository and will appear on Releases once published)*.
   - A standalone ZIP (`GitOutbox_<version>_x64-standalone.zip`) is planned alongside `0.3.0` if you prefer not to run an installer. Note that standalone does **not** mean portable storage—data is still saved in `%APPDATA%\app.gitoutbox.desktop\`.
   - When `SHA256SUMS.txt` is published on a release, verify your download hash before running it.
3. **First launch:** Because builds are currently unsigned, Windows SmartScreen may show a warning. See the [Windows SmartScreen Guide](docs/SMARTSCREEN_GUIDE.md) before proceeding.
4. **Setup:** Follow the short setup guide to pick a theme, verify your Git installation, and add your first local repository.

Detailed installation, uninstallation, and source-build guides live in [Getting Started](docs/getting-started.md) and [Development Guide](docs/development.md).

<details>
<summary><strong>More Screenshots</strong></summary>

<p><strong>Changes &amp; Diff Viewer</strong></p>
<img src="assets/screenshots/changes-diff.png" alt="Repository changes list and read-only diff viewer in GitOutbox" width="900">

<p><strong>Drafts &amp; Queue</strong></p>
<img src="assets/screenshots/composer.png" alt="Drafts and scheduled queue items in GitOutbox" width="900">

<p><strong>Schedule Preview</strong></p>
<img src="assets/screenshots/schedule-preview.png" alt="Previewing scheduled commit delivery times in GitOutbox" width="900">

<p><strong>Light Theme</strong></p>
<img src="assets/screenshots/light-theme.png" alt="GitOutbox running in light theme" width="900">

</details>

---

## Project Status

GitOutbox is a functional, early-stage open-source project. The core workflow—reviewing changes, building drafts, capturing immutable snapshots, scheduling commits and pushes, and recovering safely after restarts—works end to end today, though bugs and rough edges may still exist.

There is still plenty of room to improve performance, usability, accessibility, and compatibility across different Windows setups and Git configurations. We recommend starting with disposable or non-critical repositories while getting comfortable with how scheduling and recovery behave on your machine. If something feels confusing, slow, or broken, we genuinely want to know—real-world feedback directly shapes what gets fixed next.

---

## Known Limitations

- **Platform:** Windows x64 only for now (no MSI, ARM64, macOS, or Linux builds in `v0.3.0`).
- **Git required:** GitOutbox delegates all repository operations to your local Git CLI and existing credential helpers.
- **Must stay running:** Scheduled deliveries execute while GitOutbox is open (closing the window minimizes it to the system tray by default). Missed schedules after sleep or shutdown follow your configured recovery policy.
- **Unsigned installer:** Releases are currently unsigned, so Windows SmartScreen may display an unrecognized-app notice on first run.
- **Updates:** Update checks are manual (triggered from **Settings → About → Check now**); there is no automatic updater yet.
- **Performance:** Large diffs and snapshot operations run real Git subprocesses on Windows, so latency is bounded by local Git CLI startup time.
- **Workflow scope:** GitOutbox focuses on staging, committing, and pushing—it does not replace your editor, terminal, merge conflict tool, or pull-request workflow. Whole-file staging only (no hunk/line staging yet).

See the [User Guide](docs/user-guide.md) and [Git Safety Contract](docs/git-safety.md) for full details.

---

## Privacy & Safety

- **Local storage:** Repositories stay wherever you keep them. GitOutbox stores its SQLite database, snapshots, backups, and rotating redacted logs under `%APPDATA%\app.gitoutbox.desktop\`.
- **Non-destructive Git contract:** Exact-path staging only (never `git add .` or `-A`), index verification before committing, branch mismatch pauses, unsafe-operation detection (merge/rebase/cherry-pick/revert/bisect), and no auto-checkout, stash, reset, or force-push.
- **Network behavior:** GitOutbox uses the network only for explicit Git and release actions:
  - `git push` when executing scheduled or manual pushes to a remote you configured.
  - `git ls-remote` when verifying remote branch state or inspecting outgoing commits (falling back to local tracking refs when offline).
  - A user-triggered HTTPS request to GitHub Releases only when you click **Check now** in **Settings → About**.
  - No background update polling, no account requirement, no cloud sync, and no telemetry.
- **Security reporting:** Found a vulnerability? Please report it privately following our [Security Policy](.github/SECURITY.md) rather than opening a public issue.
- **No absolute claims:** No desktop tool can guarantee perfection in every repository state—keep normal backups and review paused alerts before retrying.

---

## Why Contribute?

Because GitOutbox is still young, contributors can meaningfully shape how it works and feels. First-time contributors are very welcome, and non-code contributions are just as valuable as pull requests:

- **Share real workflow feedback:** Found something that took five clicks when it should take two? Tell us.
- **Report bugs** with steps to reproduce and sanitized diagnostics from **Settings → Diagnostics**.
- **Test different Git setups** (worktrees, hooks, credential helpers, large repositories, unusual paths) and share edge cases.
- **Improve docs** wherever an explanation felt unclear, incomplete, or outdated.
- **Help with UI polish, accessibility, performance, Windows compatibility, or regression tests.**

Start with our [Contributing Guide](.github/CONTRIBUTING.md) or browse [open issues](https://github.com/i-ayushsingh/gitoutbox/issues).

---

## Future Direction

*Included in `0.3.0` (prepared in this repository):* visual diff review, immutable draft snapshots, independent commit/push scheduling, recurring schedules, recovery history, and hardened Windows packaging.

*Ideas under consideration (not committed dates):* free open-source code signing (e.g., SignPath Foundation), hunk-level staging, macOS/Linux builds, and optional external integrations in a future major release.

---

## License & Acknowledgements

Released under the [MIT License](LICENSE). Built with [Tauri](https://tauri.app/), [React](https://react.dev/), [Rust](https://www.rust-lang.org/), [Tailwind CSS](https://tailwindcss.com/), [Lucide](https://lucide.dev/), and [SQLite](https://sqlite.org/).
