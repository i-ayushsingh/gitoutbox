//! Template, draft queue item, and snapshot IPC commands.

use crate::db::{Db, DraftSnapshot, SnapshotStorageUsage};
use crate::error::{AppError, AppResult};
use crate::snapshot_store::{
    GcResultDto, SnapshotComparisonDto, SnapshotStatusDto, SnapshotStore, ORPHAN_GRACE_SECONDS,
};
use serde::Serialize;
use tauri::{Manager, State};

#[derive(Serialize)]
pub struct TemplateDto {
    pub name: String,
    pub template: String,
}

fn template_to_dto(t: crate::db::Template) -> TemplateDto {
    TemplateDto {
        name: t.name,
        template: t.template,
    }
}

#[tauri::command]
pub async fn list_templates(db: State<'_, Db>) -> AppResult<Vec<TemplateDto>> {
    db.list_templates()
        .map(|ts| ts.into_iter().map(template_to_dto).collect())
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_template(db: State<'_, Db>, name: String, template: String) -> AppResult<()> {
    db.create_template(&name, &template)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_template(db: State<'_, Db>, name: String, template: String) -> AppResult<()> {
    db.update_template(&name, &template)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn duplicate_template(db: State<'_, Db>, source_name: String) -> AppResult<String> {
    db.duplicate_template(&source_name)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_template(db: State<'_, Db>, name: String) -> AppResult<()> {
    db.delete_template(&name).map_err(AppError::from_db_err)
}

#[derive(Serialize)]
pub struct QueueItemFileDto {
    pub path: String,
    pub original_path: Option<String>,
    pub change_type: String,
}

#[derive(Serialize)]
pub struct QueueItemDto {
    pub id: i64,
    pub queue_id: i64,
    pub repository_id: i64,
    pub title: String,
    pub commit_message: String,
    pub target_branch: String,
    pub execution_mode: String,
    pub status: String,
    pub scheduled_time: Option<i64>,
    pub commit_hash: Option<String>,
    pub last_error: Option<String>,
    pub files: Vec<QueueItemFileDto>,
    pub updated_at: i64,
}

#[derive(Serialize)]
pub struct AssignedFileDto {
    pub path: String,
    pub item_id: i64,
    pub commit_message: String,
}

#[derive(Serialize)]
pub struct BatchResultDto {
    pub created_ids: Vec<i64>,
    pub count: usize,
}

#[derive(Serialize)]
pub struct FileConflictDto {
    pub path: String,
    pub existing_item_id: i64,
    pub existing_message: String,
}

fn item_file_to_dto(f: crate::db::QueueItemFile) -> QueueItemFileDto {
    QueueItemFileDto {
        path: f.path,
        original_path: f.original_path,
        change_type: f.change_type,
    }
}

pub(super) fn item_to_dto(i: crate::db::QueueItem) -> QueueItemDto {
    QueueItemDto {
        id: i.id,
        queue_id: i.queue_id,
        repository_id: i.repository_id,
        title: i.title,
        commit_message: i.commit_message,
        target_branch: i.target_branch,
        execution_mode: i.execution_mode,
        status: i.status,
        scheduled_time: i.scheduled_time,
        commit_hash: i.commit_hash,
        last_error: i.last_error,
        files: i.files.into_iter().map(item_file_to_dto).collect(),
        updated_at: i.updated_at,
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_queue_item(
    db: State<'_, Db>,
    repository_id: i64,
    target_branch: String,
    files: Vec<crate::db::QueueItemFile>,
    title: String,
    commit_message: String,
) -> AppResult<i64> {
    db.create_queue_item(
        repository_id,
        &target_branch,
        &title,
        &commit_message,
        &files,
    )
    .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn batch_create_queue_items(
    db: State<'_, Db>,
    repository_id: i64,
    target_branch: String,
    items: Vec<crate::db::BatchItem>,
) -> AppResult<BatchResultDto> {
    db.batch_create_queue_items(repository_id, &target_branch, &items)
        .map(|r| BatchResultDto {
            created_ids: r.created_ids,
            count: r.count,
        })
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_queue_item(db: State<'_, Db>, id: i64) -> AppResult<QueueItemDto> {
    db.get_queue_item(id)
        .map(item_to_dto)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_queue_items(
    db: State<'_, Db>,
    repository_id: i64,
) -> AppResult<Vec<QueueItemDto>> {
    db.list_queue_items(repository_id)
        .map(|is| is.into_iter().map(item_to_dto).collect())
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_assigned_files(
    db: State<'_, Db>,
    repository_id: i64,
) -> AppResult<Vec<AssignedFileDto>> {
    db.list_assigned_files(repository_id)
        .map(|fs| {
            fs.into_iter()
                .map(|(path, item_id, commit_message)| AssignedFileDto {
                    path,
                    item_id,
                    commit_message,
                })
                .collect()
        })
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_file_conflicts(
    db: State<'_, Db>,
    repository_id: i64,
    paths: Vec<String>,
) -> AppResult<Vec<FileConflictDto>> {
    db.check_file_conflicts(repository_id, &paths)
        .map(|cs| {
            cs.into_iter()
                .map(|c| FileConflictDto {
                    path: c.path,
                    existing_item_id: c.existing_item_id,
                    existing_message: c.existing_message,
                })
                .collect()
        })
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_queue_item(
    db: State<'_, Db>,
    id: i64,
    title: String,
    commit_message: String,
) -> AppResult<()> {
    db.update_queue_item(id, &title, &commit_message)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_queue_item_full(
    db: State<'_, Db>,
    id: i64,
    commit_message: String,
    target_branch: String,
    files: Vec<crate::db::QueueItemFile>,
    confirm_refingerprint: Option<bool>,
) -> AppResult<()> {
    db.update_queue_item_full_checked(
        id,
        &commit_message,
        &target_branch,
        &files,
        confirm_refingerprint.unwrap_or(false),
    )
    .map_err(AppError::from_db_err)
}

#[tauri::command]
pub async fn remove_queue_item(db: State<'_, Db>, id: i64) -> AppResult<()> {
    db.remove_queue_item(id).map_err(AppError::from_db_err)
}

fn snapshot_store(app: &tauri::AppHandle) -> AppResult<SnapshotStore> {
    let dir = app.path().app_data_dir().map_err(|e| {
        AppError::validation(
            "PATH_RESOLVE_FAILED",
            format!("Failed resolving app data dir: {e}"),
            "Verify application storage permissions.",
        )
    })?;
    Ok(SnapshotStore::new(&dir))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_draft_snapshot(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
) -> AppResult<DraftSnapshot> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store
            .capture_for_item(&db, item_id)
            .map_err(|e| AppError::from_ipc_str("SNAPSHOT_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry capturing snapshot.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_snapshot_status(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
) -> AppResult<SnapshotStatusDto> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store
            .get_status(&db, item_id)
            .map_err(|e| AppError::from_ipc_str("SNAPSHOT_STATUS_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry checking snapshot status.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn compare_snapshot_to_worktree(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
) -> AppResult<SnapshotComparisonDto> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store
            .compare_to_worktree(&db, item_id)
            .map_err(|e| AppError::from_ipc_str("SNAPSHOT_COMPARE_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry comparing snapshot.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn diff_snapshot_file(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
    file_path: String,
) -> AppResult<super::diff::FileDiffDto> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store
            .diff_file_to_worktree(&db, item_id, &file_path)
            .map_err(|e| AppError::from_ipc_str("SNAPSHOT_DIFF_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry loading snapshot diff.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn revise_draft_snapshot(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
) -> AppResult<DraftSnapshot> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store
            .capture_for_item(&db, item_id)
            .map_err(|e| AppError::from_ipc_str("SNAPSHOT_REVISE_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry revising snapshot.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_snapshot_storage_usage(db: State<'_, Db>) -> AppResult<SnapshotStorageUsage> {
    db.get_snapshot_storage_usage()
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gc_snapshots(app: tauri::AppHandle, db: State<'_, Db>) -> AppResult<GcResultDto> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store
            .gc_orphans(&db, ORPHAN_GRACE_SECONDS)
            .map_err(|e| AppError::from_ipc_str("SNAPSHOT_GC_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry garbage collection.",
        )
    })?
}
