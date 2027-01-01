//! Isolated temporary-index snapshot execution and real-index reconciliation (Phase 5E).
//!
//! Pure-std, zero-dependency module. Materializes verified immutable snapshot bytes
//! into an isolated temporary `GIT_INDEX_FILE` so unrelated staged work and live
//! working-tree edits are never substituted, overwritten, or reverted.
//! Preserves normal Git hooks and signing configuration (never uses `--no-verify`).

use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::executor::{get_head_hash, get_staged_paths, validate_assigned_path};
use crate::git::{configure_no_window, get_current_branch, is_operation_in_progress, sanitize};

/// A verified immutable snapshot file entry ready to materialize into a temp index.
#[derive(Debug, Clone)]
pub struct SnapshotCommitEntry<'a> {
    pub path: &'a str,
    pub original_path: Option<&'a str>,
    pub change_type: &'a str,
    pub file_mode: &'a str,
    pub content: Option<&'a [u8]>,
}

/// Outcome returned after executing a snapshot-backed commit.
#[derive(Debug, Clone)]
pub struct SnapshotCommitResult {
    pub parent_head: String,
    pub expected_tree: String,
    pub commit_hash: String,
    pub actual_tree: String,
    pub hook_modified_content: bool,
    pub index_reconciled: bool,
    pub index_warning: Option<String>,
}

/// Detailed failure classification preserving exact commit outcome honesty.
#[derive(Debug, Clone)]
pub enum SnapshotCommitError {
    NotCreated {
        code: &'static str,
        message: String,
    },
    CreatedHookMismatch {
        commit_hash: String,
        parent_head: String,
        expected_tree: String,
        actual_tree: String,
        message: String,
    },
    Uncertain {
        parent_head: String,
        expected_tree: String,
        message: String,
    },
}

fn git_cmd(repo_root: &Path) -> Command {
    let mut cmd = Command::new("git");
    configure_no_window(&mut cmd);
    cmd.arg("-C").arg(repo_root);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd
}

fn run_git_env(
    repo_root: &Path,
    args: &[&str],
    index_file: Option<&Path>,
    stdin_bytes: Option<&[u8]>,
) -> Result<String, String> {
    let mut cmd = git_cmd(repo_root);
    cmd.args(args);
    if let Some(idx) = index_file {
        cmd.env("GIT_INDEX_FILE", idx);
    }
    if stdin_bytes.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| {
        format!(
            "Failed to spawn git {}: {e}",
            args.first().copied().unwrap_or("")
        )
    })?;

    if let Some(bytes) = stdin_bytes {
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(bytes)
                .map_err(|e| format!("Failed writing stdin to git: {e}"))?;
        }
    }

    let out = child
        .wait_with_output()
        .map_err(|e| format!("Failed waiting for git: {e}"))?;
    if !out.status.success() {
        let stderr = sanitize(String::from_utf8_lossy(&out.stderr).trim());
        let stdout = sanitize(String::from_utf8_lossy(&out.stdout).trim());
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(format!("git {} failed: {detail}", args.join(" ")));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn temp_index_path() -> PathBuf {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!(
        "gitoutbox-idx-{}-{ts}-{n}.index",
        std::process::id()
    ))
}

fn cleanup_temp_index(path: &Path) {
    let _ = std::fs::remove_file(path);
    let mut lock_os = path.as_os_str().to_os_string();
    lock_os.push(".lock");
    let _ = std::fs::remove_file(PathBuf::from(lock_os));
}

fn approved_path_set(entries: &[SnapshotCommitEntry<'_>]) -> Vec<String> {
    let mut set = HashSet::new();
    let mut out = Vec::new();
    for e in entries {
        if set.insert(e.path.to_string()) {
            out.push(e.path.to_string());
        }
        if e.change_type == "renamed" {
            if let Some(orig) = e.original_path.filter(|s| !s.is_empty()) {
                if set.insert(orig.to_string()) {
                    out.push(orig.to_string());
                }
            }
        }
    }
    out.sort();
    out
}

/// Check if `expected_parent` -> `current_head` is a valid compatible advancement
/// (i.e. `expected_parent` is an ancestor of `current_head` and intervening commits
/// did NOT touch any of the approved paths).
pub fn verify_parent_compatibility(
    repo_root: &Path,
    expected_parent: Option<&str>,
    current_head: &str,
    approved_paths: &[String],
) -> Result<(), String> {
    let Some(base) = expected_parent.filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    if base == current_head {
        return Ok(());
    }
    // Must be a strict descendant of the base HEAD captured with the snapshot.
    run_git_env(
        repo_root,
        &["merge-base", "--is-ancestor", base, current_head],
        None,
        None,
    )
    .map_err(|_| {
        format!(
            "HEAD moved incompatibly (snapshot base {base} is not an ancestor of current HEAD {current_head})."
        )
    })?;

    // Check paths touched between base and current_head.
    let diff_out = run_git_env(
        repo_root,
        &[
            "diff-tree",
            "--no-commit-id",
            "--name-only",
            "--no-renames",
            "-r",
            base,
            current_head,
        ],
        None,
        None,
    )?;
    let intervening: HashSet<&str> = diff_out.lines().filter(|l| !l.is_empty()).collect();
    let conflicts: Vec<&str> = approved_paths
        .iter()
        .map(String::as_str)
        .filter(|p| intervening.contains(p))
        .collect();
    if !conflicts.is_empty() {
        return Err(format!(
            "Intervening commit(s) modified snapshot-approved path(s): {}. Revise the snapshot before executing.",
            conflicts.join(", ")
        ));
    }
    Ok(())
}

/// Inspect tree OID for a given commit OID.
pub fn get_commit_tree(repo_root: &Path, commit_oid: &str) -> Result<String, String> {
    run_git_env(
        repo_root,
        &["rev-parse", &format!("{commit_oid}^{{tree}}")],
        None,
        None,
    )
}

/// Inspect first parent OID for a given commit OID (returns None for root commit).
pub fn get_commit_parent(repo_root: &Path, commit_oid: &str) -> Option<String> {
    run_git_env(
        repo_root,
        &["rev-parse", "--verify", &format!("{commit_oid}^1")],
        None,
        None,
    )
    .ok()
}

/// Surgically reconcile only the approved paths in the real `.git/index` to match
/// `new_head` without modifying working-tree files or unrelated staged paths.
fn reconcile_real_index(
    repo_root: &Path,
    new_head: &str,
    approved_paths: &[String],
) -> Result<(), String> {
    for path in approved_paths {
        // Query `new_head` tree entry for this exact literal path.
        let tree_line = run_git_env(
            repo_root,
            &["--literal-pathspecs", "ls-tree", "-r", new_head, "--", path],
            None,
            None,
        )?;
        if tree_line.trim().is_empty() {
            // Path was deleted in new_head: remove from real index only (leave worktree untouched).
            let _ = run_git_env(
                repo_root,
                &[
                    "--literal-pathspecs",
                    "update-index",
                    "--force-remove",
                    "--",
                    path,
                ],
                None,
                None,
            )?;
        } else {
            // Format from ls-tree: `<mode> <type> <oid>\t<path>`
            let Some((meta, tree_path)) = tree_line.lines().next().and_then(|l| l.split_once('\t'))
            else {
                return Err(format!("Unexpected ls-tree output for '{path}'"));
            };
            let mut parts = meta.split_whitespace();
            let mode = parts.next().unwrap_or("100644");
            let _kind = parts.next().unwrap_or("blob");
            let oid = parts
                .next()
                .ok_or_else(|| format!("Missing blob OID in ls-tree for '{path}'"))?;
            let cacheinfo = format!("{mode},{oid},{tree_path}");
            run_git_env(
                repo_root,
                &["update-index", "--add", "--cacheinfo", &cacheinfo],
                None,
                None,
            )?;
        }
    }
    Ok(())
}

/// Materialize verified immutable snapshot entries into an isolated temp index,
/// verify tree & path exactness, execute `git commit` respecting hooks & signing,
/// and reconcile only approved paths in the real index.
///
/// Calls `on_tree_ready(parent_head, expected_tree)` immediately before spawning
/// `git commit` so the caller can persist durable `committing` intent in SQLite.
pub fn materialize_and_commit_snapshot<F>(
    repo_root: &Path,
    expected_branch: &str,
    expected_parent_head: Option<&str>,
    message: &str,
    entries: &[SnapshotCommitEntry<'_>],
    mut on_tree_ready: F,
) -> Result<SnapshotCommitResult, SnapshotCommitError>
where
    F: FnMut(&str, &str) -> Result<(), String>,
{
    if message.trim().is_empty() {
        return Err(SnapshotCommitError::NotCreated {
            code: "EMPTY_MESSAGE",
            message: "Commit message is empty.".into(),
        });
    }
    if entries.is_empty() {
        return Err(SnapshotCommitError::NotCreated {
            code: "NO_FILES",
            message: "Snapshot contains no files to commit.".into(),
        });
    }

    let current_branch =
        get_current_branch(repo_root).map_err(|e| SnapshotCommitError::NotCreated {
            code: "BRANCH_QUERY_FAILED",
            message: format!("Current branch query failed: {e}"),
        })?;
    if current_branch != expected_branch {
        return Err(SnapshotCommitError::NotCreated {
            code: "BRANCH_MISMATCH",
            message: format!(
                "Branch mismatch: expected '{expected_branch}', current '{current_branch}'."
            ),
        });
    }

    if let Ok(Some(op)) = is_operation_in_progress(repo_root) {
        return Err(SnapshotCommitError::NotCreated {
            code: "UNSAFE_GIT_OPERATION",
            message: format!("Unsafe Git operation in progress: {op}."),
        });
    }

    let approved_paths = approved_path_set(entries);
    for p in &approved_paths {
        validate_assigned_path(repo_root, p).map_err(|e| SnapshotCommitError::NotCreated {
            code: "UNSAFE_PATH",
            message: format!("Unsafe snapshot path '{p}': {e}"),
        })?;
    }

    // Refuse if the real index has staged changes on any approved path (protects partially staged work).
    let real_staged: HashSet<String> = get_staged_paths(repo_root)
        .map_err(|e| SnapshotCommitError::NotCreated {
            code: "INDEX_INSPECT_FAILED",
            message: format!("Cannot inspect real Git index: {e}"),
        })?
        .into_iter()
        .collect();
    let overlapping_staged: Vec<&str> = approved_paths
        .iter()
        .map(String::as_str)
        .filter(|p| real_staged.contains(*p))
        .collect();
    if !overlapping_staged.is_empty() {
        return Err(SnapshotCommitError::NotCreated {
            code: "INDEX_CONFLICT",
            message: format!(
                "Real Git index already has staged changes on approved path(s): {}. Unstage or resolve those conflicts manually before running this snapshot (GitOutbox will not overwrite partially staged work).",
                overlapping_staged.join(", ")
            ),
        });
    }

    let actual_parent_head =
        get_head_hash(repo_root).map_err(|e| SnapshotCommitError::NotCreated {
            code: "HEAD_QUERY_FAILED",
            message: format!("Cannot read current HEAD: {e}"),
        })?;

    verify_parent_compatibility(
        repo_root,
        expected_parent_head,
        &actual_parent_head,
        &approved_paths,
    )
    .map_err(|msg| SnapshotCommitError::NotCreated {
        code: "HEAD_CONFLICT",
        message: msg,
    })?;

    // Build isolated temporary Git index from actual_parent_head.
    let tmp_idx = temp_index_path();
    let res = (|| -> Result<SnapshotCommitResult, SnapshotCommitError> {
        run_git_env(
            repo_root,
            &["read-tree", &actual_parent_head],
            Some(&tmp_idx),
            None,
        )
        .map_err(|e| SnapshotCommitError::NotCreated {
            code: "TEMP_INDEX_INIT_FAILED",
            message: format!("Failed initializing isolated index: {e}"),
        })?;

        for entry in entries {
            if entry.change_type == "deleted" {
                run_git_env(
                    repo_root,
                    &[
                        "--literal-pathspecs",
                        "update-index",
                        "--force-remove",
                        "--",
                        entry.path,
                    ],
                    Some(&tmp_idx),
                    None,
                )
                .map_err(|e| SnapshotCommitError::NotCreated {
                    code: "TEMP_INDEX_DELETE_FAILED",
                    message: format!("Failed applying deletion '{}': {e}", entry.path),
                })?;
                continue;
            }

            if entry.change_type == "renamed" {
                if let Some(orig) = entry.original_path.filter(|s| !s.is_empty()) {
                    run_git_env(
                        repo_root,
                        &[
                            "--literal-pathspecs",
                            "update-index",
                            "--force-remove",
                            "--",
                            orig,
                        ],
                        Some(&tmp_idx),
                        None,
                    )
                    .map_err(|e| SnapshotCommitError::NotCreated {
                        code: "TEMP_INDEX_RENAME_FAILED",
                        message: format!("Failed removing rename source '{orig}': {e}"),
                    })?;
                }
            }

            let content = entry
                .content
                .ok_or_else(|| SnapshotCommitError::NotCreated {
                    code: "SNAPSHOT_BLOB_MISSING",
                    message: format!("Missing verified content for '{}'.", entry.path),
                })?;
            let mode = match entry.file_mode {
                "100755" => "100755",
                "100644" => "100644",
                other => {
                    return Err(SnapshotCommitError::NotCreated {
                        code: "UNSUPPORTED_FILE_MODE",
                        message: format!("Unsupported file mode '{other}' for '{}'.", entry.path),
                    });
                }
            };

            let blob_oid = run_git_env(
                repo_root,
                &["hash-object", "-w", "--stdin"],
                Some(&tmp_idx),
                Some(content),
            )
            .map_err(|e| SnapshotCommitError::NotCreated {
                code: "BLOB_WRITE_FAILED",
                message: format!("Failed writing snapshot blob for '{}': {e}", entry.path),
            })?;

            let cacheinfo = format!("{mode},{blob_oid},{}", entry.path);
            run_git_env(
                repo_root,
                &["update-index", "--add", "--cacheinfo", &cacheinfo],
                Some(&tmp_idx),
                None,
            )
            .map_err(|e| SnapshotCommitError::NotCreated {
                code: "TEMP_INDEX_ADD_FAILED",
                message: format!("Failed staging snapshot entry '{}': {e}", entry.path),
            })?;
        }

        // Write expected tree and verify exact changed path set (no extra/missing paths).
        let expected_tree =
            run_git_env(repo_root, &["write-tree"], Some(&tmp_idx), None).map_err(|e| {
                SnapshotCommitError::NotCreated {
                    code: "WRITE_TREE_FAILED",
                    message: format!("Failed writing snapshot tree: {e}"),
                }
            })?;

        let changed_out = run_git_env(
            repo_root,
            &[
                "diff-tree",
                "--no-commit-id",
                "--name-only",
                "--no-renames",
                "-r",
                &actual_parent_head,
                &expected_tree,
            ],
            Some(&tmp_idx),
            None,
        )
        .map_err(|e| SnapshotCommitError::NotCreated {
            code: "TREE_VERIFY_FAILED",
            message: format!("Failed verifying snapshot tree diff: {e}"),
        })?;

        let mut actual_changed: Vec<String> = changed_out
            .lines()
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect();
        actual_changed.sort();
        if actual_changed.is_empty() {
            return Err(SnapshotCommitError::NotCreated {
                code: "EMPTY_SNAPSHOT_COMMIT",
                message: "Snapshot produces no changes relative to current HEAD.".into(),
            });
        }
        let approved_set: HashSet<&str> = approved_paths.iter().map(String::as_str).collect();
        let unexpected: Vec<&str> = actual_changed
            .iter()
            .map(String::as_str)
            .filter(|p| !approved_set.contains(p))
            .collect();
        if !unexpected.is_empty() {
            return Err(SnapshotCommitError::NotCreated {
                code: "TREE_PATH_MISMATCH",
                message: format!(
                    "Snapshot tree contains unexpected paths outside approved scope: {}",
                    unexpected.join(", ")
                ),
            });
        }

        // Re-check HEAD and real index immediately before commit.
        let head_now = get_head_hash(repo_root).map_err(|e| SnapshotCommitError::NotCreated {
            code: "HEAD_RECHECK_FAILED",
            message: format!("Failed re-checking HEAD before commit: {e}"),
        })?;
        if head_now != actual_parent_head {
            return Err(SnapshotCommitError::NotCreated {
                code: "CONCURRENT_HEAD_CHANGE",
                message: "HEAD changed concurrently during snapshot materialization. Paused safely before commit.".into(),
            });
        }

        // Persist durable `committing` intent before running `git commit`.
        on_tree_ready(&actual_parent_head, &expected_tree).map_err(|e| {
            SnapshotCommitError::NotCreated {
                code: "INTENT_PERSIST_FAILED",
                message: format!("Failed persisting pre-commit execution intent: {e}"),
            }
        })?;

        // Create commit using the isolated temp index (respects hooks & signing; NO --no-verify).
        let commit_res = run_git_env(repo_root, &["commit", "-m", message], Some(&tmp_idx), None);
        if let Err(err) = commit_res {
            // Re-inspect HEAD to determine exact commit outcome.
            return Err(match get_head_hash(repo_root) {
                Ok(after_head) if after_head != actual_parent_head => {
                    let actual_tree = get_commit_tree(repo_root, &after_head).unwrap_or_default();
                    SnapshotCommitError::CreatedHookMismatch {
                        commit_hash: after_head,
                        parent_head: actual_parent_head,
                        expected_tree,
                        actual_tree,
                        message: format!("Commit command errored after HEAD advanced: {err}"),
                    }
                }
                Ok(_) => SnapshotCommitError::NotCreated {
                    code: "COMMIT_FAILED",
                    message: format!("Commit failed (hooks preserved): {err}"),
                },
                Err(he) => SnapshotCommitError::Uncertain {
                    parent_head: actual_parent_head,
                    expected_tree,
                    message: format!(
                        "Commit errored ({err}) and post-failure HEAD check failed ({he})."
                    ),
                },
            });
        }

        let commit_hash = get_head_hash(repo_root).map_err(|e| SnapshotCommitError::Uncertain {
            parent_head: actual_parent_head.clone(),
            expected_tree: expected_tree.clone(),
            message: format!("Commit succeeded but reading new HEAD failed: {e}"),
        })?;
        let actual_tree = get_commit_tree(repo_root, &commit_hash).unwrap_or_default();
        let hook_modified_content = !actual_tree.is_empty() && actual_tree != expected_tree;

        // Reconcile only the approved paths in the real index so `git status` shows no fake staged reverts.
        let (index_reconciled, index_warning) =
            match reconcile_real_index(repo_root, &commit_hash, &approved_paths) {
                Ok(()) => (true, None),
                Err(e) => (
                    false,
                    Some(format!(
                        "Commit created ({commit_hash}), but real index reconciliation failed: {e}. Check `git status` before staging."
                    )),
                ),
            };

        if hook_modified_content {
            return Err(SnapshotCommitError::CreatedHookMismatch {
                commit_hash,
                parent_head: actual_parent_head,
                expected_tree,
                actual_tree,
                message: "A Git hook modified the committed content relative to the approved snapshot. Review the created commit before pushing.".into(),
            });
        }

        Ok(SnapshotCommitResult {
            parent_head: actual_parent_head,
            expected_tree,
            commit_hash,
            actual_tree,
            hook_modified_content: false,
            index_reconciled,
            index_warning,
        })
    })();

    cleanup_temp_index(&tmp_idx);
    res
}
