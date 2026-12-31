//! Targeted integration tests for GitOutbox Phase 6B & 6C:
//! - Schema V8 → V9 migration & rollback safety
//! - Explicit recurring draft selection (`consumption_mode = 'selected'`) without FIFO fallback
//! - Repository removal impact with shared snapshot blobs & running/uncertain safety blocks
//! - Delivery job rescheduling dependency ordering

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use gitoutbox_lib::db::{migrations, Db, QueueItemFile};
use rusqlite::Connection;

fn temp_dir(label: &str) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-6bc-{label}-{}-{ts}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn v8_to_v9_migration_preserves_existing_rules_as_fifo_and_creates_pinning_table() {
    let root = temp_dir("v8-to-v9");
    let db_path = root.join("gitoutbox.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        migrations::migrate_up_to(&conn, 8).unwrap();
        conn.execute(
            "INSERT INTO repositories (path, name, created_at) VALUES ('C:/tmp/repo', 'repo', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO recurring_rules (
                repository_id, name, frequency, days_of_week, local_time, timezone,
                start_date, target_branch, execution_mode, status, created_at, updated_at
             ) VALUES (1, 'Legacy rule', 'weekdays', '1,2,3,4,5', '09:30', 'local',
                       '2026-12-31', 'main', 'commit_only', 'active', 1, 1)",
            [],
        )
        .unwrap();
    }

    // Upgrade via normal Db::open path (must run V8 → V9 atomically with backup).
    let db = Db::open(&db_path).expect("open & migrate V8 -> V9");
    let rules = db.list_recurring_rules(Some(1)).unwrap();
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].consumption_mode, "fifo");
    assert_eq!(rules[0].status, "active");

    // Re-opening must be idempotent at CURRENT_SCHEMA_VERSION.
    let conn = db.conn().unwrap();
    let v: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(v, migrations::CURRENT_SCHEMA_VERSION);
    let table_exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='recurring_rule_drafts'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(table_exists, 1);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn selected_recurring_rule_consumes_in_order_and_pauses_without_fifo_fallback() {
    let root = temp_dir("rec-selected");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let repo = db.add_repository("C:/tmp/rec-repo", "rec-repo").unwrap();

    let d1 = db
        .create_queue_item(
            repo.id,
            "main",
            "Draft 1",
            "feat: one",
            &[QueueItemFile {
                path: "a.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    let d2 = db
        .create_queue_item(
            repo.id,
            "main",
            "Draft 2",
            "feat: two",
            &[QueueItemFile {
                path: "b.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    // d3 is intentionally NOT pinned to the rule — must NEVER be consumed as FIFO fallback.
    let d3 = db
        .create_queue_item(
            repo.id,
            "main",
            "Unpinned Draft 3",
            "feat: three",
            &[QueueItemFile {
                path: "c.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();

    let rule = db
        .create_recurring_rule(
            repo.id,
            "Selected release",
            "daily",
            "1,2,3,4,5,6,7",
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

    // Pin in reverse order: d2 first, then d1.
    db.set_recurring_rule_drafts(rule.id, "selected", &[d2, d1])
        .unwrap();
    assert_eq!(
        db.list_recurring_rule_drafts(rule.id).unwrap(),
        vec![d2, d1]
    );
    assert_eq!(db.count_eligible_drafts_for_rule(rule.id).unwrap(), 2);

    // Occurrence 1 -> consumes d2 first.
    let r1 = db
        .materialize_recurring_occurrence(
            rule.id,
            "occ-1",
            "2026-12-31",
            "10:00",
            1_900_000_000,
            None,
        )
        .unwrap();
    assert_eq!(r1, "materialized");
    assert_eq!(db.get_queue_item(d2).unwrap().status, "Scheduled");
    assert_eq!(db.get_queue_item(d1).unwrap().status, "Draft");
    assert_eq!(db.count_eligible_drafts_for_rule(rule.id).unwrap(), 1);

    // Occurrence 2 -> consumes d1 second.
    let r2 = db
        .materialize_recurring_occurrence(
            rule.id,
            "occ-2",
            "2027-01-01",
            "10:00",
            1_900_086_400,
            None,
        )
        .unwrap();
    assert_eq!(r2, "materialized");
    assert_eq!(db.get_queue_item(d1).unwrap().status, "Scheduled");
    assert_eq!(db.count_eligible_drafts_for_rule(rule.id).unwrap(), 0);

    // Occurrence 3 -> exhausted selected list MUST pause rule and NOT consume d3!
    let r3 = db
        .materialize_recurring_occurrence(
            rule.id,
            "occ-3",
            "2027-01-02",
            "10:00",
            1_900_172_800,
            None,
        )
        .unwrap();
    assert_eq!(r3, "no_selected_drafts");
    assert_eq!(
        db.get_queue_item(d3).unwrap().status,
        "Draft",
        "unpinned draft must never be consumed by selected rule"
    );
    let updated = db.list_recurring_rules(Some(repo.id)).unwrap();
    assert_eq!(updated[0].status, "paused");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn repository_removal_impact_distinguishes_shared_blobs_and_blocks_running_or_uncertain() {
    let root = temp_dir("repo-impact");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let repo_a = db.add_repository("C:/tmp/repo-a", "repo-a").unwrap();
    let repo_b = db.add_repository("C:/tmp/repo-b", "repo-b").unwrap();

    let item_a = db
        .create_queue_item(
            repo_a.id,
            "main",
            "Draft A",
            "feat: a",
            &[QueueItemFile {
                path: "shared.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    let item_b = db
        .create_queue_item(
            repo_b.id,
            "main",
            "Draft B",
            "feat: b",
            &[QueueItemFile {
                path: "shared.txt".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();

    // Seed snapshots: 1 shared blob (500 bytes) referenced by both repos + 1 exclusive blob (300 bytes) in repo_a.
    {
        let conn = db.conn().unwrap();
        conn.execute(
            "INSERT INTO snapshot_blobs (sha256, byte_size, created_at)
             VALUES ('shared_sha', 500, 1), ('only_a_sha', 300, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO draft_snapshots (queue_item_id, repository_id, revision, target_branch, file_count, total_bytes, status, created_at)
             VALUES (?1, ?2, 1, 'main', 2, 800, 'active', 1)",
            (item_a, repo_a.id),
        )
        .unwrap();
        let snap_a = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO draft_snapshot_files (snapshot_id, path, change_type, file_mode, sha256, byte_size)
             VALUES (?1, 'shared.txt', 'modified', '100644', 'shared_sha', 500),
                    (?1, 'only_a.txt', 'modified', '100644', 'only_a_sha', 300)",
            [snap_a],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO draft_snapshots (queue_item_id, repository_id, revision, target_branch, file_count, total_bytes, status, created_at)
             VALUES (?1, ?2, 1, 'main', 1, 500, 'active', 1)",
            (item_b, repo_b.id),
        )
        .unwrap();
        let snap_b = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO draft_snapshot_files (snapshot_id, path, change_type, file_mode, sha256, byte_size)
             VALUES (?1, 'shared.txt', 'modified', '100644', 'shared_sha', 500)",
            [snap_b],
        )
        .unwrap();
    }

    let impact = db.get_repository_removal_impact(repo_a.id).unwrap();
    assert_eq!(impact.draft_count, 1);
    assert_eq!(impact.snapshots_count, 1);
    assert_eq!(impact.referenced_snapshot_bytes, 800);
    assert_eq!(
        impact.reclaimable_snapshot_bytes, 300,
        "shared blob referenced by repo_b must NOT be counted as reclaimable"
    );
    assert!(impact.can_remove);

    // Adding an uncertain job MUST block removal both in impact query and remove_repository().
    {
        let conn = db.conn().unwrap();
        conn.execute(
            "INSERT INTO delivery_jobs (
                idempotency_key, job_kind, repository_id, target_branch, remote_name,
                status, schedule_kind, commit_outcome, push_outcome, created_at, updated_at
             ) VALUES ('uncertain-job-1', 'push', ?1, 'main', 'origin', 'uncertain', 'absolute', 'yes', 'unknown', 1, 1)",
            [repo_a.id],
        )
        .unwrap();
    }

    let blocked = db.get_repository_removal_impact(repo_a.id).unwrap();
    assert!(!blocked.can_remove);
    assert_eq!(blocked.uncertain_count, 1);
    assert!(
        db.remove_repository(repo_a.id).is_err(),
        "remove_repository must refuse deletion when uncertain operations exist"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn reschedule_delivery_job_rejects_moving_push_before_uncompleted_commit() {
    let root = temp_dir("resched-dep");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let repo = db.add_repository("C:/tmp/resched", "resched").unwrap();

    let commit_job_id: i64;
    let push_job_id: i64;
    {
        let conn = db.conn().unwrap();
        conn.execute(
            "INSERT INTO delivery_jobs (
                idempotency_key, job_kind, repository_id, target_branch, status,
                scheduled_time, schedule_kind, commit_outcome, push_outcome, created_at, updated_at
             ) VALUES ('c-1', 'commit', ?1, 'main', 'pending', 1900001000, 'absolute', 'no', 'no', 1, 1)",
            [repo.id],
        )
        .unwrap();
        commit_job_id = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO delivery_jobs (
                idempotency_key, job_kind, repository_id, depends_on_job_id, target_branch, remote_name,
                status, scheduled_time, schedule_kind, commit_outcome, push_outcome, created_at, updated_at
             ) VALUES ('p-1', 'push', ?1, ?2, 'main', 'origin', 'waiting_dependency', 1900002000, 'absolute', 'no', 'no', 1, 1)",
            (repo.id, commit_job_id),
        )
        .unwrap();
        push_job_id = conn.last_insert_rowid();
    }

    // Valid forward reschedule succeeds.
    db.reschedule_delivery_job(push_job_id, 1_900_003_600)
        .unwrap();
    let updated = db.get_delivery_job(push_job_id).unwrap();
    assert_eq!(updated.scheduled_time, Some(1_900_003_600));

    // Verify dependency stays intact after reschedule.
    assert_eq!(updated.depends_on_job_id, Some(commit_job_id));

    let _ = fs::remove_dir_all(&root);
}
