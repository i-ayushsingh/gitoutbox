# Getting Started

This guide covers installing, updating, uninstalling, and setting up your first repository in GitOutbox `0.3.0` on Windows x64.

## Requirements

- **Operating System:** Windows 10 (64-bit, updated) or Windows 11 (64-bit).
- **Git:** [Git for Windows](https://git-scm.com/download/win) installed and available on `PATH` (Git `2.25+` recommended).
- **WebView2:** Pre-installed on Windows 11 and modern Windows 10. The installer embeds the Microsoft Edge WebView2 bootstrapper (`embedBootstrapper`) to install it automatically if missing.

## Installation Options

Download from the [GitHub Releases](https://github.com/i-ayushsingh/gitoutbox/releases/latest) page:

1. **`GitOutbox_0.3.0_x64-setup.exe` (Recommended)**
   - Installs per-user (no administrator privileges required).
   - Lets you choose the installation directory.
   - Adds a Start Menu entry and an optional desktop shortcut.
   - Registers GitOutbox in **Windows Settings → Apps → Installed apps**.
   - Offers to launch GitOutbox when setup finishes.
   - Works offline on machines that already have Microsoft Edge WebView2.
2. **`GitOutbox_0.3.0_x64-standalone.zip`**
   - Runs `GitOutbox.exe` directly without running an installer.
   - **Important:** Standalone does **not** mean portable storage. Your SQLite database, snapshots, logs, and settings are still stored under `%APPDATA%\app.gitoutbox.desktop\`, and WebView2 state lives under `%LOCALAPPDATA%\app.gitoutbox.desktop\EBWebView`.

### Verifying Downloads

Compare the downloaded file against `SHA256SUMS.txt` on the release page:

```powershell
Get-FileHash -Algorithm SHA256 .\GitOutbox_0.3.0_x64-setup.exe
```

## First Launch & Adding Your First Repository

Because GitOutbox is currently unsigned, Windows SmartScreen may show an unrecognized-app prompt on first run. See the [Windows SmartScreen Guide](SMARTSCREEN_GUIDE.md).

During onboarding:
1. Choose your preferred theme (`Graphite`, `OLED`, `Light`, or `System`).
2. Confirm GitOutbox detects your local Git installation and identity (per-repository identity also works; if Git is missing, install Git for Windows and click **Retry**).
3. Select your first local Git repository. GitOutbox reads status and diffs locally—it does not modify your working tree until you schedule or execute a commit.

*Tip:* Start with a disposable or non-critical repository while getting familiar with drafts, snapshots, and scheduling.

## Upgrading & Preview Coexistence

- Installing a newer version over an existing GitOutbox installation preserves your repositories, drafts, templates, schedules, and history.
- Before applying a database schema upgrade, GitOutbox runs `PRAGMA quick_check`, saves a verified backup under `%APPDATA%\app.gitoutbox.desktop\backups\`, and migrates atomically.
- Downgrading to an older version than the installed build or database schema is blocked to prevent data corruption.
- **Preview builds** use a separate application identifier (`app.gitoutbox.preview`), separate storage folders, separate Start Menu shortcuts, and a separate startup registry entry (`GitOutbox Preview`), so Preview and Production can coexist safely.

## Checking for Updates

GitOutbox never checks for updates automatically in the background. Open **Settings → About** and click **Check now** to query GitHub Releases on demand and open the official release page in your browser if a newer version is available.

## Uninstalling

Uninstall GitOutbox from **Windows Settings → Apps → Installed apps** (or run the uninstaller in the install folder):

- Removes installed binaries, Start Menu entry, desktop shortcut, Installed Apps registration, and GitOutbox's own HKCU startup entry (`Run\GitOutbox`).
- **Preserves application data by default** under `%APPDATA%\app.gitoutbox.desktop\`.
- You may optionally opt in to removing GitOutbox's application data during uninstall (unchecked by default).
- **Never deletes your Git repositories, `.git/` folders, commit history, or unrelated files.**

To remove leftover application data manually after uninstalling:
- Delete `%APPDATA%\app.gitoutbox.desktop\`
- Delete `%LOCALAPPDATA%\app.gitoutbox.desktop\`
