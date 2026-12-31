//! Scheduling, rescheduling, and preview calculation IPC commands.

use super::drafts::{item_to_dto, QueueItemDto};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::snapshot_store::SnapshotStore;
use tauri::{Manager, State};

#[derive(serde::Deserialize)]
pub struct ScheduleAssignmentInput {
    pub item_id: i64,
    pub scheduled_time: i64,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_items(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    repository_id: i64,
    assignments: Vec<ScheduleAssignmentInput>,
    repo_path: String,
) -> AppResult<()> {
    let db = db.inner().clone();
    let app_data = app.path().app_data_dir().map_err(|e| {
        AppError::validation(
            "PATH_RESOLVE_FAILED",
            format!("Failed resolving app data dir: {e}"),
            "Verify application storage permissions.",
        )
    })?;
    let pairs: Vec<(i64, i64)> = assignments
        .iter()
        .map(|a| (a.item_id, a.scheduled_time))
        .collect();
    tauri::async_runtime::spawn_blocking(move || {
        let store = SnapshotStore::new(&app_data);
        for &(item_id, _) in &pairs {
            store
                .validate_schedulable(&db, item_id)
                .map_err(|e| AppError::from_ipc_str("SNAPSHOT_NOT_SCHEDULABLE", e))?;
        }
        db.schedule_items_with_fingerprints(repository_id, &pairs, &repo_path)
            .map_err(AppError::from_db_err)
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry scheduling.",
        )
    })?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn unschedule_items(db: State<'_, Db>, item_ids: Vec<i64>) -> AppResult<()> {
    db.unschedule_items(&item_ids)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_scheduled_items(
    db: State<'_, Db>,
    repository_id: i64,
    from_time: i64,
    to_time: i64,
) -> AppResult<Vec<QueueItemDto>> {
    db.list_scheduled_items(repository_id, from_time, to_time)
        .map(|is| is.into_iter().map(item_to_dto).collect())
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_all_scheduled_items(
    db: State<'_, Db>,
    from_time: Option<i64>,
    to_time: Option<i64>,
) -> AppResult<Vec<QueueItemDto>> {
    db.list_all_scheduled_items(from_time, to_time)
        .map(|is| is.into_iter().map(item_to_dto).collect())
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn reschedule_item(db: State<'_, Db>, item_id: i64, new_time: i64) -> AppResult<()> {
    db.reschedule_item(item_id, new_time)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn capture_fingerprints(
    db: State<'_, Db>,
    item_id: i64,
    repository_path: String,
) -> AppResult<()> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        use gitoutbox_core::executor;

        let context = db
            .get_queue_item_context(item_id)
            .map_err(AppError::from_db_err)?;
        let persisted = std::fs::canonicalize(&context.repository.path).map_err(|e| {
            AppError::validation(
                "REPO_UNAVAILABLE",
                format!("Persisted repository is unavailable: {e}"),
                "Verify the repository folder still exists.",
            )
        })?;
        let supplied = std::fs::canonicalize(&repository_path).map_err(|e| {
            AppError::validation(
                "REPO_UNAVAILABLE",
                format!("Supplied repository is unavailable: {e}"),
                "Verify the repository folder still exists.",
            )
        })?;
        if persisted != supplied {
            return Err(AppError::validation(
                "REPO_MISMATCH",
                "Repository identity mismatch",
                "Use the registered repository path.",
            ));
        }
        let file_details = db
            .get_item_file_details(item_id)
            .map_err(AppError::from_db_err)?;
        let fp_details: Vec<gitoutbox_core::git::FileForFingerprint> = file_details
            .iter()
            .map(|f| gitoutbox_core::git::FileForFingerprint {
                path: f.path.clone(),
                change_type: f.change_type.clone(),
                original_path: f.original_path.clone(),
            })
            .collect();
        let expected_paths = executor::expected_index_paths(&fp_details);
        executor::validate_all_paths(&supplied, &expected_paths).map_err(|e| {
            AppError::validation(
                "PATH_VALIDATION_FAILED",
                format!("Path validation failed: {e}"),
                "Inspect draft paths before capturing fingerprints.",
            )
        })?;
        let paths: Vec<String> = file_details.iter().map(|f| f.path.clone()).collect();
        let change_types: Vec<String> =
            file_details.iter().map(|f| f.change_type.clone()).collect();
        let original_paths: Vec<Option<String>> = file_details
            .iter()
            .map(|f| f.original_path.clone())
            .collect();
        let fps = executor::compute_fingerprints(&supplied, &paths, &change_types, &original_paths);
        let stored: Vec<Option<String>> = fps
            .iter()
            .map(|f| f.as_ref().map(|fp| fp.to_stored()))
            .collect();
        db.capture_fingerprints_str(item_id, &stored)
            .map_err(AppError::from_db_err)
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry capturing fingerprints.",
        )
    })?
}

#[derive(serde::Deserialize)]
pub struct DayConfigInput {
    pub day_start: i64,
    pub window_start_offset: i64,
    pub window_end_offset: i64,
    pub item_count: usize,
}

#[derive(serde::Deserialize)]
pub struct GenerateScheduleInput {
    pub mode: String,
    pub distribution: String,
    pub item_count: usize,
    pub exact_times: Vec<i64>,
    pub window_start: i64,
    pub window_end: i64,
    pub interval_start: i64,
    pub interval_seconds: i64,
    pub days: Vec<DayConfigInput>,
    pub min_gap_seconds: i64,
    pub seed: Option<u64>,
}

#[derive(serde::Serialize)]
pub struct ScheduleAssignmentDto {
    pub item_index: usize,
    pub scheduled_time: i64,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn compute_schedule(
    input: GenerateScheduleInput,
) -> AppResult<Vec<ScheduleAssignmentDto>> {
    use gitoutbox_core::scheduler::{
        generate_schedule, DayConfig, Distribution, ScheduleInput, ScheduleMode,
    };

    let mode = match input.mode.as_str() {
        "exact" => ScheduleMode::Exact,
        "window" => ScheduleMode::Window,
        "interval" => ScheduleMode::Interval,
        "multiday" => ScheduleMode::MultiDay,
        _ => {
            return Err(AppError::validation(
                "INVALID_SCHEDULE_MODE",
                format!("Invalid mode: {}", input.mode),
                "Select exact, window, interval, or multiday.",
            ))
        }
    };
    let distribution = match input.distribution.as_str() {
        "even" => Distribution::Even,
        "variable" => Distribution::Variable,
        _ => {
            return Err(AppError::validation(
                "INVALID_DISTRIBUTION",
                format!("Invalid distribution: {}", input.distribution),
                "Select even or variable distribution.",
            ))
        }
    };
    let days = input
        .days
        .into_iter()
        .map(|d| DayConfig {
            day_start: d.day_start,
            window_start_offset: d.window_start_offset,
            window_end_offset: d.window_end_offset,
            item_count: d.item_count,
        })
        .collect();

    let schedule_input = ScheduleInput {
        mode,
        distribution,
        item_count: input.item_count,
        exact_times: input.exact_times,
        window_start: input.window_start,
        window_end: input.window_end,
        interval_start: input.interval_start,
        interval_seconds: input.interval_seconds,
        days,
        min_gap_seconds: input.min_gap_seconds,
        seed: input.seed,
    };

    let output = generate_schedule(&schedule_input).map_err(|e| {
        AppError::validation(
            "INVALID_SCHEDULE",
            e.to_string(),
            "Adjust your scheduling window or item counts and try again.",
        )
    })?;
    Ok(output
        .assignments
        .into_iter()
        .map(|a| ScheduleAssignmentDto {
            item_index: a.item_index,
            scheduled_time: a.scheduled_time,
        })
        .collect())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn count_scheduled_items(db: State<'_, Db>, repository_id: i64) -> AppResult<i64> {
    db.count_scheduled_items(repository_id)
        .map_err(AppError::from_db_err)
}
