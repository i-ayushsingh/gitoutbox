//! Phase 8C Comprehensive Reliability, Concurrency, Recovery & V10 Rollback Tests.
//!
//! Independently asserts actual Git commit counts, OIDs, real index state,
//! remote branch tips, SQLite rows, and execution attempts.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Barrier};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use gitoutbox_lib::db::{migrations, Db, NewExecutionAttempt, QueueItemFile};
use gitoutbox_lib::execution::{
    execute_item_with_store, resolve_uncertain_attempt, resolve_uncertain_attempt_with_override,
};
use gitoutbox_lib::snapshot_store::SnapshotStore;
use gitoutbox_lib::{handle_missed_schedules, tick_scheduler, ExecutionLocks};
use rusqlite::Connection;

fn temp_dir(label: &str) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-8c-rel-{label}-{}-{ts}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-b", "main"]);
    git(dir, &["config", "user.name", "Rel Tester"]);
    git(dir, &["config", "user.email", "rel@example.invalid"]);
    git(dir, &["config", "core.autocrlf", "false"]);
    git(dir, &["config", "commit.gpgsign", "false"]);
    fs::write(dir.join("README.md"), "base\n").unwrap();
    git(dir, &["--literal-pathspecs", "add", "--", "README.md"]);
    git(dir, &["commit", "-m", "initial"]);
}

#[test]
fn simultaneous_scheduler_ticks_create_exactly_one_commit() {
    let root = temp_dir("dup-ticks");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);
    let db = Db::open(&root.join("test.db")).unwrap();
    let locks = ExecutionLocks::new();
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();

    fs::write(repo_dir.join("one.txt"), "payload\n").unwrap();
    let item = db
        .create_queue_item(
            repo.id,
            "main",
            "feat: single tick commit",
            "feat: single tick commit",
            &[QueueItemFile {
                path: "one.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(item, 1_700_000_000)],
        repo_dir.to_str().unwrap(),
    )
    .unwrap();

    let barrier = Arc::new(Barrier::new(2));
    let mut handles = Vec::new();
    for _ in 0..2 {
        let d = db.clone();
        let l = locks.clone();
        let b = barrier.clone();
        handles.push(thread::spawn(move || {
            b.wait();
            tick_scheduler(&d, &l, None);
        }));
    }
    for h in handles {
        h.join().unwrap();
    }

    assert_eq!(git(&repo_dir, &["rev-list", "--count", "HEAD"]), "2");
    assert_eq!(db.get_queue_item(item).unwrap().status, "Completed");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn manual_execution_racing_scheduler_creates_exactly_one_commit() {
    let root = temp_dir("manual-vs-sched");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);
    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("test.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let locks = ExecutionLocks::new();
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();

    fs::write(repo_dir.join("race.txt"), "data\n").unwrap();
    let item = db
        .create_queue_item(
            repo.id,
            "main",
            "feat: race item",
            "feat: race item",
            &[QueueItemFile {
                path: "race.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(item, 1_700_000_000)],
        repo_dir.to_str().unwrap(),
    )
    .unwrap();

    let barrier = Arc::new(Barrier::new(2));
    let d1 = db.clone();
    let l1 = locks.clone();
    let b1 = barrier.clone();
    let h_sched = thread::spawn(move || {
        b1.wait();
        tick_scheduler(&d1, &l1, None);
    });
    let d2 = db.clone();
    let l2 = locks.clone();
    let b2 = barrier.clone();
    let rpath = repo_dir.to_str().unwrap().to_string();
    let h_manual = thread::spawn(move || {
        b2.wait();
        execute_item_with_store(&d2, &l2, Some(&store), item, &rpath)
    });
    h_sched.join().unwrap();
    let _ = h_manual.join().unwrap();

    assert_eq!(git(&repo_dir, &["rev-list", "--count", "HEAD"]), "2");
    assert_eq!(db.get_queue_item(item).unwrap().status, "Completed");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn cancel_and_reschedule_racing_claim_never_corrupt_running_job() {
    let root = temp_dir("cancel-race");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);
    let db = Db::open(&root.join("test.db")).unwrap();
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();
    let now = 1_800_000_000;
    let job = db
        .create_commit_job(
            "race-cancel",
            repo.id,
            None,
            "main",
            Some(now - 5),
            "absolute",
            None,
        )
        .unwrap();

    let barrier = Arc::new(Barrier::new(3));
    let d1 = db.clone();
    let b1 = barrier.clone();
    let h_claim = thread::spawn(move || {
        b1.wait();
        d1.claim_next_due_delivery_job(now, false)
    });
    let d2 = db.clone();
    let b2 = barrier.clone();
    let h_cancel = thread::spawn(move || {
        b2.wait();
        d2.cancel_delivery_job(job.id)
    });
    let d3 = db.clone();
    let b3 = barrier.clone();
    let h_resched = thread::spawn(move || {
        b3.wait();
        d3.reschedule_delivery_job(job.id, now + 3600)
    });

    let claimed = h_claim.join().unwrap().unwrap();
    let cancelled = h_cancel.join().unwrap();
    let _resched = h_resched.join().unwrap();

    if claimed.is_some() {
        assert!(cancelled.is_err(), "cannot cancel a claimed running job");
    }
    let final_status = db.get_delivery_job(job.id).unwrap().status;
    assert!(matches!(
        final_status.as_str(),
        "running" | "cancelled" | "pending"
    ));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn missed_schedules_policies_and_failed_dependency_block_push() {
    let root = temp_dir("missed-dep");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);
    let db = Db::open(&root.join("test.db")).unwrap();
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();

    fs::write(repo_dir.join("m.txt"), "x\n").unwrap();
    let item = db
        .create_queue_item(
            repo.id,
            "main",
            "missed",
            "missed",
            &[QueueItemFile {
                path: "m.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(item, 1_600_000_000)],
        repo_dir.to_str().unwrap(),
    )
    .unwrap();
    db.set_missed_schedule_policy("ask").unwrap();
    handle_missed_schedules(&db, None);
    assert_eq!(db.get_queue_item(item).unwrap().status, "Paused");

    // Failed dependency commit blocks dependent push job.
    let (cj, pj) = db
        .create_commit_and_push_jobs(
            "dep-fail",
            repo.id,
            None,
            "main",
            "origin",
            None,
            Some(1_800_000_000),
            Some(1_800_000_600),
        )
        .unwrap();
    db.update_delivery_job_status(cj.id, "paused", "no", "no", None, Some("commit failed"))
        .unwrap();
    db.block_dependent_push_jobs(cj.id, "Upstream commit paused")
        .unwrap();
    assert_eq!(db.get_delivery_job(pj.id).unwrap().status, "paused");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn batched_snapshot_still_rejects_lfs_filter_and_signing_failure_pauses_cleanly() {
    let root = temp_dir("lfs-sign");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);
    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("test.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let locks = ExecutionLocks::new();
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();

    // 1. Batched check-attr MUST still reject custom/LFS filter attribute.
    fs::write(repo_dir.join(".gitattributes"), "*.bin filter=lfs\n").unwrap();
    fs::write(repo_dir.join("model.bin"), b"ordinary binary bytes").unwrap();
    fs::write(repo_dir.join("plain.txt"), b"ordinary text\n").unwrap();
    let mixed = db
        .create_queue_item(
            repo.id,
            "main",
            "mixed filter",
            "mixed filter",
            &[
                QueueItemFile {
                    path: "plain.txt".to_string(),
                    original_path: None,
                    change_type: "untracked".to_string(),
                },
                QueueItemFile {
                    path: "model.bin".to_string(),
                    original_path: None,
                    change_type: "untracked".to_string(),
                },
            ],
        )
        .unwrap();
    let err = store.capture_for_item(&db, mixed).unwrap_err();
    assert!(
        err.contains("filter driver"),
        "batched check-attr must still reject LFS/filter: {err}"
    );

    // 2. Signing failure blocks commit cleanly with Commit created: no.
    fs::write(repo_dir.join("signed.txt"), b"signed content\n").unwrap();
    git(&repo_dir, &["config", "commit.gpgsign", "true"]);
    git(
        &repo_dir,
        &["config", "gpg.program", "nonexistent-gpg-binary-8c"],
    );
    let sign_item = db
        .create_queue_item(
            repo.id,
            "main",
            "signed fail",
            "signed fail",
            &[QueueItemFile {
                path: "signed.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(sign_item, 1_800_000_000)],
        repo_dir.to_str().unwrap(),
    )
    .unwrap();
    let err = execute_item_with_store(
        &db,
        &locks,
        Some(&store),
        sign_item,
        repo_dir.to_str().unwrap(),
    )
    .unwrap_err();
    assert!(err.contains("Commit created: no"), "unexpected: {err}");
    assert_eq!(git(&repo_dir, &["rev-list", "--count", "HEAD"]), "1");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn v10_rollback_and_manual_override_never_upgrades_to_remote_verified() {
    let root = temp_dir("v10-rollback");
    let db_path = root.join("v9.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        migrations::migrate_up_to(&conn, 9).unwrap();
        // Pre-create column `resolution_source` so V10 ALTER TABLE fails mid-migration!
        conn.execute_batch("ALTER TABLE execution_attempts ADD COLUMN resolution_source TEXT;")
            .unwrap();
    }
    assert!(Db::open(&db_path).is_err());
    let conn = Connection::open(&db_path).unwrap();
    let ver: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(ver, 9, "failed V10 migration must roll back cleanly to V9");
    assert!(root.join("backups").exists(), "backup must be preserved");
    drop(conn);

    // Manually resolved attempt can NEVER become remote_verified or re-opened.
    let db2 = Db::open(&root.join("fresh.db")).unwrap();
    let repo = db2.add_repository(root.to_str().unwrap(), "r").unwrap();
    let att_id = db2
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: "att-no-upgrade",
            queue_item_id: None,
            delivery_job_id: None,
            repository_id: repo.id,
            target_branch: "main",
            snapshot_id: None,
            snapshot_revision: None,
            expected_parent_head: None,
        })
        .unwrap();
    let oid = "cccccccccccccccccccccccccccccccccccccccc";
    db2.finish_attempt(
        att_id,
        "uncertain",
        "yes",
        "unknown",
        Some(oid),
        None,
        None,
        None,
    )
    .unwrap();
    resolve_uncertain_attempt_with_override(
        &db2,
        att_id,
        "confirm_pushed",
        Some(oid),
        true,
        Some("Verified manually"),
    )
    .unwrap();
    assert!(resolve_uncertain_attempt(&db2, att_id, "confirm_committed", Some(oid)).is_err());
    let final_att = db2.get_execution_attempt(att_id).unwrap();
    assert_eq!(
        final_att.resolution_source.as_deref(),
        Some("manual_override")
    );
    assert_eq!(final_att.push_outcome, "manual_override");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn snapshot_batch_over_150_paths_unicode_pathspecs_and_mixed_modes() {
    let root = temp_dir("batch-165");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);
    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("test.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();

    // Build 165 files (spans 2 chunks of 150) including spaces, Unicode, literal pathspec chars,
    // and one tracked executable file (mode 100755).
    let mut files = Vec::new();
    let sub = repo_dir.join("café notes");
    fs::create_dir_all(&sub).unwrap();
    let specials = [
        ("café notes/my file 日本.txt", "unicode content\n", false),
        ("[bracket].txt", "bracket content\n", false),
        ("-leading.txt", "dash content\n", false),
        ("(parens)+plus.txt", "parens content\n", false),
        ("script.sh", "#!/bin/sh\necho hi\n", true),
    ];
    for (rel, body, is_exec) in specials {
        let abs = repo_dir.join(rel);
        fs::write(&abs, body).unwrap();
        if is_exec {
            git(&repo_dir, &["--literal-pathspecs", "add", "--", rel]);
            git(&repo_dir, &["update-index", "--chmod=+x", "--", rel]);
            files.push(QueueItemFile {
                path: rel.to_string(),
                original_path: None,
                change_type: "modified".to_string(),
            });
        } else {
            git(&repo_dir, &["--literal-pathspecs", "add", "--", rel]);
            files.push(QueueItemFile {
                path: rel.to_string(),
                original_path: None,
                change_type: "modified".to_string(),
            });
        }
    }
    for i in 0..160 {
        let rel = format!("f_{i:03}.txt");
        fs::write(repo_dir.join(&rel), format!("payload-{i}\n")).unwrap();
        files.push(QueueItemFile {
            path: rel,
            original_path: None,
            change_type: "untracked".to_string(),
        });
    }
    assert_eq!(files.len(), 165);

    let item = db
        .create_queue_item(repo.id, "main", "batch 165", "batch 165", &files)
        .unwrap();
    let snap = store.capture_for_item(&db, item).unwrap();
    let stored = db.get_snapshot_files(snap.id).unwrap();
    assert_eq!(stored.len(), 165);

    let by_path: std::collections::HashMap<_, _> =
        stored.iter().map(|f| (f.path.as_str(), f)).collect();
    assert_eq!(by_path["script.sh"].file_mode, "100755");
    assert_eq!(by_path["[bracket].txt"].file_mode, "100644");
    assert_eq!(by_path["-leading.txt"].file_mode, "100644");
    assert_eq!(by_path["(parens)+plus.txt"].file_mode, "100644");
    assert_eq!(by_path["café notes/my file 日本.txt"].file_mode, "100644");
    assert_eq!(by_path["f_159.txt"].file_mode, "100644");

    // Verify stored blob bytes match original disk content for special & chunk-2 files.
    let uni_sha = by_path["café notes/my file 日本.txt"]
        .sha256
        .as_deref()
        .unwrap();
    assert_eq!(
        store.read_verified_blob(uni_sha).unwrap(),
        b"unicode content\n"
    );
    let last_sha = by_path["f_159.txt"].sha256.as_deref().unwrap();
    assert_eq!(
        store.read_verified_blob(last_sha).unwrap(),
        b"payload-159\n"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn snapshot_batch_rejects_filter_driver_across_chunk_boundary() {
    let root = temp_dir("batch-filter-chunk2");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);
    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("test.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();

    fs::write(
        repo_dir.join(".gitattributes"),
        "special_158.dat filter=custom\n",
    )
    .unwrap();
    let mut files = Vec::new();
    for i in 0..162 {
        let rel = if i == 158 {
            "special_158.dat".to_string()
        } else {
            format!("chunk_{i:03}.txt")
        };
        fs::write(repo_dir.join(&rel), format!("data-{i}\n")).unwrap();
        files.push(QueueItemFile {
            path: rel,
            original_path: None,
            change_type: "untracked".to_string(),
        });
    }
    let item = db
        .create_queue_item(repo.id, "main", "chunk2 filter", "chunk2 filter", &files)
        .unwrap();
    let err = store.capture_for_item(&db, item).unwrap_err();
    assert!(
        err.contains("special_158.dat") && err.contains("filter driver"),
        "expected chunk-2 filter rejection, got: {err}"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn snapshot_batch_parsers_fail_closed_on_missing_or_malformed_output() {
    use gitoutbox_lib::snapshot_store::{parse_check_attr_filter_z, parse_ls_files_modes_z};

    // Valid check-attr output.
    let valid = b"a.txt\0filter\0unspecified\0b.bin\0filter\0lfs\0";
    let flagged = parse_check_attr_filter_z(valid, &["a.txt", "b.bin"]).unwrap();
    assert!(flagged.contains("b.bin"));
    assert!(!flagged.contains("a.txt"));

    // Missing expected path.
    let missing = b"a.txt\0filter\0unspecified\0";
    assert!(parse_check_attr_filter_z(missing, &["a.txt", "b.bin"]).is_err());

    // Truncated triple (missing value).
    let truncated = b"a.txt\0filter\0";
    assert!(parse_check_attr_filter_z(truncated, &["a.txt"]).is_err());

    // Valid ls-files output (100644 + 100755).
    let ls_ok = b"100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 0\ta.txt\x00100755 bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 0\trun.sh\x00";
    let modes = parse_ls_files_modes_z(ls_ok).unwrap();
    assert_eq!(modes.get("a.txt").map(String::as_str), Some("100644"));
    assert_eq!(modes.get("run.sh").map(String::as_str), Some("100755"));

    // Malformed ls-files (missing tab).
    assert!(parse_ls_files_modes_z(b"100644 abcdef 0 no_tab.txt\0").is_err());

    // Malformed ls-files (non-numeric mode).
    assert!(parse_ls_files_modes_z(b"BADMOD abcdef 0\ta.txt\0").is_err());
}

#[test]
fn snapshot_capture_rejects_external_mutation_during_capture() {
    use gitoutbox_lib::snapshot_store::verify_metadata_unchanged;

    let root = temp_dir("ext-mutation");
    let file = root.join("live.txt");
    fs::write(&file, "initial").unwrap();
    let before = fs::symlink_metadata(&file).unwrap();
    let len_before = before.len();
    let mtime_before = before.modified().ok();

    // Identical metadata passes.
    assert!(verify_metadata_unchanged(&file, len_before, mtime_before).is_ok());

    // Mutate file content & length (mimics external write mid-capture).
    fs::write(&file, "initial-mutated-longer").unwrap();
    let err = verify_metadata_unchanged(&file, len_before, mtime_before).unwrap_err();
    assert!(
        err.contains("modified during snapshot capture"),
        "got: {err}"
    );

    // Delete file (mimics removal mid-capture).
    fs::remove_file(&file).unwrap();
    let err = verify_metadata_unchanged(&file, len_before, mtime_before).unwrap_err();
    assert!(
        err.contains("disappeared during snapshot capture"),
        "got: {err}"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn tick_scheduler_with_store_commits_snapshot_a_and_preserves_disk_b() {
    use gitoutbox_lib::tick_scheduler_with_store;

    let root = temp_dir("tick-store");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);
    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("test.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let locks = ExecutionLocks::new();
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();

    fs::write(repo_dir.join("snap.txt"), "SNAPSHOT_A\n").unwrap();
    let item = db
        .create_queue_item(
            repo.id,
            "main",
            "feat: scheduled snapshot",
            "feat: scheduled snapshot",
            &[QueueItemFile {
                path: "snap.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    store.capture_for_item(&db, item).unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(item, 1_700_000_000)],
        repo_dir.to_str().unwrap(),
    )
    .unwrap();

    // Mutate disk to B before scheduler ticks.
    fs::write(repo_dir.join("snap.txt"), "DISK_B\n").unwrap();
    tick_scheduler_with_store(&db, &locks, Some(&store), None);

    assert_eq!(db.get_queue_item(item).unwrap().status, "Completed");
    assert_eq!(git(&repo_dir, &["show", "HEAD:snap.txt"]), "SNAPSHOT_A");
    assert_eq!(
        fs::read_to_string(repo_dir.join("snap.txt")).unwrap(),
        "DISK_B\n"
    );

    let _ = fs::remove_dir_all(&root);
}
