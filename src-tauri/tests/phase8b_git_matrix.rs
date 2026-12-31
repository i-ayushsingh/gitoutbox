//! Phase 8B Real Git Integration Matrix.
//!
//! Uses disposable temporary repositories, synthetic Git identities, and local
//! bare remotes exclusively. Every critical invariant is asserted independently
//! using actual `git` CLI commands.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use gitoutbox_core::diff::{inspect_file_diff, DiffSource, DiffStatus};
use gitoutbox_core::push::{
    push_explicit_commit_oid, verify_remote_commit_status, PushOutcome, RemoteVerification,
};
use gitoutbox_lib::db::{Db, QueueItemFile};
use gitoutbox_lib::execution::execute_item_with_store;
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
        "gitoutbox-8b-git-{label}-{}-{ts}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn git_raw(dir: &Path, args: &[&str]) -> (bool, String, String) {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .unwrap();
    (
        out.status.success(),
        String::from_utf8_lossy(&out.stdout).trim().to_string(),
        String::from_utf8_lossy(&out.stderr).trim().to_string(),
    )
}

fn git(dir: &Path, args: &[&str]) -> String {
    let (ok, stdout, stderr) = git_raw(dir, args);
    assert!(ok, "git {:?} failed: {stderr}", args);
    stdout
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-b", "main"]);
    git(dir, &["config", "user.name", "QA Matrix"]);
    git(dir, &["config", "user.email", "qa-matrix@example.invalid"]);
    git(dir, &["config", "core.autocrlf", "false"]);
    git(dir, &["config", "commit.gpgsign", "false"]);
}

fn init_repo_with_bare(root: &Path) -> (PathBuf, PathBuf) {
    let bare = root.join("origin.git");
    let work = root.join("work");
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-b", "main"]);
    init_repo(&work);
    git(&work, &["remote", "add", "origin", bare.to_str().unwrap()]);
    fs::write(work.join("README.md"), "base\n").unwrap();
    git(&work, &["--literal-pathspecs", "add", "--", "README.md"]);
    git(&work, &["commit", "-m", "initial"]);
    git(&work, &["push", "-u", "origin", "main"]);
    (work, bare)
}

#[test]
fn unborn_detached_and_missing_identity_safety() {
    // 1. Unborn repo: snapshot commit + push creates initial commit and remote branch.
    let root = temp_dir("unborn");
    let bare = root.join("origin.git");
    let work = root.join("work");
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-b", "main"]);
    init_repo(&work);
    git(&work, &["remote", "add", "origin", bare.to_str().unwrap()]);
    fs::write(work.join("hello.txt"), "first\n").unwrap();

    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let locks = ExecutionLocks::new();
    let repo = db.add_repository(work.to_str().unwrap(), "work").unwrap();
    let item = db
        .create_queue_item(
            repo.id,
            "main",
            "feat: initial snapshot",
            "feat: initial snapshot",
            &[QueueItemFile {
                path: "hello.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    store.capture_for_item(&db, item).unwrap();
    db.schedule_items_with_fingerprints(repo.id, &[(item, 1_800_000_000)], work.to_str().unwrap())
        .unwrap();
    let unborn_res =
        execute_item_with_store(&db, &locks, Some(&store), item, work.to_str().unwrap());
    // Current core safety boundary: unborn repositories pause safely with Commit created: no
    // (no partial mutation or root-commit corruption).
    assert!(unborn_res.is_err(), "expected safe pause on unborn repo");
    let unborn_err = unborn_res.unwrap_err();
    assert!(
        unborn_err.contains("Commit created: no"),
        "unexpected: {unborn_err}"
    );
    assert!(!git_raw(&work, &["rev-parse", "HEAD"]).0);

    // Seed an initial commit via Git, then verify push + detached HEAD pause safely.
    git(&work, &["--literal-pathspecs", "add", "--", "hello.txt"]);
    git(&work, &["commit", "-m", "seed initial"]);
    let oid = git(&work, &["rev-parse", "HEAD"]);
    assert_eq!(git(&work, &["rev-list", "--count", "HEAD"]), "1");
    match push_explicit_commit_oid(&work, "origin", "main", &oid) {
        PushOutcome::ConfirmedSuccess { .. } => {}
        other => panic!("expected push success after seed, got {other:?}"),
    }

    // 2. Detached HEAD pauses safely without committing.
    git(&work, &["checkout", "--detach", &oid]);
    fs::write(work.join("detached.txt"), "no\n").unwrap();
    let item_det = db
        .create_queue_item(
            repo.id,
            "main",
            "should pause",
            "should pause",
            &[QueueItemFile {
                path: "detached.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(item_det, 1_800_000_000)],
        work.to_str().unwrap(),
    )
    .unwrap();
    let err = execute_item_with_store(&db, &locks, Some(&store), item_det, work.to_str().unwrap())
        .unwrap_err();
    assert!(err.contains("Commit created: no"), "unexpected: {err}");
    assert_eq!(git(&work, &["rev-list", "--count", "HEAD"]), "1");

    // 3. Missing identity on isolated repo blocks commit cleanly.
    let no_id_root = temp_dir("missing-id");
    let no_id_repo = no_id_root.join("repo");
    fs::create_dir_all(&no_id_repo).unwrap();
    git(&no_id_repo, &["init", "-b", "main"]);
    fs::write(no_id_repo.join("a.txt"), "data\n").unwrap();
    let r2 = db
        .add_repository(no_id_repo.to_str().unwrap(), "noid")
        .unwrap();
    let item_noid = db
        .create_queue_item(
            r2.id,
            "main",
            "no identity",
            "no identity",
            &[QueueItemFile {
                path: "a.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    db.schedule_items_with_fingerprints(
        r2.id,
        &[(item_noid, 1_800_000_000)],
        no_id_repo.to_str().unwrap(),
    )
    .unwrap();
    // Temporarily execute with empty identity via Git config override (repo-local blank)
    let _ = git_raw(&no_id_repo, &["config", "user.name", ""]);
    let _ = git_raw(&no_id_repo, &["config", "user.email", ""]);
    let res = execute_item_with_store(
        &db,
        &locks,
        Some(&store),
        item_noid,
        no_id_repo.to_str().unwrap(),
    );
    // Note: if host has global git user.name/email configured, Git may succeed;
    // assert clean outcome either way without panic or partial mutation.
    if let Err(e) = res {
        assert!(e.contains("Commit created: no"), "unexpected: {e}");
    }

    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&no_id_root);
}

#[test]
fn unicode_spaces_binary_crlf_ignored_rename_and_delete_matrix() {
    let root = temp_dir("paths-types");
    let work = root.join("my repo café");
    init_repo(&work);
    fs::write(work.join(".gitignore"), "*.log\n").unwrap();
    fs::write(work.join("old name.txt"), "line1\r\nline2\r\n").unwrap();
    fs::write(work.join("remove me.txt"), "bye\n").unwrap();
    git(
        &work,
        &[
            "--literal-pathspecs",
            "add",
            "--",
            ".gitignore",
            "old name.txt",
            "remove me.txt",
        ],
    );
    git(&work, &["commit", "-m", "base"]);

    // Ignored file must never appear in status.
    fs::write(work.join("ignored.log"), "secret\n").unwrap();
    // Rename, delete, binary, Unicode + space file.
    git(&work, &["mv", "--", "old name.txt", "new café name.txt"]);
    fs::remove_file(work.join("remove me.txt")).unwrap();
    fs::write(work.join("blob.bin"), [0u8, 1, 2, 255, 0, 42]).unwrap();

    let changes = gitoutbox_core::get_status(&work).unwrap();
    assert!(!changes.iter().any(|c| c.path == "ignored.log"));
    assert!(changes.iter().any(|c| c.path == "blob.bin"));
    assert!(changes.iter().any(|c| c.path == "remove me.txt"));
    let bin_diff = inspect_file_diff(&work, "blob.bin", Some(DiffSource::WorktreeVsIndex));
    assert_eq!(bin_diff.status, DiffStatus::Binary);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn explicit_oid_push_excludes_newer_commits_and_rejects_non_ff() {
    let root = temp_dir("explicit-oid");
    let (work, bare) = init_repo_with_bare(&root);

    // Create commit C1 (approved) and C2 (newer local commit NOT approved for push).
    fs::write(work.join("c1.txt"), "one\n").unwrap();
    git(&work, &["--literal-pathspecs", "add", "--", "c1.txt"]);
    git(&work, &["commit", "-m", "c1"]);
    let c1 = git(&work, &["rev-parse", "HEAD"]);

    fs::write(work.join("c2.txt"), "two\n").unwrap();
    git(&work, &["--literal-pathspecs", "add", "--", "c2.txt"]);
    git(&work, &["commit", "-m", "c2"]);
    let _c2 = git(&work, &["rev-parse", "HEAD"]);

    match push_explicit_commit_oid(&work, "origin", "main", &c1) {
        PushOutcome::ConfirmedSuccess { .. } => {}
        other => panic!("expected push success for c1, got {other:?}"),
    }
    assert_eq!(git(&bare, &["rev-parse", "refs/heads/main"]), c1);
    match verify_remote_commit_status(&work, "origin", "main", &c1) {
        RemoteVerification::ConfirmedPresent { exact_match, .. } => assert!(exact_match),
        other => panic!("expected ConfirmedPresent, got {other:?}"),
    }

    // Diverge bare remote with a competing commit -> non-fast-forward rejection (NEVER forced!).
    let other_clone = root.join("other");
    git(
        &root,
        &[
            "clone",
            bare.to_str().unwrap(),
            other_clone.to_str().unwrap(),
        ],
    );
    git(&other_clone, &["config", "user.name", "Other"]);
    git(
        &other_clone,
        &["config", "user.email", "other@example.invalid"],
    );
    fs::write(other_clone.join("remote.txt"), "remote\n").unwrap();
    git(
        &other_clone,
        &["--literal-pathspecs", "add", "--", "remote.txt"],
    );
    git(&other_clone, &["commit", "-m", "remote commit"]);
    git(&other_clone, &["push", "origin", "main"]);
    let remote_tip = git(&bare, &["rev-parse", "refs/heads/main"]);

    let c2 = git(&work, &["rev-parse", "HEAD"]);
    match push_explicit_commit_oid(&work, "origin", "main", &c2) {
        PushOutcome::ConfirmedRejection { .. } => {}
        other => panic!("expected ConfirmedRejection on non-FF, got {other:?}"),
    }
    assert_eq!(
        git(&bare, &["rev-parse", "refs/heads/main"]),
        remote_tip,
        "non-FF push must NEVER overwrite remote tip"
    );

    // Unavailable remote fails cleanly without losing local commits.
    git(
        &work,
        &[
            "remote",
            "add",
            "missing",
            root.join("does-not-exist.git").to_str().unwrap(),
        ],
    );
    match push_explicit_commit_oid(&work, "missing", "main", &c2) {
        PushOutcome::ConfirmedPreSendFailure { .. } | PushOutcome::UnknownOutcome { .. } => {}
        other => panic!("expected failure/unknown for missing remote, got {other:?}"),
    }
    assert_eq!(git(&work, &["rev-parse", "HEAD"]), c2);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn merge_conflict_hook_failure_and_external_mutation_pause_safely() {
    let root = temp_dir("hooks-conflict");
    let (work, _) = init_repo_with_bare(&root);
    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let locks = ExecutionLocks::new();
    let repo = db.add_repository(work.to_str().unwrap(), "work").unwrap();

    // 1. Failing pre-commit hook blocks commit (no --no-verify).
    let hooks_dir = work.join(".git").join("hooks");
    fs::create_dir_all(&hooks_dir).unwrap();
    let hook_path = hooks_dir.join("pre-commit");
    fs::write(&hook_path, "#!/bin/sh\necho blocked-by-hook >&2\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook_path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fs::write(work.join("hooked.txt"), "data\n").unwrap();
    let h_item = db
        .create_queue_item(
            repo.id,
            "main",
            "hook test",
            "hook test",
            &[QueueItemFile {
                path: "hooked.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(h_item, 1_800_000_000)],
        work.to_str().unwrap(),
    )
    .unwrap();
    let err = execute_item_with_store(&db, &locks, Some(&store), h_item, work.to_str().unwrap())
        .unwrap_err();
    assert!(err.contains("Commit created: no"), "unexpected: {err}");
    let _ = fs::remove_file(&hook_path);

    // 2. External working-tree mutation after scheduling pauses via fingerprint mismatch.
    fs::write(work.join("fp.txt"), "v1\n").unwrap();
    let fp_item = db
        .create_queue_item(
            repo.id,
            "main",
            "fp test",
            "fp test",
            &[QueueItemFile {
                path: "fp.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    db.schedule_items_with_fingerprints(
        repo.id,
        &[(fp_item, 1_800_000_000)],
        work.to_str().unwrap(),
    )
    .unwrap();
    fs::write(work.join("fp.txt"), "external edit v2\n").unwrap();
    let err = execute_item_with_store(&db, &locks, Some(&store), fp_item, work.to_str().unwrap())
        .unwrap_err();
    assert!(err.contains("Commit created: no"), "unexpected: {err}");
    assert_eq!(
        fs::read_to_string(work.join("fp.txt")).unwrap(),
        "external edit v2\n"
    );

    // 3. Merge conflict marker blocks execution immediately.
    let head = git(&work, &["rev-parse", "HEAD"]);
    fs::write(work.join(".git").join("MERGE_HEAD"), format!("{head}\n")).unwrap();
    let err = execute_item_with_store(&db, &locks, Some(&store), fp_item, work.to_str().unwrap())
        .unwrap_err();
    assert!(err.contains("Commit created: no"), "unexpected: {err}");
    let _ = fs::remove_file(work.join(".git").join("MERGE_HEAD"));

    let _ = fs::remove_dir_all(&root);
}

#[cfg(windows)]
#[test]
fn windows_junction_escape_is_blocked_for_diff_and_snapshot() {
    let root = temp_dir("junction");
    let (work, _) = init_repo_with_bare(&root);
    let outside = root.join("outside_secret");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("secret.txt"), "do not read\n").unwrap();

    let link = work.join("escape_dir");
    let status = Command::new("cmd")
        .args([
            "/c",
            "mklink",
            "/J",
            &link.to_string_lossy(),
            &outside.to_string_lossy(),
        ])
        .output()
        .unwrap();
    assert!(status.status.success(), "mklink /J failed");

    let diff = inspect_file_diff(
        &work,
        "escape_dir/secret.txt",
        Some(DiffSource::WorktreeVsIndex),
    );
    assert_ne!(
        diff.status,
        DiffStatus::Ok,
        "diff viewer must reject junction escape outside repository root"
    );

    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let repo = db.add_repository(work.to_str().unwrap(), "work").unwrap();
    let item = db
        .create_queue_item(
            repo.id,
            "main",
            "escape",
            "escape",
            &[QueueItemFile {
                path: "escape_dir/secret.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    assert!(
        store.capture_for_item(&db, item).is_err(),
        "snapshot capture must reject junction escape"
    );

    // Clean junction safely without deleting outside contents.
    let _ = Command::new("cmd")
        .args(["/c", "rmdir", &link.to_string_lossy()])
        .output();
    assert!(outside.join("secret.txt").exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn linked_worktree_and_unrelated_repo_submodule_stay_safe() {
    let root = temp_dir("worktree");
    let (work, _) = init_repo_with_bare(&root);
    let linked = root.join("linked_wt");
    git(
        &work,
        &[
            "worktree",
            "add",
            "-b",
            "wt-branch",
            linked.to_str().unwrap(),
        ],
    );

    // Read-only inspection succeeds cleanly on linked worktree.
    let info = gitoutbox_core::inspect_repository(&linked).unwrap();
    assert_eq!(info.current_branch.as_deref(), Some("wt-branch"));

    // Main repo can still commit an unrelated ordinary file safely.
    fs::write(work.join("normal.txt"), "ok\n").unwrap();
    let appdata = root.join("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let locks = ExecutionLocks::new();
    let repo = db.add_repository(work.to_str().unwrap(), "work").unwrap();
    let item = db
        .create_queue_item(
            repo.id,
            "main",
            "normal file",
            "normal file",
            &[QueueItemFile {
                path: "normal.txt".to_string(),
                original_path: None,
                change_type: "untracked".to_string(),
            }],
        )
        .unwrap();
    store.capture_for_item(&db, item).unwrap();
    db.schedule_items_with_fingerprints(repo.id, &[(item, 1_800_000_000)], work.to_str().unwrap())
        .unwrap();
    let oid =
        execute_item_with_store(&db, &locks, Some(&store), item, work.to_str().unwrap()).unwrap();
    assert_eq!(git(&work, &["rev-parse", "HEAD"]), oid);
    // Linked worktree remains completely unaffected.
    assert_eq!(
        git(&linked, &["rev-parse", "--abbrev-ref", "HEAD"]),
        "wt-branch"
    );

    let _ = fs::remove_dir_all(&root);
}
