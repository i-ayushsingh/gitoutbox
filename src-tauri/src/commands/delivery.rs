//! Independent commit & push delivery job IPC commands (Phase 5F).

use std::path::Path;

use gitoutbox_core::push::{
    self, LocalCommitSummary, OutgoingCommitsInfo, PushOutcome, RemoteInfo, RemoteVerification,
};
use serde::Serialize;
use tauri::State;

use crate::db::{BulkRescheduleResult, Db, DeliveryJob};
use crate::error::{AppError, AppResult};
use crate::validation;

#[derive(Serialize)]
pub struct RemoteInfoDto {
    pub name: String,
    pub sanitized_url: String,
}

impl From<RemoteInfo> for RemoteInfoDto {
    fn from(r: RemoteInfo) -> Self {
        Self {
            name: r.name,
            sanitized_url: r.sanitized_url,
        }
    }
}

#[derive(Serialize)]
pub struct LocalCommitDto {
    pub oid: String,
    pub short_oid: String,
    pub author: String,
    pub subject: String,
    pub committed_at: i64,
}

impl From<LocalCommitSummary> for LocalCommitDto {
    fn from(c: LocalCommitSummary) -> Self {
        Self {
            oid: c.oid,
            short_oid: c.short_oid,
            author: c.author,
            subject: c.subject,
            committed_at: c.committed_at,
        }
    }
}

#[derive(Serialize)]
pub struct OutgoingCommitsDto {
    pub remote_name: String,
    pub target_branch: String,
    pub target_commit_oid: String,
    pub remote_tip_oid: Option<String>,
    pub commits: Vec<LocalCommitDto>,
    pub earlier_commits_included: bool,
    pub note: Option<String>,
}

impl From<OutgoingCommitsInfo> for OutgoingCommitsDto {
    fn from(o: OutgoingCommitsInfo) -> Self {
        Self {
            remote_name: o.remote_name,
            target_branch: o.target_branch,
            target_commit_oid: o.target_commit_oid,
            remote_tip_oid: o.remote_tip_oid,
            commits: o.commits.into_iter().map(Into::into).collect(),
            earlier_commits_included: o.earlier_commits_included,
            note: o.note,
        }
    }
}

#[derive(Serialize)]
pub struct RemoteCheckResultDto {
    pub status: String, // "present" | "unconfirmed"
    pub exact_match: bool,
    pub remote_tip_oid: Option<String>,
    pub detail: String,
}

#[derive(Serialize)]
pub struct PushAttemptResultDto {
    pub outcome: String, // "success" | "rejected" | "pre_send_failed" | "unknown"
    pub code: Option<String>,
    pub detail: String,
}

fn job_key(prefix: &str, id_hint: i64) -> String {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{prefix}-{id_hint}-{}-{n}", crate::now_secs())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_remotes(db: State<'_, Db>, repository_id: i64) -> AppResult<Vec<RemoteInfoDto>> {
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    tauri::async_runtime::spawn_blocking(move || {
        push::list_remotes(Path::new(&repo.path))
            .map(|v| v.into_iter().map(Into::into).collect())
            .map_err(|e| AppError::from_ipc_str("REMOTE_LIST_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry listing remotes.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_local_commits(
    db: State<'_, Db>,
    repository_id: i64,
    branch: Option<String>,
    limit: Option<usize>,
) -> AppResult<Vec<LocalCommitDto>> {
    validation::validate_positive_id("repository_id", repository_id)?;
    if let Some(ref b) = branch {
        if !b.trim().is_empty() {
            validation::validate_branch_name(b)?;
        }
    }
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    tauri::async_runtime::spawn_blocking(move || {
        push::list_local_commits(
            Path::new(&repo.path),
            branch.as_deref(),
            limit.unwrap_or(30),
        )
        .map(|v| v.into_iter().map(Into::into).collect())
        .map_err(|e| AppError::from_ipc_str("COMMIT_LIST_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry listing commits.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn inspect_outgoing_commits(
    db: State<'_, Db>,
    repository_id: i64,
    remote_name: String,
    target_branch: String,
    target_commit_oid: String,
) -> AppResult<OutgoingCommitsDto> {
    validation::validate_positive_id("repository_id", repository_id)?;
    let remote = validation::validate_remote_name(&remote_name)?.to_string();
    let branch = validation::validate_branch_name(&target_branch)?.to_string();
    let oid = validation::validate_full_oid(&target_commit_oid)?.to_string();
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    tauri::async_runtime::spawn_blocking(move || {
        push::inspect_outgoing_commits(Path::new(&repo.path), &remote, &branch, &oid)
            .map(Into::into)
            .map_err(|e| AppError::from_ipc_str("OUTGOING_INSPECT_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry inspecting outgoing commits.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_commit_job(
    db: State<'_, Db>,
    repository_id: i64,
    queue_item_id: i64,
    target_branch: String,
    scheduled_time: Option<i64>,
) -> AppResult<DeliveryJob> {
    let branch = validation::validate_branch_name(&target_branch)?;
    if let Some(ts) = scheduled_time {
        validation::validate_schedule_timestamp(ts)?;
    }
    db.create_commit_job(
        &job_key("commit", queue_item_id),
        repository_id,
        Some(queue_item_id),
        branch,
        scheduled_time,
        "absolute",
        None,
    )
    .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::too_many_arguments)]
pub async fn schedule_push_job(
    db: State<'_, Db>,
    repository_id: i64,
    queue_item_id: Option<i64>,
    depends_on_job_id: Option<i64>,
    target_branch: String,
    remote_name: String,
    target_commit_oid: Option<String>,
    scheduled_time: Option<i64>,
) -> AppResult<DeliveryJob> {
    validation::validate_positive_id("repository_id", repository_id)?;
    let branch = validation::validate_branch_name(&target_branch)?;
    let remote = validation::validate_remote_name(&remote_name)?;
    let oid = match target_commit_oid.as_deref() {
        Some(o) => Some(validation::validate_full_oid(o)?),
        None => None,
    };
    if let Some(ts) = scheduled_time {
        validation::validate_schedule_timestamp(ts)?;
    }
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    let sanitized_url = validation::validate_configured_remote(Path::new(&repo.path), remote)?;
    db.create_push_job(
        &job_key("push", repository_id),
        repository_id,
        queue_item_id,
        depends_on_job_id,
        branch,
        remote,
        Some(&sanitized_url),
        oid,
        scheduled_time,
    )
    .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_commit_and_push_independent(
    db: State<'_, Db>,
    repository_id: i64,
    queue_item_id: i64,
    target_branch: String,
    remote_name: String,
    commit_time: Option<i64>,
    push_time: Option<i64>,
) -> AppResult<(DeliveryJob, DeliveryJob)> {
    validation::validate_positive_id("repository_id", repository_id)?;
    validation::validate_positive_id("queue_item_id", queue_item_id)?;
    let branch = validation::validate_branch_name(&target_branch)?;
    let remote = validation::validate_remote_name(&remote_name)?;
    if let Some(ts) = commit_time {
        validation::validate_schedule_timestamp(ts)?;
    }
    if let Some(ts) = push_time {
        validation::validate_schedule_timestamp(ts)?;
    }
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    let sanitized_url = validation::validate_configured_remote(Path::new(&repo.path), remote)?;
    db.create_commit_and_push_jobs(
        &job_key("pair", queue_item_id),
        repository_id,
        Some(queue_item_id),
        branch,
        remote,
        Some(&sanitized_url),
        commit_time,
        push_time,
    )
    .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_existing_commit_push(
    db: State<'_, Db>,
    repository_id: i64,
    target_branch: String,
    remote_name: String,
    commit_oid: String,
    scheduled_time: Option<i64>,
) -> AppResult<DeliveryJob> {
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    let branch = validation::validate_branch_name(&target_branch)?;
    let remote = validation::validate_remote_name(&remote_name)?;
    let oid = validation::validate_full_oid(&commit_oid)?;
    if let Some(ts) = scheduled_time {
        validation::validate_schedule_timestamp(ts)?;
    }
    let sanitized_url = validation::validate_configured_remote(Path::new(&repo.path), remote)?;
    db.create_push_job(
        &job_key("existing-push", repository_id),
        repository_id,
        None,
        None,
        branch,
        remote,
        Some(&sanitized_url),
        Some(oid),
        scheduled_time,
    )
    .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_delivery_jobs(
    db: State<'_, Db>,
    repository_id: Option<i64>,
    status: Option<String>,
) -> AppResult<Vec<DeliveryJob>> {
    db.list_delivery_jobs(repository_id, status.as_deref())
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cancel_delivery_job(db: State<'_, Db>, job_id: i64) -> AppResult<()> {
    db.cancel_delivery_job(job_id)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn reschedule_delivery_job(
    db: State<'_, Db>,
    job_id: i64,
    new_time: i64,
) -> AppResult<()> {
    validation::validate_positive_id("job_id", job_id)?;
    validation::validate_schedule_timestamp(new_time)?;
    db.reschedule_delivery_job(job_id, new_time)
        .map_err(AppError::from_db_err)
}

#[derive(serde::Deserialize)]
pub struct BulkRescheduleEntry {
    pub id: i64,
    pub scheduled_time: i64,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn bulk_reschedule_deliveries(
    db: State<'_, Db>,
    item_assignments: Vec<BulkRescheduleEntry>,
    job_assignments: Vec<BulkRescheduleEntry>,
) -> AppResult<BulkRescheduleResult> {
    let items: Vec<(i64, i64)> = item_assignments
        .into_iter()
        .map(|e| (e.id, e.scheduled_time))
        .collect();
    let jobs: Vec<(i64, i64)> = job_assignments
        .into_iter()
        .map(|e| (e.id, e.scheduled_time))
        .collect();
    db.bulk_reschedule_deliveries(&items, &jobs)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_remote_delivery_job(
    db: State<'_, Db>,
    job_id: i64,
) -> AppResult<RemoteCheckResultDto> {
    let job = db.get_delivery_job(job_id).map_err(AppError::from_db_err)?;
    if job.job_kind != "push" {
        return Err(AppError::validation(
            "INVALID_JOB_KIND",
            "Only push jobs support remote verification.",
            "Select a push job with a confirmed commit OID.",
        ));
    }
    let repo = db
        .get_repository(job.repository_id)
        .map_err(AppError::from_db_err)?;
    let remote = job.remote_name.clone().ok_or_else(|| {
        AppError::validation(
            "MISSING_REMOTE",
            "Push job has no remote configured.",
            "Recreate the push job with an explicit remote name.",
        )
    })?;
    let oid = job.target_commit_oid.clone().ok_or_else(|| {
        AppError::validation(
            "MISSING_COMMIT_OID",
            "Push job has no target commit OID yet.",
            "Wait for the upstream commit job to finish first.",
        )
    })?;

    let db_cloned = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let verification = push::verify_remote_commit_status(
            Path::new(&repo.path),
            &remote,
            &job.target_branch,
            &oid,
        );
        match verification {
            RemoteVerification::ConfirmedPresent {
                remote_tip_oid,
                exact_match,
                detail,
            } => {
                let _ = db_cloned.update_delivery_job_status_with_source(
                    job.id,
                    "completed",
                    "yes",
                    "yes",
                    Some(&oid),
                    None,
                    Some("remote_verified"),
                );
                let meta = serde_json::json!({
                    "job_id": job.id,
                    "commit_hash": oid,
                    "remote_tip_oid": remote_tip_oid,
                    "exact_match": exact_match,
                    "resolution_source": "remote_verified",
                })
                .to_string();
                let _ = db_cloned.add_activity_event(
                    "info",
                    Some(job.repository_id),
                    job.queue_item_id,
                    "remote_check_present",
                    &detail,
                    Some(&meta),
                );
                Ok(RemoteCheckResultDto {
                    status: "present".to_string(),
                    exact_match,
                    remote_tip_oid: Some(remote_tip_oid),
                    detail,
                })
            }
            RemoteVerification::Unconfirmed {
                remote_tip_oid,
                detail,
            } => {
                let meta = serde_json::json!({
                    "job_id": job.id,
                    "commit_hash": oid,
                    "remote_tip_oid": remote_tip_oid,
                })
                .to_string();
                let _ = db_cloned.add_activity_event(
                    "warning",
                    Some(job.repository_id),
                    job.queue_item_id,
                    "remote_check_unconfirmed",
                    &detail,
                    Some(&meta),
                );
                Ok(RemoteCheckResultDto {
                    status: "unconfirmed".to_string(),
                    exact_match: false,
                    remote_tip_oid,
                    detail,
                })
            }
        }
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry remote verification.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn retry_push_delivery_job(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    job_id: i64,
) -> AppResult<PushAttemptResultDto> {
    validation::validate_positive_id("job_id", job_id)?;
    let job = db.get_delivery_job(job_id).map_err(AppError::from_db_err)?;
    if job.job_kind != "push" {
        return Err(AppError::validation(
            "INVALID_JOB_KIND",
            "Only push jobs can be retried as push-only.",
            "Select a push job.",
        ));
    }
    // Phase 7C invariant: uncertain push jobs MUST undergo remote verification first
    // and cannot be blindly retried via direct IPC.
    if job.status == "uncertain" {
        return Err(AppError::validation(
            "REMOTE_CHECK_REQUIRED",
            "This push job has an uncertain remote outcome and cannot be retried directly.",
            "Run Check remote first. If the result remains inconclusive, inspect the remote repository or resolve explicitly with a manual override reason.",
        ));
    }
    if matches!(job.status.as_str(), "completed" | "cancelled" | "running") {
        return Err(AppError::validation(
            "INVALID_JOB_STATE",
            format!(
                "Push job cannot be retried while in '{}' state.",
                job.status.replace('_', " ")
            ),
            "Select a paused push job with a confirmed local commit OID.",
        ));
    }
    let repo = db
        .get_repository(job.repository_id)
        .map_err(AppError::from_db_err)?;
    let remote = job.remote_name.clone().ok_or_else(|| {
        AppError::validation(
            "MISSING_REMOTE",
            "Push job has no remote configured.",
            "Specify a remote name.",
        )
    })?;
    let oid = job.target_commit_oid.clone().ok_or_else(|| {
        AppError::validation(
            "MISSING_COMMIT_OID",
            "Push job has no target commit OID.",
            "Ensure commit completed before retrying push.",
        )
    })?;
    let lock = locks.get_lock(job.repository_id);
    let db_cloned = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock
            .lock()
            .map_err(|_| AppError::lock_poisoned("repository execution lock"))?;
        let outcome = push::push_explicit_commit_oid(
            Path::new(&repo.path),
            &remote,
            &job.target_branch,
            &oid,
        );
        match outcome {
            PushOutcome::ConfirmedSuccess { detail } => {
                let _ = db_cloned.update_delivery_job_status_with_source(
                    job.id,
                    "completed",
                    "yes",
                    "yes",
                    Some(&oid),
                    None,
                    Some("remote_verified"),
                );
                Ok(PushAttemptResultDto {
                    outcome: "success".to_string(),
                    code: None,
                    detail,
                })
            }
            PushOutcome::ConfirmedRejection { code, detail } => {
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "paused",
                    "yes",
                    "no",
                    Some(&oid),
                    Some(&detail),
                );
                Ok(PushAttemptResultDto {
                    outcome: "rejected".to_string(),
                    code: Some(code.to_string()),
                    detail,
                })
            }
            PushOutcome::ConfirmedPreSendFailure { code, detail } => {
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "paused",
                    "yes",
                    "no",
                    Some(&oid),
                    Some(&detail),
                );
                Ok(PushAttemptResultDto {
                    outcome: "pre_send_failed".to_string(),
                    code: Some(code.to_string()),
                    detail,
                })
            }
            PushOutcome::UnknownOutcome { code, detail } => {
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "uncertain",
                    "yes",
                    "unknown",
                    Some(&oid),
                    Some(&detail),
                );
                Ok(PushAttemptResultDto {
                    outcome: "unknown".to_string(),
                    code: Some(code.to_string()),
                    detail,
                })
            }
        }
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Run Check remote before retrying push.",
        )
    })?
}

#[derive(serde::Deserialize)]
pub struct BatchCommitScheduleItem {
    pub queue_item_id: i64,
    pub target_branch: String,
    pub scheduled_time: Option<i64>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_batch_commit_and_push_at_end(
    db: State<'_, Db>,
    repository_id: i64,
    items: Vec<BatchCommitScheduleItem>,
    remote_name: String,
    push_time: Option<i64>,
) -> AppResult<(Vec<DeliveryJob>, DeliveryJob)> {
    validation::validate_positive_id("repository_id", repository_id)?;
    let remote = validation::validate_remote_name(&remote_name)?;
    if let Some(ts) = push_time {
        validation::validate_schedule_timestamp(ts)?;
    }
    let mut tuples: Vec<(i64, String, Option<i64>)> = Vec::with_capacity(items.len());
    for i in items {
        validation::validate_positive_id("queue_item_id", i.queue_item_id)?;
        let branch = validation::validate_branch_name(&i.target_branch)?.to_string();
        if let Some(ts) = i.scheduled_time {
            validation::validate_schedule_timestamp(ts)?;
        }
        tuples.push((i.queue_item_id, branch, i.scheduled_time));
    }
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    let sanitized_url = validation::validate_configured_remote(Path::new(&repo.path), remote)?;
    db.create_batch_commit_and_push_at_end(
        &job_key("batch-end", repository_id),
        repository_id,
        &tuples,
        remote,
        Some(&sanitized_url),
        push_time,
    )
    .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn execute_push_existing_now(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    repository_id: i64,
    target_branch: String,
    remote_name: String,
    commit_oid: String,
) -> AppResult<PushAttemptResultDto> {
    validation::validate_positive_id("repository_id", repository_id)?;
    let branch = validation::validate_branch_name(&target_branch)?.to_string();
    let remote = validation::validate_remote_name(&remote_name)?.to_string();
    let oid = validation::validate_full_oid(&commit_oid)?.to_string();
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    let sanitized_url = validation::validate_configured_remote(Path::new(&repo.path), &remote)?;
    let job = db
        .create_push_job(
            &job_key("push-now", repository_id),
            repository_id,
            None,
            None,
            &branch,
            &remote,
            Some(&sanitized_url),
            Some(&oid),
            Some(crate::now_secs()),
        )
        .map_err(AppError::from_db_err)?;
    let lock = locks.get_lock(repository_id);
    let db_cloned = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock
            .lock()
            .map_err(|_| AppError::lock_poisoned("repository execution lock"))?;
        let outcome = push::push_explicit_commit_oid(Path::new(&repo.path), &remote, &branch, &oid);
        match outcome {
            PushOutcome::ConfirmedSuccess { detail } => {
                let _ = db_cloned.update_delivery_job_status_with_source(
                    job.id,
                    "completed",
                    "yes",
                    "yes",
                    Some(&oid),
                    None,
                    Some("remote_verified"),
                );
                Ok(PushAttemptResultDto {
                    outcome: "success".to_string(),
                    code: None,
                    detail,
                })
            }
            PushOutcome::ConfirmedRejection { code, detail } => {
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "paused",
                    "yes",
                    "no",
                    Some(&oid),
                    Some(&detail),
                );
                Ok(PushAttemptResultDto {
                    outcome: "rejected".to_string(),
                    code: Some(code.to_string()),
                    detail,
                })
            }
            PushOutcome::ConfirmedPreSendFailure { code, detail } => {
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "paused",
                    "yes",
                    "no",
                    Some(&oid),
                    Some(&detail),
                );
                Ok(PushAttemptResultDto {
                    outcome: "pre_send_failed".to_string(),
                    code: Some(code.to_string()),
                    detail,
                })
            }
            PushOutcome::UnknownOutcome { code, detail } => {
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "uncertain",
                    "yes",
                    "unknown",
                    Some(&oid),
                    Some(&detail),
                );
                Ok(PushAttemptResultDto {
                    outcome: "unknown".to_string(),
                    code: Some(code.to_string()),
                    detail,
                })
            }
        }
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Run Check remote before retrying push.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_remote_for_item(
    db: State<'_, Db>,
    item_id: i64,
    remote_name: Option<String>,
) -> AppResult<RemoteCheckResultDto> {
    let ctx = db
        .get_queue_item_context(item_id)
        .map_err(AppError::from_db_err)?;
    let hash = ctx
        .item
        .commit_hash
        .clone()
        .filter(|h| !h.trim().is_empty())
        .ok_or_else(|| {
            AppError::validation(
                "MISSING_COMMIT_OID",
                "Item has no confirmed local commit OID to verify on remote.",
                "Commit locally before checking the remote.",
            )
        })?;
    let remote = remote_name
        .filter(|r| !r.trim().is_empty())
        .unwrap_or_else(|| "origin".to_string());
    let db_cloned = db.inner().clone();
    let repo_path = ctx.repository.path.clone();
    let branch = ctx.item.target_branch.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let verification =
            push::verify_remote_commit_status(Path::new(&repo_path), &remote, &branch, &hash);
        match verification {
            RemoteVerification::ConfirmedPresent {
                remote_tip_oid,
                exact_match,
                detail,
            } => {
                if ctx.item.status == "PushPending" {
                    let _ = db_cloned.complete_execution(item_id, &hash);
                }
                let _ = db_cloned.add_activity_event(
                    "info",
                    Some(ctx.repository.id),
                    Some(item_id),
                    "remote_check_present",
                    &detail,
                    None,
                );
                Ok(RemoteCheckResultDto {
                    status: "present".to_string(),
                    exact_match,
                    remote_tip_oid: Some(remote_tip_oid),
                    detail,
                })
            }
            RemoteVerification::Unconfirmed {
                remote_tip_oid,
                detail,
            } => {
                let _ = db_cloned.add_activity_event(
                    "warning",
                    Some(ctx.repository.id),
                    Some(item_id),
                    "remote_check_unconfirmed",
                    &detail,
                    None,
                );
                Ok(RemoteCheckResultDto {
                    status: "unconfirmed".to_string(),
                    exact_match: false,
                    remote_tip_oid,
                    detail,
                })
            }
        }
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry checking the remote.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_repo_branches(db: State<'_, Db>, repository_id: i64) -> AppResult<Vec<String>> {
    let repo = db
        .get_repository(repository_id)
        .map_err(AppError::from_db_err)?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = std::process::Command::new("git")
            .args([
                "-C",
                &repo.path,
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.pager=cat",
                "-c",
                "diff.external=",
                "for-each-ref",
                "--format=%(refname:short)",
                "refs/heads",
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .map_err(|e| {
                AppError::validation(
                    "BRANCH_LIST_FAILED",
                    format!("Failed listing branches: {e}"),
                    "Verify Git is installed and the repository is accessible.",
                )
            })?;
        if !out.status.success() {
            return Err(AppError::validation(
                "BRANCH_LIST_FAILED",
                String::from_utf8_lossy(&out.stderr).trim().to_string(),
                "Verify repository integrity.",
            ));
        }
        Ok(String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect())
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry listing branches.",
        )
    })?
}
