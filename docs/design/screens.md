# Workspace and journeys

Keep the current repo and branch visible wherever actions affect Git. Use one navigation layer with Outbox, Activity and Templates above searchable, pinnable repositories. Show pending and attention counts. Put Add repository, scheduler state, Settings and Help within reach. Keep version in About. Use the status bar for running or paused state, next job and problems. Avoid duplicate controls across status and sidebar.

| Surface | Default view and interaction | Required edge case |
|---|---|---|
| Onboarding | Welcome, Git environment check, add repository. Explain local execution. Offer skip and a return path. | Missing Git provides recovery. Only offer demo data with isolation. |
| Outbox · home | Merge Today and All Queues. All active, Today, Upcoming, Needs Attention, Completed. Share list and planned timeline data. Group by day with time in each row. | Empty state offers repository or draft action. Paused and uncertain outcomes stay visible. |
| Changes | Search and filter tree or flat files. Click filename to inspect. Checkbox assigns. Diff receives remaining space. Composer opens alongside review. | Show both rename paths, hidden selections and binary or oversized states. Preserve the diff while editing a message. |
| Drafts | Search, group, select, edit, duplicate, delete and schedule. Inspector shows actual selection, files and validation. | Bulk actions show eligible and excluded counts. Confirm deletion. Never suggest switching to the current tab. |
| Scheduled | Reuse Outbox scoped to current repository. | Revalidate eligibility before run, pause, resume, cancel or reschedule. |
| History | Reuse Activity scoped to this repository. | Preserve filters when returning. Show GitOutbox operations only. |
| Activity | Filter all, successful, failed, blocked, system and scheduler. Show attempt timeline, duration, branch, hash, local result, publication and recovery. | Redact credentials. Unknown outcome stays distinct from failure. |
| Templates | Searchable built-in and custom lists beside editor, variable insertion, validation and live preview. | Preserve text on errors. Explain unresolved variables. |
| Preferences | One settings navigation with search. General, Appearance, Git, Scheduler, Execution, Safety, Notifications, Keyboard, Storage, Updates, Advanced and About as supported. | No inactive future sections. Never expose switches that bypass mandatory protections. |
| Tray | Preserve native Open, Pause or Resume and Quit. Evaluate a future left-click summary of upcoming work and attention counts. | Explain that quitting stops local execution. Check paused state after reopening. |

## Delivery details

Prioritize time, subject and status. Suggested column widths in px are selection 36, state 32, time 100–140, flexible subject, repo 120–180, branch 100–160, operation 100–130 and actions 40. At narrow widths move metadata to a second line or inspector. Use one contextual action menu. The inspector must identify files, approved content, destination, timing, checks, attempts and recovery. Close unused inspectors.

## Compose and schedule

1. Review files. Keep checkboxes distinct from navigation. Show message, optional description, template, selected count and checks. Save draft, commit or schedule only when supported.
2. Batch review shows each proposed message and assigned files. Identify overlaps, invalid items and order. Preserve user edits on validation failure.
3. Quick schedule shows absolute local time for later today, tomorrow, custom and recent choices. Advanced scheduling shows controls beside a live preview. Preserve Exact, Interval, Window, Multi-day, Even, Variable and Shuffle in valid combinations. Retain push-at-end and missed-time policies. Show time zone, daily allocations, order and first/last execution. Never silently regenerate a reviewed sequence.
4. Confirm repository, branch, files, commit action, push target, outgoing commits and timing as applicable. A changed approval scope requires review. Show separate commit and push times when supported. No future controls before backend support.
5. Keep committed work visible after a failed push. Retry only the pending step. If outcome is uncertain, reconcile first. Never imply publication from local success.

Timeline is a design target. Calendar, drag scheduling, tray popover and advanced automation remain later enhancements. Only enable snapshot, hunk selection or scheduled publication controls after their respective safety checks exist.
