//! Disposable-repository integration tests for Phase 4E.3 read-only diff inspection.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use gitoutbox_core::diff::{
    inspect_file_diff, DiffLineKind, DiffSource, DiffStatus, MAX_PREVIEW_FILE_BYTES,
};
use gitoutbox_core::git::get_status;

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn temp_repo(label: &str) -> PathBuf {
    let id = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-diff-{label}-{}-{id}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    git(&dir, &["init", "-b", "main"]);
    git(&dir, &["config", "user.name", "GitOutbox Test"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    git(&dir, &["config", "core.autocrlf", "false"]);
    dir
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .output()
        .expect("git executable required");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn commit_file(dir: &Path, rel: &str, content: &[u8], msg: &str) {
    let full = dir.join(rel);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(&full, content).unwrap();
    git(dir, &["--literal-pathspecs", "add", "--", rel]);
    git(dir, &["commit", "-m", msg]);
}

#[test]
fn modified_staged_and_unstaged_diff_preserve_repo_state() {
    let repo = temp_repo("mod");
    commit_file(&repo, "app.rs", b"fn main() {\n    let a = 1;\n}\n", "init");

    // Stage one edit, leave another edit unstaged.
    fs::write(repo.join("app.rs"), b"fn main() {\n    let a = 2;\n}\n").unwrap();
    git(&repo, &["add", "--", "app.rs"]);
    fs::write(
        repo.join("app.rs"),
        b"fn main() {\n    let a = 2;\n    let b = 3;\n}\n",
    )
    .unwrap();

    let status_before = get_status(&repo).unwrap();

    let staged = inspect_file_diff(&repo, "app.rs", Some(DiffSource::IndexVsHead));
    assert_eq!(staged.status, DiffStatus::Ok);
    assert_eq!(staged.comparison_source, "index_vs_head");
    assert_eq!(staged.additions, 1);
    assert_eq!(staged.deletions, 1);

    let unstaged = inspect_file_diff(&repo, "app.rs", Some(DiffSource::WorktreeVsIndex));
    assert_eq!(unstaged.status, DiffStatus::Ok);
    assert_eq!(unstaged.comparison_source, "worktree_vs_index");
    assert_eq!(unstaged.additions, 1);
    assert_eq!(unstaged.deletions, 0);

    let full = inspect_file_diff(&repo, "app.rs", Some(DiffSource::WorktreeVsHead));
    assert_eq!(full.status, DiffStatus::Ok);
    assert_eq!(full.comparison_source, "worktree_vs_head");
    assert_eq!(full.additions, 2);
    assert_eq!(full.deletions, 1);

    let status_after = get_status(&repo).unwrap();
    assert_eq!(
        status_before, status_after,
        "read-only diff must not mutate index/worktree"
    );
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn deleted_file_preview() {
    let repo = temp_repo("del");
    commit_file(&repo, "gone.txt", b"line 1\nline 2\n", "init");
    fs::remove_file(repo.join("gone.txt")).unwrap();

    let diff = inspect_file_diff(&repo, "gone.txt", None);
    assert_eq!(diff.status, DiffStatus::Ok);
    assert_eq!(diff.deletions, 2);
    assert_eq!(diff.additions, 0);
    assert!(diff.hunks[0]
        .lines
        .iter()
        .all(|l| l.kind == DiffLineKind::Remove));
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn untracked_empty_crlf_and_no_newline() {
    let repo = temp_repo("untracked");
    fs::write(repo.join("empty.txt"), b"").unwrap();
    fs::write(repo.join("win.txt"), b"alpha\r\nbeta").unwrap();

    let empty = inspect_file_diff(&repo, "empty.txt", None);
    assert_eq!(empty.status, DiffStatus::Ok);
    assert!(empty.is_empty_file);
    assert_eq!(empty.additions, 0);

    let win = inspect_file_diff(&repo, "win.txt", None);
    assert_eq!(win.status, DiffStatus::Ok);
    assert_eq!(win.line_ending, "crlf");
    assert_eq!(win.additions, 2);
    assert_eq!(win.hunks[0].lines[0].content, "alpha");
    assert!(!win.hunks[0].lines[0].no_newline);
    assert_eq!(win.hunks[0].lines[1].content, "beta");
    assert!(win.hunks[0].lines[1].no_newline);
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn binary_non_utf8_and_oversized_untracked_files() {
    let repo = temp_repo("limits");
    fs::write(repo.join("blob.bin"), [0x89, 0x50, 0x00, 0x4E, 0x47]).unwrap();
    fs::write(repo.join("latin1.txt"), [0xFF, 0xFE, 0x61]).unwrap();
    let big = vec![b'a'; (MAX_PREVIEW_FILE_BYTES + 128) as usize];
    fs::write(repo.join("huge.txt"), &big).unwrap();

    assert_eq!(
        inspect_file_diff(&repo, "blob.bin", None).status,
        DiffStatus::Binary
    );
    assert_eq!(
        inspect_file_diff(&repo, "latin1.txt", None).status,
        DiffStatus::Unsupported
    );
    assert_eq!(
        inspect_file_diff(&repo, "huge.txt", None).status,
        DiffStatus::Oversized
    );
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn unicode_spaces_and_leading_hyphen_paths() {
    let repo = temp_repo("special-paths");
    commit_file(&repo, "café/hello world.txt", b"old\n", "init");
    commit_file(&repo, "-flag.txt", b"before\n", "flag");

    fs::write(repo.join("café/hello world.txt"), b"new\n").unwrap();
    fs::write(repo.join("-flag.txt"), b"after\n").unwrap();

    let u = inspect_file_diff(&repo, "café/hello world.txt", None);
    assert_eq!(u.status, DiffStatus::Ok);
    assert_eq!(u.additions, 1);
    assert_eq!(u.deletions, 1);

    let h = inspect_file_diff(&repo, "-flag.txt", None);
    assert_eq!(h.status, DiffStatus::Ok);
    assert_eq!(h.additions, 1);
    assert_eq!(h.deletions, 1);
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn rejects_traversal_absolute_git_dir_and_missing_files() {
    let repo = temp_repo("reject");
    commit_file(&repo, "keep.txt", b"ok\n", "init");

    for bad in [
        "../outside.txt",
        "/etc/passwd",
        "C:/Windows/win.ini",
        ".git/config",
        "dir\\file.txt",
    ] {
        let res = inspect_file_diff(&repo, bad, None);
        assert_eq!(
            res.status,
            DiffStatus::Unsupported,
            "expected rejection for {bad}"
        );
    }

    let missing = inspect_file_diff(&repo, "not-changed.txt", None);
    assert_eq!(missing.status, DiffStatus::Missing);

    let missing_repo = inspect_file_diff(&repo.join("does-not-exist"), "keep.txt", None);
    assert_eq!(missing_repo.status, DiffStatus::Error);
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn unborn_repository_supports_staged_and_untracked_diff() {
    let repo = temp_repo("unborn");
    fs::write(repo.join("staged.txt"), b"first\n").unwrap();
    git(&repo, &["add", "--", "staged.txt"]);
    fs::write(repo.join("new.txt"), b"second\n").unwrap();

    let staged = inspect_file_diff(&repo, "staged.txt", None);
    assert_eq!(staged.status, DiffStatus::Ok);
    assert_eq!(staged.additions, 1);

    let untracked = inspect_file_diff(&repo, "new.txt", None);
    assert_eq!(untracked.status, DiffStatus::Ok);
    assert_eq!(untracked.additions, 1);
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn disables_external_diff_helper() {
    let repo = temp_repo("extdiff");
    commit_file(&repo, "file.txt", b"one\n", "init");
    let sentinel = repo.join("EXTERNAL_DIFF_RAN");
    let sentinel_str = sentinel.to_string_lossy().replace('\\', "/");
    let helper = format!("sh -c 'echo ran > \"{sentinel_str}\"'");
    git(&repo, &["config", "diff.external", &helper]);
    fs::write(repo.join("file.txt"), b"two\n").unwrap();

    let res = inspect_file_diff(&repo, "file.txt", None);
    assert_eq!(res.status, DiffStatus::Ok);
    assert!(
        !sentinel.exists(),
        "external diff helper must never be invoked"
    );
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn diff_counts_and_lines_match_git_numstat_with_multiple_hunks() {
    let repo = temp_repo("numstat");
    let mut initial = String::new();
    for i in 1..=30 {
        initial.push_str(&format!("line {i}\n"));
    }
    commit_file(&repo, "multi.txt", initial.as_bytes(), "init");

    let mut updated = initial.clone();
    updated = updated.replace("line 2\n", "line 2 edited\nline 2 extra\n");
    updated = updated.replace("line 28\n", "");
    fs::write(repo.join("multi.txt"), updated.as_bytes()).unwrap();

    let numstat = git(&repo, &["diff", "--numstat", "--", "multi.txt"]);
    let mut cols = numstat.split_whitespace();
    let git_add: usize = cols.next().unwrap().parse().unwrap();
    let git_del: usize = cols.next().unwrap().parse().unwrap();

    let diff = inspect_file_diff(&repo, "multi.txt", None);
    assert_eq!(diff.status, DiffStatus::Ok);
    assert_eq!(
        diff.additions, git_add,
        "additions must match git --numstat"
    );
    assert_eq!(
        diff.deletions, git_del,
        "deletions must match git --numstat"
    );
    assert_eq!(diff.hunks.len(), 2, "expected 2 separate hunks");
    assert_eq!(diff.hunks[0].old_start, 1);
    assert!(diff.hunks[1].old_start > 20);
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn crlf_tracked_diff_reports_crlf_not_mixed() {
    let repo = temp_repo("crlf-tracked");
    commit_file(&repo, "win.txt", b"one\r\ntwo\r\nthree\r\n", "init");
    fs::write(repo.join("win.txt"), b"one\r\nTWO\r\nthree\r\n").unwrap();

    let diff = inspect_file_diff(&repo, "win.txt", None);
    assert_eq!(diff.status, DiffStatus::Ok);
    assert_eq!(diff.line_ending, "crlf");
    assert_eq!(diff.additions, 1);
    assert_eq!(diff.deletions, 1);
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn renamed_file_with_modification_preserves_paths_and_diff() {
    let repo = temp_repo("rename-mod");
    let original = concat!(
        "pub fn alpha() -> i32 { 1 }\n",
        "pub fn beta() -> i32 { 2 }\n",
        "pub fn gamma() -> i32 { 3 }\n",
        "pub fn delta() -> i32 { 4 }\n",
        "pub fn epsilon() -> i32 { 5 }\n",
        "pub fn zeta() -> i32 { 6 }\n",
        "pub fn eta() -> i32 { 7 }\n",
        "pub fn theta() -> i32 { 8 }\n",
    );
    let updated = original.replace("pub fn beta() -> i32 { 2 }", "pub fn beta() -> i32 { 22 }");
    commit_file(&repo, "old.rs", original.as_bytes(), "init");
    git(&repo, &["mv", "old.rs", "new.rs"]);
    fs::write(repo.join("new.rs"), updated.as_bytes()).unwrap();
    git(&repo, &["add", "--", "new.rs"]);

    let diff = inspect_file_diff(&repo, "new.rs", Some(DiffSource::IndexVsHead));
    assert_eq!(diff.status, DiffStatus::Ok);
    assert_eq!(diff.original_path.as_deref(), Some("old.rs"));
    assert_eq!(diff.path, "new.rs");
    assert_eq!(diff.additions, 1);
    assert_eq!(diff.deletions, 1);
    let _ = fs::remove_dir_all(&repo);
}

#[test]
fn large_1000_line_diff_and_long_line_perf() {
    let repo = temp_repo("perf-1000");
    let mut base = String::new();
    for i in 0..1000 {
        base.push_str(&format!("const row_{i} = {i};\n"));
    }
    commit_file(&repo, "big.ts", base.as_bytes(), "init");

    let mut next = base.clone();
    for i in (0..1000).step_by(2) {
        next = next.replace(
            &format!("const row_{i} = {i};\n"),
            &format!("const row_{i} = {};\n", i + 10000),
        );
    }
    next.push_str(&format!("const longStr = \"{}\";\n", "x".repeat(50_000)));
    fs::write(repo.join("big.ts"), next.as_bytes()).unwrap();

    let start = std::time::Instant::now();
    let diff = inspect_file_diff(&repo, "big.ts", None);
    let elapsed = start.elapsed();

    eprintln!(
        "perf: large_1000_line_diff_and_long_line took {:.2} ms (add={}, del={}, hunks={})",
        elapsed.as_secs_f64() * 1000.0,
        diff.additions,
        diff.deletions,
        diff.hunks.len()
    );
    assert_eq!(diff.status, DiffStatus::Ok);
    assert_eq!(diff.additions, 501);
    assert_eq!(diff.deletions, 500);
    assert!(
        elapsed < std::time::Duration::from_secs(5),
        "1000-line diff took too long: {elapsed:?}"
    );
    let _ = fs::remove_dir_all(&repo);
}
