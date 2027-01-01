# Running GitOutbox on Windows (SmartScreen Guide)

GitOutbox is currently distributed as an **unsigned** open-source desktop application. On first launch, Microsoft Defender SmartScreen may display an unrecognized-app notice:

- **App:** `GitOutbox.exe` or `GitOutbox_0.3.0_x64-setup.exe`
- **Publisher:** `Unknown publisher`

## Before You Run It: Verify the Checksum

Always download GitOutbox from the official [GitHub Releases](https://github.com/i-ayushsingh/gitoutbox/releases) page and compare its SHA-256 hash against the published `SHA256SUMS.txt`:

```powershell
Get-FileHash -Algorithm SHA256 .\GitOutbox_0.3.0_x64-setup.exe
```

If the hash does not match, **do not run the file**.

## Continuing Past the SmartScreen Prompt

Do **not** disable Windows Defender or SmartScreen system-wide.

If you downloaded the file from the official GitHub release and verified its checksum:
1. Click **More info** in the SmartScreen dialog.
2. Confirm the filename matches the installer or executable you downloaded.
3. Click **Run anyway**.

## Why Does This Warning Appear?

Unsigned binaries always trigger SmartScreen until they are signed with a publicly trusted code-signing certificate and build download reputation over time. *(Note: Microsoft applies reputation building to both OV and EV certificates; EV certificates no longer bypass SmartScreen instantly.)*

Because GitOutbox is an independent, free MIT-licensed open-source project without revenue or telemetry, code signing is planned for a future release once a free open-source signing program (such as SignPath Foundation) is integrated.

You can inspect the full source code, build workflow, and safety contract on GitHub:
- [Git Safety Contract](git-safety.md)
- [Development Guide](development.md)
- [Security Policy](../.github/SECURITY.md)
