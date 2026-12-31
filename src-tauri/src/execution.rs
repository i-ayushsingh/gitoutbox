//! Shared Phase 4 execution orchestration.
//!
//! This module is deliberately independent of Tauri's `State` wrapper so the
//! backend integration suite can exercise the same path used by IPC commands.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::db::{Db, NewExecutionAttempt, QueueItem, QueueItemContext};
use crate::snapshot_store::SnapshotStore;
use crate::ExecutionLocks;
use gitoutbox_core::{executor, git as core_git, snapshot_exec};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Operation {
    Commit,
    PushOnly,
}

struct Preflight {
    context: QueueItemContext,
    repo_root: PathBuf,
    assigned_paths: Vec<String>,
}

fn mode_for(item: &QueueItem, db: &Db) -> String {
    if item.execution_mode == "commit" {
        db.get_execution_mode()
    } else {
        item.execution_mode.clone()
    }
}

fn requires_push(mode: &str) -> bool {
    matches!(mode, "commit_and_push" | "push_at_end" | "push")
}

fn identity_path(context: &QueueItemContext, supplied: &str) -> Result<PathBuf, String> {
    let persisted = std::fs::canonicalize(&context.repository.path)
        .map_err(|e| format!("Persisted repository is unavailable: {e}"))?;
    let supplied = std::fs::canonicalize(supplied)
        .map_err(|e| format!("Supplied repository is unavailable: {e}"))?;
    if persisted != supplied {
        return Err(format!(
            "Repository identity mismatch: queue targets '{}', supplied '{}'",
            persisted.display(),
            supplied.display()
        ));
    }
    Ok(supplied)
}

fn event(db: &Db, repo_id: i64, item_id: Option<i64>, kind: &str, message: &str) {
    let _ = db.add_activity_event("info", Some(repo_id), item_id, kind, message, None);
}

fn error_event(db: &Db, repo_id: i64, item_id: Option<i64>, kind: &str, message: &str) {
    let _ = db.add_activity_event("error", Some(repo_id), item_id, kind, message, None);
}

enum CommitFailure {
    /// Confirmed that no commit was created.
    NotCreated(String),
    /// Confirmed that a commit was created (e.g. post-commit persistence or hook error).
    Created { hash: String, reason: String },
    /// Could not determine whether a commit was created (fail closed, never claim "no").
    Uncertain(String),
}

fn paused_error<T>(
    db: &Db,
    repo_id: i64,
    item_id: i64,
    kind: &str,
    reason: String,
) -> Result<T, String> {
    let message = format!("{reason} Commit created: no. Pushed: no. GitOutbox paused the item. Review the repository state and retry after resolving the issue.");
    if let Err(e) = db.pause_execution(item_id, &message) {
        let combined = format!("{message} (Additionally failed to persist Paused state: {e})");
        error_event(db, repo_id, Some(item_id), kind, &combined);
        return Err(combined);
    }
    error_event(db, repo_id, Some(item_id), kind, &message);
    Err(message)
}

fn paused_commit_failure<T>(
    db: &Db,
    repo_id: i64,
    item_id: i64,
    failure: CommitFailure,
) -> Result<T, String> {
    let message = match failure {
        CommitFailure::NotCreated(reason) => {
            return paused_error(db, repo_id, item_id, "execution_failed", reason);
        }
        CommitFailure::Created { hash, reason } => format!(
            "{reason} Commit created: yes ({hash}). Pushed: no. GitOutbox paused the item to prevent duplicate commits. Review the repository state before retrying."
        ),
        CommitFailure::Uncertain(reason) => format!(
            "{reason} Commit created: unknown (manual verification required). Pushed: unknown. GitOutbox paused the item to prevent duplicate commits. Inspect HEAD before retrying."
        ),
    };
    if let Err(e) = db.pause_execution(item_id, &message) {
        let combined = format!("{message} (Additionally failed to persist Paused state: {e})");
        error_event(db, repo_id, Some(item_id), "execution_failed", &combined);
        return Err(combined);
    }
    error_event(db, repo_id, Some(item_id), "execution_failed", &message);
    Err(message)
}

fn preflight(
    db: &Db,
    context: QueueItemContext,
    supplied_path: &str,
    operation: Operation,
) -> Result<Preflight, String> {
    let repo_root = identity_path(&context, supplied_path)?;
    let item = &context.item;
    let executable = match operation {
        Operation::Commit => matches!(item.status.as_str(), "Scheduled" | "Paused" | "Running"),
        Operation::PushOnly => matches!(item.status.as_str(), "PushPending" | "Paused"),
    };
    if !executable {
        return Err(format!(
            "Item {} is not executable for this operation (status: {})",
            item.id, item.status
        ));
    }
    if item.commit_message.trim().is_empty() {
        return Err("Commit message is empty".into());
    }
    if item.files.is_empty() {
        return Err("No assigned files".into());
    }
    core_git::inspect_repository(&repo_root)
        .map_err(|e| format!("Repository validation failed: {e}"))?;
    let current_branch = core_git::get_current_branch(&repo_root)
        .map_err(|e| format!("Current branch query failed: {e}"))?;
    if current_branch != item.target_branch {
        return Err(format!(
            "Branch mismatch: expected '{}', current '{}'",
            item.target_branch, current_branch
        ));
    }
    let unsafe_operation = core_git::is_operation_in_progress(&repo_root)
        .map_err(|e| format!("Unsafe-operation inspection failed: {e}"))?;
    if let Some(operation) = unsafe_operation {
        return Err(format!("Unsafe Git operation in progress: {operation}"));
    }

    let details: Vec<core_git::FileForFingerprint> = item
        .files
        .iter()
        .map(|file| core_git::FileForFingerprint {
            path: file.path.clone(),
            change_type: file.change_type.clone(),
            original_path: file.original_path.clone(),
        })
        .collect();
    let assigned_paths = executor::expected_index_paths(&details);
    executor::validate_all_paths(&repo_root, &assigned_paths)
        .map_err(|e| format!("Path validation failed: {e}"))?;

    if operation == Operation::Commit {
        // Snapshot-backed drafts execute via execute_snapshot_item (isolated temp index).
        if let Ok(Some(snap_id)) = db.get_queue_item_snapshot_id(item.id) {
            return Err(format!(
                "SNAPSHOT_STORE_REQUIRED: Item {} is protected by immutable snapshot #{snap_id}. Use isolated snapshot execution (never live working-tree fallback).",
                item.id
            ));
        }
        let expected = db
            .get_item_fingerprints(item.id)
            .map_err(|e| format!("Fingerprint state query failed: {e}"))?;
        if expected.len() != item.files.len() || expected.iter().any(Option::is_none) {
            return Err("MISSING_EXPECTED_FINGERPRINT: every assigned file must have a scheduling-time fingerprint".into());
        }
        executor::validate_fingerprints(&repo_root, &details, &expected)
            .map_err(|e| format!("Fingerprint validation failed: {e}"))?;

        let status = core_git::get_status(&repo_root)
            .map_err(|e| format!("Git status query failed: {e}"))?;
        let changed: HashSet<String> = status
            .into_iter()
            .flat_map(|change| [Some(change.path), change.original_path])
            .flatten()
            .collect();
        if assigned_paths.iter().any(|path| !changed.contains(path)) {
            return Err("Assigned file has no current Git change".into());
        }
        executor::check_pre_staged_strict(&repo_root, &assigned_paths)?;
    } else if let Some(hash) = item.commit_hash.as_deref().filter(|h| !h.is_empty()) {
        // Push-only retry must not depend on subsequent working-tree edits,
        // but must verify the persisted commit is still reachable from HEAD.
        core_git::run_git_checked(&repo_root, &["merge-base", "--is-ancestor", hash, "HEAD"])
            .map_err(|_| format!("Persisted commit {hash} is not an ancestor of HEAD"))?;
    }
    Ok(Preflight {
        context,
        repo_root,
        assigned_paths,
    })
}

fn stage_and_commit(db: &Db, preflight: &Preflight) -> Result<String, CommitFailure> {
    let repo_id = preflight.context.repository.id;
    let item_id = preflight.context.item.id;
    // Snapshot which assigned paths were already staged before we call `git add`
    // so rollback on verification failure never unstages user pre-staged work.
    let pre_staged: HashSet<String> = executor::get_staged_paths(&preflight.repo_root)
        .map_err(|e| {
            CommitFailure::NotCreated(format!("Cannot inspect index before staging: {e}"))
        })?
        .into_iter()
        .collect();
    let newly_staged_candidates: Vec<String> = preflight
        .assigned_paths
        .iter()
        .filter(|p| !pre_staged.contains(*p))
        .cloned()
        .collect();

    event(
        db,
        repo_id,
        Some(item_id),
        "staging_started",
        "Staging assigned paths",
    );
    executor::stage_assigned_paths(&preflight.repo_root, &preflight.assigned_paths)
        .map_err(|e| CommitFailure::NotCreated(format!("Staging failed: {e}")))?;

    if let Err(e) = executor::verify_staged_paths(&preflight.repo_root, &preflight.assigned_paths) {
        let rollback_note = if newly_staged_candidates.is_empty() {
            String::new()
        } else {
            match executor::unstage_paths(&preflight.repo_root, &newly_staged_candidates) {
                Ok(()) => String::new(),
                Err(re) => format!(" (rollback unstage failed: {re})"),
            }
        };
        return Err(CommitFailure::NotCreated(format!(
            "Staged path verification failed: {e}{rollback_note}"
        )));
    }

    // Check fingerprints on staged contents before committing (TOCTOU protection)
    let expected = db
        .get_item_fingerprints(item_id)
        .map_err(|e| CommitFailure::NotCreated(format!("Fingerprint state query failed: {e}")))?;
    let details: Vec<gitoutbox_core::git::FileForFingerprint> = preflight
        .context
        .item
        .files
        .iter()
        .map(|file| gitoutbox_core::git::FileForFingerprint {
            path: file.path.clone(),
            change_type: file.change_type.clone(),
            original_path: file.original_path.clone(),
        })
        .collect();
    if let Err(e) = executor::verify_staged_fingerprints(&preflight.repo_root, &details, &expected)
    {
        let rollback_note = if newly_staged_candidates.is_empty() {
            String::new()
        } else {
            match executor::unstage_paths(&preflight.repo_root, &newly_staged_candidates) {
                Ok(()) => String::new(),
                Err(re) => format!(" (rollback unstage failed: {re})"),
            }
        };
        return Err(CommitFailure::NotCreated(format!(
            "Fingerprint validation after staging failed: {e}{rollback_note}"
        )));
    }
    event(
        db,
        repo_id,
        Some(item_id),
        "staging_completed",
        "Staged paths verified",
    );

    let pre_head = executor::get_head_hash(&preflight.repo_root)
        .map_err(|e| CommitFailure::NotCreated(format!("Cannot determine pre-commit HEAD: {e}")))?;
    db.persist_pre_commit_head(item_id, &pre_head)
        .map_err(|e| {
            CommitFailure::NotCreated(format!("Cannot persist pre-commit recovery evidence: {e}"))
        })?;

    let commit_hash =
        match executor::create_commit(&preflight.repo_root, &preflight.context.item.commit_message)
        {
            Ok(hash) => hash,
            Err(e) => {
                // Re-inspect HEAD independently: post-commit hook or hash-read errors can occur AFTER commit creation.
                return Err(match executor::get_head_hash(&preflight.repo_root) {
                    Ok(after_head) if after_head != pre_head => CommitFailure::Created {
                        hash: after_head,
                        reason: format!(
                            "Commit command reported an error after HEAD advanced: {e}"
                        ),
                    },
                    Ok(_) => CommitFailure::NotCreated(format!("Commit failed: {e}")),
                    Err(head_err) => CommitFailure::Uncertain(format!(
                        "Commit failed ({e}) and post-failure HEAD check failed ({head_err})"
                    )),
                });
            }
        };
    db.persist_commit_hash(item_id, &commit_hash)
        .map_err(|e| CommitFailure::Created {
            hash: commit_hash.clone(),
            reason: format!(
                "Commit was created ({commit_hash}) but commit hash persistence failed: {e}"
            ),
        })?;
    event(
        db,
        repo_id,
        Some(item_id),
        "commit_created",
        &format!("Commit created: {commit_hash}"),
    );
    Ok(commit_hash)
}

fn acquire_lock(
    locks: &ExecutionLocks,
    repo_id: i64,
) -> Result<std::sync::Arc<std::sync::Mutex<()>>, String> {
    Ok(locks.get_lock(repo_id))
}

fn push_one(
    db: &Db,
    repo_id: i64,
    item_id: i64,
    repo_root: &Path,
    hash: &str,
) -> Result<(), String> {
    event(
        db,
        repo_id,
        Some(item_id),
        "push_started",
        "Pushing configured upstream",
    );
    match executor::push_current_branch(repo_root) {
        Ok(_) => {
            event(
                db,
                repo_id,
                Some(item_id),
                "push_succeeded",
                &format!("Pushed commit {hash}"),
            );
            Ok(())
        }
        Err(error) => Err(format!("Push failed: {error}")),
    }
}

pub fn execute_item(
    db: &Db,
    locks: &ExecutionLocks,
    item_id: i64,
    repository_path: &str,
) -> Result<String, String> {
    execute_item_with_store(db, locks, None, item_id, repository_path)
}

fn new_idempotency_key(item_id: i64) -> String {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("item-{item_id}-{}-{}", crate::now_secs(), n)
}

/// Execute a snapshot-backed draft strictly from verified immutable snapshot blobs
/// using an isolated temporary Git index (Phase 5E). Never reads current disk contents.
fn execute_snapshot_item(
    db: &Db,
    store: &SnapshotStore,
    context: &QueueItemContext,
    repository_path: &str,
    mode: &str,
) -> Result<String, String> {
    let item_id = context.item.id;
    let repo_id = context.repository.id;
    let repo_root = identity_path(context, repository_path)?;

    let snapshot = db
        .get_snapshot_for_item(item_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Snapshot reference missing from database.".to_string())?;
    let snap_files = db
        .get_snapshot_files(snapshot.id)
        .map_err(|e| e.to_string())?;

    let attempt_id = db
        .create_execution_attempt(NewExecutionAttempt {
            idempotency_key: &new_idempotency_key(item_id),
            queue_item_id: Some(item_id),
            delivery_job_id: None,
            repository_id: repo_id,
            target_branch: &context.item.target_branch,
            snapshot_id: Some(snapshot.id),
            snapshot_revision: Some(snapshot.revision),
            expected_parent_head: snapshot.base_head.as_deref(),
        })
        .map_err(|e| format!("Failed creating durable execution attempt: {e}"))?;

    db.begin_execution(item_id).map_err(|e| e.to_string())?;
    event(
        db,
        repo_id,
        Some(item_id),
        "execution_started",
        &format!("Snapshot execution started (rev {})", snapshot.revision),
    );

    // Load & SHA-256 verify every snapshot blob before touching Git.
    let mut loaded_blobs: Vec<Option<Vec<u8>>> = Vec::with_capacity(snap_files.len());
    for f in &snap_files {
        if f.change_type == "deleted" {
            loaded_blobs.push(None);
            continue;
        }
        let Some(sha) = f.sha256.as_deref() else {
            let msg = format!(
                "Snapshot file '{}' has no blob reference. Revise the snapshot before executing.",
                f.path
            );
            let _ = db.finish_attempt(
                attempt_id,
                "paused",
                "no",
                "no",
                None,
                Some("SNAPSHOT_UNAVAILABLE"),
                Some(&msg),
                Some("Revise the snapshot explicitly."),
            );
            return paused_error(db, repo_id, item_id, "snapshot_unavailable", msg);
        };
        match store.read_verified_blob(sha) {
            Ok(bytes) => loaded_blobs.push(Some(bytes)),
            Err(e) => {
                let msg = format!("Snapshot integrity check failed for '{}': {e}", f.path);
                let _ = db.finish_attempt(
                    attempt_id,
                    "paused",
                    "no",
                    "no",
                    None,
                    Some("SNAPSHOT_CORRUPTED"),
                    Some(&msg),
                    Some("Revise the snapshot explicitly to capture clean content."),
                );
                return paused_error(db, repo_id, item_id, "snapshot_corrupted", msg);
            }
        }
    }

    let entries: Vec<snapshot_exec::SnapshotCommitEntry<'_>> = snap_files
        .iter()
        .zip(loaded_blobs.iter())
        .map(|(f, blob)| snapshot_exec::SnapshotCommitEntry {
            path: &f.path,
            original_path: f.original_path.as_deref(),
            change_type: &f.change_type,
            file_mode: &f.file_mode,
            content: blob.as_deref(),
        })
        .collect();

    let _ = db.update_attempt_phase(attempt_id, "staging", "no", "no");

    let commit_result = snapshot_exec::materialize_and_commit_snapshot(
        &repo_root,
        &context.item.target_branch,
        snapshot.base_head.as_deref(),
        &context.item.commit_message,
        &entries,
        |parent_head, expected_tree| {
            let _ = db.persist_pre_commit_head(item_id, parent_head);
            db.mark_attempt_committing(attempt_id, parent_head, Some(expected_tree))
                .map_err(|e| e.to_string())
        },
    );

    let res = match commit_result {
        Ok(ok) => ok,
        Err(snapshot_exec::SnapshotCommitError::NotCreated { code, message }) => {
            let _ = db.finish_attempt(
                attempt_id,
                "paused",
                "no",
                "no",
                None,
                Some(code),
                Some(&message),
                Some("Resolve the issue and retry; no commit was created."),
            );
            return paused_error(db, repo_id, item_id, "execution_failed", message);
        }
        Err(snapshot_exec::SnapshotCommitError::CreatedHookMismatch {
            commit_hash,
            message,
            ..
        }) => {
            let _ = db.persist_commit_hash(item_id, &commit_hash);
            let _ = db.finish_attempt(
                attempt_id,
                "paused",
                "yes",
                "no",
                Some(&commit_hash),
                Some("HOOK_MODIFIED_COMMIT"),
                Some(&message),
                Some("Inspect the created commit before pushing."),
            );
            return paused_commit_failure(
                db,
                repo_id,
                item_id,
                CommitFailure::Created {
                    hash: commit_hash,
                    reason: message,
                },
            );
        }
        Err(snapshot_exec::SnapshotCommitError::Uncertain { message, .. }) => {
            let _ = db.finish_attempt(
                attempt_id,
                "uncertain",
                "unknown",
                "unknown",
                None,
                Some("COMMIT_UNCERTAIN"),
                Some(&message),
                Some("Inspect HEAD and resolve the uncertain attempt before retrying."),
            );
            return paused_commit_failure(db, repo_id, item_id, CommitFailure::Uncertain(message));
        }
    };

    db.persist_commit_hash(item_id, &res.commit_hash)
        .map_err(|e| {
            format!(
                "Commit created ({}) but failed persisting hash: {e}",
                res.commit_hash
            )
        })?;
    let _ = db.mark_attempt_committed(attempt_id, &res.commit_hash);
    if let Some(warn) = res.index_warning.as_deref() {
        let _ = db.add_activity_event(
            "warning",
            Some(repo_id),
            Some(item_id),
            "index_reconcile_warning",
            warn,
            None,
        );
    }
    event(
        db,
        repo_id,
        Some(item_id),
        "commit_created",
        &format!("Snapshot commit created: {}", res.commit_hash),
    );

    if requires_push(mode) {
        let _ = db.update_attempt_phase(attempt_id, "pushing", "yes", "no");
        if let Err(error) = push_one(db, repo_id, item_id, &repo_root, &res.commit_hash) {
            let _ = db.set_push_pending(item_id, &res.commit_hash);
            let _ = db.finish_attempt(
                attempt_id,
                "paused",
                "yes",
                "no",
                Some(&res.commit_hash),
                Some("PUSH_FAILED"),
                Some(&error),
                Some("Retry push-only without recommitting."),
            );
            let msg = format!(
                "{error} Commit created: yes ({}). Pushed: no. Retry is push-only.",
                res.commit_hash
            );
            error_event(db, repo_id, Some(item_id), "push_failed", &msg);
            return Err(msg);
        }
    }

    db.complete_execution(item_id, &res.commit_hash)
        .map_err(|e| e.to_string())?;
    let _ = db.finish_attempt(
        attempt_id,
        "completed",
        "yes",
        if requires_push(mode) { "yes" } else { "no" },
        Some(&res.commit_hash),
        None,
        None,
        None,
    );
    event(
        db,
        repo_id,
        Some(item_id),
        "completed",
        &format!("Completed snapshot commit {}", res.commit_hash),
    );
    Ok(res.commit_hash)
}

pub fn execute_item_with_store(
    db: &Db,
    locks: &ExecutionLocks,
    store: Option<&SnapshotStore>,
    item_id: i64,
    repository_path: &str,
) -> Result<String, String> {
    let initial = db
        .get_queue_item_context(item_id)
        .map_err(|e| e.to_string())?;
    if !matches!(
        initial.item.status.as_str(),
        "Scheduled" | "Paused" | "PushPending"
    ) {
        return Err(format!(
            "Item {item_id} is not executable (status: {})",
            initial.item.status
        ));
    }
    let lock = acquire_lock(locks, initial.repository.id)?;
    let _guard = lock
        .lock()
        .map_err(|_| "Repository execution lock is poisoned".to_string())?;
    let context = db
        .get_queue_item_context(item_id)
        .map_err(|e| e.to_string())?;
    let mode = mode_for(&context.item, db);

    let push_only_recovery = context.item.status == "PushPending"
        || (context.item.status == "Paused"
            && context.item.commit_hash.is_some()
            && requires_push(&mode));
    if push_only_recovery {
        let hash = context
            .item
            .commit_hash
            .clone()
            .ok_or_else(|| "PushPending item has no persisted commit hash".to_string())?;
        // Keep deferred push_at_end commits pending while future items on the same branch remain scheduled.
        if mode == "push_at_end" && context.item.status == "PushPending" {
            let retry_count: i64 = db
                .conn()
                .map_err(|e| e.to_string())?
                .query_row(
                    "SELECT retry_count FROM queue_items WHERE id = ?1",
                    [item_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if retry_count == 0 {
                let has_future = db
                    .has_future_push_at_end_items(
                        context.repository.id,
                        &context.item.target_branch,
                        crate::now_secs(),
                    )
                    .map_err(|e| e.to_string())?;
                if has_future {
                    return Ok(hash);
                }
            }
        }
        event(
            db,
            context.repository.id,
            Some(item_id),
            "execution_started",
            "Push-only execution started",
        );
        let checked = preflight(db, context.clone(), repository_path, Operation::PushOnly)
            .map_err(|reason| {
                let message = format!("Push retry preflight failed: {reason} Commit created: yes ({hash}). Pushed: no. Item has been paused.");
                let _ = db.pause_execution(item_id, &message);
                error_event(db, context.repository.id, Some(item_id), "preflight_failed", &message);
                message
            })?;
        event(
            db,
            checked.context.repository.id,
            Some(item_id),
            "push_retry",
            &format!("Retrying push-only for {hash}"),
        );
        match push_one(
            db,
            checked.context.repository.id,
            item_id,
            &checked.repo_root,
            &hash,
        ) {
            Ok(()) => {
                db.complete_execution(item_id, &hash)
                    .map_err(|e| e.to_string())?;
                db.complete_all_push_pending(
                    checked.context.repository.id,
                    &checked.context.item.target_branch,
                )
                .map_err(|e| e.to_string())?;
                event(
                    db,
                    checked.context.repository.id,
                    Some(item_id),
                    "completed",
                    &format!("Push succeeded for {hash}; no recommit performed"),
                );
                Ok(hash)
            }
            Err(error) => {
                let next = db
                    .record_push_retry_failure(item_id, &error)
                    .map_err(|e| e.to_string())?;
                let status = if next >= 3 { "Paused" } else { "PushPending" };
                let message = format!("{error} Commit created: yes ({hash}). Pushed: no. Retry {next} of 3; state is {status}.");
                if next >= 3 {
                    let _ = db.pause_execution(item_id, &message);
                }
                error_event(
                    db,
                    checked.context.repository.id,
                    Some(item_id),
                    if next >= 3 {
                        "retry_exhausted"
                    } else {
                        "push_failed"
                    },
                    &message,
                );
                Err(message)
            }
        }
    } else {
        // Route snapshot-backed drafts through isolated temp-index execution (Phase 5E).
        if let Ok(Some(_)) = db.get_queue_item_snapshot_id(item_id) {
            let Some(snap_store) = store else {
                return Err(format!(
                    "SNAPSHOT_STORE_REQUIRED: Item {item_id} has an immutable snapshot and cannot fall back to working-tree execution."
                ));
            };
            return execute_snapshot_item(db, snap_store, &context, repository_path, &mode);
        }
        db.begin_execution(item_id).map_err(|e| e.to_string())?;
        event(
            db,
            context.repository.id,
            Some(item_id),
            "execution_started",
            "Execution started",
        );
        let preflight = match preflight(db, context.clone(), repository_path, Operation::Commit) {
            Ok(value) => value,
            Err(reason) => {
                return paused_error(
                    db,
                    context.repository.id,
                    item_id,
                    "preflight_failed",
                    format!("Preflight failed: {reason}"),
                )
            }
        };
        let hash = match stage_and_commit(db, &preflight) {
            Ok(hash) => hash,
            Err(failure) => {
                return paused_commit_failure(db, context.repository.id, item_id, failure)
            }
        };
        if requires_push(&mode) {
            let has_future = db
                .has_future_push_at_end_items(
                    context.repository.id,
                    &context.item.target_branch,
                    context.item.scheduled_time.unwrap_or(0),
                )
                .map_err(|e| e.to_string())?;
            if mode == "push_at_end" && has_future {
                db.set_push_pending(item_id, &hash)
                    .map_err(|e| e.to_string())?;
                event(db, context.repository.id, Some(item_id), "push_deferred", &format!("Commit created: {hash}; push deferred because future push-at-end items are scheduled."));
                return Ok(hash);
            }

            if let Err(error) = push_one(
                db,
                context.repository.id,
                item_id,
                &preflight.repo_root,
                &hash,
            ) {
                db.set_push_pending(item_id, &hash)
                    .map_err(|e| e.to_string())?;
                let message = format!("{error} Commit created: yes ({hash}). Pushed: no. State is PushPending; retry is push-only.");
                error_event(
                    db,
                    context.repository.id,
                    Some(item_id),
                    "push_failed",
                    &message,
                );
                return Err(message);
            }
        }
        db.complete_execution(item_id, &hash)
            .map_err(|e| e.to_string())?;
        if requires_push(&mode) {
            db.complete_all_push_pending(context.repository.id, &context.item.target_branch)
                .map_err(|e| e.to_string())?;
        }
        event(
            db,
            context.repository.id,
            Some(item_id),
            "completed",
            &format!("Completed commit {hash}"),
        );
        Ok(hash)
    }
}

pub fn execute_batch(
    db: &Db,
    locks: &ExecutionLocks,
    item_ids: &[i64],
    repository_path: &str,
) -> Result<Vec<(i64, String)>, String> {
    execute_batch_with_store(db, locks, None, item_ids, repository_path)
}

pub fn execute_batch_with_store(
    db: &Db,
    locks: &ExecutionLocks,
    store: Option<&SnapshotStore>,
    item_ids: &[i64],
    repository_path: &str,
) -> Result<Vec<(i64, String)>, String> {
    if item_ids.is_empty() {
        return Ok(Vec::new());
    }
    let first = db
        .get_queue_item_context(item_ids[0])
        .map_err(|e| e.to_string())?;
    if mode_for(&first.item, db) != "push_at_end" {
        return Err("Batch orchestration requires execution mode push_at_end".into());
    }
    let lock = acquire_lock(locks, first.repository.id)?;
    let _guard = lock
        .lock()
        .map_err(|_| "Repository execution lock is poisoned".to_string())?;
    event(
        db,
        first.repository.id,
        None,
        "batch_started",
        &format!("Batch started for {} items", item_ids.len()),
    );

    let mut committed: Vec<(i64, String)> = Vec::new();
    let mut push_root: Option<PathBuf> = None;
    for (index, item_id) in item_ids.iter().copied().enumerate() {
        let context = db
            .get_queue_item_context(item_id)
            .map_err(|e| e.to_string())?;
        if context.repository.id != first.repository.id {
            return Err(format!("Item {item_id} belongs to a different repository"));
        }
        if !matches!(context.item.status.as_str(), "Scheduled" | "Paused") {
            return Err(format!(
                "Item {item_id} is not executable (status: {})",
                context.item.status
            ));
        }
        // Route snapshot-backed batch items through isolated temp-index execution (commit-only here; push happens once at end).
        if let Ok(Some(_)) = db.get_queue_item_snapshot_id(item_id) {
            let Some(snap_store) = store else {
                return Err(format!(
                    "SNAPSHOT_STORE_REQUIRED: Item {item_id} has an immutable snapshot and cannot fall back to working-tree execution."
                ));
            };
            match execute_snapshot_item(db, snap_store, &context, repository_path, "commit_only") {
                Ok(hash) => {
                    if push_root.is_none() {
                        push_root = Some(PathBuf::from(repository_path));
                    }
                    committed.push((item_id, hash));
                    continue;
                }
                Err(reason) => {
                    for remaining in item_ids.iter().skip(index + 1) {
                        let _ = db.pause_execution(
                            *remaining,
                            "Batch stopped before execution; earlier snapshot item failed",
                        );
                    }
                    for (committed_id, hash) in &committed {
                        let _ = db.set_push_pending(*committed_id, hash);
                    }
                    error_event(
                        db,
                        first.repository.id,
                        Some(item_id),
                        "batch_item_failed",
                        &reason,
                    );
                    return Err(reason);
                }
            }
        }
        db.begin_execution(item_id).map_err(|e| e.to_string())?;
        let preflight = match preflight(db, context.clone(), repository_path, Operation::Commit) {
            Ok(value) => value,
            Err(reason) => {
                let message = format!("Batch item {item_id} preflight failed: {reason}");
                let _ = db.pause_execution(item_id, &message);
                for remaining in item_ids.iter().skip(index + 1) {
                    let _ = db.pause_execution(
                        *remaining,
                        "Batch stopped before execution; earlier item failed preflight",
                    );
                }
                for (committed_id, hash) in &committed {
                    let _ = db.set_push_pending(*committed_id, hash);
                }
                error_event(
                    db,
                    first.repository.id,
                    Some(item_id),
                    "batch_item_failed",
                    &message,
                );
                return Err(message);
            }
        };
        if push_root.is_none() {
            push_root = Some(preflight.repo_root.clone());
        }
        match stage_and_commit(db, &preflight) {
            Ok(hash) => committed.push((item_id, hash)),
            Err(failure) => {
                for remaining in item_ids.iter().skip(index + 1) {
                    let _ = db.pause_execution(
                        *remaining,
                        "Batch stopped before execution; earlier item failed",
                    );
                }
                for (committed_id, hash) in &committed {
                    let _ = db.set_push_pending(*committed_id, hash);
                }
                let reason = match failure {
                    CommitFailure::NotCreated(r) => format!("Batch item {item_id} failed: {r} Commit created: no for item {item_id} (earlier committed items: {}). Pushed: no.", committed.len()),
                    CommitFailure::Created { hash, reason } => format!("Batch item {item_id} failed: {reason} Commit created: yes ({hash}). Pushed: no."),
                    CommitFailure::Uncertain(r) => format!("Batch item {item_id} failed: {r} Commit created: unknown. Pushed: unknown."),
                };
                let _ = db.pause_execution(item_id, &reason);
                error_event(
                    db,
                    first.repository.id,
                    Some(item_id),
                    "batch_item_failed",
                    &reason,
                );
                return Err(reason);
            }
        }
    }

    let mut max_scheduled_time = 0;
    for &item_id in item_ids {
        if let Ok(item) = db.get_queue_item(item_id) {
            if let Some(t) = item.scheduled_time {
                if t > max_scheduled_time {
                    max_scheduled_time = t;
                }
            }
        }
    }
    let has_future = db
        .has_future_push_at_end_items(
            first.repository.id,
            &first.item.target_branch,
            max_scheduled_time,
        )
        .map_err(|e| e.to_string())?;
    if has_future {
        for (item_id, hash) in &committed {
            db.set_push_pending(*item_id, hash)
                .map_err(|e| e.to_string())?;
        }
        event(db, first.repository.id, None, "push_deferred", &format!("Batch of {} commits created; push deferred because future push-at-end items are scheduled.", committed.len()));
        return Ok(committed);
    }

    event(
        db,
        first.repository.id,
        None,
        "push_started",
        "Push-at-end: one push after all commits",
    );
    match executor::push_current_branch(
        push_root
            .as_deref()
            .unwrap_or_else(|| Path::new(repository_path)),
    ) {
        Ok(_) => {
            for (item_id, hash) in &committed {
                db.complete_execution(*item_id, hash)
                    .map_err(|e| e.to_string())?;
            }
            db.complete_all_push_pending(first.repository.id, &first.item.target_branch)
                .map_err(|e| e.to_string())?;
            event(
                db,
                first.repository.id,
                None,
                "push_succeeded",
                &format!("Push-at-end succeeded for {} commits", committed.len()),
            );
            Ok(committed)
        }
        Err(error) => {
            for (item_id, hash) in &committed {
                db.set_push_pending(*item_id, hash)
                    .map_err(|e| e.to_string())?;
            }
            let message = format!("Push-at-end failed: {error} Commit created: yes for {} items. Pushed: no. All committed items are PushPending.", committed.len());
            error_event(db, first.repository.id, None, "push_failed", &message);
            Err(message)
        }
    }
}

/// Startup crash recovery across durable `execution_attempts` (Phase 5E).
/// Inspects incomplete attempts using parent/tree/HEAD evidence (never message alone).
pub fn reconcile_incomplete_attempts(db: &Db) -> Vec<String> {
    let mut notes = Vec::new();
    let Ok(attempts) = db.list_incomplete_attempts() else {
        return notes;
    };
    for attempt in attempts {
        let repo_path = match db.get_repository(attempt.repository_id) {
            Ok(repo) => PathBuf::from(repo.path),
            Err(_) => {
                let msg =
                    "Repository unavailable during crash recovery; manual verification required.";
                let _ = db.finish_attempt(
                    attempt.id,
                    "uncertain",
                    if attempt.phase == "pushing" || attempt.phase == "committed" {
                        "yes"
                    } else {
                        "unknown"
                    },
                    if attempt.phase == "pushing" {
                        "unknown"
                    } else {
                        "no"
                    },
                    None,
                    Some("RECOVERY_REPO_UNAVAILABLE"),
                    Some(msg),
                    Some("Reconnect the repository and resolve the uncertain attempt."),
                );
                notes.push(format!(
                    "Attempt #{} marked uncertain (repo unavailable)",
                    attempt.id
                ));
                continue;
            }
        };

        if attempt.phase == "preflight" || attempt.phase == "staging" {
            // No `git commit` was spawned yet -> confirmed no commit.
            let _ = db.finish_attempt(
                attempt.id,
                "paused",
                "no",
                "no",
                None,
                Some("INTERRUPTED_BEFORE_COMMIT"),
                Some("Interrupted before commit started; no commit was created."),
                Some("Safe to retry after verifying repository state."),
            );
            if let Some(item_id) = attempt.queue_item_id {
                let _ = db.pause_execution(
                    item_id,
                    "Interrupted before commit started. Commit created: no. Pushed: no. Safe to retry.",
                );
            }
            notes.push(format!(
                "Attempt #{} recovered as no commit (phase={})",
                attempt.id, attempt.phase
            ));
            continue;
        }

        if attempt.phase == "pushing" || attempt.phase == "committed" {
            let hash = attempt.post_commit_head.clone();
            let push_outcome = if attempt.phase == "pushing" {
                "unknown"
            } else {
                "no"
            };
            let phase = if attempt.phase == "pushing" {
                "uncertain"
            } else {
                "paused"
            };
            let msg = if attempt.phase == "pushing" {
                "Process stopped during push; remote outcome is unknown. Commit is preserved locally."
            } else {
                "Commit completed before interruption; push or finalization remains pending."
            };
            let _ = db.finish_attempt(
                attempt.id,
                phase,
                "yes",
                push_outcome,
                hash.as_deref(),
                Some(if attempt.phase == "pushing" {
                    "UNCERTAIN_PUSH"
                } else {
                    "INTERRUPTED_POST_COMMIT"
                }),
                Some(msg),
                Some("Check remote state before retrying push. Do not recommit."),
            );
            if let (Some(item_id), Some(h)) = (attempt.queue_item_id, hash.as_deref()) {
                let _ = db.set_push_pending(item_id, h);
            }
            notes.push(format!(
                "Attempt #{} preserved commit ({:?}); push={push_outcome}",
                attempt.id, hash
            ));
            continue;
        }

        // Phase == "committing": verify HEAD + tree + parent against durable evidence.
        let head_now = executor::get_head_hash(&repo_path).ok();
        let pre_head = attempt.pre_commit_head.as_deref();
        let exp_tree = attempt.expected_commit_tree.as_deref();

        match (head_now.as_deref(), pre_head, exp_tree) {
            (Some(head), Some(pre), Some(tree)) if head != pre => {
                let actual_tree = snapshot_exec::get_commit_tree(&repo_path, head).ok();
                let actual_parent = snapshot_exec::get_commit_parent(&repo_path, head);
                if actual_tree.as_deref() == Some(tree) && actual_parent.as_deref() == Some(pre) {
                    // Confirmed commit matches expected tree and parent!
                    let _ = db.finish_attempt(
                        attempt.id,
                        "committed",
                        "yes",
                        "no",
                        Some(head),
                        Some("RECOVERED_COMMIT"),
                        Some("Recovered confirmed commit matching expected parent and tree."),
                        Some("Commit is already created; resume push only if required."),
                    );
                    if let Some(item_id) = attempt.queue_item_id {
                        let _ = db.set_push_pending(item_id, head);
                    }
                    notes.push(format!(
                        "Attempt #{} confirmed committed ({head})",
                        attempt.id
                    ));
                } else {
                    // HEAD moved, but tree/parent does not match -> uncertain! Fail closed.
                    let _ = db.finish_attempt(
                        attempt.id,
                        "uncertain",
                        "unknown",
                        "no",
                        None,
                        Some("UNCERTAIN_COMMIT_HEAD_MOVED"),
                        Some("HEAD moved during crash recovery, but tree/parent do not match durable evidence."),
                        Some("Inspect git log before resolving this uncertain attempt."),
                    );
                    if let Some(item_id) = attempt.queue_item_id {
                        let _ = db.pause_execution(
                            item_id,
                            "Crash recovery found moved HEAD with mismatched tree. Commit created: unknown. Pushed: no. Inspect git log before retrying.",
                        );
                    }
                    notes.push(format!(
                        "Attempt #{} uncertain (HEAD moved, tree mismatch)",
                        attempt.id
                    ));
                }
            }
            (Some(head), Some(pre), _) if head == pre => {
                // HEAD did not move -> confirmed no commit.
                let _ = db.finish_attempt(
                    attempt.id,
                    "paused",
                    "no",
                    "no",
                    None,
                    Some("INTERRUPTED_NO_COMMIT"),
                    Some("HEAD matches pre_commit_head after restart; no commit was created."),
                    Some("Safe to retry."),
                );
                if let Some(item_id) = attempt.queue_item_id {
                    let _ = db.pause_execution(
                        item_id,
                        "Restart confirmed HEAD did not advance. Commit created: no. Pushed: no. Safe to retry.",
                    );
                }
                notes.push(format!(
                    "Attempt #{} recovered as no commit (HEAD unchanged)",
                    attempt.id
                ));
            }
            _ => {
                let _ = db.finish_attempt(
                    attempt.id,
                    "uncertain",
                    "unknown",
                    "unknown",
                    None,
                    Some("UNCERTAIN_RECOVERY"),
                    Some("Could not verify repository HEAD after restart."),
                    Some("Inspect the repository manually before resolving this attempt."),
                );
                notes.push(format!(
                    "Attempt #{} marked uncertain (HEAD unreadable)",
                    attempt.id
                ));
            }
        }
    }
    notes
}

/// Resolve an uncertain execution attempt explicitly by user decision.
/// Enforces outcome safety invariants, terminal immutability, remote-check or
/// audited manual_override gating, and preserves historical error evidence.
pub fn resolve_uncertain_attempt(
    db: &Db,
    attempt_id: i64,
    resolution: &str,
    commit_hash: Option<&str>,
) -> Result<(), String> {
    resolve_uncertain_attempt_with_override(db, attempt_id, resolution, commit_hash, false, None)
}

pub fn resolve_uncertain_attempt_with_override(
    db: &Db,
    attempt_id: i64,
    resolution: &str,
    commit_hash: Option<&str>,
    manual_override: bool,
    manual_override_reason: Option<&str>,
) -> Result<(), String> {
    let attempt = db
        .get_execution_attempt(attempt_id)
        .map_err(|e| e.to_string())?;
    let preserve_history = |note: &str| -> String {
        match attempt.sanitized_error.as_deref().filter(|s| !s.is_empty()) {
            Some(prev) => format!("{prev} | {note}"),
            None => note.to_string(),
        }
    };

    // SAFETY INVARIANT: Terminal completed outcomes remain immutable.
    // Identical repeated confirmation is safe and idempotent; conflicting transitions fail.
    if attempt.phase == "completed" {
        if resolution == "confirm_pushed" {
            let req_hash = commit_hash.filter(|h| !h.trim().is_empty());
            if req_hash.is_none() || req_hash == attempt.post_commit_head.as_deref() {
                return Ok(());
            }
        }
        return Err(
            "TERMINAL_ATTEMPT_IMMUTABLE: Completed execution attempts are immutable and cannot be altered."
                .to_string(),
        );
    }

    match resolution {
        "confirm_committed" => {
            let hash = commit_hash
                .filter(|h| !h.trim().is_empty())
                .or(attempt.post_commit_head.as_deref())
                .ok_or_else(|| "A commit OID is required to confirm a commit.".to_string())?;
            let note = preserve_history(&format!(
                "Resolution: Manually confirmed commit {hash} exists."
            ));
            db.finish_attempt(
                attempt_id,
                "committed",
                "yes",
                attempt.push_outcome.as_str(),
                Some(hash),
                attempt.error_code.as_deref(),
                Some(&note),
                Some("Verify remote state before pushing; do not recommit."),
            )
            .map_err(|e| e.to_string())?;
            if let Some(item_id) = attempt.queue_item_id {
                let _ = db.set_push_pending(item_id, hash);
            }
            Ok(())
        }
        "confirm_not_committed" => {
            // SAFETY INVARIANT (Phase 5J 2A): a confirmed commit MUST NEVER be downgraded to no commit!
            if attempt.commit_outcome == "yes" || attempt.post_commit_head.is_some() {
                return Err(
                    "CANNOT_DOWNGRADE_CONFIRMED_COMMIT: This attempt already has a confirmed commit. Never mark a confirmed commit as 'no commit' (prevents duplicate commits). Check remote state or pause for review instead."
                        .to_string(),
                );
            }
            let note = preserve_history(
                "Resolution: Manually confirmed no commit was created; safe to retry.",
            );
            db.finish_attempt(
                attempt_id,
                "paused",
                "no",
                "no",
                None,
                attempt.error_code.as_deref(),
                Some(&note),
                Some("Review draft and retry scheduling."),
            )
            .map_err(|e| e.to_string())?;
            if let Some(item_id) = attempt.queue_item_id {
                let _ = db.pause_execution(
                    item_id,
                    "Resolved manually: no commit created. Commit created: no. Pushed: no. Safe to retry.",
                );
            }
            Ok(())
        }
        "confirm_pushed" => {
            let hash = commit_hash
                .filter(|h| !h.trim().is_empty())
                .or(attempt.post_commit_head.as_deref())
                .ok_or_else(|| {
                    "MISSING_COMMIT_OID: A verified commit OID is required to confirm push delivery."
                        .to_string()
                })?;

            // Check whether remote verification actually confirmed this commit OID.
            let remotely_verified = db.has_verified_remote_check(attempt.queue_item_id, hash)
                || attempt
                    .delivery_job_id
                    .map(|jid| db.has_verified_remote_check_for_job(jid, hash))
                    .unwrap_or(false);

            let (source_tag, event_type, push_outcome_val, resolution_text, metadata_json) =
                if remotely_verified {
                    let meta = serde_json::json!({
                        "resolution_source": "remote_verified",
                        "attempt_id": attempt.id,
                        "queue_item_id": attempt.queue_item_id,
                        "delivery_job_id": attempt.delivery_job_id,
                        "commit_hash": hash,
                        "timestamp": crate::now_secs(),
                    })
                    .to_string();
                    (
                        "remote_verified",
                        "remote_verified_resolution",
                        "yes",
                        format!("Remote check confirmed commit {hash} is present."),
                        meta,
                    )
                } else {
                    // Phase 7C/8B approved product decision (QA8-01): separate local workflow
                    // completion from verified remote evidence. Never write push_outcome = "yes"
                    // for an unverified manual resolution!
                    let clean_reason = manual_override_reason
                        .map(str::trim)
                        .filter(|r| r.len() >= 3)
                        .ok_or_else(|| {
                            "MANUAL_OVERRIDE_REQUIRED: Remote verification has not confirmed this commit. Run Check remote first, or provide an explicit manual resolution with a reason (at least 3 characters)."
                                .to_string()
                        })?;
                    if !manual_override {
                        return Err(
                            "MANUAL_OVERRIDE_REQUIRED: Explicit manual resolution confirmation is required because remote verification has not confirmed this commit."
                                .to_string(),
                        );
                    }
                    let sanitized_reason = gitoutbox_core::git::sanitize(clean_reason);
                    let meta = serde_json::json!({
                        "resolution_source": "manual_override",
                        "attempt_id": attempt.id,
                        "queue_item_id": attempt.queue_item_id,
                        "delivery_job_id": attempt.delivery_job_id,
                        "commit_hash": hash,
                        "reason": sanitized_reason,
                        "original_error": attempt.sanitized_error,
                        "timestamp": crate::now_secs(),
                    })
                    .to_string();
                    (
                        "manual_override",
                        "manual_push_override",
                        "manual_override",
                        format!(
                            "Manually resolved commit {hash} without confirmed remote match. Reason: {sanitized_reason}"
                        ),
                        meta,
                    )
                };

            let note = preserve_history(&resolution_text);
            db.finish_attempt_with_source(
                attempt_id,
                "completed",
                "yes",
                push_outcome_val,
                Some(hash),
                attempt.error_code.as_deref(),
                Some(&note),
                Some(if source_tag == "manual_override" {
                    "Manually resolved without remote verification."
                } else {
                    "Verified present on remote."
                }),
                Some(source_tag),
            )
            .map_err(|e| e.to_string())?;
            let _ = db.add_activity_event(
                if source_tag == "manual_override" {
                    "warning"
                } else {
                    "info"
                },
                Some(attempt.repository_id),
                attempt.queue_item_id,
                event_type,
                &resolution_text,
                Some(&metadata_json),
            );
            if let Some(item_id) = attempt.queue_item_id {
                let _ = db.complete_execution(item_id, hash);
            }
            if let Some(job_id) = attempt.delivery_job_id {
                let _ = db.update_delivery_job_status_with_source(
                    job_id,
                    "completed",
                    "yes",
                    push_outcome_val,
                    Some(hash),
                    Some(&resolution_text),
                    Some(source_tag),
                );
            }
            Ok(())
        }
        "dismiss" => {
            let note = preserve_history("Resolution: Attempt paused after manual review.");
            db.finish_attempt(
                attempt_id,
                "paused",
                &attempt.commit_outcome,
                &attempt.push_outcome,
                attempt.post_commit_head.as_deref(),
                attempt.error_code.as_deref(),
                Some(&note),
                attempt.recovery_hint.as_deref(),
            )
            .map_err(|e| e.to_string())
        }
        other => Err(format!("Unsupported resolution action: '{other}'")),
    }
}
