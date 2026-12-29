# 06 — Feature Inventory & Ethical Evaluation

**Scope:** All implemented, partial, and missing features cross-checked against `Internal development workspace/GitOutbox_AI_Build_Spec.md` (MVP v0.1) and `ROADMAP.md`, plus ethical review of contribution-activity framing.  
**Verification status:** `code-verified` from source inspection.

---

## 1. Feature Inventory

### Implemented
- **Onboarding & Git CLI check** (`OnboardingFlow.tsx`, `commands.rs:63-88`) — 4-step flow + replay from Settings.
- **Multi-repository management** (`LeftRail.tsx`, `commands.rs:89-149`) — add, switch, remove *(count bug `BE-02`/`FE-01`)*, open in Explorer *(unvalidated `SEC-02`)*.
- **Change detection** (`change.rs`, `ChangesView.tsx`) — untracked, modified, deleted, renamed via `porcelain=v2 -z` *(missing "All" tab `FE-03`; rename `original_path` bug `GS-01`)*.
- **Commit groups & drafts** (`ComposerDialog.tsx`, `BatchDraftDialog.tsx`, `EditDraftDialog.tsx`, `DraftsView.tsx`) — single-file, multi-file, and batch draft creation; edit message/files; remove; return to draft.
- **Templates** (`template.rs`, `src/lib/templates.ts`, `TemplatesView.tsx`, `TemplateEditorDialog.tsx`) — 5 built-in + custom CRUD, duplicate, 8 variables (`{filename}`, `{stem}`, `{extension}`, `{directory}`, `{path}`, `{repo}`, `{branch}`, `{file_count}`).
- **Four schedule modes** (`scheduler.rs`, `ScheduleComposer.tsx`) — Exact time, Interval, Window (even / variable seeded PRNG), Multi-day allocation, Shuffle Schedule.
- **Three execution modes** (`execution.rs`) — `commit_only`, `commit_and_push`, `push_at_end` *(deferred push bug `BE-03`)*.
- **Safety gates** (`executor.rs`, `git.rs`) — branch check, pre- and post-stage fingerprints, strict pre-staged check, unsafe-op pause, canonicalized repo identity *(see P0/P1 findings in [03-git-safety-audit.md](03-git-safety-audit.md))*.
- **Missed-schedule policies** (`lib.rs:71-175`) — Run immediately, Skip, Ask (pause), Redistribute *(runs even when scheduler paused `BE-12`; bypassed on sleep/wake `BE-14`)*.
- **Durable queue & crash recovery** (`db.rs`) — SQLite WAL, `pre_commit_head` attribution, push-only retry *(see `BE-03`, `GS-05`, `GS-07`)*.
- **Global views** (`App.tsx`) — Today & All Queues.
- **Activity & System Logs** (`ActivityView.tsx`, `SettingsView.tsx`) — search, category/level filters, copyable text export modal *(event categorization bugs `FE-02`)*.
- **System tray & Windows notifications** (`lib.rs:371-460`) — Open, Pause/Resume Scheduler, Quit with confirmation *(omits `Running`/`PushPending` `BE-21`)*, granular notification toggles.
- **Windows autostart toggle** (`commands.rs:656-683`) — implemented via `reg.exe` Run key (differs from `ROADMAP.md` mention of `tauri-plugin-autostart`).
- **Update check** (`SettingsView.tsx:217-252`) — manual GitHub Releases check *(fragile `!== "v0.2.2"` comparison `FE-20`)*.

### Partially Implemented
- **Retry policy** — pauses on 3rd failure (2 delayed retries: `30s`, `120s`; `300s` arm unreachable) vs docs claiming `2^n * 5s` / 3 retries.
- **Needs Review / fingerprint refresh UX** — recapture happens via Edit Scheduled Item / Reschedule; no dedicated one-click diff + Accept Latest button.
- **Activity export & diagnostics** — modal prints last 100 events as text; no save-to-file dialog or sanitized diagnostics bundle.
- **Multi-branch target queues** — items store `target_branch` and pause on mismatch; no per-repo branch selector or settings tab.
- **System tray** — lacks spec §18 `"Show next scheduled item"` entry and dynamic visual state icon (`ROADMAP.md` v0.2.0).

### Missing (from Spec & Roadmap)
- Drag-and-drop queue reordering (`spec §4, §20`).
- Duplicate item / Move between days (`spec §20`).
- Dedicated Repository History & Repository Settings tabs (`spec §19`).
- Global keyboard shortcuts (`Ctrl+O/K/R/F/N/Enter/,`) & command palette (`spec §35`).
- Visual Git diff viewer (unified / side-by-side) (`ROADMAP.md` v0.3.0).
- Immutable draft snapshots (preserve reviewed content even if user keeps editing).
- Independent `push-later` workflow (commit now, schedule push later).
- Pre-execution shell/lint/test hooks (`ROADMAP.md` v0.3.0).
- Custom SQLite DB path (`ROADMAP.md` v0.3.0).
- macOS & Linux support (`ROADMAP.md` v0.4.0+).
- Scheduled pull sync, CLI (`gitoutbox-cli`), local MCP server for AI-agent draft handoff.

---

## 2. Ethical Evaluation: Contribution-Activity Framing

### `PROD-01` — P1 — `verified problem` — Docs frame Variable Spacing as mimicking human coding rhythm
- **Evidence:**
  - `docs/scheduler.md:51`: *"Simulates a natural human coding rhythm by generating varying gaps between commits."*
  - `README.md:43`: *"Generate variable, **natural-looking intervals** between commits using a deterministic seeded PRNG."*
  - `CHANGELOG.md:127`: *"Natural-looking gaps generated using a seeded PRNG for predictability in test environments."*
  - Contradicts `Internal development workspace/GitOutbox_AI_Build_Spec.md:82` (§5 Non-goals): explicitly prohibits *"Backdating commits, Contribution-graph optimization, Features framed as making automation look human."*
- **Verified positive fact:** Zero commit backdating exists anywhere in code (no `GIT_AUTHOR_DATE`, `GIT_COMMITTER_DATE`, or `--date`). Commits run exclusively at scheduled wall-clock time.
- **Impact:** Reputational risk — frames a legitimate workflow utility as contribution-graph gaming ("fake green squares").
- **Recommended solution:** Reframe Variable Spacing as **"Jittered / Staggered delivery"** (spreading CI/webhook load or review pacing across a work window). Remove *"natural human coding rhythm"* and *"natural-looking"* from `README.md` and `docs/scheduler.md`. Add an explicit **"Ethics & Scope"** statement to `README.md`.
- **Complexity:** S | **Dependencies:** None.

---

## 3. Legitimate Developer Workflow Automation Opportunities

### `PROD-02` — P3 — `optional improvement`
1. **Push-later workflow** — Commit immediately when a logical unit finishes (honest timestamp, instant local VCS safety), schedule `git push` for working hours / off-peak CI windows.
2. **Immutable draft snapshots** — Store reviewed blobs/trees in isolated Git objects/refs so continuing to edit working-tree files doesn't force constant `Needs Review` pauses.
3. **Built-in diff review** — Inspect exact file diffs before scheduling or refreshing fingerprints.
4. **Pre-execution verification gates** — Optional per-repo lint/test/typecheck command before commit/push, failing closed.
5. **CLI companion (`gitoutbox-cli`)** — Terminal control over queue/status/pause using shared Rust crates.
6. **Local MCP server (draft-only by default)** — Let AI coding agents inspect changes and submit proposed commit groups to GitOutbox for human review & diff inspection before anything is committed or pushed.
