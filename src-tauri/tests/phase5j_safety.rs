//! Comprehensive Phase 5J safety, recovery, dependency, recurrence, and migration tests.
//!
//! Uses strictly disposable temp Git repositories, local bare remotes, and isolated SQLite DBs.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use gitoutbox_core::push::{push_explicit_commit_oid, PushOutcome};
use gitoutbox_core::recurrence::{
    generate_occurrence_dates, occurrence_key, RecurrenceFrequency, SimpleDate,
};
use gitoutbox_lib::db::{migrations, Db, NewExecutionAttempt, QueueItemFile};
use gitoutbox_lib::execution;
use gitoutbox_lib::snapshot_store::SnapshotStore;
use gitoutbox_lib::ExecutionLocks;
use rusqlite::Connection;

fn temp_dir(label: &str) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-5j-{label}-{}-{ts}-{n}",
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
    fs::write(repo.join("a.txt"), "base a\n").unwrap();
    fs::write(repo.join("b.txt"), "base b\n").unwrap();
    git(repo, &["add", "a.txt", "b.txt"]);
    git(repo, &["commit", "-m", "init"]);
}

#[test]
fn recovery_blocks_downgrading_confirmed_commit_and_preserves_history() {
    let root = temp_dir("recovery-safety");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let repo = db.add_repository("C:/tmp/r-rec", "r-rec").unwrap();

    let aid = db
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: "uncertain-push-1",
            queue_item_id: None,
            delivery_job_id: None,
            repository_id: repo.id,
            target_branch: "main",
            snapshot_id: None,
            snapshot_revision: None,
            expected_parent_head: Some("1111111"),
        })
        .unwrap();
    db.finish_attempt(
        aid,
        "uncertain",
        "yes",
        "unknown",
        Some("8f3c21ab90de1234"),
        Some("UNCERTAIN_PUSH"),
        Some("Push timed out after 60s"),
        Some("Check remote"),
    )
    .unwrap();

    // Must REFUSE downgrading a confirmed commit to no commit!
    let err = execution::resolve_uncertain_attempt(&db, aid, "confirm_not_committed", None)
        .expect_err("must reject downgrading confirmed commit");
    assert!(err.contains("CANNOT_DOWNGRADE_CONFIRMED_COMMIT"));

    // Historical error must remain intact after manual resolution!
    execution::resolve_uncertain_attempt(&db, aid, "dismiss", None).unwrap();
    let updated = db.get_execution_attempt(aid).unwrap();
    assert_eq!(updated.commit_outcome, "yes");
    assert!(updated
        .sanitized_error
        .as_deref()
        .unwrap_or("")
        .contains("Push timed out after 60s"));
    assert!(updated
        .sanitized_error
        .as_deref()
        .unwrap_or("")
        .contains("Resolution:"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn snapshot_blocks_overlapping_partial_stage_and_intervening_conflict() {
    let root = temp_dir("snap-conflicts");
    let repo = root.join("repo");
    let app_data = root.join("appdata");
    init_repo(&repo);
    fs::create_dir_all(&app_data).unwrap();
    let db = Db::open(&app_data.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&app_data);
    let reg = db.add_repository(&repo.to_string_lossy(), "repo").unwrap();

    // Case 1: Partially staged overlapping file on real index -> must pause safely!
    fs::write(repo.join("a.txt"), "approved snapshot\n").unwrap();
    let item1 = db
        .create_queue_item(
            reg.id,
            "main",
            "overlap stage",
            "overlap stage",
            &[QueueItemFile {
                path: "a.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    store.capture_for_item(&db, item1).unwrap();
    db.schedule_items_with_fingerprints(reg.id, &[(item1, 2_000_000_000)], &repo.to_string_lossy())
        .unwrap();

    // Stage a DIFFERENT edit on a.txt in real index.
    fs::write(repo.join("a.txt"), "partial user stage\n").unwrap();
    git(&repo, &["add", "a.txt"]);
    let locks = ExecutionLocks::new();
    let err1 = execution::execute_item_with_store(
        &db,
        &locks,
        Some(&store),
        item1,
        &repo.to_string_lossy(),
    )
    .expect_err("must pause on overlapping real-index staged change");
    assert!(
        err1.contains("Real Git index already has staged changes")
            || err1.contains("INDEX_CONFLICT"),
        "unexpected error: {err1}"
    );
    assert_eq!(git(&repo, &["show", ":a.txt"]), "partial user stage");

    // Case 2: Intervening commit modifying approved path b.txt -> HEAD_CONFLICT!
    git(&repo, &["reset", "HEAD", "a.txt"]);
    fs::write(repo.join("b.txt"), "snap b\n").unwrap();
    let item2 = db
        .create_queue_item(
            reg.id,
            "main",
            "intervening b",
            "intervening b",
            &[QueueItemFile {
                path: "b.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    store.capture_for_item(&db, item2).unwrap();
    db.schedule_items_with_fingerprints(reg.id, &[(item2, 2_000_000_060)], &repo.to_string_lossy())
        .unwrap();

    // Advance HEAD touching b.txt.
    fs::write(repo.join("b.txt"), "intervening commit edit\n").unwrap();
    git(&repo, &["add", "b.txt"]);
    git(&repo, &["commit", "-m", "intervening change to b"]);

    let err2 = execution::execute_item_with_store(
        &db,
        &locks,
        Some(&store),
        item2,
        &repo.to_string_lossy(),
    )
    .expect_err("must pause on conflicting intervening commit");
    assert!(err2.contains("HEAD_CONFLICT") || err2.contains("Intervening commit"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn non_fast_forward_push_classified_as_confirmed_rejection_never_forced() {
    let root = temp_dir("push-nff");
    let bare = root.join("remote.git");
    let repo1 = root.join("repo1");
    let repo2 = root.join("repo2");
    fs::create_dir_all(&bare).unwrap();
    let out = Command::new("git")
        .args(["init", "--bare", "-b", "main"])
        .arg(&bare)
        .output()
        .unwrap();
    assert!(out.status.success());

    init_repo(&repo1);
    git(
        &repo1,
        &["remote", "add", "origin", &bare.to_string_lossy()],
    );
    git(&repo1, &["push", "-u", "origin", "main"]);

    // Clone into repo2 and advance remote.
    let clone_out = Command::new("git")
        .args(["clone", &bare.to_string_lossy(), &repo2.to_string_lossy()])
        .output()
        .unwrap();
    assert!(clone_out.status.success());
    git(&repo2, &["config", "user.name", "Other"]);
    git(&repo2, &["config", "user.email", "other@example.com"]);
    fs::write(repo2.join("remote.txt"), "from remote\n").unwrap();
    git(&repo2, &["add", "remote.txt"]);
    git(&repo2, &["commit", "-m", "remote commit"]);
    git(&repo2, &["push", "origin", "main"]);
    let remote_tip = git(&bare, &["rev-parse", "refs/heads/main"]);

    // Create diverging local commit in repo1.
    fs::write(repo1.join("local.txt"), "local\n").unwrap();
    git(&repo1, &["add", "local.txt"]);
    git(&repo1, &["commit", "-m", "local diverging"]);
    let local_oid = git(&repo1, &["rev-parse", "HEAD"]);

    let outcome = push_explicit_commit_oid(&repo1, "origin", "main", &local_oid);
    assert!(
        matches!(outcome, PushOutcome::ConfirmedRejection { .. }),
        "expected ConfirmedRejection, got {outcome:?}"
    );
    // Remote tip MUST remain untouched (never force-pushed!).
    assert_eq!(git(&bare, &["rev-parse", "refs/heads/main"]), remote_tip);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn delivery_job_reconciliation_batch_end_and_no_double_dispatch() {
    let root = temp_dir("jobs-reconcile");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let reg = db.add_repository("C:/tmp/jobs-repo", "jobs-repo").unwrap();

    let item1 = db
        .create_queue_item(
            reg.id,
            "main",
            "d1",
            "d1",
            &[QueueItemFile {
                path: "a.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    let item2 = db
        .create_queue_item(
            reg.id,
            "main",
            "d2",
            "d2",
            &[QueueItemFile {
                path: "b.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();

    // Batch commit + push at end.
    let (cjs, pj) = db
        .create_batch_commit_and_push_at_end(
            "batch-1",
            reg.id,
            &[
                (item1, "main".into(), Some(100)),
                (item2, "main".into(), Some(160)),
            ],
            "origin",
            None,
            Some(300),
        )
        .unwrap();
    assert_eq!(cjs.len(), 2);
    assert_eq!(pj.depends_on_job_id, Some(cjs[1].id));
    assert_eq!(pj.status, "waiting_dependency");
    assert!(db.has_active_delivery_job_for_item(item1).unwrap());

    // Simulate commit job marked completed directly -> startup reconciler must release push job!
    db.update_delivery_job_status(cjs[1].id, "completed", "yes", "no", Some("abc12345"), None)
        .unwrap();
    let released = db.reconcile_released_dependencies().unwrap();
    assert_eq!(released, 1);
    let pj_after = db.get_delivery_job(pj.id).unwrap();
    assert_eq!(pj_after.status, "pending");
    assert_eq!(pj_after.target_commit_oid.as_deref(), Some("abc12345"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn weekday_recurrence_strictly_excludes_all_weekends_across_full_year() {
    let start = SimpleDate::new(2026, 12, 31).unwrap();
    let dates = generate_occurrence_dates(
        RecurrenceFrequency::Weekdays,
        start,
        start,
        None,
        &[],
        None,
        0,
        265,
    );
    assert_eq!(dates.len(), 265);
    for d in &dates {
        let dow = d.iso_weekday();
        assert!(
            (1..=5).contains(&dow),
            "weekday rule emitted weekend date {} (dow={dow})",
            d.format()
        );
        assert_ne!(d.format(), "2027-03-14", "2027-03-14 is a Sunday");
        assert_ne!(d.format(), "2027-11-07", "2027-11-07 is a Sunday");
    }

    // Consumed draft must never be reused by a second occurrence.
    let root = temp_dir("rec-no-reuse");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let reg = db.add_repository("C:/tmp/rec-repo", "rec-repo").unwrap();
    let _d = db
        .create_queue_item(
            reg.id,
            "main",
            "only draft",
            "only draft",
            &[QueueItemFile {
                path: "x.txt".into(),
                original_path: None,
                change_type: "untracked".into(),
            }],
        )
        .unwrap();
    let rule = db
        .create_recurring_rule(
            reg.id,
            "Daily",
            "daily",
            "1",
            "09:30",
            "local",
            "2026-12-31",
            None,
            None,
            "main",
            "commit_only",
            None,
        )
        .unwrap();
    let k1 = occurrence_key(rule.id, SimpleDate::new(2026, 12, 31).unwrap(), "09:30");
    let k2 = occurrence_key(rule.id, SimpleDate::new(2027, 1, 1).unwrap(), "09:30");
    assert_eq!(
        db.materialize_recurring_occurrence(
            rule.id,
            &k1,
            "2026-12-31",
            "09:30",
            1_800_000_000,
            None
        )
        .unwrap(),
        "materialized"
    );
    assert_eq!(
        db.materialize_recurring_occurrence(
            rule.id,
            &k2,
            "2027-01-01",
            "09:30",
            1_800_086_400,
            None
        )
        .unwrap(),
        "skipped_empty"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn migration_v4_to_v8_idempotent_startup_and_batched_queue_perf() {
    let root = temp_dir("mig-v4-v8");
    let db_path = root.join("gitoutbox.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        migrations::migrate_up_to(&conn, 4).unwrap();
    }
    let db = Db::open(&db_path).unwrap();
    assert_eq!(
        db.conn()
            .unwrap()
            .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        i64::from(migrations::CURRENT_SCHEMA_VERSION)
    );
    let backup_count_1 = fs::read_dir(root.join("backups")).unwrap().count();
    drop(db);

    // Reopen at V8: MUST create zero additional backups and pass integrity check.
    let db2 = Db::open(&db_path).unwrap();
    let backup_count_2 = fs::read_dir(root.join("backups")).unwrap().count();
    assert_eq!(backup_count_1, backup_count_2);

    // Representative large-queue batched loading smoke (200 items).
    let reg = db2.add_repository("C:/tmp/perf-repo", "perf-repo").unwrap();
    for i in 0..200 {
        db2.create_queue_item(
            reg.id,
            "main",
            &format!("perf draft {i}"),
            &format!("feat: perf {i}"),
            &[QueueItemFile {
                path: format!("src/file_{i}.rs"),
                original_path: None,
                change_type: "untracked".into(),
            }],
        )
        .unwrap();
    }
    let t0 = Instant::now();
    let loaded = db2.list_queue_items(reg.id).unwrap();
    let elapsed_ms = t0.elapsed().as_millis();
    assert_eq!(loaded.len(), 200);
    assert!(
        elapsed_ms < 2000,
        "batched load took too long: {elapsed_ms}ms"
    );
    let _ = fs::remove_dir_all(&root);
}
