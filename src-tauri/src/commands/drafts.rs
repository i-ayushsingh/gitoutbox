//! Template, draft queue item, and snapshot IPC commands.

use crate::db::{Db, DraftSnapshot, SnapshotStorageUsage};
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
pub async fn list_templates(db: State<'_, Db>) -> Result<Vec<TemplateDto>, String> {
    db.list_templates()
        .map(|ts| ts.into_iter().map(template_to_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_template(
    db: State<'_, Db>,
    name: String,
    template: String,
) -> Result<(), String> {
    db.create_template(&name, &template)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_template(
    db: State<'_, Db>,
    name: String,
    template: String,
) -> Result<(), String> {
    db.update_template(&name, &template)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn duplicate_template(db: State<'_, Db>, source_name: String) -> Result<String, String> {
    db.duplicate_template(&source_name)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_template(db: State<'_, Db>, name: String) -> Result<(), String> {
    db.delete_template(&name).map_err(|e| e.to_string())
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
) -> Result<i64, String> {
    db.create_queue_item(
        repository_id,
        &target_branch,
        &title,
        &commit_message,
        &files,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn batch_create_queue_items(
    db: State<'_, Db>,
    repository_id: i64,
    target_branch: String,
    items: Vec<crate::db::BatchItem>,
) -> Result<BatchResultDto, String> {
    db.batch_create_queue_items(repository_id, &target_branch, &items)
        .map(|r| BatchResultDto {
            created_ids: r.created_ids,
            count: r.count,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_queue_item(db: State<'_, Db>, id: i64) -> Result<QueueItemDto, String> {
    db.get_queue_item(id)
        .map(item_to_dto)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_queue_items(
    db: State<'_, Db>,
    repository_id: i64,
) -> Result<Vec<QueueItemDto>, String> {
    db.list_queue_items(repository_id)
        .map(|is| is.into_iter().map(item_to_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_assigned_files(
    db: State<'_, Db>,
    repository_id: i64,
) -> Result<Vec<AssignedFileDto>, String> {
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
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_file_conflicts(
    db: State<'_, Db>,
    repository_id: i64,
    paths: Vec<String>,
) -> Result<Vec<FileConflictDto>, String> {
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
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_queue_item(
    db: State<'_, Db>,
    id: i64,
    title: String,
    commit_message: String,
) -> Result<(), String> {
    db.update_queue_item(id, &title, &commit_message)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_queue_item_full(
    db: State<'_, Db>,
    id: i64,
    commit_message: String,
    target_branch: String,
    files: Vec<crate::db::QueueItemFile>,
    confirm_refingerprint: Option<bool>,
) -> Result<(), String> {
    db.update_queue_item_full_checked(
        id,
        &commit_message,
        &target_branch,
        &files,
        confirm_refingerprint.unwrap_or(false),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_queue_item(db: State<'_, Db>, id: i64) -> Result<(), String> {
    db.remove_queue_item(id).map_err(|e| e.to_string())
}

fn snapshot_store(app: &tauri::AppHandle) -> Result<SnapshotStore, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed resolving app data dir: {e}"))?;
    Ok(SnapshotStore::new(&dir))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_draft_snapshot(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
) -> Result<DraftSnapshot, String> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || store.capture_for_item(&db, item_id))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_snapshot_status(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
) -> Result<SnapshotStatusDto, String> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || store.get_status(&db, item_id))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn compare_snapshot_to_worktree(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
) -> Result<SnapshotComparisonDto, String> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || store.compare_to_worktree(&db, item_id))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn diff_snapshot_file(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
    file_path: String,
) -> Result<super::diff::FileDiffDto, String> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store.diff_file_to_worktree(&db, item_id, &file_path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn revise_draft_snapshot(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    item_id: i64,
) -> Result<DraftSnapshot, String> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || store.capture_for_item(&db, item_id))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_snapshot_storage_usage(db: State<'_, Db>) -> Result<SnapshotStorageUsage, String> {
    db.get_snapshot_storage_usage().map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn gc_snapshots(app: tauri::AppHandle, db: State<'_, Db>) -> Result<GcResultDto, String> {
    let db = db.inner().clone();
    let store = snapshot_store(&app)?;
    tauri::async_runtime::spawn_blocking(move || store.gc_orphans(&db, ORPHAN_GRACE_SECONDS))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}
