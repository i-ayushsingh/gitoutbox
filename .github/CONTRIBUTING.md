# Contributing to GitOutbox

Thank you for checking out GitOutbox! We welcome contributions of all kinds—whether you are fixing a subtle Git edge case, tightening a sentence in the docs, or reporting a confusing interaction.

## Ways to Help (Including First-Time Contributions)

You do not need to write Rust to contribute meaningfully:

- **Bug reports:** Clear reproduction steps on real Windows setups are hugely valuable.
- **Workflow testing:** Try GitOutbox against different repository layouts (renames, worktrees, hooks, large diffs, credential helpers) and report surprises.
- **Documentation:** Fix unclear instructions, typos, or missing troubleshooting tips.
- **Accessibility & UX:** Keyboard navigation, focus management, contrast, and scaling feedback (100%–200% Windows DPI).
- **Performance:** Profiling slow repository operations on large repos.
- **Tests:** Adding regression tests for bugs in `crates/gitoutbox-core/`, `src-tauri/tests/`, or `tests/`.

### Proposed GitHub Label Taxonomy

*(For maintainer reference when organizing issues — remote labels are managed on GitHub.)*

| Label | Purpose |
|---|---|
| `bug` | Confirmed unexpected behavior or regression |
| `enhancement` | New capability or UX improvement |
| `documentation` | Guides, README, comments, and troubleshooting |
| `good first issue` | Small, self-contained task welcoming newcomers |
| `help wanted` | Extra community help encouraged |
| `accessibility` | Keyboard, screen reader, contrast, or DPI scaling |
| `performance` | Startup, diff, snapshot, query, or memory improvements |
| `Windows` | Windows packaging, tray, notifications, paths, or WebView2 |
| `Git safety` | Staging, fingerprints, branch guards, recovery, or hooks |

## Prerequisites

- **Node.js** `22+` (with `npm`)
- **Rust** stable (`x86_64-pc-windows-msvc` for Windows builds)
- **Git** `2.25+` on `PATH`
- **Visual Studio Build Tools 2022** (`VCTools` C++ workload + Windows SDK) on Windows

## Repository Structure

```text
.github/      Community docs, issue/PR templates, CI & release workflows
assets/       Brand marks and public screenshots
crates/       Pure-std Rust core library (gitoutbox-core)
docs/         User guides, safety contract, and development documentation
public/       Static web assets (theme bootstrap)
src/          React 19 + TypeScript + Tailwind CSS v4 frontend
src-tauri/    Tauri 2 desktop shell, SQLite DB, scheduler, packaging
tests/        Frontend unit and component tests (Vitest + RTL)
tools/        Build, QA isolation, demo data, and hygiene scripts
```

## Getting Started Locally

```powershell
git clone https://github.com/i-ayushsingh/gitoutbox.git
cd gitoutbox
npm ci
npx tauri dev
```

*(Run `npm run dev` if you only want the Vite frontend server.)*

## Checks & Tests

Run these before opening a pull request:

```powershell
npm run check                                       # typecheck, lint, format, tests, build
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --no-deps -- -D warnings
cargo test --workspace --no-fail-fast
powershell -ExecutionPolicy Bypass -File tools/repo-hygiene-check.ps1
```

Always use disposable temporary repositories for testing—never run automated tests against personal repositories or production `%APPDATA%\app.gitoutbox.desktop\`.

## Architecture & Safety Expectations

- Keep `crates/gitoutbox-core` **zero-dependency (pure `std`)**.
- React handles presentation and interaction only; Git execution, locks, scheduling, and SQLite persistence belong in Rust.
- Always invoke Git via `std::process::Command` with argument arrays—never shell string concatenation.
- Never introduce `git add .`, `git add -A`, auto-checkout, auto-stash, hard resets, or force-pushes in scheduled execution.
- Validate explicit staged paths (`--no-renames`), preserve pre-staged unrelated user work, fail closed on mismatches, and redact credentials/tokens before logging or persisting.

## Pull Requests

1. Branch from `next` (or `main` for targeted hotfixes).
2. Keep changes focused and small; avoid unrelated formatting churn.
3. Add or update tests and relevant documentation when behavior changes.
4. Confirm all checks pass and attach screenshots for visual UI changes.
5. Never commit local `.db` files, logs, build outputs, secrets, or personal paths.

Please follow our [Code of Conduct](CODE_OF_CONDUCT.md).
