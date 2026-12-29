# GitOutbox — Master Modernization Roadmap (Phase 0–10)

**Source:** [GitOutbox-PRD.md](GitOutbox-PRD.md) & [DECISIONS.md](DECISIONS.md)  
**Baseline:** `v0.2.2` on branch `next` @ `bf326fc`

---

## 1. Master Phase Plan (Preserving Phase 0–10 + Phase 0.5)

| Phase | Name | Status | Primary Deliverables |
|---|---|---|---|
| **0** | Complete Repository Audit | **Complete** | Read-only audit across 11 reports in `docs/audit/`. |
| **0.5** | Verification & Stabilization (0.5A–0.5H) | **Complete** | MSVC baseline, `tsx@4.23.16`, `vite@8.3.7` security patch, P0/P1 safety/runtime/IPC/UI fixes, `190/190` passing Rust tests, `3/3` frontend test files, `cargo fmt` clean (`docs/stabilization/`). |
| **1** | Product Definition | **Complete** | Authoritative [GitOutbox-PRD.md](GitOutbox-PRD.md), [DECISIONS.md](DECISIONS.md), this roadmap, and `PROD-01` copy alignment. |
| **2** | Development Infrastructure | Pending | Consolidate agent instructions & documentation, set up CI (`next`, tags, fmt, clippy, audit, link-check, release build), maintain regression matrix tied to `R01`–`R10`. Track `CI-01`/`02`, `DOC-01`–`04`. |
| **3** | Design System | Pending | Shared design tokens (system/light/dark themes, offline fonts, WCAG AA), accessible modal/menu primitives, focus/motion rules, review & recovery flow validation. Track `FE-06`–`08`. |
| **4** | Frontend Reconstruction | Pending | Rebuild desktop views around Changes, Drafts, Outbox, Activity, Templates, Settings; synchronize backend Tauri events; fix stale refresh behavior. Track `FE-04`, `FE-18`, `FE-23`. |
| **5** | Backend & Storage Architecture | Pending | Immutable draft snapshots, bounded SQLite locking, V4 indexes, N+1 batching, transactional migrations, single-instance guard, `db.rs` split, upgrade/recovery safety. Track `BE-05`, `DB-02`, `DB-04`, `PERF-01`/`02`. |
| **6** | Core Features | Pending | Independent delivery (`commit now`, `commit later`, `commit now + push later`, `schedule both`, schedule existing local commit), scheduling previews (TZ/DST, midnight windows), draft management & duplication. |
| **7** | Safety & Hardening | Pending | Explicit WebView2 CSP, subprocess cleanup verification, index preservation, exact-range remote delivery, credential redaction, symlink/LFS/mode limits. Track `SEC-01`, `GS-06` (symlinks/LFS/mode). |
| **8** | QA & Evidence | Pending | Windows release gates: safety matrix, scheduling/sleep/DST, usability (4/5 testers), offline & `v0.2.2` DB upgrade, scaling (100/125/150/200%), performance benchmarks on named reference hardware. |
| **9** | Distribution | Pending | Installer, upgrade & uninstall testing, accurate scheduling/recovery/SmartScreen docs, asset optimization (`PERF-03`). |
| **10** | Launch | Pending | Demonstrate the three release-defining journeys with genuine work; verify no human-activity simulation claims remain across all public copy (`PROD-01`). |

---

## 2. Requirements Traceability (`R01`–`R10`)

| ID | Requirement | Status Today (`v0.2.2`) | Implementation Phases | Acceptance Criteria |
|---|---|---|---|---|
| **R01** | Register multiple local repos; show path, branch, remote, pending work. | **Partial** (implemented; no remote display, no live sync) | 4, 5, 7 | Switching repos clears selections. Removing a repo shows affected jobs and never deletes repo files. |
| **R02** | Explore tracked/untracked/renamed/modified/deleted paths with visual diff & keyboard selection. | **Partial** (no diff viewer, incomplete keyboard/a11y) | 3, 4, 6 | Rename shows both paths. Binary/oversized/unsupported content has explicit state. Hidden selections stay visible in summary. |
| **R03** | Build, edit, duplicate, discard drafts; templates, batches, explicit file assignment. | **Partial** (no duplicate action) | 4, 6 | Two disjoint drafts survive restart. Overlapping paths flagged before approval. Empty/unresolved drafts cannot run. |
| **R04** | Preserve reviewed version as immutable local snapshot with base & path metadata. | **Planned** (fingerprints exist; no snapshots) | 5, 6, 7 | Later edits cannot silently replace approved content. Compare/revise/discard supported; revision invalidates prior approval. |
| **R05** | Commit now, commit later, commit now + push later, independently scheduled commit/push, schedule existing local commit. | **Partial** (combined modes exist; no independent push-later or existing commit) | 5, 6, 7 | Confirmation identifies each action & time. Push cannot precede its commit. Commit-only never queues publication implicitly. |
| **R06** | Preserve all 4 scheduling modes & missed-run behavior with TZ/DST & sleep/wake clarity. | **Partial** (modes & policies exist; no TZ/DST/midnight preview or wake recheck) | 5, 6, 8 | Preview & persisted execution times agree after restart for every mode. |
| **R07** | Unified outbox across repos with filters, pause, resume, reschedule, cancel, retry, eligible bulk actions. | **Partial** (`Today`/`All Queues` exist; bulk UX & cancel/pause parity incomplete) | 4, 6 | Bulk actions show eligible & excluded counts. Cancellation prevents future work and explains completed ops. |
| **R08** | Record attempts & outcomes in local activity history with redaction & next step. | **Partial** (`activity_events` exists; no rotating file logs or diagnostics bundle) | 4, 5, 7 | Show repo, operation, time, target, known commit ID, failure reason, safe next step. Redact credentials; exclude raw file contents. |
| **R09** | Redesign onboarding, nav, changes, drafts, outbox, activity, templates, settings, tray feedback. | **Planned** (existing UI functional; redesign not started) | 3, 4, 8 | All primary journeys work by keyboard. Consistent state across views after background execution & restart. |
| **R10** | Upgrade existing `v0.2.2` databases safely. | **Planned** (needs transactional migrations + backup + upgrade tests) | 5, 8, 9 | Copy of `v0.2.2` DB retains repos, drafts, templates, prefs, schedules, history. Legacy drafts without snapshots clearly labeled. |

---

## 3. Existing Functionality vs Planned Features

### Existing Functionality (`v0.2.2` + Phase 0.5 stabilization on `next`)
- Multi-repository registration, Git CLI check, onboarding flow.
- Change detection (`untracked`, `modified`, `deleted`, `renamed`) via `porcelain=v2 -z`.
- Draft creation, multi-file groups, batch creation, editing, deletion, message templates (5 built-in + custom, 8 variables).
- Four scheduling modes (`Exact`, `Interval`, `Window`, `Multi-day`), `Even` & seeded `Variable` spacing, `Shuffle`.
- Three execution modes (`commit_only`, `commit_and_push`, `push_at_end`) with deferred push fix.
- Safety gates: exact-path staging, `--literal-pathspecs`, `--no-renames` index verification, pre-staged protection, branch check (`symbolic-ref`), extended unsafe-op markers, subprocess timeouts & `GIT_TERMINAL_PROMPT=0`, credential redaction, `pre_commit_head` crash recovery, `CommitFailure` outcome truthfulness.
- System tray (Open, Pause/Resume, Quit warning covering `Scheduled`/`Running`/`PushPending`), Windows notifications, Windows autostart toggle, local SQLite persistence (`busy_timeout=5s`, `quick_check`).

### Planned Features (Not Yet Implemented)
- Immutable draft snapshots (`R04`).
- Independent `push-later` & scheduling existing local commits (`R05`).
- Visual Git diff viewer (`R02`).
- Draft duplication (`R03`) & unified cross-repo Outbox (`R07`).
- Full redesign with System/Light/Dark themes, offline fonts, WCAG AA contrast, accessible dialogs (`R09`).
- Real-time Tauri backend events (`FE-04`/`FE-18`).
- Rotating file logs & diagnostics bundle export (`BE-19`, `R08`).
- Explicit WebView2 CSP (`SEC-01`) & single-instance guard (`BE-05`).
- Transactional DB migrations, backup, V4 indexes, N+1 batching (`DB-02`, `DB-04`, `PERF-01`/`02`).
- Stretch / Post-release: hunk-level staging, `Ctrl+K` command palette, drag-and-drop queue reorder, companion CLI, draft-only local MCP server, optional built-in AI, macOS/Linux.

---

## 4. Unresolved Phase 0.5 Findings Carried Forward

| Severity | ID(s) | Summary | Target Phase |
|---|---|---|---|
| **P1** | `CI-01`, `CI-02` | Expand CI (`next`, tags, fmt, clippy, audit, link-check, release workflow). | Phase 2 |
| **P1** | `DOC-01`–`04` | Fix broken legacy local links, `SECURITY.md`/`CODE_OF_CONDUCT.md` placeholders, technical doc drift (SHA-1 vs SHA-256, retry formula, DB schema, React 19). | Phase 2 |
| **P1** | `FE-06`, `FE-07`, `FE-08` | Accessible modal primitives, WCAG AA contrast (`--color-faint`, accent fg), restore `:focus-visible` rings. | Phase 3 |
| **P1** | `FE-04`, `FE-18`, `FE-23` | Tauri backend event emission, live view synchronization, left-rail Refresh Status wiring. | Phase 4 |
| **P1** | `BE-05`, `DB-02` | Single-instance guard (`tauri-plugin-single-instance`); release SQLite mutex before Git I/O in `schedule_items_with_fingerprints`. | Phase 5 |
| **P1** | `SEC-01` | Replace `"csp": null` in `src-tauri/tauri.conf.json` with verified explicit CSP. | Phase 7 |
| **P2** | `DB-04`, `DB-03`, `BE-06` | Transactional migrations, remaining `.lock().unwrap()` cleanup, split `db.rs`. | Phase 5 |
| **P2** | `PERF-01`, `PERF-02`, `PERF-03` | V4 secondary indexes, N+1 file query batching, optimize 1.34 MB PNG brand assets. | Phase 5 / 9 |
| **P2** | `GS-06` *(downgraded)* | Symlink, Git LFS, and file-mode fingerprint handling (`core.autocrlf` was disproved). | Phase 5 / 7 |
| **P3** | Clippy (5 warnings) | Non-functional style warnings remaining in `src-tauri/src/lib.rs`. | Phase 2 |
