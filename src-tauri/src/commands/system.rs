//! Activity events, settings, preferences, autostart, and scheduler pause IPC commands.

use super::SCHEDULER_PAUSED;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::State;

#[tauri::command(rename_all = "snake_case")]
pub async fn open_app_data_dir(app_handle: tauri::AppHandle) -> AppResult<()> {
    let dir = crate::sandbox::resolve_app_data_dir(&app_handle)?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| {
                AppError::validation(
                    "OPEN_DIR_FAILED",
                    e.to_string(),
                    "Open the app data folder manually.",
                )
            })?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err(AppError::validation(
            "UNSUPPORTED_PLATFORM",
            "Explorer is only supported on Windows",
            "Open the directory manually.",
        ))
    }
}

/// Opens only explicitly allowlisted HTTPS GitOutbox documentation or release URLs in the system browser.
#[tauri::command(rename_all = "snake_case")]
pub async fn open_external_url(url: String) -> AppResult<()> {
    let clean = crate::validation::validate_external_url(&url)?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", clean])
            .spawn()
            .map_err(|e| {
                AppError::validation(
                    "OPEN_URL_FAILED",
                    format!("Failed opening external browser: {e}"),
                    "Copy and open the link manually in your browser.",
                )
            })?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(clean)
            .spawn()
            .map_err(|e| {
                AppError::validation(
                    "OPEN_URL_FAILED",
                    format!("Failed opening external browser: {e}"),
                    "Copy and open the link manually in your browser.",
                )
            })?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(clean)
            .spawn()
            .map_err(|e| {
                AppError::validation(
                    "OPEN_URL_FAILED",
                    format!("Failed opening external browser: {e}"),
                    "Copy and open the link manually in your browser.",
                )
            })?;
        Ok(())
    }
}

#[derive(Serialize)]
pub struct ActivityEventDto {
    pub id: i64,
    pub ts: i64,
    pub level: String,
    pub repository_id: Option<i64>,
    pub queue_item_id: Option<i64>,
    pub event_type: String,
    pub message: String,
    pub metadata: Option<String>,
    pub commit_message: Option<String>,
    pub commit_hash: Option<String>,
}

fn activity_to_dto(e: crate::db::ActivityEvent) -> ActivityEventDto {
    ActivityEventDto {
        id: e.id,
        ts: e.ts,
        level: e.level,
        repository_id: e.repository_id,
        queue_item_id: e.queue_item_id,
        event_type: e.event_type,
        message: e.message,
        metadata: e.metadata,
        commit_message: e.commit_message,
        commit_hash: e.commit_hash,
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_activity_events(
    db: State<'_, Db>,
    limit: Option<i64>,
) -> AppResult<Vec<ActivityEventDto>> {
    let bounded = limit.unwrap_or(100).clamp(1, 1000);
    db.list_activity_events(bounded)
        .map(|es| es.into_iter().map(activity_to_dto).collect())
        .map_err(AppError::from_db_err)
}

#[tauri::command]
pub async fn get_execution_mode(db: State<'_, Db>) -> AppResult<String> {
    Ok(db.get_execution_mode())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_execution_mode(db: State<'_, Db>, mode: String) -> AppResult<()> {
    if !["commit_only", "commit_and_push", "push_at_end"].contains(&mode.as_str()) {
        return Err(AppError::validation(
            "INVALID_EXECUTION_MODE",
            format!("Invalid execution mode: {mode}"),
            "Select commit_only, commit_and_push, or push_at_end.",
        ));
    }
    db.set_execution_mode(&mode).map_err(AppError::from_db_err)
}

/// Execute one item through the shared Phase 4 orchestration.

#[tauri::command]
pub async fn get_missed_schedule_policy(db: State<'_, Db>) -> AppResult<String> {
    Ok(db.get_missed_schedule_policy())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_missed_schedule_policy(db: State<'_, Db>, policy: String) -> AppResult<()> {
    if !["run_immediately", "skip", "ask", "redistribute"].contains(&policy.as_str()) {
        return Err(AppError::validation(
            "INVALID_MISSED_POLICY",
            format!("Invalid missed schedule policy: {policy}"),
            "Select a supported missed-schedule policy.",
        ));
    }
    db.set_missed_schedule_policy(&policy)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_app_preferences(db: State<'_, Db>) -> AppResult<crate::db::AppPreferences> {
    Ok(db.get_app_preferences())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_app_preferences(
    db: State<'_, Db>,
    prefs: crate::db::AppPreferences,
) -> AppResult<()> {
    let prev = db.get_app_preferences();
    if prefs.autostart != prev.autostart {
        sync_windows_autostart(prefs.autostart).map_err(|e| {
            AppError::validation(
                "AUTOSTART_SYNC_FAILED",
                e,
                "Check Windows registry permissions or toggle autostart manually.",
            )
        })?;
    }
    db.set_app_preferences(&prefs)
        .map_err(AppError::from_db_err)?;
    crate::CLOSE_TO_TRAY.store(prefs.close_to_tray, std::sync::atomic::Ordering::Relaxed);
    crate::MINIMIZE_TO_TRAY.store(prefs.minimize_to_tray, std::sync::atomic::Ordering::Relaxed);
    Ok(())
}

#[cfg(target_os = "windows")]
fn sync_windows_autostart(enabled: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

    let mut cmd = std::process::Command::new("reg.exe");
    cmd.creation_flags(CREATE_NO_WINDOW);
    if enabled {
        let exe = std::env::current_exe()
            .map_err(|e| format!("Failed to resolve executable path: {e}"))?;
        let quoted = format!("\"{}\"", exe.display());
        cmd.args([
            "ADD",
            RUN_KEY,
            "/v",
            "GitOutbox",
            "/t",
            "REG_SZ",
            "/d",
            &quoted,
            "/f",
        ]);
        let out = cmd
            .output()
            .map_err(|e| format!("Failed to run reg.exe: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(format!("Failed to enable autostart: {stderr}"));
        }
    } else {
        cmd.args(["DELETE", RUN_KEY, "/v", "GitOutbox", "/f"]);
        let _ = cmd.output();
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn sync_windows_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_scheduler_paused() -> AppResult<bool> {
    Ok(SCHEDULER_PAUSED.load(Ordering::Relaxed))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_scheduler_paused(
    db: State<'_, Db>,
    tray_pause: State<'_, crate::TrayPauseItem>,
    paused: bool,
) -> AppResult<bool> {
    SCHEDULER_PAUSED.store(paused, Ordering::Relaxed);
    db.set_scheduler_paused(paused)
        .map_err(AppError::from_db_err)?;
    let _ = tray_pause.0.set_text(if paused {
        "Resume Scheduler"
    } else {
        "Pause Scheduler"
    });
    Ok(paused)
}
