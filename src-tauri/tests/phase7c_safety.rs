//! Focused Phase 7C regression tests:
//! - Recovery state machine & audited manual push override invariants
//! - Terminal attempt immutability & idempotent repeated confirmation
//! - Read-only Git fsmonitor/pager/diff suppression in gitoutbox-core::git
//! - Concurrent delivery-job claiming & zero duplicate execution
//! - Bulk reschedule minute-level no-op & readable exclusion labels
//! - End-to-end snapshot commit + explicit-OID push to local bare remote
//!   preserving working tree and real index!

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Barrier};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use gitoutbox_core::push::{
    push_explicit_commit_oid, verify_remote_commit_status, PushOutcome, RemoteVerification,
};
use gitoutbox_lib::db::{Db, NewExecutionAttempt, QueueItemFile};
use gitoutbox_lib::execution::{
    execute_item_with_store, resolve_uncertain_attempt, resolve_uncertain_attempt_with_override,
};
use gitoutbox_lib::snapshot_store::SnapshotStore;
use gitoutbox_lib::ExecutionLocks;

fn temp_dir(label: &str) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-7c-{label}-{}-{ts}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn run_git(dir: &Path, args: &[&str]) -> String {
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

fn init_repo_with_bare_remote(root: &Path) -> (PathBuf, PathBuf) {
    let bare = root.join("remote.git");
    let repo = root.join("work");
    fs::create_dir_all(&bare).unwrap();
    fs::create_dir_all(&repo).unwrap();
    run_git(&bare, &["init", "--bare", "-b", "main"]);
    run_git(&repo, &["init", "-b", "main"]);
    run_git(&repo, &["config", "user.name", "Sandbox User"]);
    run_git(&repo, &["config", "user.email", "sandbox@example.invalid"]);
    run_git(&repo, &["remote", "add", "origin", bare.to_str().unwrap()]);
    fs::write(repo.join("README.md"), "base\n").unwrap();
    run_git(&repo, &["--literal-pathspecs", "add", "--", "README.md"]);
    run_git(&repo, &["commit", "-m", "initial"]);
    run_git(&repo, &["push", "-u", "origin", "main"]);
    (repo, bare)
}

#[test]
fn recovery_requires_remote_check_or_audited_manual_override_and_is_immutable() {
    let root = temp_dir("recovery");
    let db = Db::open(&root.join("test.db")).unwrap();
    let (repo_dir, _bare) = init_repo_with_bare_remote(&root);
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "work")
        .unwrap();
    let item_id = db
        .create_queue_item(
            repo.id,
            "main",
            "feat: sample",
            "feat: sample",
            &[QueueItemFile {
                path: "README.md".to_string(),
                original_path: None,
                change_type: "modified".to_string(),
            }],
        )
        .unwrap();
    let commit_oid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let attempt_id = db
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: "att-7c-1",
            queue_item_id: Some(item_id),
            delivery_job_id: None,
            repository_id: repo.id,
            target_branch: "main",
            snapshot_id: None,
            snapshot_revision: None,
            expected_parent_head: None,
        })
        .unwrap();
    db.finish_attempt(
        attempt_id,
        "uncertain",
        "yes",
        "unknown",
        Some(commit_oid),
        Some("PUSH_TIMEOUT"),
        Some("Push timed out after 60s; remote outcome unknown."),
        Some("Check remote first."),
    )
    .unwrap();

    // 1. Confirmed commit CANNOT be downgraded to no commit.
    let err =
        resolve_uncertain_attempt(&db, attempt_id, "confirm_not_committed", None).unwrap_err();
    assert!(err.contains("CANNOT_DOWNGRADE_CONFIRMED_COMMIT"));

    // 2. Unverified confirm_pushed without manual_override is REJECTED.
    let err =
        resolve_uncertain_attempt(&db, attempt_id, "confirm_pushed", Some(commit_oid)).unwrap_err();
    assert!(err.contains("MANUAL_OVERRIDE_REQUIRED"));

    // 3. manual_override=true with empty/short reason is REJECTED.
    let err = resolve_uncertain_attempt_with_override(
        &db,
        attempt_id,
        "confirm_pushed",
        Some(commit_oid),
        true,
        Some("  "),
    )
    .unwrap_err();
    assert!(err.contains("MANUAL_OVERRIDE_REQUIRED"));

    // 4. manual_override=true with valid typed reason SUCCEEDS and records durable audit evidence.
    resolve_uncertain_attempt_with_override(
        &db,
        attempt_id,
        "confirm_pushed",
        Some(commit_oid),
        true,
        Some("Confirmed commit on remote mirror via VPN inspection"),
    )
    .unwrap();

    let updated = db.get_execution_attempt(attempt_id).unwrap();
    assert_eq!(updated.phase, "completed");
    assert_eq!(updated.commit_outcome, "yes");
    assert_eq!(updated.push_outcome, "manual_override");
    assert_eq!(
        updated.resolution_source.as_deref(),
        Some("manual_override")
    );
    assert_eq!(updated.error_code.as_deref(), Some("PUSH_TIMEOUT"));
    assert!(updated
        .sanitized_error
        .as_deref()
        .unwrap()
        .contains("Push timed out after 60s"));
    assert!(updated
        .sanitized_error
        .as_deref()
        .unwrap()
        .contains("Manually resolved"));
    assert!(!updated
        .sanitized_error
        .as_deref()
        .unwrap()
        .contains("manual_override"));

    // Separate durable manual_push_override activity event exists with structured metadata.
    let events = db.list_activity_events(20).unwrap();
    let audit_ev = events
        .iter()
        .find(|e| e.event_type == "manual_push_override")
        .expect("manual_push_override audit event must exist");
    let meta: serde_json::Value =
        serde_json::from_str(audit_ev.metadata.as_deref().unwrap()).unwrap();
    assert_eq!(meta["resolution_source"], "manual_override");
    assert_eq!(meta["attempt_id"], attempt_id);
    assert_eq!(meta["commit_hash"], commit_oid);

    // 5. Idempotent repeated confirmation returns Ok without altering evidence.
    assert!(resolve_uncertain_attempt(&db, attempt_id, "confirm_pushed", Some(commit_oid)).is_ok());

    // 6. Conflicting transition on terminal attempt is REJECTED.
    let err = resolve_uncertain_attempt(&db, attempt_id, "dismiss", None).unwrap_err();
    assert!(err.contains("TERMINAL_ATTEMPT_IMMUTABLE"));
    let err = resolve_uncertain_attempt(
        &db,
        attempt_id,
        "confirm_pushed",
        Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
    )
    .unwrap_err();
    assert!(err.contains("TERMINAL_ATTEMPT_IMMUTABLE"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn readonly_git_core_suppresses_fsmonitor_on_status_and_inspect() {
    let root = temp_dir("core-readonly");
    let (repo_dir, _) = init_repo_with_bare_remote(&root);
    let marker = root.join("fsmonitor-triggered.txt");
    let hook_cmd = if cfg!(windows) {
        format!("cmd /c echo triggered > \"{}\"", marker.display())
    } else {
        format!("touch \"{}\"", marker.display())
    };
    run_git(&repo_dir, &["config", "core.fsmonitor", &hook_cmd]);

    let info = gitoutbox_core::inspect_repository(&repo_dir).unwrap();
    assert_eq!(info.current_branch.as_deref(), Some("main"));
    let changes = gitoutbox_core::get_status(&repo_dir).unwrap();
    assert!(changes.is_empty());
    assert!(
        !marker.exists(),
        "core.fsmonitor must NOT execute during read-only status/inspect"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn concurrent_job_claims_yield_exactly_one_winner() {
    let root = temp_dir("concurrent-claim");
    let db = Db::open(&root.join("test.db")).unwrap();
    let (repo_dir, _) = init_repo_with_bare_remote(&root);
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "work")
        .unwrap();
    let now = 1_800_000_000;
    let job = db
        .create_commit_job(
            "single-claim-job",
            repo.id,
            None,
            "main",
            Some(now - 10),
            "absolute",
            None,
        )
        .unwrap();

    let barrier = Arc::new(Barrier::new(4));
    let mut handles = Vec::new();
    for _ in 0..4 {
        let db_c = db.clone();
        let b = barrier.clone();
        handles.push(thread::spawn(move || {
            b.wait();
            db_c.claim_next_due_delivery_job(now, false)
                .unwrap()
                .map(|j| j.id)
        }));
    }
    let claimed: Vec<i64> = handles
        .into_iter()
        .filter_map(|h| h.join().unwrap())
        .collect();
    assert_eq!(
        claimed,
        vec![job.id],
        "exactly one thread may claim a due job"
    );

    // Shutdown guard blocks claims immediately.
    let job2 = db
        .create_commit_job(
            "shutdown-guard-job",
            repo.id,
            None,
            "main",
            Some(now - 10),
            "absolute",
            None,
        )
        .unwrap();
    assert!(db.claim_next_due_delivery_job(now, true).unwrap().is_none());
    assert_eq!(db.get_delivery_job(job2.id).unwrap().status, "pending");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn bulk_reschedule_treats_same_minute_as_noop_and_uses_readable_labels() {
    let root = temp_dir("bulk-noop");
    let db = Db::open(&root.join("test.db")).unwrap();
    let (repo_dir, _) = init_repo_with_bare_remote(&root);
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "work")
        .unwrap();

    let t = 1_800_000_000;
    let item_id = db
        .create_queue_item(
            repo.id,
            "main",
            "item-a",
            "item-a",
            &[QueueItemFile {
                path: "README.md".to_string(),
                original_path: None,
                change_type: "modified".to_string(),
            }],
        )
        .unwrap();
    let job = db
        .create_commit_job(
            "job-a",
            repo.id,
            Some(item_id),
            "main",
            Some(t),
            "absolute",
            None,
        )
        .unwrap();
    let push_job = db
        .create_push_job(
            "push-a",
            repo.id,
            None,
            Some(job.id),
            "main",
            "origin",
            None,
            None,
            Some(t + 600),
        )
        .unwrap();

    // Same minute (+20 seconds inside same minute bucket) => skipped as no-op!
    let res = db
        .bulk_reschedule_deliveries(&[], &[(job.id, t + 20)])
        .unwrap();
    assert!(res.updated_jobs.is_empty());
    assert_eq!(res.skipped.len(), 1);

    // Push job placed earlier than dependency => rejected!
    let res2 = db
        .bulk_reschedule_deliveries(&[], &[(push_job.id, t - 600)])
        .unwrap();
    assert!(res2.updated_jobs.is_empty());
    assert_eq!(res2.skipped.len(), 1);
    assert!(res2.skipped[0].reason.contains("dependency"));

    // Mark push job uncertain => readable exclusion label (no raw "PushPending" / "waiting_dependency")
    db.update_delivery_job_status(push_job.id, "uncertain", "yes", "unknown", None, None)
        .unwrap();
    let res3 = db
        .bulk_reschedule_deliveries(&[], &[(push_job.id, t + 1200)])
        .unwrap();
    assert!(res3.updated_jobs.is_empty());
    assert!(res3.skipped[0].reason.contains("Needs remote check"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn snapshot_commit_and_explicit_oid_push_preserve_worktree_and_real_index() {
    let root = temp_dir("snapshot-push");
    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let (repo_dir, bare_dir) = init_repo_with_bare_remote(&root);
    let db = Db::open(&appdata.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let locks = ExecutionLocks::new();
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "work")
        .unwrap();

    // Create draft snapshot for feature.txt v1.
    fs::write(repo_dir.join("feature.txt"), "approved snapshot v1\n").unwrap();
    let item_id = db
        .create_queue_item(
            repo.id,
            "main",
            "feat: isolated snapshot commit",
            "feat: isolated snapshot commit",
            &[QueueItemFile {
                path: "feature.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    store.capture_for_item(&db, item_id).unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(item_id, 1_800_000_000)],
        repo_dir.to_str().unwrap(),
    )
    .unwrap();

    // After snapshot approval, stage an unrelated file in the real index AND mutate feature.txt to v2.
    fs::write(repo_dir.join("unrelated.txt"), "keep staged\n").unwrap();
    run_git(
        &repo_dir,
        &["--literal-pathspecs", "add", "--", "unrelated.txt"],
    );
    fs::write(repo_dir.join("feature.txt"), "working-tree v2\n").unwrap();

    // Execute snapshot-backed commit through the full production pipeline.
    let commit_oid = execute_item_with_store(
        &db,
        &locks,
        Some(&store),
        item_id,
        repo_dir.to_str().unwrap(),
    )
    .unwrap();

    // Real index MUST still contain unrelated.txt untouched, and working tree MUST still be v2!
    let staged = run_git(&repo_dir, &["diff", "--cached", "--name-only"]);
    assert_eq!(staged, "unrelated.txt");
    assert_eq!(
        fs::read_to_string(repo_dir.join("feature.txt")).unwrap(),
        "working-tree v2\n"
    );

    // Explicit-OID push to local bare remote succeeds and verifies remotely.
    match push_explicit_commit_oid(&repo_dir, "origin", "main", &commit_oid) {
        PushOutcome::ConfirmedSuccess { .. } => {}
        other => panic!("expected confirmed push success, got {other:?}"),
    }
    match verify_remote_commit_status(&repo_dir, "origin", "main", &commit_oid) {
        RemoteVerification::ConfirmedPresent { exact_match, .. } => assert!(exact_match),
        other => panic!("expected ConfirmedPresent, got {other:?}"),
    }

    // Bare remote tip matches committed snapshot content (v1), NOT dirty v2.
    let remote_content = run_git(&bare_dir, &["show", "main:feature.txt"]);
    assert_eq!(remote_content, "approved snapshot v1");

    let _ = fs::remove_dir_all(&root);
}
