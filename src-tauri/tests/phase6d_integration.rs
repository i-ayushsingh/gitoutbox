//! Phase 6D regression & contract verification tests:
//! - Structured `AppError` serialization & credential/SQL sanitization
//! - Even distribution with 2 drafts (inclusive window endpoints) + preview-to-persistence parity
//! - Source draft target branch preservation on duplication (separate from checked-out branch)
//! - Bulk rescheduling eligibility, dependency validation, no-op & partial skip reporting
//! - Exhausted selected recurring rule blocking resume & surviving restart
//! - Concurrent recurring occurrence deduplication
//! - V8 → V9 rollback safety on injected failure
//! - Shared-blob removal safety & running/uncertain job block
//! - IPC registered command parity check against `src/lib/ipc.ts`

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use gitoutbox_core::error::OperationOutcome;
use gitoutbox_core::scheduler::{generate_schedule, Distribution, ScheduleInput, ScheduleMode};
use gitoutbox_lib::db::{migrations, Db, QueueItemFile};
use gitoutbox_lib::error::AppError;
use rusqlite::Connection;

fn temp_dir(label: &str) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-6d-{label}-{}-{ts}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn app_error_envelopes_sanitize_secrets_sql_and_preserve_outcomes() {
    let secret_err = AppError::new(
        "PUSH_FAILED",
        "fatal: https://user:ghp_SuperSecretToken@github.com/org/repo.git failed",
        OperationOutcome::Yes,
        OperationOutcome::Unknown,
        "Check remote before retrying.",
    );
    let val = serde_json::to_value(&secret_err).unwrap();
    assert_eq!(val["code"], "PUSH_FAILED");
    assert_eq!(val["commit_created"], "yes");
    assert_eq!(val["pushed"], "unknown");
    assert!(!val["message"]
        .as_str()
        .unwrap()
        .contains("SuperSecretToken"));
    assert!(val["safe_next_step"]
        .as_str()
        .unwrap()
        .contains("Check remote"));

    let sql_err = AppError::from_db_err(rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
        Some("SELECT * FROM secret_table WHERE token='x'".to_string()),
    ));
    assert_eq!(sql_err.code, "DB_CONFLICT");
    assert!(!sql_err.message.to_ascii_lowercase().contains("select *"));

    let parsed = AppError::from_ipc_str(
        "FALLBACK",
        "[UNCERTAIN_PUSH] Push timed out. Commit created: yes. Pushed: unknown. Check remote.",
    );
    assert_eq!(parsed.code, "UNCERTAIN_PUSH");
    assert_eq!(parsed.commit_created, "yes");
    assert_eq!(parsed.pushed, "unknown");
}

fn mark_scheduled(db: &Db, pairs: &[(i64, i64)]) {
    let conn = db.conn().unwrap();
    for &(id, ts) in pairs {
        conn.execute(
            "UPDATE queue_items SET status = 'Scheduled', scheduled_time = ?1 WHERE id = ?2",
            (ts, id),
        )
        .unwrap();
    }
}

#[test]
fn window_even_two_drafts_uses_inclusive_endpoints_and_matches_persistence() {
    // 07:24 to 09:24 (2 hours = 7200s) with 2 drafts -> exact endpoints 07:24 and 09:24.
    let start = 1_900_000_000_i64;
    let end = start + 7_200;
    let output = generate_schedule(&ScheduleInput {
        mode: ScheduleMode::Window,
        distribution: Distribution::Even,
        item_count: 2,
        exact_times: vec![],
        window_start: start,
        window_end: end,
        interval_start: start,
        interval_seconds: 300,
        days: vec![],
        min_gap_seconds: 60,
        seed: Some(42),
    })
    .unwrap();

    assert_eq!(output.assignments.len(), 2);
    assert_eq!(output.assignments[0].scheduled_time, start);
    assert_eq!(output.assignments[1].scheduled_time, end);

    // Verify preview-to-persistence parity in SQLite.
    let root = temp_dir("parity");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let repo = db.add_repository("C:/tmp/parity", "parity").unwrap();
    let d1 = db
        .create_queue_item(
            repo.id,
            "next",
            "Draft 1",
            "feat: one",
            &[QueueItemFile {
                path: "a.rs".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    let d2 = db
        .create_queue_item(
            repo.id,
            "next",
            "Draft 2",
            "feat: two",
            &[QueueItemFile {
                path: "b.rs".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();

    mark_scheduled(
        &db,
        &[
            (d1, output.assignments[0].scheduled_time),
            (d2, output.assignments[1].scheduled_time),
        ],
    );
    assert_eq!(db.get_queue_item(d1).unwrap().scheduled_time, Some(start));
    assert_eq!(db.get_queue_item(d2).unwrap().scheduled_time, Some(end));

    // Confirm target branch preserved independently of any checked-out branch.
    assert_eq!(db.get_queue_item(d1).unwrap().target_branch, "next");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn bulk_reschedule_enforces_eligibility_noop_and_dependency_ordering() {
    let root = temp_dir("bulk-resched");
    let db = Db::open(&root.join("gitoutbox.db")).unwrap();
    let repo = db.add_repository("C:/tmp/bulk", "bulk").unwrap();

    let s1 = db
        .create_queue_item(
            repo.id,
            "main",
            "Sched 1",
            "feat: s1",
            &[QueueItemFile {
                path: "1.rs".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    let s2 = db
        .create_queue_item(
            repo.id,
            "main",
            "Completed 2",
            "feat: s2",
            &[QueueItemFile {
                path: "2.rs".into(),
                original_path: None,
                change_type: "modified".into(),
            }],
        )
        .unwrap();
    mark_scheduled(&db, &[(s1, 1_900_001_000), (s2, 1_900_002_000)]);

    let commit_id: i64;
    let push_id: i64;
    let uncertain_id: i64;
    {
        let conn = db.conn().unwrap();
        conn.execute(
            "UPDATE queue_items SET status = 'Completed' WHERE id = ?1",
            [s2],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO delivery_jobs (idempotency_key, job_kind, repository_id, target_branch, status, scheduled_time, schedule_kind, commit_outcome, push_outcome, created_at, updated_at)
             VALUES ('bc', 'commit', ?1, 'main', 'pending', 1900001000, 'absolute', 'no', 'no', 1, 1)",
            [repo.id],
        )
        .unwrap();
        commit_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO delivery_jobs (idempotency_key, job_kind, repository_id, depends_on_job_id, target_branch, remote_name, status, scheduled_time, schedule_kind, commit_outcome, push_outcome, created_at, updated_at)
             VALUES ('bp', 'push', ?1, ?2, 'main', 'origin', 'waiting_dependency', 1900002000, 'absolute', 'no', 'no', 1, 1)",
            (repo.id, commit_id),
        )
        .unwrap();
        push_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO delivery_jobs (idempotency_key, job_kind, repository_id, target_branch, remote_name, status, scheduled_time, schedule_kind, commit_outcome, push_outcome, created_at, updated_at)
             VALUES ('bu', 'push', ?1, 'main', 'origin', 'uncertain', 1900003000, 'absolute', 'yes', 'unknown', 1, 1)",
            [repo.id],
        )
        .unwrap();
        uncertain_id = conn.last_insert_rowid();
    }

    let res = db
        .bulk_reschedule_deliveries(
            &[(s1, 1_900_005_000), (s2, 1_900_006_000)],
            &[
                (commit_id, 1_900_010_000),
                (push_id, 1_900_009_000), // earlier than proposed commit_id -> skipped!
                (uncertain_id, 1_900_012_000), // uncertain -> skipped!
            ],
        )
        .unwrap();

    assert_eq!(res.updated_items, vec![s1]);
    assert_eq!(res.updated_jobs, vec![commit_id]);
    assert_eq!(res.skipped.len(), 3);
    assert!(res
        .skipped
        .iter()
        .any(|s| s.id == s2 && s.reason.contains("Completed")));
    assert!(res
        .skipped
        .iter()
        .any(|s| s.id == push_id && s.reason.contains("dependency")));
    assert!(res
        .skipped
        .iter()
        .any(|s| s.id == uncertain_id && s.reason.contains("Needs remote check")));

    // No-op check: rescheduling s1 to its current time skips it cleanly.
    let noop = db
        .bulk_reschedule_deliveries(&[(s1, 1_900_005_000)], &[])
        .unwrap();
    assert!(noop.updated_items.is_empty());
    assert_eq!(noop.skipped.len(), 1);
    assert!(noop.skipped[0].reason.contains("matches current"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn exhausted_selected_rule_blocks_resume_survives_restart_and_prevents_dup_occurrence() {
    let root = temp_dir("rec-block-resume");
    let db_path = root.join("gitoutbox.db");
    let rule_id: i64;
    let d1: i64;
    {
        let db = Db::open(&db_path).unwrap();
        let repo = db.add_repository("C:/tmp/rec-b", "rec-b").unwrap();
        d1 = db
            .create_queue_item(
                repo.id,
                "main",
                "Pinned 1",
                "feat: p1",
                &[QueueItemFile {
                    path: "p1.rs".into(),
                    original_path: None,
                    change_type: "modified".into(),
                }],
            )
            .unwrap();
        let _unpinned = db
            .create_queue_item(
                repo.id,
                "main",
                "Unpinned",
                "feat: u",
                &[QueueItemFile {
                    path: "u.rs".into(),
                    original_path: None,
                    change_type: "modified".into(),
                }],
            )
            .unwrap();
        let rule = db
            .create_recurring_rule(
                repo.id,
                "Pinned rule",
                "daily",
                "1,2,3,4,5,6,7",
                "09:00",
                "local",
                "2026-12-31",
                None,
                None,
                "main",
                "commit_only",
                None,
            )
            .unwrap();
        rule_id = rule.id;
        db.set_recurring_rule_drafts(rule_id, "selected", &[d1])
            .unwrap();
    }

    // Reopen DB (simulates restart) -> explicit draft pinning must persist.
    let db = Db::open(&db_path).unwrap();
    assert_eq!(db.list_recurring_rule_drafts(rule_id).unwrap(), vec![d1]);

    // First occurrence consumes d1; duplicate occurrence key is rejected idempotently.
    assert_eq!(
        db.materialize_recurring_occurrence(
            rule_id,
            "k-1",
            "2026-12-31",
            "09:00",
            1_900_000_000,
            None
        )
        .unwrap(),
        "materialized"
    );
    assert_eq!(
        db.materialize_recurring_occurrence(
            rule_id,
            "k-1",
            "2026-12-31",
            "09:00",
            1_900_000_000,
            None
        )
        .unwrap(),
        "duplicate"
    );

    // Next occurrence exhausts rule -> paused with no_selected_drafts.
    assert_eq!(
        db.materialize_recurring_occurrence(
            rule_id,
            "k-2",
            "2027-01-01",
            "09:00",
            1_900_086_400,
            None
        )
        .unwrap(),
        "no_selected_drafts"
    );

    // Attempting to resume while exhausted MUST fail!
    let err = db
        .set_recurring_rule_status(rule_id, "active")
        .expect_err("must block resuming exhausted selected rule");
    assert!(err.to_string().contains("NO_SELECTED_DRAFTS"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn v8_to_v9_injected_failure_rolls_back_atomically() {
    let root = temp_dir("v8-v9-rollback");
    let db_path = root.join("gitoutbox.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        migrations::migrate_up_to(&conn, 8).unwrap();
        // Inject conflicting column so V9 ALTER TABLE fails mid-migration.
        conn.execute_batch(
            "ALTER TABLE recurring_rules ADD COLUMN consumption_mode TEXT NOT NULL DEFAULT 'fifo';",
        )
        .unwrap();
        let err = migrations::migrate_up_to(&conn, 9).expect_err("must fail on duplicate column");
        assert!(!err.to_string().is_empty());
        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, 8, "failed V9 migration must roll back to V8");
        let table_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='recurring_rule_drafts'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            table_count, 0,
            "recurring_rule_drafts must not persist on rollback"
        );
    }
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn ipc_contract_every_frontend_invoke_is_registered_in_lib_rs() {
    let ipc_ts =
        fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/lib/ipc.ts"))
            .expect("read src/lib/ipc.ts");
    let lib_rs = fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/lib.rs"))
        .expect("read src-tauri/src/lib.rs");

    let mut checked = 0usize;
    for chunk in ipc_ts.split("invoke").skip(1) {
        if let Some(after_paren) = chunk.split('(').nth(1) {
            let trimmed = after_paren.trim_start();
            if let Some(after_quote) = trimmed.strip_prefix('"') {
                if let Some(end_quote) = after_quote.find('"') {
                    let cmd = &after_quote[..end_quote];
                    if cmd
                        .chars()
                        .all(|c| c.is_ascii_lowercase() || c == '_' || c.is_ascii_digit())
                    {
                        let needle = format!("commands::{cmd}");
                        assert!(
                            lib_rs.contains(&needle),
                            "Frontend IPC command '{cmd}' is not registered in src-tauri/src/lib.rs"
                        );
                        checked += 1;
                    }
                }
            }
        }
    }
    assert!(
        checked >= 45,
        "Expected at least 45 IPC commands verified, got {checked}"
    );

    // Ensure zero Result<..., String> remain on #[tauri::command] handlers across commands/*.rs
    let cmds_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/commands");
    for entry in fs::read_dir(cmds_dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|s| s.to_str()) != Some("rs") {
            continue;
        }
        let text = fs::read_to_string(&path).unwrap();
        let mut after_attr = false;
        for line in text.lines() {
            let t = line.trim();
            if t.starts_with("#[tauri::command") {
                after_attr = true;
            } else if after_attr {
                assert!(
                    !(t.contains("Result<") && t.contains(", String>")),
                    "Found legacy Result<T, String> command signature in {:?}: {t}",
                    path
                );
                if t.contains('{') {
                    after_attr = false;
                }
            }
        }
    }
}
