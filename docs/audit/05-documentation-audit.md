# 05 — Documentation & AI-Readiness Audit Report

**Verification status:** All findings are `code-verified` from read-only inspection of root docs, `docs/`, `.github/`, `.agents/`, `.opencode/`, and `Internal development workspace/`.

---

## 1. Documentation Inventory Summary

| Path | Tracked | Freshness vs `v0.2.2` | Key Issues |
|---|---|---|---|
| `README.md` | Yes | Stale/Mixed | Badge says `v0.1.0`; lists `v0.2.0` as upcoming; claims SHA-256 & "natural-looking intervals". |
| `ROADMAP.md` | Yes | Stale | `v0.2.0` still Near-Term; mentions `tauri-plugin-autostart` (code uses `reg.exe`). |
| `CHANGELOG.md` | Yes | Current | Covers `v0.1.0`–`v0.2.2`, missing `## Unreleased` section (referenced by PR template). |
| `CONTRIBUTING.md` | Yes | Outdated links | 4 broken `file:///c:/Projects/Gitlater/...` links; asks for Prettier (no config/script). |
| `SECURITY.md` | Yes | Broken/Stale | Supports `v0.1.x` only; email/GPG say `"We will update this in some time."` |
| `SUPPORT.md` | Yes | Outdated | 2 broken `Gitlater` links; points to nonexistent `%APPDATA%\app.gitoutbox.desktop\logs`. |
| `CODE_OF_CONDUCT.md` | Yes | Incomplete | Placeholder email `conduct@gitoutbox.org` (`line 61`). |
| `AGENTS.md` | Yes | Stale refs | Links gitignored specs (`GitOutbox_AI_Build_Spec.md`, `docs/BUILD_STATUS.md`); duplicate line 32/36. |
| `skills-lock.json` | Yes | Inconsistent | Tracked even though `.agents/` (where `frontend-design` lives) is gitignored. |
| `docs/architecture.md` | Yes | Inaccurate | Claims React 18 (actual `19.3.1`), `migrations` table (actual `PRAGMA user_version` + `queues`), 3 broken `Gitlater` links. |
| `docs/build.md` | Yes | Stale | Shows `0.1.0` installer filenames; 1 broken `Gitlater` link. |
| `docs/execution.md` | Yes | Inaccurate | Wrong retry formula (`2^n * 5s` vs `30s/120s`, pause on 3rd failure); typo "Pre-staged Stash Protection"; omits `push_at_end`. |
| `docs/faq.md` | Yes | Partially stale | References nonexistent `"Update Fingerprint"` button. |
| `docs/git-safety.md` | Yes | Partially inaccurate | Claims SHA-256 + file size, `symbolic-ref`, `REBASE_HEAD` (doesn't match current code). |
| `docs/scheduler.md` | Yes | Stale / Risky | Broken `Gitlater` link; typo "Spates"; line 51 *"Simulates a natural human coding rhythm"*. |
| `docs/SMARTSCREEN_GUIDE.md` | Yes | Broken link | Links `../GitOutbox_AI_Build_Spec.md` (missing at root). |
| `tools/demo-data/README.md` | Yes | Current | Not linked from `CONTRIBUTING.md`. |
| `.github/DISCUSSION_TEMPLATE.md` | Yes | Broken link | `file:///c:/Projects/Gitlater/CODE_OF_CONDUCT.md` (`line 13`). |
| `.github/ISSUE_TEMPLATE/bug_report.md` | Yes | Stale | Example `v0.1.0`; nonexistent `logs/` dir. |
| `.github/PULL_REQUEST_TEMPLATE.md` | Yes | Minor drift | References missing `## Unreleased` in `CHANGELOG.md`. |
| `Internal development workspace/*` | No (gitignored) | Historical/Frozen | `BUILD_STATUS.md` stops at v0.1.0 RC; `GitOutbox_AI_Build_Spec.md` frozen at MVP v0.1; 3rd copy of git-safety skill. |
| `.agents/AGENTS.md` + `.agents/skills/*` | No (gitignored) | Active/Drifted | Shorter/newer than `.opencode/skills/*`. |
| `.opencode/skills/*` | No (gitignored) | Drifted | Earlier longer versions (2026-07-13) of same 3 GitOutbox skills. |

---

## 2. Findings (`DOC-01` – `DOC-12`)

| ID | Severity | Status | Summary | Evidence | Complexity |
|---|---|---|---|---|---|
| `DOC-01` | P1 | verified problem | **12 broken absolute `file:///c:/Projects/Gitlater/...` links** in public docs & GitHub template. | `CONTRIBUTING.md:10-13`, `SUPPORT.md:11,38`, `docs/architecture.md:71,78,92`, `docs/build.md:64`, `docs/scheduler.md:3`, `.github/DISCUSSION_TEMPLATE.md:13`. | S |
| `DOC-02` | P1 | verified problem | **Placeholder contacts & stale supported version** in `SECURITY.md` and `CODE_OF_CONDUCT.md`. | `SECURITY.md:9-10,29-30`, `CODE_OF_CONDUCT.md:61`. | S |
| `DOC-03` | P1 | verified problem | **Dangling references to gitignored internal docs** in `SMARTSCREEN_GUIDE.md:52`, `AGENTS.md:8-9,122`, `.agents/AGENTS.md:8,24`. | Files live in gitignored `Internal development workspace/`. | S |
| `DOC-04` | P1 | verified problem | **Technical inaccuracies** in public docs: SHA-256 vs `git hash-object` (SHA-1 default), retry formula `2^n*5s` vs `30s/120s` (pause on 3rd failure, 300s arm unreachable), `migrations` table vs `PRAGMA user_version` + `queues`, React 18 vs `19.3.1`, duplicate line in `AGENTS.md:32,36`, typos. | `README.md:79`, `docs/git-safety.md:19`, `docs/execution.md:55,75`, `docs/architecture.md:43,64`, `docs/scheduler.md:32`, `AGENTS.md:32,36`. | S |
| `DOC-05` | P2 | verified problem | Version drift (`v0.1.0`/`v0.2.0` vs `0.2.2`) and **missing `v0.2.2` git tag** despite release commit `eec6bd6`. | `git tag -l` shows `v0.1.0`, `v0.2.0`, `v0.2.1` only. | S |
| `DOC-06` | P2 | verified problem | Nonexistent `%APPDATA%\app.gitoutbox.desktop\logs` referenced in `SUPPORT.md:20`, `bug_report.md:28`, `SettingsView.tsx:714`. | No file logging exists in Rust. | S |
| `DOC-07` | P2 | verified problem | Missing docs: release/versioning checklist, `Paused`/`PushPending` recovery guide, DB schema reference, IPC reference, testing guide, CSP posture note. | Verified absence in `docs/`. | M |
| `DOC-08` | P2 | verified problem | **3 drifted copies of GitOutbox skills** across `.agents/skills/`, `.opencode/skills/`, and `Internal development workspace/GITOUTBOX_GIT_SAFETY_SKILL.md` (all gitignored). | Verified line-count/date divergence. | S |
| `DOC-12` | P2 | verified problem | **Missing repo hygiene configs:** `.editorconfig`, `.gitattributes`, `rustfmt.toml`, `clippy.toml`, `deny.toml`, ESLint, Prettier, `justfile`. Mixed CRLF/LF endings. | Verified absent at repo root. | S |
| `DOC-09` | P3 | verified problem | Split rule authority between tracked `AGENTS.md` and gitignored `.agents/AGENTS.md` (useful verification terms invisible to contributors/other agents). | `AGENTS.md` vs `.agents/AGENTS.md`. | S |
| `DOC-10` | P3 | potential risk | Duplicate asset `gitoutbox-horizontal-transparent.png` (209 kB) and two overlapping Python icon scripts (`0.92` vs `0.85` fill ratio). | `scripts/crop_and_generate_icons.py`, `scripts/optimize_icons.py`. | S |
| `DOC-11` | P3 | verified problem | Untracked LinkedIn draft PNGs (1.69 MB + 531 kB), unused `src-tauri/icons/{android,ios}/`, spaces in `Internal development workspace/`, orphaned tracked `skills-lock.json`. | Root & `assets/linkedin/`. | S |

---

## 3. AI-Assisted Development Readiness

- **Strengths:** Root `AGENTS.md` is crisp, unambiguous, and prioritizes Git safety invariants and zero-dependency `gitoutbox-core`.
- **Gaps:** Anchored to MVP v0.1 phases instead of current maintenance rules; references gitignored internal docs; duplicated/gitignored skills across `.agents/` and `.opencode/`; no `.github/copilot-instructions.md` pointer; mixed CRLF/LF and missing format/lint configs cause noisy agent diffs.
- **Recommendation:** Keep **one** canonical tracked `AGENTS.md` (folding in `runtime-verified`/`test-verified`/`code-verified` terminology), consolidate skills into a single source of truth, and replace broken internal links with public `docs/` links.
