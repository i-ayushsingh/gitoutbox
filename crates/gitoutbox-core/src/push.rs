//! Explicit-OID push safety, outgoing commit disclosure, and remote verification (Phase 5F).
//!
//! Pure-std, zero-dependency module. Never force-pushes, never writes credentials,
//! sanitizes all remote URLs and error messages, and distinguishes confirmed success,
//! confirmed rejection, confirmed pre-send failure, and unknown remote outcomes.

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::git::{configure_no_window, sanitize};

const PUSH_TIMEOUT: Duration = Duration::from_secs(60);
const LS_REMOTE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteInfo {
    pub name: String,
    pub sanitized_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalCommitSummary {
    pub oid: String,
    pub short_oid: String,
    pub author: String,
    pub subject: String,
    pub committed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutgoingCommitsInfo {
    pub remote_name: String,
    pub target_branch: String,
    pub target_commit_oid: String,
    pub remote_tip_oid: Option<String>,
    pub commits: Vec<LocalCommitSummary>,
    pub earlier_commits_included: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PushOutcome {
    ConfirmedSuccess { detail: String },
    ConfirmedPreSendFailure { code: &'static str, detail: String },
    ConfirmedRejection { code: &'static str, detail: String },
    UnknownOutcome { code: &'static str, detail: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteVerification {
    ConfirmedPresent {
        remote_tip_oid: String,
        exact_match: bool,
        detail: String,
    },
    Unconfirmed {
        remote_tip_oid: Option<String>,
        detail: String,
    },
}

fn run_git_timeout(
    repo_root: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<(Option<i32>, String, String), String> {
    let mut cmd = Command::new("git");
    configure_no_window(&mut cmd);
    cmd.arg("-C").arg(repo_root).args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("LC_ALL", "C");
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed spawning git: {e}"))?;

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut stdout = Vec::new();
                let mut stderr = Vec::new();
                if let Some(mut o) = child.stdout.take() {
                    let _ = o.read_to_end(&mut stdout);
                }
                if let Some(mut e) = child.stderr.take() {
                    let _ = e.read_to_end(&mut stderr);
                }
                return Ok((
                    status.code(),
                    String::from_utf8_lossy(&stdout).trim().to_string(),
                    sanitize(String::from_utf8_lossy(&stderr).trim()),
                ));
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("TIMEOUT".to_string());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(format!("Failed polling git process: {e}"));
            }
        }
    }
}

fn run_git_readonly_timeout(
    repo_root: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<(Option<i32>, String, String), String> {
    let mut full_args = Vec::with_capacity(args.len() + 6);
    full_args.extend_from_slice(&[
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.pager=cat",
        "-c",
        "diff.external=",
    ]);
    full_args.extend_from_slice(args);
    run_git_timeout(repo_root, &full_args, timeout)
}

/// Sanitize a Git remote URL by stripping embedded userinfo and query secrets.
pub fn sanitize_remote_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(scheme_idx) = trimmed.find("://") {
        let scheme = &trimmed[..scheme_idx + 3];
        let rest = &trimmed[scheme_idx + 3..];
        let without_auth = if let Some(at_idx) = rest.find('@') {
            if rest[..at_idx].contains('/') {
                rest
            } else {
                &rest[at_idx + 1..]
            }
        } else {
            rest
        };
        let without_query = without_auth.split('?').next().unwrap_or(without_auth);
        return sanitize(&format!("{scheme}{without_query}"));
    }
    sanitize(trimmed)
}

/// Validate a Git remote name or branch name against option injection and empty values.
pub fn validate_ref_arg(value: &str, label: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(format!("{label} cannot be empty."));
    }
    if value.starts_with('-') {
        return Err(format!("Invalid {label}: cannot start with '-'."));
    }
    if value.contains('\0') || value.contains("..") || value.contains(' ') {
        return Err(format!("Invalid {label}: '{value}'."));
    }
    Ok(())
}

/// List configured Git remotes with sanitized URLs.
pub fn list_remotes(repo_root: &Path) -> Result<Vec<RemoteInfo>, String> {
    let (code, stdout, stderr) =
        run_git_readonly_timeout(repo_root, &["remote"], Duration::from_secs(10))?;
    if code != Some(0) {
        return Err(format!("Failed listing remotes: {stderr}"));
    }
    let mut remotes = Vec::new();
    for name in stdout.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let url_out = run_git_readonly_timeout(
            repo_root,
            &["remote", "get-url", "--", name],
            Duration::from_secs(10),
        );
        let url = match url_out {
            Ok((Some(0), u, _)) => sanitize_remote_url(&u),
            _ => String::new(),
        };
        remotes.push(RemoteInfo {
            name: name.to_string(),
            sanitized_url: url,
        });
    }
    Ok(remotes)
}

/// List recent local commits reachable from HEAD or `branch` for existing-commit push scheduling.
pub fn list_local_commits(
    repo_root: &Path,
    branch: Option<&str>,
    limit: usize,
) -> Result<Vec<LocalCommitSummary>, String> {
    let max_n = limit.clamp(1, 200).to_string();
    let rev = branch.filter(|s| !s.trim().is_empty()).unwrap_or("HEAD");
    validate_ref_arg(rev, "branch")?;
    let (code, stdout, stderr) = run_git_readonly_timeout(
        repo_root,
        &[
            "log",
            rev,
            "-n",
            &max_n,
            "--format=%H%x1f%h%x1f%an%x1f%s%x1f%ct",
        ],
        Duration::from_secs(15),
    )?;
    if code != Some(0) {
        return Err(format!("Failed reading local commits: {stderr}"));
    }
    let mut commits = Vec::new();
    for line in stdout.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.splitn(5, '\x1f');
        let oid = parts.next().unwrap_or("").to_string();
        let short_oid = parts.next().unwrap_or("").to_string();
        let author = parts.next().unwrap_or("").to_string();
        let subject = parts.next().unwrap_or("").to_string();
        let committed_at = parts
            .next()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        if !oid.is_empty() {
            commits.push(LocalCommitSummary {
                oid,
                short_oid,
                author,
                subject,
                committed_at,
            });
        }
    }
    Ok(commits)
}

fn query_remote_tip(
    repo_root: &Path,
    remote_name: &str,
    target_branch: &str,
) -> Result<Option<String>, String> {
    let refspec = format!("refs/heads/{target_branch}");
    let (code, stdout, stderr) = run_git_readonly_timeout(
        repo_root,
        &["ls-remote", "--heads", "--", remote_name, &refspec],
        LS_REMOTE_TIMEOUT,
    )?;
    if code != Some(0) {
        return Err(format!("Remote query failed: {stderr}"));
    }
    let oid = stdout
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().next())
        .map(str::to_string);
    Ok(oid)
}

/// Inspect outgoing commits that would be pushed by pushing `commit_oid` to `remote_name/target_branch`.
/// Discloses when earlier unpushed commits will also be sent.
pub fn inspect_outgoing_commits(
    repo_root: &Path,
    remote_name: &str,
    target_branch: &str,
    target_commit_oid: &str,
) -> Result<OutgoingCommitsInfo, String> {
    validate_ref_arg(remote_name, "remote")?;
    validate_ref_arg(target_branch, "branch")?;
    validate_ref_arg(target_commit_oid, "commit OID")?;

    // Prefer live ls-remote tip; fall back to local tracking ref if offline.
    let (remote_tip_oid, offline_note) = match query_remote_tip(
        repo_root,
        remote_name,
        target_branch,
    ) {
        Ok(tip) => (tip, None),
        Err(e) => {
            let tracking = format!("refs/remotes/{remote_name}/{target_branch}");
            let local_tip = run_git_readonly_timeout(
                repo_root,
                &["rev-parse", "--verify", &tracking],
                Duration::from_secs(5),
            )
            .ok()
            .and_then(|(c, out, _)| {
                if c == Some(0) && !out.is_empty() {
                    Some(out)
                } else {
                    None
                }
            });
            (
                local_tip,
                Some(format!("Remote tip could not be queried live ({e}); using local tracking ref if available.")),
            )
        }
    };

    let range_spec = match remote_tip_oid.as_deref() {
        Some(tip) => format!("{tip}..{target_commit_oid}"),
        None => target_commit_oid.to_string(),
    };

    let (code, stdout, stderr) = run_git_readonly_timeout(
        repo_root,
        &[
            "log",
            &range_spec,
            "--format=%H%x1f%h%x1f%an%x1f%s%x1f%ct",
            "-n",
            "100",
        ],
        Duration::from_secs(15),
    )?;
    if code != Some(0) {
        return Err(format!("Failed computing outgoing commits: {stderr}"));
    }

    let mut commits = Vec::new();
    for line in stdout.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.splitn(5, '\x1f');
        let oid = parts.next().unwrap_or("").to_string();
        let short_oid = parts.next().unwrap_or("").to_string();
        let author = parts.next().unwrap_or("").to_string();
        let subject = parts.next().unwrap_or("").to_string();
        let committed_at = parts
            .next()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        if !oid.is_empty() {
            commits.push(LocalCommitSummary {
                oid,
                short_oid,
                author,
                subject,
                committed_at,
            });
        }
    }

    let earlier_commits_included = commits.len() > 1;
    let note = if earlier_commits_included {
        Some(format!(
            "Pushing {} will also publish {} earlier unpushed commit(s) on '{target_branch}'.",
            &target_commit_oid[..target_commit_oid.len().min(7)],
            commits.len() - 1
        ))
    } else {
        offline_note
    };

    Ok(OutgoingCommitsInfo {
        remote_name: remote_name.to_string(),
        target_branch: target_branch.to_string(),
        target_commit_oid: target_commit_oid.to_string(),
        remote_tip_oid,
        commits,
        earlier_commits_included,
        note,
    })
}

/// Push an explicit commit OID to `refs/heads/<target_branch>` on `remote_name`.
/// Never force-pushes; never pushes newer commits past `commit_oid`.
pub fn push_explicit_commit_oid(
    repo_root: &Path,
    remote_name: &str,
    target_branch: &str,
    commit_oid: &str,
) -> PushOutcome {
    if let Err(e) = validate_ref_arg(remote_name, "remote") {
        return PushOutcome::ConfirmedPreSendFailure {
            code: "INVALID_REMOTE",
            detail: e,
        };
    }
    if let Err(e) = validate_ref_arg(target_branch, "branch") {
        return PushOutcome::ConfirmedPreSendFailure {
            code: "INVALID_BRANCH",
            detail: e,
        };
    }
    if let Err(e) = validate_ref_arg(commit_oid, "commit OID") {
        return PushOutcome::ConfirmedPreSendFailure {
            code: "INVALID_COMMIT_OID",
            detail: e,
        };
    }

    // Verify commit exists locally and is a commit object.
    match run_git_timeout(
        repo_root,
        &["cat-file", "-t", commit_oid],
        Duration::from_secs(10),
    ) {
        Ok((Some(0), obj_type, _)) if obj_type == "commit" => {}
        _ => {
            return PushOutcome::ConfirmedPreSendFailure {
                code: "COMMIT_NOT_FOUND",
                detail: format!("Approved commit '{commit_oid}' does not exist locally."),
            };
        }
    }

    // Verify remote exists in local Git config.
    match run_git_timeout(
        repo_root,
        &["remote", "get-url", "--", remote_name],
        Duration::from_secs(10),
    ) {
        Ok((Some(0), _, _)) => {}
        _ => {
            return PushOutcome::ConfirmedPreSendFailure {
                code: "REMOTE_NOT_CONFIGURED",
                detail: format!("Remote '{remote_name}' is not configured in this repository."),
            };
        }
    }

    let refspec = format!("{commit_oid}:refs/heads/{target_branch}");
    match run_git_timeout(
        repo_root,
        &["push", "--", remote_name, &refspec],
        PUSH_TIMEOUT,
    ) {
        Ok((Some(0), stdout, stderr)) => {
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            PushOutcome::ConfirmedSuccess { detail }
        }
        Ok((Some(_), stdout, stderr)) => {
            let combined = format!("{stderr} {stdout}").trim().to_string();
            let lower = combined.to_ascii_lowercase();
            // Classify unambiguous rejections vs uncertain transport interruptions.
            if lower.contains("timeout")
                || lower.contains("timed out")
                || lower.contains("connection reset")
                || lower.contains("broken pipe")
                || lower.contains("unexpected disconnect")
                || lower.contains("early eof")
            {
                PushOutcome::UnknownOutcome {
                    code: "PUSH_TRANSPORT_UNCERTAIN",
                    detail: format!(
                        "Push connection ended ambiguously ({combined}). Remote may or may not have received commit {commit_oid}."
                    ),
                }
            } else if lower.contains("non-fast-forward")
                || lower.contains("rejected")
                || lower.contains("fetch first")
                || lower.contains("permission")
                || lower.contains("authentication failed")
                || lower.contains("denied")
                || lower.contains("protected branch")
                || lower.contains("pre-receive hook")
            {
                PushOutcome::ConfirmedRejection {
                    code: "PUSH_REJECTED",
                    detail: format!("Remote rejected push: {combined}"),
                }
            } else if lower.contains("could not resolve host")
                || lower.contains("unable to access")
                || lower.contains("does not appear to be a git repository")
                || lower.contains("repository not found")
            {
                PushOutcome::ConfirmedPreSendFailure {
                    code: "PUSH_PRE_SEND_FAILED",
                    detail: format!("Push failed before transfer: {combined}"),
                }
            } else {
                PushOutcome::UnknownOutcome {
                    code: "PUSH_OUTCOME_UNKNOWN",
                    detail: format!(
                        "Push exited with an unrecognized error ({combined}). Verify remote state before retrying."
                    ),
                }
            }
        }
        Ok((None, _, _)) => PushOutcome::UnknownOutcome {
            code: "PUSH_TERMINATED",
            detail: "Push process terminated by signal; remote outcome is unknown.".to_string(),
        },
        Err(ref e) if e == "TIMEOUT" => PushOutcome::UnknownOutcome {
            code: "PUSH_TIMEOUT",
            detail: format!(
                "Push timed out after {}s; remote outcome is unknown. Run Check remote before retrying.",
                PUSH_TIMEOUT.as_secs()
            ),
        },
        Err(e) => PushOutcome::ConfirmedPreSendFailure {
            code: "PUSH_SPAWN_FAILED",
            detail: format!("Failed starting git push: {e}"),
        },
    }
}

/// Read-only verification of whether `expected_oid` is present on `remote_name/target_branch`.
/// Note: an unequal remote tip alone NEVER proves push failure.
pub fn verify_remote_commit_status(
    repo_root: &Path,
    remote_name: &str,
    target_branch: &str,
    expected_oid: &str,
) -> RemoteVerification {
    let tip = match query_remote_tip(repo_root, remote_name, target_branch) {
        Ok(Some(t)) => t,
        Ok(None) => {
            return RemoteVerification::Unconfirmed {
                remote_tip_oid: None,
                detail: format!(
                    "Branch '{target_branch}' does not exist on remote '{remote_name}' yet."
                ),
            };
        }
        Err(e) => {
            return RemoteVerification::Unconfirmed {
                remote_tip_oid: None,
                detail: format!("Could not contact remote '{remote_name}': {e}"),
            };
        }
    };

    if tip.eq_ignore_ascii_case(expected_oid) {
        return RemoteVerification::ConfirmedPresent {
            remote_tip_oid: tip,
            exact_match: true,
            detail: "Remote branch tip matches the approved commit OID exactly.".to_string(),
        };
    }

    // Check if expected_oid is a proven ancestor of the remote tip (requires local object).
    if let Ok((Some(0), _, _)) = run_git_readonly_timeout(
        repo_root,
        &["merge-base", "--is-ancestor", expected_oid, &tip],
        Duration::from_secs(10),
    ) {
        return RemoteVerification::ConfirmedPresent {
            remote_tip_oid: tip,
            exact_match: false,
            detail: "Approved commit is a confirmed ancestor of the current remote branch tip."
                .to_string(),
        };
    }

    RemoteVerification::Unconfirmed {
        remote_tip_oid: Some(tip),
        detail: "Remote branch tip differs from the approved commit OID and ancestry could not be proven locally. An unequal tip alone does not confirm failure; fetch/inspect before retrying."
            .to_string(),
    }
}
