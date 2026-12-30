//! Execution, retry, attempt history, and recovery IPC commands.

use crate::db::{Db, ExecutionAttempt};
use crate::snapshot_store::SnapshotStore;
use tauri::{Manager, State};

fn snapshot_store(app: &tauri::AppHandle) -> Option<SnapshotStore> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| SnapshotStore::new(&dir))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn execute_item(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_id: i64,
    repository_path: String,
) -> Result<String, String> {
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    let store = snapshot_store(&app);
    tauri::async_runtime::spawn_blocking(move || {
        crate::execution::execute_item_with_store(
            &db,
            &locks,
            store.as_ref(),
            item_id,
            &repository_path,
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// Execute a push-at-end batch through the shared Phase 4/5E orchestration.
#[tauri::command(rename_all = "snake_case")]
pub async fn execute_batch(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_ids: Vec<i64>,
    repository_path: String,
) -> Result<Vec<(i64, String)>, String> {
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    let store = snapshot_store(&app);
    tauri::async_runtime::spawn_blocking(move || {
        crate::execution::execute_batch_with_store(
            &db,
            &locks,
            store.as_ref(),
            &item_ids,
            &repository_path,
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn retry_paused_items(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_ids: Vec<i64>,
    repository_path: String,
) -> Result<(), String> {
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    let store = snapshot_store(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut errors = Vec::new();
        for id in item_ids {
            if let Err(err) = crate::execution::execute_item_with_store(
                &db,
                &locks,
                store.as_ref(),
                id,
                &repository_path,
            ) {
                errors.push(format!("Item {id}: {err}"));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_execution_attempts(
    db: State<'_, Db>,
    queue_item_id: Option<i64>,
    repository_id: Option<i64>,
    limit: Option<i64>,
) -> Result<Vec<ExecutionAttempt>, String> {
    db.list_execution_attempts(queue_item_id, repository_id, limit.unwrap_or(50))
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn resolve_uncertain_attempt(
    db: State<'_, Db>,
    attempt_id: i64,
    resolution: String,
    commit_hash: Option<String>,
) -> Result<(), String> {
    crate::execution::resolve_uncertain_attempt(
        &db,
        attempt_id,
        &resolution,
        commit_hash.as_deref(),
    )
}
