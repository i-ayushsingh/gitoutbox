//! Phase 8B/8C performance benchmark harness.
//!
//! Marked `#[ignore]` so normal `cargo test` runs stay fast.
//! Run explicitly in release mode:
//!   cargo test -p gitoutbox --release --test phase8b_bench -- --ignored --nocapture

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use gitoutbox_core::diff::{inspect_file_diff, DiffSource};
use gitoutbox_core::get_status;
use gitoutbox_lib::db::{Db, QueueItemFile};
use gitoutbox_lib::snapshot_store::SnapshotStore;

fn temp_dir(label: &str) -> PathBuf {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-8c-bench-{label}-{}-{ts}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn run_stats(label: &str, samples: &[f64]) {
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let median = sorted[sorted.len() / 2];
    let worst = sorted[sorted.len() - 1];
    println!(
        "BENCH | {label:<40} | n={} | median={median:7.1} ms | worst={worst:7.1} ms",
        sorted.len()
    );
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    for args in [
        vec!["init", "-b", "main"],
        vec!["config", "user.name", "Bench"],
        vec!["config", "user.email", "bench@example.invalid"],
        vec!["config", "core.autocrlf", "false"],
    ] {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success());
    }
}

fn bench_snapshot_case(
    root: &Path,
    label: &str,
    files_spec: &[(String, usize)],
    reps: usize,
    unique_each_rep: bool,
) {
    let repo_dir = root.join(format!("snap_{label}"));
    init_repo(&repo_dir);
    let appdata = root.join(format!("appdata_{label}"));
    fs::create_dir_all(&appdata).unwrap();
    let db = Db::open(&appdata.join("gitoutbox.db")).unwrap();
    let store = SnapshotStore::new(&appdata);
    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), label)
        .unwrap();

    let mut qfiles = Vec::with_capacity(files_spec.len());
    for (name, size) in files_spec {
        fs::write(repo_dir.join(name), vec![b'A'; *size]).unwrap();
        qfiles.push(QueueItemFile {
            path: name.clone(),
            original_path: None,
            change_type: "untracked".to_string(),
        });
    }
    let item = db
        .create_queue_item(repo.id, "main", label, label, &qfiles)
        .unwrap();

    let mut cap_ms = Vec::with_capacity(reps);
    for r in 0..reps {
        if unique_each_rep {
            for (idx, (name, size)) in files_spec.iter().enumerate() {
                let mut buf = vec![b'A'.wrapping_add(((r + idx) % 26) as u8); *size];
                if !buf.is_empty() {
                    buf[0] = (r & 0xff) as u8;
                }
                fs::write(repo_dir.join(name), buf).unwrap();
            }
        }
        let t0 = Instant::now();
        let _ = store.capture_for_item(&db, item).unwrap();
        cap_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    run_stats(&format!("snapshot_capture_{label}"), &cap_ms);

    let mut cmp_ms = Vec::with_capacity(3);
    for _ in 0..3 {
        let t1 = Instant::now();
        let _ = store.compare_to_worktree(&db, item).unwrap();
        cmp_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
    }
    if label == "50_files_10MB_unique" {
        run_stats("snapshot_compare_50_files_10MB", &cmp_ms);
    }
}

#[test]
#[ignore]
fn bench_phase8b_suite() {
    let root = temp_dir("suite");
    let repo_dir = root.join("repo");
    init_repo(&repo_dir);

    // 1. Repo refresh at 100, 1,000, and 10,000 untracked files.
    let mut created = 0usize;
    for (count, reps) in [(100usize, 3usize), (1_000, 3), (10_000, 1)] {
        for i in created..count {
            let sub = repo_dir.join(format!("d{}", i % 50));
            if i < 50 {
                fs::create_dir_all(&sub).unwrap();
            }
            fs::write(sub.join(format!("f{i}.txt")), "x\n").unwrap();
        }
        created = count;
        let mut ms = Vec::with_capacity(reps);
        for _ in 0..reps {
            let t0 = Instant::now();
            let list = get_status(&repo_dir).unwrap();
            ms.push(t0.elapsed().as_secs_f64() * 1000.0);
            assert_eq!(list.len(), count);
        }
        run_stats(&format!("repo_status_{count}_files"), &ms);
    }

    // 2. Diff viewer: small (50L), medium (1,000L), large (20,000L).
    let diff_repo = root.join("diff_repo");
    init_repo(&diff_repo);
    for (name, lines) in [
        ("small.txt", 50usize),
        ("med.txt", 1_000),
        ("large.txt", 20_000),
    ] {
        let content: String = (0..lines)
            .map(|i| format!("line {i} hello world\n"))
            .collect();
        fs::write(diff_repo.join(name), content).unwrap();
    }
    let _ = Command::new("git")
        .arg("-C")
        .arg(&diff_repo)
        .args([
            "--literal-pathspecs",
            "add",
            "--",
            "small.txt",
            "med.txt",
            "large.txt",
        ])
        .output()
        .unwrap();
    let _ = Command::new("git")
        .arg("-C")
        .arg(&diff_repo)
        .args(["commit", "-m", "base"])
        .output()
        .unwrap();
    for (name, lines) in [
        ("small.txt", 50usize),
        ("med.txt", 1_000),
        ("large.txt", 20_000),
    ] {
        let content: String = (0..lines)
            .map(|i| {
                if i % 10 == 0 {
                    format!("line {i} MODIFIED\n")
                } else {
                    format!("line {i} hello world\n")
                }
            })
            .collect();
        fs::write(diff_repo.join(name), content).unwrap();
        let mut ms = Vec::with_capacity(5);
        for _ in 0..5 {
            let t0 = Instant::now();
            let _ = inspect_file_diff(&diff_repo, name, Some(DiffSource::WorktreeVsIndex));
            ms.push(t0.elapsed().as_secs_f64() * 1000.0);
        }
        run_stats(&format!("diff_{lines}_lines"), &ms);
    }

    // 3. Snapshot suite: 1 file, 10 files, 50 files/10MB unique (n=5), 50 files/10MB dedup (n=5),
    //    100 small files, 1 large 5MB file.
    bench_snapshot_case(
        &root,
        "1_file_4KB",
        &[("one.txt".to_string(), 4096)],
        5,
        true,
    );
    let ten: Vec<_> = (0..10)
        .map(|i| (format!("t{i:02}.txt"), 32 * 1024))
        .collect();
    bench_snapshot_case(&root, "10_files_320KB", &ten, 5, true);
    let fifty: Vec<_> = (0..50)
        .map(|i| (format!("a{i:02}.txt"), 200 * 1024))
        .collect();
    bench_snapshot_case(&root, "50_files_10MB_unique", &fifty, 5, true);
    bench_snapshot_case(&root, "50_files_10MB_dedup", &fifty, 5, false);
    let hundred: Vec<_> = (0..100).map(|i| (format!("s{i:03}.txt"), 1024)).collect();
    bench_snapshot_case(&root, "100_small_files_100KB", &hundred, 3, true);
    bench_snapshot_case(
        &root,
        "1_large_5MB",
        &[("big.bin".to_string(), 5 * 1024 * 1024)],
        3,
        true,
    );

    let _ = fs::remove_dir_all(&root);
}
