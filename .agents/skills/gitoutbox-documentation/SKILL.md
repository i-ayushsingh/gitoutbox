---
name: gitoutbox-documentation
description: >-
  Documentation ownership, relative linking, version accuracy, existing vs
  planned clarity, and historical record preservation rules for GitOutbox.
---

# GitOutbox Documentation

## Activation Criteria
Activate when creating, editing, moving, or reviewing markdown documentation, READMEs, templates, guides, or roadmaps.

## Relevant Locations
- `docs/README.md` — central documentation navigation index
- `docs/product/{GitOutbox-PRD,DECISIONS,ROADMAP}.md` — authoritative product direction
- `ROADMAP.md` — concise public-facing roadmap linking to `docs/product/ROADMAP.md`
- `docs/audit/` & `docs/stabilization/` — historical evidence records (do not rewrite history!)
- `AGENTS.md` — compact cross-agent contract

## Required Prior Knowledge
- Current app version: `0.2.2` (must stay synchronized across `package.json`, `Cargo.toml`s, `tauri.conf.json`, `LeftRail.tsx`, `SettingsView.tsx`).
- Never use absolute `file:///c:/Projects/...` links or reference old `Gitlater` paths.
- Never reference nonexistent `%APPDATA%\app.gitoutbox.desktop\logs` unless rotating file logs are actually implemented.
- Never frame Variable Spacing or Shuffle as mimicking human coding rhythm (`PROD-01`).

## Procedure
1. Check whether an existing doc already owns the topic — update it instead of duplicating.
2. Use relative Markdown links and verify they resolve locally.
3. Explicitly label **existing** vs **planned** behavior.
4. Preserve historical audit/stabilization reports untouched when later fixes land.
5. Update docs in the same change as behavior/contract changes.

## Constraints
- Never invent contact emails, GPG keys, benchmark numbers, or unsupported features.
- Keep `AGENTS.md` concise — move specialized procedures to `.agents/skills/gitoutbox-*/`.

## Verification Commands
- Relative link check script (CI / local PowerShell or Node check)
- Search for `file:///c:/Projects/` and `Gitlater`

## Common Mistakes
- Copying full PRDs or audit reports into `AGENTS.md`.
- Claiming SHA-256 fingerprints when `git hash-object` uses repo object format (SHA-1 default).
- Claiming `2^n * 5s` retry backoff when code uses `30s`, `120s`, then pauses on 3rd failure.

## Completion Checklist
- [ ] All links are relative and resolve
- [ ] Version strings accurate
- [ ] Existing vs planned clearly separated
- [ ] No duplicated authoritative instructions
