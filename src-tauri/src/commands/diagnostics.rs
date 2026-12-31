//! Diagnostics bundle, log directory, and graceful shutdown lifecycle IPC commands (Phase 5H + 5I).

use std::path::PathBuf;

use serde::Serialize;
use tauri::{Manager, State};

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::logging::{
    build_diagnostics_bundle, export_bundle_to_file, flush_global_logger, global_log_dir,
    DiagnosticsBundle,
};

#[derive(Debug, Clone, Serialize)]
pub struct ShutdownStatusDto {
    pub scheduled_count: i64,
    pub running_count: i64,
    pub push_pending_count: i64,
    pub uncertain_count: i64,
    pub requires_warning: bool,
    pub warning_message: Option<String>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_diagnostics_summary(
    db: State<'_, Db>,
    scheduler: State<'_, crate::SchedulerState>,
) -> AppResult<DiagnosticsBundle> {
    let paused = scheduler.is_paused();
    Ok(build_diagnostics_bundle(&db, paused))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn export_diagnostics_bundle(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    scheduler: State<'_, crate::SchedulerState>,
    output_path: Option<String>,
) -> AppResult<String> {
    let bundle = build_diagnostics_bundle(&db, scheduler.is_paused());
    let dest = if let Some(p) = output_path.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(p)
    } else {
        let dir = app.path().app_data_dir().map_err(|e| {
            AppError::validation(
                "PATH_RESOLVE_FAILED",
                format!("Failed resolving app data dir: {e}"),
                "Verify application storage permissions.",
            )
        })?;
        dir.join("diagnostics")
            .join(format!("gitoutbox-diagnostics-{}.json", crate::now_secs()))
    };
    export_bundle_to_file(&bundle, &dest).map_err(|e| {
        AppError::validation(
            "EXPORT_FAILED",
            e,
            "Choose a writable destination path and retry.",
        )
    })?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_log_directory(app: tauri::AppHandle) -> AppResult<String> {
    if let Some(dir) = global_log_dir() {
        return Ok(dir.to_string_lossy().to_string());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| {
            AppError::validation(
                "PATH_RESOLVE_FAILED",
                format!("Failed resolving app data dir: {e}"),
                "Verify application storage permissions.",
            )
        })?
        .join("logs");
    let _ = std::fs::create_dir_all(&dir);
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn open_log_directory(app: tauri::AppHandle) -> AppResult<()> {
    let dir = get_log_directory(app).await?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| {
                AppError::validation(
                    "OPEN_DIR_FAILED",
                    format!("Failed opening log directory: {e}"),
                    "Open the log directory path manually.",
                )
            })?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| {
                AppError::validation(
                    "OPEN_DIR_FAILED",
                    format!("Failed opening log directory: {e}"),
                    "Open the log directory path manually.",
                )
            })?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| {
                AppError::validation(
                    "OPEN_DIR_FAILED",
                    format!("Failed opening log directory: {e}"),
                    "Open the log directory path manually.",
                )
            })?;
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_shutdown_status(db: State<'_, Db>) -> AppResult<ShutdownStatusDto> {
    let (scheduled, running, push_pending, uncertain_jobs) =
        db.delivery_job_shutdown_counts().unwrap_or((0, 0, 0, 0));
    let uncertain_attempts = db.count_uncertain_attempts().unwrap_or(0);
    let legacy_running = db.count_items_by_status("Running").unwrap_or(0);
    let legacy_push = db.count_items_by_status("PushPending").unwrap_or(0);

    let total_running = running + legacy_running;
    let total_push = push_pending.max(legacy_push);
    let total_uncertain = uncertain_jobs + uncertain_attempts;
    let requires_warning =
        scheduled > 0 || total_running > 0 || total_push > 0 || total_uncertain > 0;

    let warning_message = if requires_warning {
        Some(
            "Exiting GitOutbox completely prevents future local scheduled execution while the app is closed. Active Git writes will finish before shutdown."
                .to_string(),
        )
    } else {
        None
    };

    Ok(ShutdownStatusDto {
        scheduled_count: scheduled,
        running_count: total_running,
        push_pending_count: total_push,
        uncertain_count: total_uncertain,
        requires_warning,
        warning_message,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn confirm_graceful_shutdown(
    app: tauri::AppHandle,
    scheduler: State<'_, crate::SchedulerState>,
) -> AppResult<()> {
    scheduler.request_shutdown();
    crate::events::emit_scheduler_state(
        &app,
        scheduler.is_paused(),
        true,
        Some("Graceful shutdown requested; blocking new job claims."),
    );
    flush_global_logger();
    app.exit(0);
    Ok(())
}
