//! Targeted integration tests for Phase 5B (errors/locks), 5C (migrations/backups/indexes/DB-02),
//! and 5D (immutable content-addressed draft snapshots, GC, and execution safety boundary).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use gitoutbox_lib::db::{migrations, Db, QueueItemFile, CURRENT_SCHEMA_VERSION};
use gitoutbox_lib::execution;
use gitoutbox_lib::snapshot_store::SnapshotStore;
use gitoutbox_lib::ExecutionLocks;
use rusqlite::Connection;

static SEQ: AtomicU64 = AtomicU64::new(1);

fn temp_dir(label: &str) -> PathBuf {
    let id = SEQ.fetch_add(1, Ordering::Relaxed);
    let dir =
        std::env::temp_dir().join(format!("gitoutbox-5cd-{label}-{}-{id}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn git(repo: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(["-C", &repo.to_string_lossy()])
        .args(args)
        .output()
        .expect("run git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).expect("mkdir repo");
    git(dir, &["init", "-b", "main"]);
    git(dir, &["config", "user.name", "Test User"]);
    git(dir, &["config", "user.email", "test@example.com"]);
    fs::write(dir.join("README.md"), "hello\n").expect("write readme");
    git(dir, &["add", "README.md"]);
    git(dir, &["commit", "-m", "initial"]);
}

#[test]
fn upgrade_v3_to_v5_creates_verified_wal_backup_and_preserves_data() {
    let root = temp_dir("v3-upgrade");
    let db_path = root.join("gitoutbox.db");

    // Seed a realistic v3 database with WAL writes.
    {
        let conn = Connection::open(&db_path).expect("open v3");
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        conn.execute_batch(
            "CREATE TABLE repositories (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL);
             CREATE TABLE queues (id INTEGER PRIMARY KEY AUTOINCREMENT, repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, name TEXT NOT NULL, target_branch TEXT NOT NULL, execution_mode TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE queue_items (id INTEGER PRIMARY KEY AUTOINCREMENT, queue_id INTEGER NOT NULL REFERENCES queues(id) ON DELETE CASCADE, title TEXT NOT NULL, commit_message TEXT NOT NULL, target_branch TEXT NOT NULL, execution_mode TEXT NOT NULL, scheduled_time INTEGER, status TEXT NOT NULL, retry_count INTEGER NOT NULL DEFAULT 0, last_error TEXT, commit_hash TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, pre_commit_head TEXT);
             CREATE TABLE queue_item_files (id INTEGER PRIMARY KEY AUTOINCREMENT, queue_item_id INTEGER NOT NULL REFERENCES queue_items(id) ON DELETE CASCADE, path TEXT NOT NULL, original_path TEXT, change_type TEXT NOT NULL, fingerprint TEXT);
             CREATE TABLE commit_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, template TEXT NOT NULL);
             CREATE TABLE activity_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, level TEXT NOT NULL, repository_id INTEGER, queue_id INTEGER, queue_item_id INTEGER, event_type TEXT NOT NULL, message TEXT NOT NULL, metadata TEXT);
             CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO repositories (path, name, created_at) VALUES ('C:/legacy/repo', 'legacy', 100);
             INSERT INTO queues (repository_id, name, target_branch, execution_mode, status, created_at, updated_at) VALUES (1, 'Draft', 'main', 'commit_only', 'Draft', 100, 100);
             INSERT INTO queue_items (queue_id, title, commit_message, target_branch, execution_mode, status, created_at, updated_at) VALUES (1, 'legacy draft', 'legacy draft', 'main', 'commit_only', 'Draft', 100, 100);
             INSERT INTO queue_item_files (queue_item_id, path, change_type) VALUES (1, 'a.txt', 'modified');
             INSERT INTO settings (key, value) VALUES ('execution_mode', 'commit_and_push');
             PRAGMA user_version = 3;",
        ).unwrap();
    }

    // Open with current app code -> creates verified backup, migrates atomically to v5.
    let db = Db::open(&db_path).expect("upgrade to v5");
    {
        let conn = db.conn().unwrap();
        let ver: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, CURRENT_SCHEMA_VERSION);

        // Verify V4 secondary indexes exist.
        let idx_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN (
                    'idx_queue_items_status_time',
                    'idx_queue_items_queue_status',
                    'idx_qif_queue_item_id',
                    'idx_activity_events_ts_desc'
                )",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(idx_count, 4);
    }

    // Legacy draft preserved with snapshot_id == None.
    let items = db.list_queue_items(1).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].title, "legacy draft");
    assert_eq!(db.get_queue_item_snapshot_id(items[0].id).unwrap(), None);
    assert_eq!(db.get_execution_mode(), "commit_and_push");

    // Pre-migration backup exists and passes quick_check + contains legacy row.
    let backup_dir = root.join("backups");
    let backups: Vec<_> = fs::read_dir(&backup_dir)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .collect();
    assert_eq!(backups.len(), 1);
    let bconn = Connection::open(&backups[0]).unwrap();
    let check: String = bconn
        .query_row("PRAGMA quick_check", [], |r| r.get(0))
        .unwrap();
    assert_eq!(check, "ok");
    let bver: i64 = bconn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_eq!(bver, 3);

    // Reopening at current schema version creates NO redundant backup.
    drop(db);
    let _db2 = Db::open(&db_path).expect("reopen v5");
    let backups_after = fs::read_dir(&backup_dir).unwrap().count();
    assert_eq!(backups_after, 1);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rejects_unsupported_newer_schema_version() {
    let root = temp_dir("future-schema");
    let db_path = root.join("future.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.pragma_update(
            None,
            "user_version",
            migrations::CURRENT_SCHEMA_VERSION + 10,
        )
        .unwrap();
    }
    let err = Db::open(&db_path).err().expect("must reject newer schema");
    assert!(err.to_string().contains("newer than supported"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn poisoned_mutex_returns_error_instead_of_panicking() {
    let db = Db::open(&temp_dir("poison").join("p.db")).unwrap();
    let db_clone = db.clone();
    let _ = std::thread::spawn(move || {
        let _guard = db_clone.0.lock().unwrap();
        panic!("intentional poison");
    })
    .join();
    let err = db.conn().expect_err("poisoned mutex must return Err");
    assert!(err.to_string().contains("poisoned"));
}

#[test]
fn snapshot_capture_dedup_compare_revise_corrupt_gc_and_exec_block() {
    let root = temp_dir("snap-full");
    let repo = root.join("repo");
    let app_data = root.join("appdata");
    init_repo(&repo);
    fs::create_dir_all(&app_data).unwrap();
    let db = Db::open(&app_data.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&app_data);

    let registered = db
        .add_repository(&repo.to_string_lossy(), "repo")
        .expect("add repo");

    // Prepare modified, empty, binary, deleted, and identical duplicate files.
    fs::write(repo.join("README.md"), "hello updated\n").unwrap();
    fs::write(repo.join("empty.txt"), "").unwrap();
    fs::write(repo.join("blob.bin"), [0u8, 1, 2, 255, 0, 42]).unwrap();
    fs::write(repo.join("dup1.txt"), "identical content\n").unwrap();
    fs::write(repo.join("dup2.txt"), "identical content\n").unwrap();
    fs::write(repo.join("gone.txt"), "to delete\n").unwrap();
    git(&repo, &["add", "gone.txt"]);
    git(&repo, &["commit", "-m", "add gone"]);
    fs::remove_file(repo.join("gone.txt")).unwrap();

    let item1 = db
        .create_queue_item(
            registered.id,
            "main",
            "feat: mixed snapshot",
            "feat: mixed snapshot",
            &[
                QueueItemFile {
                    path: "README.md".into(),
                    original_path: None,
                    change_type: "modified".into(),
                },
                QueueItemFile {
                    path: "empty.txt".into(),
                    original_path: None,
                    change_type: "untracked".into(),
                },
                QueueItemFile {
                    path: "blob.bin".into(),
                    original_path: None,
                    change_type: "untracked".into(),
                },
                QueueItemFile {
                    path: "dup1.txt".into(),
                    original_path: None,
                    change_type: "untracked".into(),
                },
                QueueItemFile {
                    path: "gone.txt".into(),
                    original_path: None,
                    change_type: "deleted".into(),
                },
            ],
        )
        .unwrap();

    let item2 = db
        .create_queue_item(
            registered.id,
            "main",
            "feat: duplicate content",
            "feat: duplicate content",
            &[QueueItemFile {
                path: "dup2.txt".into(),
                original_path: None,
                change_type: "untracked".into(),
            }],
        )
        .unwrap();

    // Legacy item with no snapshot.
    let legacy_status = store.get_status(&db, item1).unwrap();
    assert_eq!(legacy_status.state, "no_snapshot");

    // Capture both snapshots.
    let s1 = store.capture_for_item(&db, item1).unwrap();
    assert_eq!(s1.revision, 1);
    assert_eq!(s1.file_count, 5);
    assert!(s1.base_head.is_some());

    let s2 = store.capture_for_item(&db, item2).unwrap();
    assert_eq!(s2.revision, 1);

    // Deduplication: dup1 & dup2 share ONE stored blob!
    let usage = db.get_snapshot_storage_usage().unwrap();
    assert_eq!(usage.unique_blob_count, 4); // README, empty, blob.bin, shared dup

    // Matches working tree initially.
    assert_eq!(store.get_status(&db, item1).unwrap().state, "captured");

    // Message-only edit MUST preserve snapshot_id!
    db.update_queue_item_full_checked(
        item1,
        "feat: updated message only",
        "main",
        &[
            QueueItemFile {
                path: "README.md".into(),
                original_path: None,
                change_type: "modified".into(),
            },
            QueueItemFile {
                path: "empty.txt".into(),
                original_path: None,
                change_type: "untracked".into(),
            },
            QueueItemFile {
                path: "blob.bin".into(),
                original_path: None,
                change_type: "untracked".into(),
            },
            QueueItemFile {
                path: "dup1.txt".into(),
                original_path: None,
                change_type: "untracked".into(),
            },
            QueueItemFile {
                path: "gone.txt".into(),
                original_path: None,
                change_type: "deleted".into(),
            },
        ],
        false,
    )
    .unwrap();
    assert_eq!(db.get_queue_item_snapshot_id(item1).unwrap(), Some(s1.id));

    // Modify working tree after capture -> detected as working_tree_changed.
    fs::write(repo.join("README.md"), "edited after approval\n").unwrap();
    let cmp = store.compare_to_worktree(&db, item1).unwrap();
    assert_eq!(cmp.state, "working_tree_changed");
    assert!(cmp
        .files
        .iter()
        .any(|f| f.path == "README.md" && f.state == "modified"));

    // Explicit revision increments revision without mutating prior snapshot.
    let s1_v2 = store.capture_for_item(&db, item1).unwrap();
    assert_eq!(s1_v2.revision, 2);
    assert_ne!(s1_v2.id, s1.id);
    assert_eq!(store.get_status(&db, item1).unwrap().state, "captured");

    // Phase 5E: calling execute_item without a SnapshotStore MUST refuse live working-tree fallback!
    db.schedule_items_with_fingerprints(
        registered.id,
        &[(item2, 2_000_000_000)],
        &repo.to_string_lossy(),
    )
    .unwrap();
    let locks = ExecutionLocks::new();
    let exec_err = execution::execute_item(&db, &locks, item2, &repo.to_string_lossy())
        .expect_err("must block live working-tree execution of snapshot-backed draft");
    assert!(exec_err.contains("SNAPSHOT_STORE_REQUIRED"));

    // GC protects referenced blobs (s1_v2 and shared dup_sha) even with grace_seconds = 0.
    let gc_res = store.gc_orphans(&db, 0).unwrap();
    assert!(gc_res.deleted_blobs <= 1); // Only the superseded s1 README blob may be deleted.
    assert_eq!(store.get_status(&db, item1).unwrap().state, "captured");
    assert_eq!(store.get_status(&db, item2).unwrap().state, "captured");

    // Corrupt a shared blob on disk -> detected cleanly on both items!
    let s2_files = db.get_snapshot_files(s2.id).unwrap();
    let dup_sha = s2_files[0].sha256.clone().unwrap();
    let blob_path = store.blob_path(&dup_sha).unwrap();
    fs::write(&blob_path, b"corrupted bytes").unwrap();
    assert_eq!(store.get_status(&db, item2).unwrap().state, "corrupted");

    // Missing shared blob -> detected cleanly on both items (confirms deduplication)!
    fs::remove_file(&blob_path).unwrap();
    assert_eq!(store.get_status(&db, item2).unwrap().state, "unavailable");
    assert_eq!(store.get_status(&db, item1).unwrap().state, "unavailable");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn snapshot_rejects_lfs_pointer_and_unsafe_paths() {
    let root = temp_dir("snap-reject");
    let repo = root.join("repo");
    let app_data = root.join("appdata");
    init_repo(&repo);
    fs::create_dir_all(&app_data).unwrap();
    let db = Db::open(&app_data.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&app_data);
    let registered = db.add_repository(&repo.to_string_lossy(), "repo").unwrap();

    fs::write(
        repo.join("model.weights"),
        "version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 9999\n",
    )
    .unwrap();
    let lfs_item = db
        .create_queue_item(
            registered.id,
            "main",
            "add lfs",
            "add lfs",
            &[QueueItemFile {
                path: "model.weights".into(),
                original_path: None,
                change_type: "untracked".into(),
            }],
        )
        .unwrap();
    let err = store.capture_for_item(&db, lfs_item).err().unwrap();
    assert!(err.contains("LFS"));

    let bad_path_item = db
        .create_queue_item(
            registered.id,
            "main",
            "bad path",
            "bad path",
            &[QueueItemFile {
                path: "../escape.txt".into(),
                original_path: None,
                change_type: "untracked".into(),
            }],
        )
        .unwrap();
    let err2 = store.capture_for_item(&db, bad_path_item).err().unwrap();
    assert!(err2.contains("Unsafe path"));

    let _ = fs::remove_dir_all(&root);
}
