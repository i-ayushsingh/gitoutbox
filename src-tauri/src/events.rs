//! Typed Tauri backend event emitter (Phase 5H).
//!
//! Emits structured, sanitized invalidation events so React views stay live
//! without redundant continuous polling:
//! - `repo:status`
//! - `queue:changed`
//! - `job:updated`
//! - `scheduler:state`
//! - `activity:appended`

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::logging::redact_for_logs;

pub const EVENT_REPO_STATUS: &str = "repo:status";
pub const EVENT_QUEUE_CHANGED: &str = "queue:changed";
pub const EVENT_JOB_UPDATED: &str = "job:updated";
pub const EVENT_SCHEDULER_STATE: &str = "scheduler:state";
pub const EVENT_ACTIVITY_APPENDED: &str = "activity:appended";

#[derive(Debug, Clone, Serialize)]
pub struct RepoStatusPayload {
    pub repository_id: i64,
    pub branch: Option<String>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueueChangedPayload {
    pub repository_id: Option<i64>,
    pub item_id: Option<i64>,
    pub reason: String,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct JobUpdatedPayload {
    pub job_id: i64,
    pub repository_id: i64,
    pub job_kind: String,
    pub status: String,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchedulerStatePayload {
    pub paused: bool,
    pub shutting_down: bool,
    pub drift_note: Option<String>,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActivityAppendedPayload {
    pub level: String,
    pub event_type: String,
    pub repository_id: Option<i64>,
    pub queue_item_id: Option<i64>,
    pub message: String,
    pub ts: i64,
}

pub fn emit_repo_status(app: &AppHandle, repository_id: i64, branch: Option<String>) {
    let payload = RepoStatusPayload {
        repository_id,
        branch,
        ts: crate::now_secs(),
    };
    let _ = app.emit(EVENT_REPO_STATUS, payload);
}

pub fn emit_queue_changed(
    app: &AppHandle,
    repository_id: Option<i64>,
    item_id: Option<i64>,
    reason: &str,
) {
    let payload = QueueChangedPayload {
        repository_id,
        item_id,
        reason: redact_for_logs(reason),
        ts: crate::now_secs(),
    };
    let _ = app.emit(EVENT_QUEUE_CHANGED, payload);
}

pub fn emit_job_updated(
    app: &AppHandle,
    job_id: i64,
    repository_id: i64,
    job_kind: &str,
    status: &str,
) {
    let payload = JobUpdatedPayload {
        job_id,
        repository_id,
        job_kind: job_kind.to_string(),
        status: status.to_string(),
        ts: crate::now_secs(),
    };
    let _ = app.emit(EVENT_JOB_UPDATED, payload);
}

pub fn emit_scheduler_state(
    app: &AppHandle,
    paused: bool,
    shutting_down: bool,
    drift_note: Option<&str>,
) {
    let payload = SchedulerStatePayload {
        paused,
        shutting_down,
        drift_note: drift_note.map(redact_for_logs),
        ts: crate::now_secs(),
    };
    let _ = app.emit(EVENT_SCHEDULER_STATE, payload);
}

pub fn emit_activity_appended(
    app: &AppHandle,
    level: &str,
    event_type: &str,
    repository_id: Option<i64>,
    queue_item_id: Option<i64>,
    message: &str,
) {
    let payload = ActivityAppendedPayload {
        level: level.to_string(),
        event_type: event_type.to_string(),
        repository_id,
        queue_item_id,
        message: redact_for_logs(message),
        ts: crate::now_secs(),
    };
    let _ = app.emit(EVENT_ACTIVITY_APPENDED, payload);
}
