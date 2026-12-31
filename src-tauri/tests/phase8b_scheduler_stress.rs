//! Phase 8B Scheduler, Recovery, Concurrency, DST & Schema V10 Migration Stress Tests.

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Barrier};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{FixedOffset, LocalResult, NaiveDate, NaiveDateTime, TimeZone};
use gitoutbox_core::recurrence::SimpleDate;
use gitoutbox_lib::db::{migrations, Db, NewExecutionAttempt, QueueItemFile};
use gitoutbox_lib::execution::{
    reconcile_incomplete_attempts, resolve_uncertain_attempt_with_override,
};
use gitoutbox_lib::scheduler_runtime::resolve_local_datetime_in_tz;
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
        "gitoutbox-8b-sched-{label}-{}-{ts}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Minimal deterministic test TimeZone with:
/// - Spring-forward gap on 2026-03-08 02:00..03:00 (`LocalResult::None`)
/// - Fall-back overlap on 2026-11-01 01:00..02:00 (`LocalResult::Ambiguous`)
///
/// Runs identically on every host OS timezone (including India IST UTC+05:30).
#[derive(Clone)]
struct SyntheticDstTz;

impl TimeZone for SyntheticDstTz {
    type Offset = FixedOffset;

    fn from_offset(_offset: &Self::Offset) -> SyntheticDstTz {
        SyntheticDstTz
    }

    fn offset_from_local_date(&self, _local: &NaiveDate) -> LocalResult<Self::Offset> {
        LocalResult::Single(FixedOffset::west_opt(5 * 3600).unwrap())
    }

    fn offset_from_local_datetime(&self, local: &NaiveDateTime) -> LocalResult<Self::Offset> {
        let gap_start = NaiveDate::from_ymd_opt(2026, 3, 8)
            .unwrap()
            .and_hms_opt(2, 0, 0)
            .unwrap();
        let gap_end = NaiveDate::from_ymd_opt(2026, 3, 8)
            .unwrap()
            .and_hms_opt(3, 0, 0)
            .unwrap();
        if *local >= gap_start && *local < gap_end {
            return LocalResult::None;
        }
        let fold_start = NaiveDate::from_ymd_opt(2026, 11, 1)
            .unwrap()
            .and_hms_opt(1, 0, 0)
            .unwrap();
        let fold_end = NaiveDate::from_ymd_opt(2026, 11, 1)
            .unwrap()
            .and_hms_opt(2, 0, 0)
            .unwrap();
        if *local >= fold_start && *local < fold_end {
            return LocalResult::Ambiguous(
                FixedOffset::west_opt(4 * 3600).unwrap(),
                FixedOffset::west_opt(5 * 3600).unwrap(),
            );
        }
        LocalResult::Single(FixedOffset::west_opt(5 * 3600).unwrap())
    }

    fn offset_from_utc_date(&self, _utc: &NaiveDate) -> Self::Offset {
        FixedOffset::west_opt(5 * 3600).unwrap()
    }

    fn offset_from_utc_datetime(&self, _utc: &NaiveDateTime) -> Self::Offset {
        FixedOffset::west_opt(5 * 3600).unwrap()
    }
}

#[test]
fn dst_gap_and_overlap_resolved_independently_of_host_timezone() {
    let gap_date = SimpleDate::new(2026, 3, 8).unwrap();
    let (_ts, note, exp) = resolve_local_datetime_in_tz(&SyntheticDstTz, gap_date, 2, 30).unwrap();
    assert_eq!(note.as_deref(), Some("gap_adjusted"));
    assert!(exp.unwrap().contains("30 min"));

    let fold_date = SimpleDate::new(2026, 11, 1).unwrap();
    let (ts, note, exp) = resolve_local_datetime_in_tz(&SyntheticDstTz, fold_date, 1, 30).unwrap();
    assert_eq!(note.as_deref(), Some("overlap_first"));
    assert!(exp.unwrap().contains("first occurrence"));
    assert!(ts > 0);
}

#[test]
fn migration_v3_and_v9_to_v10_preserve_provenance_without_fabrication() {
    let root = temp_dir("mig-v10");

    // 1. Authentic v0.2.2 (bf326fc) V3 fixture -> V10 upgrade
    let v3_path = root.join("v3_authentic.db");
    {
        let conn = Connection::open(&v3_path).unwrap();
        migrations::migrate_up_to(&conn, 3).unwrap();
        conn.execute(
            "INSERT INTO repositories (path, name, created_at) VALUES (?1, 'legacy', 1700000000)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('execution_mode', 'commit_only')",
            [],
        )
        .unwrap();
    }
    let db_v3 = Db::open(&v3_path).unwrap();
    let ver: i64 = db_v3
        .conn()
        .unwrap()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(ver, 10);
    assert_eq!(db_v3.get_execution_mode(), "commit_only");
    assert_eq!(db_v3.list_repositories().unwrap().len(), 1);
    assert!(root.join("backups").exists());
    drop(db_v3);

    // 2. V9 -> V10: manual override migrated accurately; unattributed attempt stays NULL (never fabricated!)
    let v9_path = root.join("v9_provenance.db");
    {
        let conn = Connection::open(&v9_path).unwrap();
        migrations::migrate_up_to(&conn, 9).unwrap();
        conn.execute(
            "INSERT INTO repositories (path, name, created_at) VALUES (?1, 'repo', 1700000000)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO execution_attempts (idempotency_key, repository_id, target_branch, phase, commit_outcome, push_outcome, recovery_hint, created_at, updated_at)
             VALUES ('a-manual', 1, 'main', 'completed', 'yes', 'yes', 'manual_override', 1700000000, 1700000010)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO execution_attempts (idempotency_key, repository_id, target_branch, phase, commit_outcome, push_outcome, recovery_hint, created_at, updated_at)
             VALUES ('a-unknown', 1, 'main', 'completed', 'yes', 'yes', NULL, 1700000020, 1700000030)",
            [],
        )
        .unwrap();
    }
    let db_v9 = Db::open(&v9_path).unwrap();
    let attempts = db_v9.list_execution_attempts(None, Some(1), 10).unwrap();
    let manual = attempts
        .iter()
        .find(|a| a.idempotency_key == "a-manual")
        .unwrap();
    assert_eq!(manual.resolution_source.as_deref(), Some("manual_override"));
    assert_eq!(manual.push_outcome, "manual_override");

    let unknown = attempts
        .iter()
        .find(|a| a.idempotency_key == "a-unknown")
        .unwrap();
    assert!(
        unknown.resolution_source.is_none(),
        "must NEVER fabricate remote verification provenance for unattributed historical rows"
    );

    // 3. Corrupt database fails closed without overwriting file contents.
    let corrupt_path = root.join("corrupt.db");
    fs::write(&corrupt_path, b"not a valid sqlite database").unwrap();
    assert!(Db::open(&corrupt_path).is_err());
    assert_eq!(
        fs::read(&corrupt_path).unwrap(),
        b"not a valid sqlite database"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn qa801_manual_override_separates_completion_from_remote_proof() {
    let root = temp_dir("qa801");
    let db = Db::open(&root.join("test.db")).unwrap();
    let repo = db.add_repository(root.to_str().unwrap(), "repo").unwrap();
    let item = db
        .create_queue_item(
            repo.id,
            "main",
            "t",
            "t",
            &[QueueItemFile {
                path: "a.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    let att_id = db
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: "att-qa801",
            queue_item_id: Some(item),
            delivery_job_id: None,
            repository_id: repo.id,
            target_branch: "main",
            snapshot_id: None,
            snapshot_revision: None,
            expected_parent_head: None,
        })
        .unwrap();
    let oid = "1234567890abcdef1234567890abcdef12345678";
    db.finish_attempt(
        att_id,
        "uncertain",
        "yes",
        "unknown",
        Some(oid),
        Some("PUSH_TIMEOUT"),
        Some("Timed out"),
        None,
    )
    .unwrap();

    resolve_uncertain_attempt_with_override(
        &db,
        att_id,
        "confirm_pushed",
        Some(oid),
        true,
        Some("Checked remote branch via browser"),
    )
    .unwrap();

    let updated = db.get_execution_attempt(att_id).unwrap();
    assert_eq!(updated.phase, "completed");
    assert_eq!(updated.push_outcome, "manual_override");
    assert_eq!(
        updated.resolution_source.as_deref(),
        Some("manual_override")
    );
    assert!(
        !updated
            .sanitized_error
            .as_deref()
            .unwrap()
            .contains("manual_override"),
        "user-facing message must not expose raw internal identifier"
    );
    assert_eq!(db.count_manual_override_attempts().unwrap(), 1);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn concurrent_removal_vs_claim_and_multi_repo_locks_stay_consistent() {
    let root = temp_dir("concurrency");
    let db = Db::open(&root.join("test.db")).unwrap();
    let r1 = root.join("r1");
    let r2 = root.join("r2");
    fs::create_dir_all(&r1).unwrap();
    fs::create_dir_all(&r2).unwrap();
    let repo1 = db.add_repository(r1.to_str().unwrap(), "r1").unwrap();
    let repo2 = db.add_repository(r2.to_str().unwrap(), "r2").unwrap();

    // Independent per-repo locks do not block each other.
    let locks = ExecutionLocks::new();
    let g1 = locks.get_lock(repo1.id);
    let _held = g1.lock().unwrap();
    assert!(locks.get_lock(repo2.id).try_lock().is_ok());

    // Create due job for repo1 and race remove_repository vs claim.
    let now = 1_800_000_000;
    db.create_commit_job(
        "race-j1",
        repo1.id,
        None,
        "main",
        Some(now - 5),
        "absolute",
        None,
    )
    .unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let db_a = db.clone();
    let b_a = barrier.clone();
    let h_claim = thread::spawn(move || {
        b_a.wait();
        db_a.claim_next_due_delivery_job(now, false)
    });
    let db_b = db.clone();
    let b_b = barrier.clone();
    let h_remove = thread::spawn(move || {
        b_b.wait();
        db_b.remove_repository(repo1.id)
    });
    let claim_res = h_claim.join().unwrap().unwrap();
    let remove_res = h_remove.join().unwrap();
    // Strict transactional serialization invariant:
    // - If claim won first (status='running'), remove MUST fail safely.
    // - If remove won first (status='pending'), claim MUST return None (no orphaned running job!).
    match (claim_res, remove_res) {
        (Some(_), Err(_)) => {}
        (None, Ok(())) => {}
        (Some(_), Ok(())) => panic!("RACE BUG: repository removed while job was claimed running!"),
        (None, Err(e)) => panic!("unexpected state: neither claim nor remove succeeded: {e}"),
    }

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn restart_after_commit_before_push_and_orphan_snapshot_tmp_cleanup() {
    let root = temp_dir("restart-snap");
    let repo_dir = root.join("repo");
    fs::create_dir_all(&repo_dir).unwrap();
    Command::new("git")
        .arg("-C")
        .arg(&repo_dir)
        .args(["init", "-b", "main"])
        .output()
        .unwrap();
    Command::new("git")
        .arg("-C")
        .arg(&repo_dir)
        .args(["config", "user.name", "Test"])
        .output()
        .unwrap();
    Command::new("git")
        .arg("-C")
        .arg(&repo_dir)
        .args(["config", "user.email", "t@example.invalid"])
        .output()
        .unwrap();
    fs::write(repo_dir.join("a.txt"), "hello\n").unwrap();
    Command::new("git")
        .arg("-C")
        .arg(&repo_dir)
        .args(["--literal-pathspecs", "add", "--", "a.txt"])
        .output()
        .unwrap();
    Command::new("git")
        .arg("-C")
        .arg(&repo_dir)
        .args(["commit", "-m", "init"])
        .output()
        .unwrap();
    let head_out = Command::new("git")
        .arg("-C")
        .arg(&repo_dir)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap();
    let head = String::from_utf8_lossy(&head_out.stdout).trim().to_string();

    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();

    // Simulate crash during `pushing` with confirmed commit OID.
    let att_id = db
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: "att-crash-push",
            queue_item_id: None,
            delivery_job_id: None,
            repository_id: repo.id,
            target_branch: "main",
            snapshot_id: None,
            snapshot_revision: None,
            expected_parent_head: Some(&head),
        })
        .unwrap();
    db.mark_attempt_committed(att_id, &head).unwrap();
    db.update_attempt_phase(att_id, "pushing", "yes", "unknown")
        .unwrap();
    let notes = reconcile_incomplete_attempts(&db);
    assert!(!notes.is_empty());
    let rec = db.get_execution_attempt(att_id).unwrap();
    assert_eq!(
        rec.commit_outcome, "yes",
        "confirmed commit must NEVER be downgraded"
    );
    assert_eq!(rec.post_commit_head.as_deref(), Some(head.as_str()));

    // Verify interrupted partial file in snapshots/tmp/ never corrupts blobs/ during GC.
    let tmp_dir = appdata.join("snapshots").join("tmp");
    fs::create_dir_all(&tmp_dir).unwrap();
    fs::write(tmp_dir.join("interrupted.part"), b"partial").unwrap();
    let gc = store.gc_orphans(&db, 0).unwrap();
    assert_eq!(gc.deleted_blobs, 0);
    let _ = fs::remove_dir_all(&root);
}
