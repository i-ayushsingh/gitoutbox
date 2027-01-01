//! Git service: thin, safe wrappers over the local Git CLI.
//!
//! Every command is built with an argument array via `std::process::Command`;
//! paths are passed as arguments, never concatenated into a shell string.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::change::{parse_status, parse_status_with_head, Change};

/// Default timeout for local read/write Git commands.
const DEFAULT_LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
/// Default timeout for remote network Git commands (e.g. `push`).
const DEFAULT_NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
/// Cap for captured stderr diagnostics persisted to logs/UI (stdout is never truncated).
const MAX_STDERR_BYTES: usize = 16 * 1024;

#[derive(Debug)]
pub enum GitError {
    /// Git executable not found or failed to launch.
    NotInstalled,
    /// Path is not a directory / does not exist.
    NotADirectory(String),
    /// Directory is not inside a Git work tree.
    NotAWorkTree(String),
    /// Git ran but exited non-zero. stderr is sanitized (no URLs/secrets).
    CommandFailed {
        args: Vec<String>,
        code: Option<i32>,
        stderr: String,
    },
    /// Git subprocess exceeded its timeout and was terminated.
    TimedOut {
        args: Vec<String>,
        timeout_secs: u64,
    },
    /// Process/IO error launching Git.
    Io(String),
}

impl std::fmt::Display for GitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GitError::NotInstalled => write!(f, "Git is not installed or not on PATH"),
            GitError::NotADirectory(p) => write!(f, "Not a directory: {p}"),
            GitError::NotAWorkTree(p) => write!(f, "Not a Git work tree: {p}"),
            GitError::CommandFailed { args, code, stderr } => write!(
                f,
                "git {} failed (code {:?}): {}",
                args.join(" "),
                code,
                stderr
            ),
            GitError::TimedOut { args, timeout_secs } => write!(
                f,
                "git {} timed out after {timeout_secs}s and was terminated",
                args.join(" ")
            ),
            GitError::Io(e) => write!(f, "Failed to run git: {e}"),
        }
    }
}

impl std::error::Error for GitError {}

/// Raw captured output of a Git invocation.
pub struct GitOutput {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub code: Option<i32>,
    pub success: bool,
    pub stdout_truncated: bool,
}

/// Run `git <args>` in `cwd` (if given), capturing stdout/stderr/exit code.
/// Uses an argument array — no shell, no string concatenation.
/// Drains stdout/stderr on background threads to avoid pipe deadlocks, sets
/// non-interactive safe env vars without breaking GUI credential helpers, and
/// kills the child process if `timeout` elapses.
fn run_git_with_options(
    cwd: Option<&Path>,
    args: &[&str],
    timeout: Duration,
    read_only: bool,
) -> Result<GitOutput, GitError> {
    run_git_with_limits(cwd, args, timeout, read_only, None)
}

/// Run a read-only Git command with an explicit stdout byte cap and timeout.
/// When stdout exceeds `max_stdout_bytes`, stops accumulating (draining pipe
/// cleanly so the child never blocks) and sets `stdout_truncated = true`.
pub fn run_git_readonly_bounded(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    max_stdout_bytes: usize,
) -> Result<GitOutput, GitError> {
    run_git_with_limits(Some(cwd), args, timeout, true, Some(max_stdout_bytes))
}

/// Windows process creation flag that prevents spawning a visible console window
/// for background console subprocesses while preserving stdio capture and GUI prompts.
pub const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Configure a `std::process::Command` so background console subprocesses do not
/// flash a terminal window on Windows. No-op on other platforms.
pub fn configure_no_window(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = cmd;
    }
}

fn run_git_with_limits(
    cwd: Option<&Path>,
    args: &[&str],
    timeout: Duration,
    read_only: bool,
    max_stdout_bytes: Option<usize>,
) -> Result<GitOutput, GitError> {
    let mut cmd = Command::new("git");
    configure_no_window(&mut cmd);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C");
    if read_only {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
        // Phase 7C: prevent read-only inspections from invoking repo-configured
        // external helpers, pagers, or diff converters.
        cmd.args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.pager=cat",
            "-c",
            "diff.external=",
        ]);
    }
    cmd.args(args);

    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            GitError::NotInstalled
        } else {
            GitError::Io(e.to_string())
        }
    })?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_handle = std::thread::spawn(move || -> (Vec<u8>, bool) {
        let mut buf = Vec::new();
        let mut truncated = false;
        if let Some(mut out) = stdout_pipe {
            if let Some(limit) = max_stdout_bytes {
                let mut chunk = [0u8; 8192];
                loop {
                    match out.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => {
                            if buf.len() < limit {
                                let rem = limit - buf.len();
                                let take = n.min(rem);
                                buf.extend_from_slice(&chunk[..take]);
                                if take < n {
                                    truncated = true;
                                }
                            } else {
                                truncated = true;
                            }
                        }
                        Err(_) => break,
                    }
                }
            } else {
                let _ = out.read_to_end(&mut buf);
            }
        }
        (buf, truncated)
    });

    let stderr_handle = std::thread::spawn(move || -> Vec<u8> {
        let mut buf = Vec::new();
        if let Some(mut err) = stderr_pipe {
            let mut chunk = [0u8; 4096];
            loop {
                match err.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => {
                        if buf.len() < MAX_STDERR_BYTES {
                            let remaining = MAX_STDERR_BYTES - buf.len();
                            buf.extend_from_slice(&chunk[..n.min(remaining)]);
                        }
                    }
                    Err(_) => break,
                }
            }
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let mut poll_ms: u64 = 1;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(GitError::TimedOut {
                        args: args.iter().map(|s| s.to_string()).collect(),
                        timeout_secs: timeout.as_secs(),
                    });
                }
                std::thread::sleep(Duration::from_millis(poll_ms));
                poll_ms = match poll_ms {
                    1 => 2,
                    2 => 5,
                    5 => 10,
                    _ => 20,
                };
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(GitError::Io(e.to_string()));
            }
        }
    };

    let (stdout, stdout_truncated) = stdout_handle.join().unwrap_or_default();
    let stderr_raw = stderr_handle.join().unwrap_or_default();
    let truncated = stderr_raw.len() >= MAX_STDERR_BYTES;
    let mut stderr = sanitize(&String::from_utf8_lossy(&stderr_raw));
    if truncated {
        stderr.push_str(" ...[stderr truncated]");
    }
    Ok(GitOutput {
        stdout,
        stderr,
        code: status.code(),
        success: status.success(),
        stdout_truncated,
    })
}

fn run_git(cwd: Option<&Path>, args: &[&str]) -> Result<GitOutput, GitError> {
    let read_only = is_read_only_git_cmd(args);
    run_git_with_options(cwd, args, DEFAULT_LOCAL_TIMEOUT, read_only)
}

fn is_read_only_git_cmd(args: &[&str]) -> bool {
    let mut i = 0;
    while i < args.len() && args[i].starts_with("--") && args[i] != "--version" {
        if args[i] == "--" {
            return false;
        }
        i += 1;
    }
    matches!(
        args.get(i).copied(),
        Some(
            "--version"
                | "status"
                | "rev-parse"
                | "symbolic-ref"
                | "ls-files"
                | "diff"
                | "diff-tree"
                | "log"
                | "config"
                | "hash-object"
                | "merge-base"
        )
    )
}

/// Require success, else map to `CommandFailed`.
fn checked(cwd: Option<&Path>, args: &[&str]) -> Result<GitOutput, GitError> {
    let out = run_git(cwd, args)?;
    if out.success {
        Ok(out)
    } else {
        Err(GitError::CommandFailed {
            args: args.iter().map(|s| s.to_string()).collect(),
            code: out.code,
            stderr: out.stderr,
        })
    }
}

/// Run a network Git command (e.g. `push`) with the longer network timeout.
pub fn run_git_network_checked(cwd: &Path, args: &[&str]) -> Result<GitOutput, GitError> {
    let out = run_git_with_options(Some(cwd), args, DEFAULT_NETWORK_TIMEOUT, false)?;
    if out.success {
        Ok(out)
    } else {
        Err(GitError::CommandFailed {
            args: args.iter().map(|s| s.to_string()).collect(),
            code: out.code,
            stderr: out.stderr,
        })
    }
}

/// Strip credentials from URLs, query parameters, and auth headers before a
/// string can reach a log or error surface (safety invariant §10).
/// Preserves line structure.
pub fn sanitize(s: &str) -> String {
    let mut lines = Vec::new();
    for line in s.split('\n') {
        let trimmed_line = line.trim_end_matches('\r');
        // Redact Authorization headers whole-value.
        if let Some(colon) = trimmed_line.find(':') {
            let key = trimmed_line[..colon].trim();
            if key.eq_ignore_ascii_case("authorization") {
                lines.push(format!("{}: <redacted>", &trimmed_line[..colon]));
                continue;
            }
        }
        let mut out = String::with_capacity(trimmed_line.len());
        let mut first = true;
        for token in trimmed_line.split(' ') {
            if !first {
                out.push(' ');
            }
            first = false;
            out.push_str(&sanitize_token(token));
        }
        lines.push(out);
    }
    lines.join("\n")
}

fn sanitize_token(token: &str) -> String {
    let mut cleaned = token.to_string();
    // 1. Redact scheme://userinfo@host — bound search to authority (before '/', '?', '#')
    //    and use rfind('@') so embedded '@' in usernames/tokens never leaks secrets.
    if let Some(scheme_end) = cleaned.find("://") {
        let after = &cleaned[scheme_end + 3..];
        let auth_end = after.find(['/', '?', '#']).unwrap_or(after.len());
        let authority = &after[..auth_end];
        if let Some(at) = authority.rfind('@') {
            let host_and_rest = &after[at + 1..];
            cleaned = format!("{}://<redacted>@{}", &cleaned[..scheme_end], host_and_rest);
        }
    }
    // 2. Redact sensitive query-string parameters.
    if let Some(q_idx) = cleaned.find('?') {
        let base = &cleaned[..q_idx + 1];
        let query = &cleaned[q_idx + 1..];
        let (query_part, frag_part) = match query.find('#') {
            Some(f) => (&query[..f], &query[f..]),
            None => (query, ""),
        };
        let redacted_params: Vec<String> = query_part
            .split('&')
            .map(|pair| {
                if let Some((k, _v)) = pair.split_once('=') {
                    let kl = k.to_ascii_lowercase();
                    if matches!(
                        kl.as_str(),
                        "token"
                            | "access_token"
                            | "private_token"
                            | "oauth_token"
                            | "password"
                            | "key"
                    ) {
                        return format!("{k}=<redacted>");
                    }
                }
                pair.to_string()
            })
            .collect();
        cleaned = format!("{base}{}{frag_part}", redacted_params.join("&"));
    }
    cleaned
}

/// True if the `git` executable is available.
pub fn check_git_installed() -> bool {
    run_git(None, &["--version"])
        .map(|o| o.success)
        .unwrap_or(false)
}

/// `git --version` string (e.g. "git version 2.54.0").
pub fn git_version() -> Result<String, GitError> {
    let out = checked(None, &["--version"])?;
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Configured Git identity (spec §24 onboarding). Missing values are `None`;
/// GitOutbox never modifies identity without explicit user action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
}

pub fn git_identity() -> Result<GitIdentity, GitError> {
    Ok(GitIdentity {
        name: config_value("user.name"),
        email: config_value("user.email"),
    })
}

/// Configured `init.defaultBranch` if set.
pub fn git_default_branch() -> Option<String> {
    config_value("init.defaultBranch")
}

/// Find the `git` executable on `PATH`, returning its full path if found.
pub fn git_executable_path() -> Option<String> {
    let path_var = std::env::var_os("PATH")?;
    #[cfg(windows)]
    let candidates = ["git.exe", "git"];
    #[cfg(not(windows))]
    let candidates = ["git"];

    for dir in std::env::split_paths(&path_var) {
        for name in candidates {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().to_string());
            }
        }
    }
    None
}

fn config_value(key: &str) -> Option<String> {
    let out = run_git(None, &["config", "--get", key]).ok()?;
    if out.success {
        let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if v.is_empty() {
            None
        } else {
            Some(v)
        }
    } else {
        None
    }
}

/// Result of inspecting a candidate repository directory.
#[derive(Debug, Clone)]
pub struct RepoInspection {
    pub path: PathBuf,
    pub current_branch: Option<String>,
    pub operation_in_progress: Option<String>,
}

/// Validate `path` is a directory inside a Git work tree and gather basics.
pub fn inspect_repository(path: &Path) -> Result<RepoInspection, GitError> {
    if !path.is_dir() {
        return Err(GitError::NotADirectory(path.display().to_string()));
    }
    let out = run_git(Some(path), &["rev-parse", "--is-inside-work-tree"])?;
    let inside = out.success && String::from_utf8_lossy(&out.stdout).trim() == "true";
    if !inside {
        return Err(GitError::NotAWorkTree(path.display().to_string()));
    }
    Ok(RepoInspection {
        path: path.to_path_buf(),
        current_branch: get_current_branch(path).ok(),
        operation_in_progress: is_operation_in_progress(path)?,
    })
}

/// Run `git <args>` in `cwd`, capturing stdout as a UTF-8 string.
pub fn run_git_output(cwd: &Path, args: &[&str]) -> Result<String, GitError> {
    let out = checked(Some(cwd), args)?;
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Run `git <args>` in `cwd`, returning the full output or error.
pub fn run_git_checked(cwd: &Path, args: &[&str]) -> Result<GitOutput, GitError> {
    checked(Some(cwd), args)
}

/// File info needed for fingerprint computation.
pub struct FileForFingerprint {
    pub path: String,
    pub change_type: String,
    pub original_path: Option<String>,
}

/// Current branch name via `symbolic-ref`, or an error if detached/unavailable.
pub fn get_current_branch(path: &Path) -> Result<String, GitError> {
    let out = checked(Some(path), &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if branch.is_empty() {
        Err(GitError::Io("Detached HEAD".into()))
    } else {
        Ok(branch)
    }
}

/// Detect an in-progress unsafe Git operation (spec §13). Checks both `--git-dir`
/// and `--git-common-dir` (for linked worktrees). GitOutbox must pause — never abort/resolve it.
pub fn is_operation_in_progress(path: &Path) -> Result<Option<String>, GitError> {
    let out = checked(Some(path), &["rev-parse", "--git-dir"])?;
    let git_dir_raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let git_dir = {
        let p = Path::new(&git_dir_raw);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            path.join(p)
        }
    };
    if let Some(op) = detect_operation(&git_dir) {
        return Ok(Some(op));
    }
    if let Ok(common_out) = checked(Some(path), &["rev-parse", "--git-common-dir"]) {
        let common_raw = String::from_utf8_lossy(&common_out.stdout)
            .trim()
            .to_string();
        let common_dir = {
            let p = Path::new(&common_raw);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                path.join(p)
            }
        };
        if common_dir != git_dir {
            return Ok(detect_operation(&common_dir));
        }
    }
    Ok(None)
}

/// Pure check against a git-dir layout (testable without a real repo).
pub fn detect_operation(git_dir: &Path) -> Option<String> {
    let checks: &[(&str, &str)] = &[
        ("rebase-merge", "rebase"),
        ("rebase-apply/applying", "am"),
        ("rebase-apply", "rebase"),
        ("REBASE_HEAD", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("AUTO_MERGE", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
        ("sequencer/todo", "sequencer"),
        ("sequencer/head", "sequencer"),
        ("BISECT_LOG", "bisect"),
        ("index.lock", "index.lock"),
    ];
    for (marker, name) in checks {
        if git_dir.join(marker).exists() {
            return Some((*name).to_string());
        }
    }
    None
}

/// Typed list of changes plus whether `HEAD` resolves to a commit (false on unborn repos),
/// obtained in a single `git status --porcelain=v2 --branch -z -uall -M` invocation.
pub fn get_status_with_head(path: &Path) -> Result<(Vec<Change>, bool), GitError> {
    let out = checked(
        Some(path),
        &["status", "--porcelain=v2", "--branch", "-z", "-uall", "-M"],
    )?;
    let (changes, has_head) = parse_status_with_head(&out.stdout);
    Ok((changes, has_head.unwrap_or(false)))
}

/// Typed list of changes via `git status --porcelain=v2 -z`.
pub fn get_status(path: &Path) -> Result<Vec<Change>, GitError> {
    // `-uall` lists individual untracked files, not collapsed directories, so
    // GitOutbox can offer whole-file selection (spec §7).
    // `-M` turns on Git-native rename detection for staged/recorded renames
    // (e.g. `git mv`, or a manually-moved-and-staged file): Git then reports a
    // single Renamed entry instead of delete+add. Note: a *purely unstaged*
    // manual move (deleted tracked file + untracked new file) is NOT paired as
    // a rename by `git status` without staging intent (`git add -N`), which
    // would mutate the index and is forbidden during inspection. Such moves are
    // represented accurately as Deleted + Untracked (see integration tests).
    let out = checked(
        Some(path),
        &["status", "--porcelain=v2", "-z", "-uall", "-M"],
    )?;
    Ok(parse_status(&out.stdout))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_is_installed_in_env() {
        // This crate's whole reason for existing is to talk to the Git CLI.
        assert!(check_git_installed());
    }

    #[test]
    fn version_reports_git() {
        let v = git_version().unwrap();
        assert!(v.starts_with("git version"), "got: {v}");
    }

    #[test]
    fn sanitize_redacts_credentials_in_url() {
        let s = sanitize("fatal: could not read https://user:secret@github.com/x/y.git");
        assert!(!s.contains("secret"), "leaked: {s}");
        assert!(s.contains("github.com/x/y.git"));
        assert!(s.contains("<redacted>"));
    }

    #[test]
    fn sanitize_redacts_multi_at_query_and_auth_header() {
        let s = sanitize(
            "https://user@corp:REAL_SECRET@github.com/org/repo.git?token=abc123&ok=1\nAuthorization: Bearer topsecret",
        );
        assert!(!s.contains("REAL_SECRET"), "leaked multi-@ token: {s}");
        assert!(!s.contains("abc123"), "leaked query token: {s}");
        assert!(!s.contains("topsecret"), "leaked bearer header: {s}");
        assert!(s.contains("ok=1"));
        assert!(s.contains('\n'), "must preserve newlines");

        let at_path = sanitize("https://github.com/@user/repo");
        assert_eq!(at_path, "https://github.com/@user/repo");
    }

    #[test]
    fn detect_operation_finds_extended_markers() {
        let dir = std::env::temp_dir().join(format!("gl-op-ext-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sequencer")).unwrap();
        assert_eq!(detect_operation(&dir), None);
        std::fs::write(dir.join("REBASE_HEAD"), b"x").unwrap();
        assert_eq!(detect_operation(&dir).as_deref(), Some("rebase"));
        std::fs::remove_file(dir.join("REBASE_HEAD")).unwrap();
        std::fs::write(dir.join("sequencer/todo"), b"pick x").unwrap();
        assert_eq!(detect_operation(&dir).as_deref(), Some("sequencer"));
        std::fs::remove_file(dir.join("sequencer/todo")).unwrap();
        std::fs::write(dir.join("index.lock"), b"").unwrap();
        assert_eq!(detect_operation(&dir).as_deref(), Some("index.lock"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn sanitize_leaves_plain_text() {
        assert_eq!(sanitize("hello world"), "hello world");
    }

    #[test]
    fn detect_operation_finds_markers() {
        let dir = std::env::temp_dir().join(format!("gl-op-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(detect_operation(&dir), None);
        std::fs::write(dir.join("MERGE_HEAD"), b"x").unwrap();
        assert_eq!(detect_operation(&dir).as_deref(), Some("merge"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn inspect_rejects_non_worktree() {
        let dir = std::env::temp_dir();
        let r = inspect_repository(&dir);
        // temp dir is (almost certainly) not a git work tree
        assert!(matches!(
            r,
            Err(GitError::NotAWorkTree(_)) | Err(GitError::CommandFailed { .. })
        ));
    }

    #[test]
    fn configure_no_window_preserves_git_output() {
        assert_eq!(CREATE_NO_WINDOW, 0x08000000);
        let mut cmd = Command::new("git");
        configure_no_window(&mut cmd);
        let out = cmd.arg("--version").output().expect("git --version");
        assert!(out.status.success());
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.to_lowercase().contains("git version"),
            "unexpected stdout: {stdout}"
        );
    }

    #[test]
    fn inspect_rejects_missing_dir() {
        let missing = std::env::temp_dir().join("gl-does-not-exist-xyz");
        assert!(matches!(
            inspect_repository(&missing),
            Err(GitError::NotADirectory(_))
        ));
    }
}
