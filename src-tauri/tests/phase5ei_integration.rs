//! Targeted acceptance tests for Phase 5D review findings and Phases 5E–5I.
//!
//! Strictly uses disposable temporary repositories, isolated SQLite databases,
//! and local bare Git remotes. Never touches personal repos or `%APPDATA%`.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use gitoutbox_core::push::{
    inspect_outgoing_commits, push_explicit_commit_oid, verify_remote_commit_status, PushOutcome,
    RemoteVerification,
};
use gitoutbox_core::recurrence::{
    generate_occurrence_dates, occurrence_key, RecurrenceFrequency, SimpleDate,
};
use gitoutbox_lib::db::{migrations, Db, NewExecutionAttempt, QueueItemFile};
use gitoutbox_lib::execution;
use gitoutbox_lib::logging::{redact_for_logs, RotatingLogger};
use gitoutbox_lib::scheduler_runtime::{resolve_local_datetime, ClockDriftMonitor, DriftEvent};
use gitoutbox_lib::snapshot_store::SnapshotStore;
use gitoutbox_lib::{ExecutionLocks, SchedulerState};
use rusqlite::Connection;

fn temp_dir(label: &str) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-5ei-{label}-{}-{ts}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn git(repo: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .expect("git spawn");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn init_repo(repo: &Path) {
    fs::create_dir_all(repo).unwrap();
    git(repo, &["init", "-b", "main"]);
    git(repo, &["config", "user.name", "Test User"]);
    git(repo, &["config", "user.email", "test@example.com"]);
    fs::write(repo.join("README.md"), "line 1\nline 2\n").unwrap();
    fs::write(repo.join("other.txt"), "keep me\n").unwrap();
    git(repo, &["add", "README.md", "other.txt"]);
    git(repo, &["commit", "-m", "init"]);
}

fn init_bare_remote(remote: &Path) {
    fs::create_dir_all(remote).unwrap();
    let out = Command::new("git")
        .args(["init", "--bare", "-b", "main"])
        .arg(remote)
        .output()
        .expect("git init --bare");
    assert!(out.status.success());
}

#[test]
fn multi_version_upgrade_rolls_back_entire_upgrade_on_v5_failure() {
    let root = temp_dir("rollback-v3-v5");
    let db_path = root.join("gitoutbox.db");
    let conn = Connection::open(&db_path).unwrap();
    conn.pragma_update(None, "journal_mode", "WAL").unwrap();
    migrations::migrate_up_to(&conn, 3).unwrap();
    let v: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v, 3);

    // Inject conflicting column so V5 fails strictly AFTER V4 indexes were executed.
    conn.execute_batch("ALTER TABLE queue_items ADD COLUMN snapshot_id INTEGER;")
        .unwrap();
    let err = migrations::migrate_up_to(&conn, 5).expect_err("must fail on V5 duplicate column");
    assert!(!err.to_string().is_empty());

    // Entire upgrade MUST have rolled back to V3 (V4 indexes must NOT persist!).
    let v_after: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        v_after, 3,
        "V3->V5 failure must roll back all pending changes to V3"
    );
    let idx_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_queue_items_status_time'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(idx_count, 0, "V4 index must be rolled back when V5 fails");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn v5_to_v8_migration_preserves_data_and_backfills_delivery_jobs() {
    let root = temp_dir("v5-to-v8");
    let db_path = root.join("gitoutbox.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        migrations::migrate_up_to(&conn, 5).unwrap();
        conn.execute(
            "INSERT INTO repositories (path, name, created_at) VALUES ('C:/tmp/r', 'r', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO queues (repository_id, name, target_branch, execution_mode, status, created_at, updated_at)
             VALUES (1, 'Default', 'main', 'commit', 'Draft', 1, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO queue_items (queue_id, title, commit_message, target_branch, execution_mode, scheduled_time, status, created_at, updated_at)
             VALUES (1, 'legacy scheduled', 'feat: legacy', 'main', 'commit_only', 2000000000, 'Scheduled', 1, 1)",
            [],
        )
        .unwrap();
    }

    let db = Db::open(&db_path).unwrap();
    let ver: i64 = db
        .conn()
        .unwrap()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(ver, i64::from(migrations::CURRENT_SCHEMA_VERSION));

    // Legacy Scheduled item must be backfilled as a commit delivery_job.
    let jobs = db.list_delivery_jobs(Some(1), None).unwrap();
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].job_kind, "commit");
    assert_eq!(jobs[0].status, "pending");
    assert_eq!(jobs[0].queue_item_id, Some(1));

    // Verified backup must exist in backups/.
    let backups: Vec<_> = fs::read_dir(root.join("backups"))
        .unwrap()
        .flatten()
        .collect();
    assert!(!backups.is_empty());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn snapshot_diff_block_execution_worktree_drift_and_unrelated_index_preserved() {
    let root = temp_dir("snap-exec");
    let repo = root.join("repo");
    let app_data = root.join("appdata");
    init_repo(&repo);
    fs::create_dir_all(&app_data).unwrap();
    let db = Db::open(&app_data.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&app_data);
    let registered = db.add_repository(&repo.to_string_lossy(), "repo").unwrap();

    // Create two independent changes: README.md (for snapshot) + staged_unrelated.txt (real index).
    fs::write(repo.join("README.md"), "snapshot version\nline 2\n").unwrap();
    fs::write(repo.join("disjoint.txt"), "second snapshot\n").unwrap();
    fs::write(repo.join("unrelated.txt"), "user staged work\n").unwrap();
    git(&repo, &["add", "unrelated.txt"]);

    let item1 = db
        .create_queue_item(
            registered.id,
            "main",
            "feat: snapshot readme",
            "feat: snapshot readme",
            &[QueueItemFile {
                path: "README.md".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    let item2 = db
        .create_queue_item(
            registered.id,
            "main",
            "feat: snapshot disjoint",
            "feat: snapshot disjoint",
            &[QueueItemFile {
                path: "disjoint.txt".into(),
                original_path: None,
                change_type: "untracked".into(),
            }],
        )
        .unwrap();

    let s1 = store.capture_for_item(&db, item1).unwrap();
    let _s2 = store.capture_for_item(&db, item2).unwrap();

    // Modify working tree AFTER capture!
    fs::write(repo.join("README.md"), "LATER DISK EDIT\nline 2\n").unwrap();

    // Phase 5D review finding #2: read-only snapshot vs worktree content diff!
    let diff = store
        .diff_file_to_worktree(&db, item1, "README.md")
        .unwrap();
    assert_eq!(diff.comparison_source, "snapshot_vs_worktree");
    assert_eq!(diff.status, "ok");
    assert!(diff.additions >= 1 && diff.deletions >= 1);

    // Schedule both (captured against the SAME original HEAD).
    db.schedule_items_with_fingerprints(
        registered.id,
        &[(item1, 2_000_000_000), (item2, 2_000_000_060)],
        &repo.to_string_lossy(),
    )
    .unwrap();

    // Execute item1 using isolated temp index!
    let locks = ExecutionLocks::new();
    let hash1 = execution::execute_item_with_store(
        &db,
        &locks,
        Some(&store),
        item1,
        &repo.to_string_lossy(),
    )
    .unwrap();

    // Committed content MUST equal approved snapshot, NOT later disk edit!
    let committed_readme = git(&repo, &["show", &format!("{hash1}:README.md")]);
    assert_eq!(committed_readme, "snapshot version\nline 2");

    // Unrelated staged file MUST still be staged!
    let staged_after = git(&repo, &["diff", "--cached", "--name-only"]);
    assert_eq!(
        staged_after, "unrelated.txt",
        "no fake staged reverse changes and unrelated staged file preserved"
    );

    // Live working-tree edit MUST remain intact on disk!
    assert_eq!(
        fs::read_to_string(repo.join("README.md")).unwrap(),
        "LATER DISK EDIT\nline 2\n"
    );

    // Execute item2 (captured against SAME original HEAD, disjoint path -> compatible advancement!).
    let hash2 = execution::execute_item_with_store(
        &db,
        &locks,
        Some(&store),
        item2,
        &repo.to_string_lossy(),
    )
    .unwrap();
    assert_ne!(hash1, hash2);
    assert_eq!(
        git(&repo, &["show", &format!("{hash2}:disjoint.txt")]),
        "second snapshot"
    );

    // Execution attempts were durably recorded.
    let attempts = db.list_execution_attempts(Some(item1), None, 10).unwrap();
    assert_eq!(attempts.len(), 1);
    assert_eq!(attempts[0].phase, "completed");
    assert_eq!(attempts[0].snapshot_revision, Some(s1.revision));

    // Corrupted snapshot MUST be blocked from scheduling!
    let item3 = db
        .create_queue_item(
            registered.id,
            "main",
            "corrupt test",
            "corrupt test",
            &[QueueItemFile {
                path: "other.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    fs::write(repo.join("other.txt"), "new content\n").unwrap();
    let s3 = store.capture_for_item(&db, item3).unwrap();
    let s3_files = db.get_snapshot_files(s3.id).unwrap();
    let blob_path = store
        .blob_path(s3_files[0].sha256.as_deref().unwrap())
        .unwrap();
    fs::write(&blob_path, b"corrupted").unwrap();
    let block_err = store
        .validate_schedulable(&db, item3)
        .expect_err("corrupt snapshot must be blocked from scheduling");
    assert!(block_err.contains("SNAPSHOT_CORRUPTED"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn crash_recovery_reconciles_committing_phase_without_duplicate_commits() {
    let root = temp_dir("crash-recovery");
    let repo = root.join("repo");
    let app_data = root.join("appdata");
    init_repo(&repo);
    fs::create_dir_all(&app_data).unwrap();
    let db = Db::open(&app_data.join("gitoutbox.db")).unwrap();
    let registered = db.add_repository(&repo.to_string_lossy(), "repo").unwrap();

    let head0 = git(&repo, &["rev-parse", "HEAD"]);
    fs::write(repo.join("a.txt"), "alpha\n").unwrap();
    git(&repo, &["add", "a.txt"]);
    git(&repo, &["commit", "-m", "alpha"]);
    let head1 = git(&repo, &["rev-parse", "HEAD"]);
    let tree1 = git(&repo, &["rev-parse", "HEAD^{tree}"]);

    // Case 1: Crash after commit created with matching parent+tree -> confirmed committed!
    let a1 = db
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: "crash-1",
            queue_item_id: None,
            delivery_job_id: None,
            repository_id: registered.id,
            target_branch: "main",
            snapshot_id: None,
            snapshot_revision: None,
            expected_parent_head: Some(&head0),
        })
        .unwrap();
    db.mark_attempt_committing(a1, &head0, Some(&tree1))
        .unwrap();

    // Case 2: Crash before commit created (HEAD unchanged) -> confirmed no commit!
    let a2 = db
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: "crash-2",
            queue_item_id: None,
            delivery_job_id: None,
            repository_id: registered.id,
            target_branch: "main",
            snapshot_id: None,
            snapshot_revision: None,
            expected_parent_head: Some(&head1),
        })
        .unwrap();
    db.mark_attempt_committing(a2, &head1, Some("deadbeef"))
        .unwrap();

    // Case 3: HEAD moved with mismatched tree -> uncertain!
    let a3 = db
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: "crash-3",
            queue_item_id: None,
            delivery_job_id: None,
            repository_id: registered.id,
            target_branch: "main",
            snapshot_id: None,
            snapshot_revision: None,
            expected_parent_head: Some(&head0),
        })
        .unwrap();
    db.mark_attempt_committing(a3, &head0, Some("0000000000000000000000000000000000000000"))
        .unwrap();

    let notes = execution::reconcile_incomplete_attempts(&db);
    assert_eq!(notes.len(), 3);

    let r1 = db.get_execution_attempt(a1).unwrap();
    assert_eq!(r1.phase, "committed");
    assert_eq!(r1.commit_outcome, "yes");
    assert_eq!(r1.post_commit_head.as_deref(), Some(head1.as_str()));

    let r2 = db.get_execution_attempt(a2).unwrap();
    assert_eq!(r2.phase, "paused");
    assert_eq!(r2.commit_outcome, "no");

    let r3 = db.get_execution_attempt(a3).unwrap();
    assert_eq!(r3.phase, "uncertain");
    assert_eq!(r3.commit_outcome, "unknown");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn delivery_jobs_dependencies_and_explicit_oid_push_to_bare_remote() {
    let root = temp_dir("delivery-jobs");
    let repo = root.join("repo");
    let remote = root.join("remote.git");
    let app_data = root.join("appdata");
    init_repo(&repo);
    init_bare_remote(&remote);
    git(
        &repo,
        &["remote", "add", "origin", &remote.to_string_lossy()],
    );
    git(&repo, &["push", "-u", "origin", "main"]);

    // Create TWO local commits; push ONLY the FIRST commit OID explicitly!
    fs::write(repo.join("c1.txt"), "commit 1\n").unwrap();
    git(&repo, &["add", "c1.txt"]);
    git(&repo, &["commit", "-m", "commit 1"]);
    let oid1 = git(&repo, &["rev-parse", "HEAD"]);

    fs::write(repo.join("c2.txt"), "commit 2\n").unwrap();
    git(&repo, &["add", "c2.txt"]);
    git(&repo, &["commit", "-m", "commit 2"]);
    let oid2 = git(&repo, &["rev-parse", "HEAD"]);

    // Outgoing disclosure for oid2 MUST disclose earlier unpushed commit oid1!
    let outgoing = inspect_outgoing_commits(&repo, "origin", "main", &oid2).unwrap();
    assert!(outgoing.earlier_commits_included);
    assert_eq!(outgoing.commits.len(), 2);

    // Explicit OID push of oid1 must NOT push newer oid2!
    let outcome = push_explicit_commit_oid(&repo, "origin", "main", &oid1);
    assert!(matches!(outcome, PushOutcome::ConfirmedSuccess { .. }));
    let verified = verify_remote_commit_status(&repo, "origin", "main", &oid1);
    assert!(matches!(
        verified,
        RemoteVerification::ConfirmedPresent {
            exact_match: true,
            ..
        }
    ));
    let remote_head = git(&remote, &["rev-parse", "refs/heads/main"]);
    assert_eq!(
        remote_head, oid1,
        "explicit-OID push must never push newer local commit oid2"
    );

    // Delivery job dependency invariants.
    fs::create_dir_all(&app_data).unwrap();
    let db = Db::open(&app_data.join("gitoutbox.db")).unwrap();
    let registered = db.add_repository(&repo.to_string_lossy(), "repo").unwrap();

    // Commit-only creates zero push jobs.
    let c_only = db
        .create_commit_job(
            "k-c1",
            registered.id,
            None,
            "main",
            Some(100),
            "absolute",
            None,
        )
        .unwrap();
    assert_eq!(
        db.list_delivery_jobs(Some(registered.id), None)
            .unwrap()
            .len(),
        1
    );

    // Independent commit+push pair.
    let (cj, pj) = db
        .create_commit_and_push_jobs(
            "k-pair",
            registered.id,
            None,
            "main",
            "origin",
            None,
            Some(100),
            Some(200),
        )
        .unwrap();
    assert_eq!(pj.status, "waiting_dependency");
    assert_eq!(pj.depends_on_job_id, Some(cj.id));

    // Completing commit releases push with resulting OID.
    db.complete_commit_job_and_release_dependents(cj.id, &oid1)
        .unwrap();
    let pj_after = db.get_delivery_job(pj.id).unwrap();
    assert_eq!(pj_after.status, "pending");
    assert_eq!(pj_after.target_commit_oid.as_deref(), Some(oid1.as_str()));

    // Canceling a push job preserves completed commit!
    db.cancel_delivery_job(pj.id).unwrap();
    assert_eq!(db.get_delivery_job(cj.id).unwrap().status, "completed");

    // Failed/cancelled commit blocks dependent push.
    let p_blocked = db
        .create_push_job(
            "k-p2",
            registered.id,
            None,
            Some(c_only.id),
            "main",
            "origin",
            None,
            None,
            Some(300),
        )
        .unwrap();
    db.block_dependent_push_jobs(c_only.id, "commit failed")
        .unwrap();
    assert_eq!(db.get_delivery_job(p_blocked.id).unwrap().status, "paused");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn recurrence_calendar_leap_year_empty_queue_and_clock_drift() {
    // Leap-day Feb 29 -> March 1 rollover + year rollover.
    let leap = SimpleDate::new(2028, 2, 29).unwrap();
    assert_eq!(leap.next_day().format(), "2028-03-01");
    let nye = SimpleDate::new(2026, 12, 31).unwrap();
    assert_eq!(nye.next_day().format(), "2027-01-01");

    let dates = generate_occurrence_dates(
        RecurrenceFrequency::Weekdays,
        SimpleDate::new(2026, 12, 31).unwrap(),
        SimpleDate::new(2026, 12, 31).unwrap(),
        None,
        &[],
        Some(3),
        0,
        5,
    );
    assert_eq!(dates.len(), 3);
    assert_eq!(dates[0].format(), "2026-12-31"); // Thu
    assert_eq!(dates[1].format(), "2027-01-01"); // Fri
    assert_eq!(dates[2].format(), "2027-01-04"); // Mon

    // OS-provided local timezone resolution succeeds cleanly.
    let (ts, _note, _exp) =
        resolve_local_datetime(SimpleDate::new(2026, 12, 31).unwrap(), 10, 30).unwrap();
    assert!(ts > 0);

    // Deterministic recurrence materialization with empty queue skips without fake commit!
    let root = temp_dir("recurrence");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let repo = db.add_repository("C:/tmp/empty-rec", "empty-rec").unwrap();
    let rule = db
        .create_recurring_rule(
            repo.id,
            "Weekday shipping",
            "weekdays",
            "1,2,3,4,5",
            "10:00",
            "local",
            "2026-12-31",
            None,
            None,
            "main",
            "commit_only",
            None,
        )
        .unwrap();
    let key = occurrence_key(rule.id, SimpleDate::new(2026, 12, 31).unwrap(), "10:00");
    assert_eq!(
        db.materialize_recurring_occurrence(
            rule.id,
            &key,
            "2026-12-31",
            "10:00",
            1_800_000_000,
            None
        )
        .unwrap(),
        "skipped_empty"
    );
    // Re-materializing same occurrence key is deduplicated!
    assert_eq!(
        db.materialize_recurring_occurrence(
            rule.id,
            &key,
            "2026-12-31",
            "10:00",
            1_800_000_000,
            None
        )
        .unwrap(),
        "duplicate"
    );

    // ClockDriftMonitor detects sleep/wake gap, forward jump >5m, backward jump >5m.
    let mut mon = ClockDriftMonitor::new();
    assert!(matches!(
        mon.evaluate_deltas(120, 120),
        DriftEvent::SleepWakeDetected { gap_secs: 120 }
    ));
    assert!(matches!(
        mon.evaluate_deltas(5, 600),
        DriftEvent::ClockJumpForward { .. }
    ));
    assert!(matches!(
        mon.evaluate_deltas(5, -600),
        DriftEvent::ClockJumpBackward { .. }
    ));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn logging_rotation_redaction_and_graceful_shutdown_guard() {
    let root = temp_dir("logging-shutdown");
    let logger = RotatingLogger::with_limits(root.join("logs"), 120, 5);
    for i in 0..30 {
        logger
            .write_entry(
                "info",
                "test",
                &format!("event {i} https://user:secret@github.com/org/repo.git?token=abc"),
            )
            .unwrap();
    }
    let files: Vec<_> = fs::read_dir(root.join("logs")).unwrap().flatten().collect();
    assert!(
        files.len() <= 5,
        "rotating logger must keep at most 5 files"
    );

    let redacted =
        redact_for_logs("Authorization: Bearer supersecret123 ghp_xyz987 token=mysecret");
    assert!(!redacted.contains("supersecret123"));
    assert!(!redacted.contains("ghp_xyz987"));
    assert!(!redacted.contains("mysecret"));

    // Graceful shutdown blocks new job claims.
    let state = SchedulerState::new(false);
    assert!(state.enter_job());
    state.leave_job();
    state.request_shutdown();
    assert!(
        !state.enter_job(),
        "must block new job claims once shutdown is requested"
    );

    let _ = fs::remove_dir_all(&root);
}
