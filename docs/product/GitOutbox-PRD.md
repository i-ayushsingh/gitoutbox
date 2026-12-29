# GitOutbox  |  Product requirements

Phase 1 · 29 December 2026 · Windows desktop · Next major release, version TBD

## 1. Product definition

GitOutbox helps developers turn a mixed working directory into reviewed commits and decide when each reaches a remote. A developer can finish a session offline, save several drafts, commit locally, and leave a precise record of what is waiting to be pushed.

**Public description** — Review changes, build commits and schedule delivery from one local workspace.

**Primary audience** — Independent developers and open-source contributors who work in bursts, including developers using multiple coding agents. The central problem is separating unrelated edits and keeping control of what leaves the machine. A user who never schedules anything should still benefit from review, drafts and local commits.

### Confirmed product decisions

| Area | Decision |
|---|---|
| Scope | Focused Git workflow and delivery manager |
| Scheduling | Preserve and improve every existing scheduling mode |
| AI | External agents through CLI and MCP first, optional built-in AI later |
| Privacy | Fully local, offline-capable, no GitOutbox account or cloud sync |
| Platforms | Windows first, macOS and Linux after maturity |
| Next major release | Core workflows, complete redesign and safety improvements |
| License | Entire project remains open source under MIT |

The remaining sections propose the release interpretation and acceptance criteria. They describe target behavior. They do not certify current implementation.

## 2. Positioning and boundaries

GitHub Desktop already supports partial commits and separate push actions. GitButler supports assigning work to branches and stacks. GitOutbox should earn its place through a persistent queue that lets the user inspect the approved content, destination, timing and outcome of each operation.

- Keep the editor, terminal and coding agent of the user's choice. Leave branch creation, merging, rebasing, conflict editing and pull request management to existing tools.
- Keep the complete workflow available without AI, payment, registration or a hosted service. A network remote may require connectivity and its own credentials.
- Schedule genuine work. Preserve actual execution timestamps. Exclude backdating, dummy activity, graph targets and claims of simulating human behavior. Explain variable spacing through visible delivery times and user control.
- A local commit records work in Git. A push publishes a range of commits to a remote. Delivery ends at confirmed remote publication. Deployment and CI success are outside scope.

## 3. Three release-defining journeys

### Separate mixed changes offline

A developer finishes a session with a bug fix, its tests and unrelated documentation edits. They inspect the diff, put the fix and tests in one draft and the documentation in another, then quit. On restart, both drafts retain their reviewed contents. Committing the fix leaves the documentation untouched. No network request is needed.

### Commit tonight and publish tomorrow

The developer creates local commit A and schedules its push for 10 AM. They later create B on the same branch. At execution GitOutbox verifies the destination and publishes only through A, including previously approved ancestors. B remains local. If another tool already published A, GitOutbox records that outcome without pushing again.

### Recover after an interruption

A push loses its connection after the remote may have accepted it. On restart the app displays the known local commit and the unconfirmed remote outcome. It checks the destination when connectivity returns. The user can retry publication without recreating the commit. If evidence conflicts, the job pauses for review.

## 4. Proposed next-release requirements

| ID | Requirement | Acceptance check |
|---|---|---|
| R01 | Register multiple local repositories. Show the active path, branch, remote and pending work. | Switching repos cannot carry file selections across. Removing a repo shows affected jobs and never deletes repository files. |
| R02 | Explore tracked, untracked, renamed, modified and deleted paths with a visual diff and keyboard selection. | A rename shows both paths. Binary, oversized and unsupported content has an explicit state. Hidden selections remain visible in the review summary. |
| R03 | Build, edit, duplicate and discard drafts. Support message templates, batches and explicit file assignment. | Two disjoint drafts survive restart. Overlapping paths are flagged before approval. Empty or unresolved drafts cannot run. |
| R04 | Preserve the reviewed version as an immutable local snapshot with its base and path metadata. | Later edits cannot silently replace approved content. Users can compare versions, revise or discard. A revision invalidates prior approval. |
| R05 | Offer commit now, commit later, commit now and push later, and independently scheduled commit and push. Allow scheduling an existing local commit. | The confirmation identifies each action and time. Push cannot precede its commit. Commit-only work never queues publication implicitly. |
| R06 | Preserve scheduling and missed-run behavior described below. | Preview and persisted execution times agree after restart for every mode. |
| R07 | Provide one outbox across repositories with filters, pause, resume, reschedule, cancel, retry and eligible bulk actions. | Bulk actions show eligible and excluded counts. Cancellation prevents future work and explains any operation already completed. |
| R08 | Record attempts and outcomes in local activity history. | Show repo, operation, time, target, known commit ID, failure reason and safe next step. Redact credentials and exclude raw file contents from diagnostics. |
| R09 | Redesign onboarding, repository navigation, changes, drafts, outbox, activity, templates, settings and tray feedback. | All primary journeys work by keyboard. The same operation shows consistent state across views after background execution and restart. |
| R10 | Upgrade existing installations safely. | A copy of a v0.2.2 database retains repositories, drafts, templates, preferences, schedules and history. Legacy drafts without preserved bytes are clearly identified and never presented as snapshots. |

### Scheduling contract

| Mode | Behavior to preserve and improve |
|---|---|
| Exact time | Display local date, time and time zone. Resolve ambiguous or nonexistent local times explicitly. |
| Fixed interval | Show start, gap, sequence and final time before approval. |
| Daily active windows | Preview eligible hours and spillover to subsequent days. Explain windows crossing midnight. |
| Multi-day distribution | Retain even and seeded variable spacing. Persist the approved sequence. Regeneration requires review. |

Retain individual pushes and push-at-end batches. A batch waits for all required items on its own branch and destination. A failed prerequisite blocks dependent publication. Show the missed-run options of run now, skip, ask and redistribute. Preserve the configured policy. Preview any revised times before manual approval.

The tray worker must be running to execute jobs. Explain the difference between closing to tray and quitting. Recheck overdue items on launch and wake. Never promise execution while the PC is off. A saved local schedule can wait offline. A network push requires a reachable destination.

## 5. Safety and recovery contract

| Event | Required outcome |
|---|---|
| Selected files change after approval | Keep the reviewed snapshot. Show the difference. Pause if the operation cannot preserve newer work and staging exactly. |
| Branch, base, repository identity or remote destination changes | Revalidate before mutation. Pause on ambiguity or changed authorization. Never silently retarget. |
| Existing staged work, merge, rebase or unresolved conflict | Preserve the index and working tree. Explain the blocker and provide a recheck action. |
| New local commits appear before a push | Use the approved commit ID as the upper bound. Show all unpublished ancestors before approval. Pause if the outgoing range expands unexpectedly. |
| Remote advances or diverges | Check whether it already contains the approved commit. Otherwise pause on incompatible history. Never force-push. |
| Hook, signing or authentication requires interaction | Respect the user's configuration. Bound waiting, surface the reason and offer manual recovery. Never bypass the check. |
| Process exits between Git mutation and database write | Reconcile repository evidence first. Distinguish created, not created and uncertain. Never blindly repeat a commit. |
| Two instances or workers start the same job | Only one may mutate the repository. A second attempt must observe ownership or pause. |
| Snapshot storage fails or data is missing | Preserve earlier valid drafts. Block execution of incomplete snapshots and explain recovery. |

**Approval boundary.** Show exact paths, message, base, repository, branch, destination, outgoing range and timing when applicable. Explicit scheduling authorizes only that plan. A changed message, content, scope, destination or user-edited time requires renewed approval. For future commits, validate the resulting commit against the approved plan before pushing. If the outgoing history cannot be established offline, save the intention and request review when it becomes available.

**Local data.** Keep queue records, snapshots, preferences and history on device. Show storage use and the effect of deletion. Retain snapshots while jobs need them. Let users discard unreferenced snapshots. Avoid collecting secrets from Git credential helpers. No background telemetry or source uploads. Remote Git operations are limited to user-authorized destinations.

**Visible states.** Draft → Scheduled → Validating → Committing → Committed locally → Push pending → Pushing → Delivered. Immediate actions skip scheduling. Commit-only jobs finish at Committed locally. Paused, cancelled, skipped and outcome unknown each need distinct explanations. A failed push leaves the local commit visible.

## 6. Design and interaction direction

Lead with Changes, Drafts, Outbox and Activity. Keep repository identity visible. Give the diff the largest area during review. Use a compact delivery summary before execution. Make the next safe action obvious when a job pauses.

- Define shared tokens for typography, color, spacing, focus, motion and density. Use restrained neutral surfaces and reserve semantic colors for meaningful states.
- Support system, light and dark themes, offline fonts, reduced motion, visible focus, labeled controls and keyboard alternatives to dragging. Test contrast against WCAG AA.
- Provide loading, empty, stale, offline, error and recovery states. Preserve user input when validation fails. Keep destructive actions distinguishable from cancellation of future work.
- Test native Windows rendering at 100%, 125%, 150% and 200% scaling. Verify window resizing, keyboard focus restoration, tray behavior and notifications.

## 7. Scope and sequencing

**Release commitments proposed for planning** — R01–R10, all four scheduling families, safe recovery, full visual redesign and Windows verification. Implement full-file selection first. Prototype snapshot execution early because it affects the draft model, diff view and recovery.

**Stretch work** — Hunk-level assignment, command palette, drag-and-drop queue changes, user-configurable validation gates and arbitrary dependency chains. Preserve existing batch ordering regardless of stretch work.

**After the desktop release** — Provide a local CLI and MCP interface for inspecting explicitly shared repositories and proposing drafts. Start with draft-only writes, disable agent access by default and require user review in GitOutbox before execution. Agents cannot silently expand repository permissions. Optional built-in AI follows these integrations and must preserve offline use. Evaluate macOS and Linux after Windows release and recovery tests are repeatable.

## 8. Release evidence and success measures

These are proposed targets. Collect evidence through local tests and voluntary usability sessions without product telemetry.

| Gate | Evidence required |
|---|---|
| Safety | Zero unintended paths, lost edits, duplicate commits or unapproved remote commits across the regression matrix. Test crash boundaries, two instances, hook failures, and remote divergence with disposable repositories. |
| Scheduling | Every mode passes preview, restart and missed-run checks. Include sleep, time-zone changes, daylight saving transitions and failed batch members. |
| Usability | At least 4 of 5 first-time testers independently create two drafts, commit one and identify what will be pushed. Every tester can distinguish local success from remote failure before retrying. |
| Offline and upgrades | Complete the offline journey with networking disabled. Upgrade a copied database, simulate migration failure and demonstrate recovery without losing the previous valid state. |
| Desktop | Record Windows installer, upgrade, uninstall, tray, notifications, WebView2 content policy, Explorer and scaling results. Verify accessibility manually and with automated checks. |
| Engineering | Run frontend build and tests, Rust workspace tests, formatting, linting and dependency audits in CI. Investigate failures and new warnings. Record each unresolved issue and release decision. |
| Performance | Record cold launch, idle tray CPU and memory, diff responsiveness and queue latency on a named Windows reference machine. Compare small and 10,000-item fixtures with the same baseline before setting numerical budgets. |

Do not publish with a known path to data loss or unintended publication. A passing unit suite alone cannot establish desktop readiness.

## 9. Roadmap handoff

The supplied Phase 0.5 report records 190 passing Rust tests, three frontend test files, five remaining Clippy warnings and no live desktop verification. These results are historical evidence from the development agent. Recheck against the actual branch before release.

| Phase | Deliverable |
|---|---|
| 2 · Development infrastructure | Consolidate agent instructions and documentation, set up CI and preserve a regression matrix tied to R01–R10. Track CI-01/02 and DOC-01–04. |
| 3 · Design system | Validate review and recovery flows, interaction states and accessibility. Track FE-06–08. |
| 4 · Frontend | Rebuild desktop views, synchronize backend events and fix stale refresh behavior. Track FE-04, FE-18 and FE-23. |
| 5 · Architecture | Prove snapshot preservation, bounded database locking and single execution across processes. Track BE-05, DB-02 and migration recovery. |
| 6 · Features | Integrate independent delivery, scheduling previews and draft management. Validate all existing scheduling modes. |
| 7 · Safety | Verify WebView2 policy, subprocess cleanup, index preservation and exact remote delivery. Track SEC-01. |
| 8 · QA | Execute release gates on Windows and retain evidence for every unresolved risk. |
| 9 · Distribution | Package, document and test upgrade and removal. Publish accurate scheduling and recovery guidance. |
| 10 · Launch | Demonstrate the three journeys with genuine work. Remove human-activity simulation claims across public copy. Track PROD-01. |

## 10. Decisions still open

- Phase 3 should validate the workspace layout with real mixed-change examples.
- Phase 5 should compare snapshot storage strategies, retention defaults and handling for symlinks, Git LFS, file modes and large binaries. Unsupported cases must be visible before scheduling.
- Phase 8 should document supported Windows versions and reference hardware. Assign a release version after scope and compatibility review.

## Reference material

- [GitHub Desktop change review](https://docs.github.com/en/desktop/making-changes-in-a-branch/committing-and-reviewing-changes-to-your-project-in-github-desktop)
- [GitHub Desktop push workflow](https://docs.github.com/en/desktop/making-changes-in-a-branch/pushing-changes-to-github-from-github-desktop)
- [GitButler commit workflow](https://docs.gitbutler.com/commands/but-commit)
- [Git push source and destination semantics](https://git-scm.com/docs/git-push)
