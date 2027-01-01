# Security Policy

## Supported Versions

Only the latest public release receives security fixes.

| Version | Supported |
|---|---|
| `0.3.x` | Yes |
| `0.2.x` | Security migration guidance only |
| `< 0.2.0` | No |

## Scope

This policy covers the GitOutbox desktop application (`src-tauri/`), the pure-Rust core (`crates/gitoutbox-core/`), the frontend UI (`src/`), and the Windows packaging scripts under `tools/` and `.github/workflows/`.

GitOutbox operates locally on your machine:
- It uses your existing Git CLI and OS credential helpers; it does not collect or store passwords, SSH keys, or OAuth tokens.
- It does not upload repository contents or diffs and sends no telemetry.
- It only connects to the network when you push to a remote you configured or when you manually click **Check now** for updates in **Settings → About**.

## Reporting a Vulnerability

Please **do not** open a public issue for security vulnerabilities.

Use GitHub's **Private Vulnerability Reporting** (**Security → Report a vulnerability**) on the [GitOutbox repository](https://github.com/i-ayushsingh/gitoutbox/security).

*(A dedicated security email address and GPG key have not yet been published.)*

Please include:
- A clear description of the issue and its potential impact.
- Steps to reproduce using a disposable test repository.
- Your GitOutbox, Windows, and Git versions.

## Disclosure Approach

We aim to acknowledge private reports promptly, investigate with disposable reproduction cases, and publish a coordinated fix and release note once validated.
