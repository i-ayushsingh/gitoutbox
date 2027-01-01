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
    app_handle: tauri::AppHandle,
    db: State<'_, Db>,
    prefs: crate::db::AppPreferences,
) -> AppResult<()> {
    let prev = db.get_app_preferences();
    if prefs.autostart != prev.autostart {
        let run_name = autostart_entry_name(app_handle.config().product_name.as_deref());
        sync_windows_autostart(prefs.autostart, &run_name).map_err(|e| {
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

/// Derives a distinct HKCU `Run` registry value name for Production vs Preview
/// so installing or toggling autostart in one never overwrites the other.
pub fn autostart_entry_name(product_name: Option<&str>) -> String {
    match product_name.map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => name.to_string(),
        None => "GitOutbox".to_string(),
    }
}

#[cfg(target_os = "windows")]
fn sync_windows_autostart(enabled: bool, entry_name: &str) -> Result<(), String> {
    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

    let mut cmd = std::process::Command::new("reg.exe");
    gitoutbox_core::git::configure_no_window(&mut cmd);
    if enabled {
        let exe = std::env::current_exe()
            .map_err(|e| format!("Failed to resolve executable path: {e}"))?;
        let quoted = format!("\"{}\"", exe.display());
        cmd.args([
            "ADD", RUN_KEY, "/v", entry_name, "/t", "REG_SZ", "/d", &quoted, "/f",
        ]);
        let out = cmd
            .output()
            .map_err(|e| format!("Failed to run reg.exe: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(format!("Failed to enable autostart: {stderr}"));
        }
    } else {
        cmd.args(["DELETE", RUN_KEY, "/v", entry_name, "/f"]);
        let _ = cmd.output();
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn sync_windows_autostart(_enabled: bool, _entry_name: &str) -> Result<(), String> {
    Ok(())
}

/// Official GitHub Releases endpoint for user-initiated update checks.
const UPDATE_CHECK_API_URL: &str =
    "https://api.github.com/repos/i-ayushsingh/gitoutbox/releases/latest";
const UPDATE_CHECK_FALLBACK_URL: &str = "https://github.com/i-ayushsingh/gitoutbox/releases/latest";
const MAX_UPDATE_RESPONSE_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_url: String,
    pub status: String,
    pub message: Option<String>,
}

/// Parses a semver-like string (`"v0.3.0"`, `"0.3.1-beta.1"`) into `(major, minor, patch, pre)`.
fn parse_semver(raw: &str) -> Option<(u64, u64, u64, Option<String>)> {
    let trimmed = raw
        .trim()
        .strip_prefix('v')
        .or_else(|| raw.trim().strip_prefix('V'))
        .unwrap_or(raw.trim());
    let (core, pre) = match trimmed.split_once('-') {
        Some((c, p)) => (c, Some(p.split('+').next().unwrap_or(p).to_string())),
        None => (trimmed.split('+').next().unwrap_or(trimmed), None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, pre))
}

/// Returns `true` strictly when `candidate` is newer than `current` per SemVer.
pub fn is_newer_semver(current: &str, candidate: &str) -> bool {
    let (Some((cm, cn, cp, cpre)), Some((lm, ln, lp, lpre))) =
        (parse_semver(current), parse_semver(candidate))
    else {
        return false;
    };
    match (lm, ln, lp).cmp(&(cm, cn, cp)) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Equal => match (cpre, lpre) {
            (Some(_), None) => true,
            (None, Some(_)) => false,
            (Some(c), Some(l)) => l > c,
            (None, None) => false,
        },
    }
}

/// Parses the GitHub Releases JSON body into a validated `UpdateCheckResult`.
pub fn parse_github_release_response(current_version: &str, body: &str) -> UpdateCheckResult {
    let parsed: serde_json::Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => {
            return UpdateCheckResult {
                current_version: current_version.to_string(),
                latest_version: None,
                update_available: false,
                release_url: UPDATE_CHECK_FALLBACK_URL.to_string(),
                status: "error".to_string(),
                message: Some("Received an unexpected response from GitHub Releases.".to_string()),
            };
        }
    };
    let tag = parsed["tag_name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let Some(latest_tag) = tag else {
        return UpdateCheckResult {
            current_version: current_version.to_string(),
            latest_version: None,
            update_available: false,
            release_url: UPDATE_CHECK_FALLBACK_URL.to_string(),
            status: "error".to_string(),
            message: Some("Release metadata did not include a version tag.".to_string()),
        };
    };
    let candidate_url = parsed["html_url"].as_str().unwrap_or("");
    let release_url = crate::validation::validate_external_url(candidate_url)
        .map(str::to_string)
        .unwrap_or_else(|_| UPDATE_CHECK_FALLBACK_URL.to_string());
    let update_available = is_newer_semver(current_version, latest_tag);
    UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: Some(latest_tag.to_string()),
        update_available,
        release_url,
        status: if update_available {
            "available".to_string()
        } else {
            "up_to_date".to_string()
        },
        message: None,
    }
}

/// User-triggered update check executed from Rust so production WebView2 CSP
/// can keep `connect-src ipc: http://ipc.localhost;` strict. Never runs in the
/// background, sends no telemetry or credentials, and never downloads binaries.
#[tauri::command]
pub async fn check_for_updates() -> AppResult<UpdateCheckResult> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    tauri::async_runtime::spawn_blocking(move || fetch_latest_release_sync(&current))
        .await
        .map_err(|e| {
            AppError::validation(
                "UPDATE_CHECK_FAILED",
                format!("Update check task failed: {e}"),
                "Check GitHub Releases manually in your browser.",
            )
        })
}

fn fetch_latest_release_sync(current_version: &str) -> UpdateCheckResult {
    let make_err = |msg: String| UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: None,
        update_available: false,
        release_url: UPDATE_CHECK_FALLBACK_URL.to_string(),
        status: "error".to_string(),
        message: Some(msg),
    };

    #[cfg(target_os = "windows")]
    let curl_bin = {
        let sys_root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        let candidate = std::path::PathBuf::from(sys_root)
            .join("System32")
            .join("curl.exe");
        if candidate.is_file() {
            candidate
        } else {
            std::path::PathBuf::from("curl.exe")
        }
    };
    #[cfg(not(target_os = "windows"))]
    let curl_bin = std::path::PathBuf::from("curl");

    let mut cmd = std::process::Command::new(curl_bin);
    gitoutbox_core::git::configure_no_window(&mut cmd);
    cmd.args([
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--tlsv1.2",
        "--max-time",
        "10",
        "--max-filesize",
        "262144",
        "--header",
        "Accept: application/vnd.github+json",
        "--header",
        &format!("User-Agent: GitOutbox/{current_version}"),
        "--write-out",
        "\n%{http_code}",
        UPDATE_CHECK_API_URL,
    ]);

    let output = match cmd.output() {
        Ok(o) => o,
        Err(_) => {
            return make_err(
                "Could not run system HTTPS client. Open GitHub Releases in your browser."
                    .to_string(),
            );
        }
    };
    if !output.status.success() {
        return make_err(
            "Unable to reach GitHub Releases (offline or request timed out).".to_string(),
        );
    }
    if output.stdout.len() > MAX_UPDATE_RESPONSE_BYTES {
        return make_err("Release metadata response exceeded the size limit.".to_string());
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let Some((body, code_str)) = raw.rsplit_once('\n') else {
        return make_err("Unexpected response format from GitHub Releases.".to_string());
    };
    let code = code_str.trim().parse::<u16>().unwrap_or(0);
    match code {
        200 => parse_github_release_response(current_version, body),
        403 | 429 => make_err(
            "GitHub API rate limit reached. Try again later or open Releases in your browser."
                .to_string(),
        ),
        404 => make_err("No published GitHub release was found.".to_string()),
        _ => make_err(format!(
            "GitHub Releases returned HTTP {code}. Try opening the release page directly."
        )),
    }
}

#[cfg(test)]
mod update_tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_v_prefix_and_prerelease() {
        assert!(is_newer_semver("0.2.2", "v0.3.0"));
        assert!(is_newer_semver("0.3.0", "v0.3.1"));
        assert!(is_newer_semver("0.3.0", "v1.0.0"));
        assert!(is_newer_semver("0.3.0-beta.1", "0.3.0"));
        assert!(!is_newer_semver("0.3.0", "v0.3.0"));
        assert!(!is_newer_semver("0.3.0", "v0.2.2"));
        assert!(!is_newer_semver("0.3.0", "v0.3.0-rc.1"));
        assert!(!is_newer_semver("0.3.0", "invalid"));
    }

    #[test]
    fn parses_release_json_and_validates_url() {
        let ok = r#"{"tag_name":"v0.4.0","html_url":"https://github.com/i-ayushsingh/gitoutbox/releases/tag/v0.4.0"}"#;
        let res = parse_github_release_response("0.3.0", ok);
        assert_eq!(res.status, "available");
        assert!(res.update_available);
        assert_eq!(res.latest_version.as_deref(), Some("v0.4.0"));
        assert_eq!(
            res.release_url,
            "https://github.com/i-ayushsingh/gitoutbox/releases/tag/v0.4.0"
        );

        let evil = r#"{"tag_name":"v0.4.0","html_url":"https://evil.example/payload.exe"}"#;
        let res2 = parse_github_release_response("0.3.0", evil);
        assert_eq!(res2.release_url, UPDATE_CHECK_FALLBACK_URL);
    }

    #[test]
    fn autostart_entry_name_isolates_preview() {
        assert_eq!(autostart_entry_name(Some("GitOutbox")), "GitOutbox");
        assert_eq!(
            autostart_entry_name(Some("GitOutbox Preview")),
            "GitOutbox Preview"
        );
        assert_eq!(autostart_entry_name(None), "GitOutbox");
    }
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
