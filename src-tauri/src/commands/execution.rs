//! Execution, retry, attempt history, and recovery IPC commands.

use crate::db::{Db, ExecutionAttempt};
use crate::error::{AppError, AppResult};
use crate::snapshot_store::SnapshotStore;
use tauri::State;

fn snapshot_store(app: &tauri::AppHandle) -> Option<SnapshotStore> {
    crate::sandbox::resolve_app_data_dir(app)
        .ok()
        .map(|dir| SnapshotStore::new(&dir))
}

fn verify_item_repo_path(db: &Db, item_id: i64, supplied_path: &str) -> AppResult<String> {
    crate::validation::validate_positive_id("item_id", item_id)?;
    let ctx = db
        .get_queue_item_context(item_id)
        .map_err(AppError::from_db_err)?;
    let canon_registered = std::fs::canonicalize(&ctx.repository.path)
        .unwrap_or_else(|_| std::path::PathBuf::from(&ctx.repository.path));
    let canon_supplied = std::fs::canonicalize(supplied_path)
        .unwrap_or_else(|_| std::path::PathBuf::from(supplied_path));
    if canon_registered != canon_supplied {
        return Err(AppError::validation(
            "REPOSITORY_MISMATCH",
            "Supplied repository path does not match the registered repository owning this item.",
            "Refresh the repository view and retry.",
        ));
    }
    Ok(ctx.repository.path)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn execute_item(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_id: i64,
    repository_path: String,
) -> AppResult<String> {
    let verified_path = verify_item_repo_path(&db, item_id, &repository_path)?;
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    let store = snapshot_store(&app);
    tauri::async_runtime::spawn_blocking(move || {
        crate::execution::execute_item_with_store(
            &db,
            &locks,
            store.as_ref(),
            item_id,
            &verified_path,
        )
        .map_err(|e| AppError::from_ipc_str("EXECUTION_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Inspect repository state before retrying.",
        )
    })?
}

/// Execute a push-at-end batch through the shared Phase 4/5E orchestration.
#[tauri::command(rename_all = "snake_case")]
pub async fn execute_batch(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_ids: Vec<i64>,
    repository_path: String,
) -> AppResult<Vec<(i64, String)>> {
    if item_ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut verified_path = String::new();
    for &id in &item_ids {
        verified_path = verify_item_repo_path(&db, id, &repository_path)?;
    }
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    let store = snapshot_store(&app);
    tauri::async_runtime::spawn_blocking(move || {
        crate::execution::execute_batch_with_store(
            &db,
            &locks,
            store.as_ref(),
            &item_ids,
            &verified_path,
        )
        .map_err(|e| AppError::from_ipc_str("BATCH_EXECUTION_FAILED", e))
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Inspect repository state before retrying.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn retry_paused_items(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_ids: Vec<i64>,
    repository_path: String,
) -> AppResult<()> {
    let mut verified_paths = Vec::with_capacity(item_ids.len());
    for &id in &item_ids {
        verified_paths.push((id, verify_item_repo_path(&db, id, &repository_path)?));
    }
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    let store = snapshot_store(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut errors = Vec::new();
        for (id, verified_path) in verified_paths {
            if let Err(err) = crate::execution::execute_item_with_store(
                &db,
                &locks,
                store.as_ref(),
                id,
                &verified_path,
            ) {
                errors.push(format!("Item {id}: {err}"));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(AppError::from_ipc_str(
                "RETRY_PARTIAL_FAILED",
                errors.join("; "),
            ))
        }
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Inspect repository state before retrying.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_execution_attempts(
    db: State<'_, Db>,
    queue_item_id: Option<i64>,
    repository_id: Option<i64>,
    limit: Option<i64>,
) -> AppResult<Vec<ExecutionAttempt>> {
    db.list_execution_attempts(queue_item_id, repository_id, limit.unwrap_or(50))
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn resolve_uncertain_attempt(
    db: State<'_, Db>,
    attempt_id: i64,
    resolution: String,
    commit_hash: Option<String>,
    manual_override: Option<bool>,
    manual_override_reason: Option<String>,
) -> AppResult<()> {
    crate::validation::validate_positive_id("attempt_id", attempt_id)?;
    crate::execution::resolve_uncertain_attempt_with_override(
        &db,
        attempt_id,
        &resolution,
        commit_hash.as_deref(),
        manual_override.unwrap_or(false),
        manual_override_reason.as_deref(),
    )
    .map_err(|e| AppError::from_ipc_str("RECOVERY_REJECTED", e))
}
