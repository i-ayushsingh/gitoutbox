//! Independent commit & push delivery job IPC commands (Phase 5F).

use std::path::Path;

use gitoutbox_core::push::{
    self, LocalCommitSummary, OutgoingCommitsInfo, PushOutcome, RemoteInfo, RemoteVerification,
};
use serde::Serialize;
use tauri::State;

use crate::db::{Db, DeliveryJob};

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
pub async fn list_remotes(
    db: State<'_, Db>,
    repository_id: i64,
) -> Result<Vec<RemoteInfoDto>, String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        push::list_remotes(Path::new(&repo.path)).map(|v| v.into_iter().map(Into::into).collect())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_local_commits(
    db: State<'_, Db>,
    repository_id: i64,
    branch: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<LocalCommitDto>, String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        push::list_local_commits(
            Path::new(&repo.path),
            branch.as_deref(),
            limit.unwrap_or(30),
        )
        .map(|v| v.into_iter().map(Into::into).collect())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn inspect_outgoing_commits(
    db: State<'_, Db>,
    repository_id: i64,
    remote_name: String,
    target_branch: String,
    target_commit_oid: String,
) -> Result<OutgoingCommitsDto, String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        push::inspect_outgoing_commits(
            Path::new(&repo.path),
            &remote_name,
            &target_branch,
            &target_commit_oid,
        )
        .map(Into::into)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_commit_job(
    db: State<'_, Db>,
    repository_id: i64,
    queue_item_id: i64,
    target_branch: String,
    scheduled_time: Option<i64>,
) -> Result<DeliveryJob, String> {
    db.create_commit_job(
        &job_key("commit", queue_item_id),
        repository_id,
        Some(queue_item_id),
        &target_branch,
        scheduled_time,
        "absolute",
        None,
    )
    .map_err(|e| e.to_string())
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
) -> Result<DeliveryJob, String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    let sanitized_url = push::list_remotes(Path::new(&repo.path))
        .ok()
        .and_then(|rs| rs.into_iter().find(|r| r.name == remote_name))
        .map(|r| r.sanitized_url);
    db.create_push_job(
        &job_key("push", repository_id),
        repository_id,
        queue_item_id,
        depends_on_job_id,
        &target_branch,
        &remote_name,
        sanitized_url.as_deref(),
        target_commit_oid.as_deref(),
        scheduled_time,
    )
    .map_err(|e| e.to_string())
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
) -> Result<(DeliveryJob, DeliveryJob), String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    let sanitized_url = push::list_remotes(Path::new(&repo.path))
        .ok()
        .and_then(|rs| rs.into_iter().find(|r| r.name == remote_name))
        .map(|r| r.sanitized_url);
    db.create_commit_and_push_jobs(
        &job_key("pair", queue_item_id),
        repository_id,
        Some(queue_item_id),
        &target_branch,
        &remote_name,
        sanitized_url.as_deref(),
        commit_time,
        push_time,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_existing_commit_push(
    db: State<'_, Db>,
    repository_id: i64,
    target_branch: String,
    remote_name: String,
    commit_oid: String,
    scheduled_time: Option<i64>,
) -> Result<DeliveryJob, String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    let sanitized_url = push::list_remotes(Path::new(&repo.path))
        .ok()
        .and_then(|rs| rs.into_iter().find(|r| r.name == remote_name))
        .map(|r| r.sanitized_url);
    db.create_push_job(
        &job_key("existing-push", repository_id),
        repository_id,
        None,
        None,
        &target_branch,
        &remote_name,
        sanitized_url.as_deref(),
        Some(&commit_oid),
        scheduled_time,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_delivery_jobs(
    db: State<'_, Db>,
    repository_id: Option<i64>,
    status: Option<String>,
) -> Result<Vec<DeliveryJob>, String> {
    db.list_delivery_jobs(repository_id, status.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cancel_delivery_job(db: State<'_, Db>, job_id: i64) -> Result<(), String> {
    db.cancel_delivery_job(job_id).map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn reschedule_delivery_job(
    db: State<'_, Db>,
    job_id: i64,
    new_time: i64,
) -> Result<(), String> {
    db.reschedule_delivery_job(job_id, new_time)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_remote_delivery_job(
    db: State<'_, Db>,
    job_id: i64,
) -> Result<RemoteCheckResultDto, String> {
    let job = db.get_delivery_job(job_id).map_err(|e| e.to_string())?;
    if job.job_kind != "push" {
        return Err("Only push jobs support remote verification.".to_string());
    }
    let repo = db
        .get_repository(job.repository_id)
        .map_err(|e| e.to_string())?;
    let remote = job
        .remote_name
        .clone()
        .ok_or_else(|| "Push job has no remote configured.".to_string())?;
    let oid = job
        .target_commit_oid
        .clone()
        .ok_or_else(|| "Push job has no target commit OID yet.".to_string())?;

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
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "completed",
                    "yes",
                    "yes",
                    Some(&oid),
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
            } => Ok(RemoteCheckResultDto {
                status: "unconfirmed".to_string(),
                exact_match: false,
                remote_tip_oid,
                detail,
            }),
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn retry_push_delivery_job(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    job_id: i64,
) -> Result<PushAttemptResultDto, String> {
    let job = db.get_delivery_job(job_id).map_err(|e| e.to_string())?;
    if job.job_kind != "push" {
        return Err("Only push jobs can be retried as push-only.".to_string());
    }
    let repo = db
        .get_repository(job.repository_id)
        .map_err(|e| e.to_string())?;
    let remote = job
        .remote_name
        .clone()
        .ok_or_else(|| "Push job has no remote configured.".to_string())?;
    let oid = job
        .target_commit_oid
        .clone()
        .ok_or_else(|| "Push job has no target commit OID.".to_string())?;
    let lock = locks.get_lock(job.repository_id);
    let db_cloned = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock
            .lock()
            .map_err(|_| "Repository execution lock is poisoned.".to_string())?;
        let outcome = push::push_explicit_commit_oid(
            Path::new(&repo.path),
            &remote,
            &job.target_branch,
            &oid,
        );
        match outcome {
            PushOutcome::ConfirmedSuccess { detail } => {
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "completed",
                    "yes",
                    "yes",
                    Some(&oid),
                    None,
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
    .map_err(|e| format!("Task join error: {e}"))?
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
) -> Result<(Vec<DeliveryJob>, DeliveryJob), String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    let sanitized_url = push::list_remotes(Path::new(&repo.path))
        .ok()
        .and_then(|rs| rs.into_iter().find(|r| r.name == remote_name))
        .map(|r| r.sanitized_url);
    let tuples: Vec<(i64, String, Option<i64>)> = items
        .into_iter()
        .map(|i| (i.queue_item_id, i.target_branch, i.scheduled_time))
        .collect();
    db.create_batch_commit_and_push_at_end(
        &job_key("batch-end", repository_id),
        repository_id,
        &tuples,
        &remote_name,
        sanitized_url.as_deref(),
        push_time,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn execute_push_existing_now(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    repository_id: i64,
    target_branch: String,
    remote_name: String,
    commit_oid: String,
) -> Result<PushAttemptResultDto, String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    let sanitized_url = push::list_remotes(Path::new(&repo.path))
        .ok()
        .and_then(|rs| rs.into_iter().find(|r| r.name == remote_name))
        .map(|r| r.sanitized_url);
    let job = db
        .create_push_job(
            &job_key("push-now", repository_id),
            repository_id,
            None,
            None,
            &target_branch,
            &remote_name,
            sanitized_url.as_deref(),
            Some(&commit_oid),
            Some(crate::now_secs()),
        )
        .map_err(|e| e.to_string())?;
    let lock = locks.get_lock(repository_id);
    let db_cloned = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock
            .lock()
            .map_err(|_| "Repository execution lock is poisoned.".to_string())?;
        let outcome = push::push_explicit_commit_oid(
            Path::new(&repo.path),
            &remote_name,
            &target_branch,
            &commit_oid,
        );
        match outcome {
            PushOutcome::ConfirmedSuccess { detail } => {
                let _ = db_cloned.update_delivery_job_status(
                    job.id,
                    "completed",
                    "yes",
                    "yes",
                    Some(&commit_oid),
                    None,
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
                    Some(&commit_oid),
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
                    Some(&commit_oid),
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
                    Some(&commit_oid),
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
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_repo_branches(
    db: State<'_, Db>,
    repository_id: i64,
) -> Result<Vec<String>, String> {
    let repo = db
        .get_repository(repository_id)
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = std::process::Command::new("git")
            .args([
                "-C",
                &repo.path,
                "for-each-ref",
                "--format=%(refname:short)",
                "refs/heads",
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .map_err(|e| format!("Failed listing branches: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}
