//! Bounded rotating sanitized local file logger and diagnostics bundle export (Phase 5H).
//!
//! Pure-std rotating writer:
//! - Maximum 5 files (`gitoutbox.log`, `gitoutbox.log.1` .. `.4`)
//! - Maximum 2 MB per file
//! - Shared credential/URL/token/header/query/sensitive-path redaction BEFORE writing
//! - Never logs snapshot contents, file contents, diffs, or credentials
//! - Zero telemetry, zero network uploads.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use gitoutbox_core::git::sanitize;
use serde::Serialize;

use crate::db::Db;
use crate::now_secs;

pub const MAX_LOG_FILES: usize = 5;
pub const MAX_LOG_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MB
const CURRENT_LOG_NAME: &str = "gitoutbox.log";

static LOGGER: OnceLock<Mutex<Option<RotatingLogger>>> = OnceLock::new();

pub struct RotatingLogger {
    dir: PathBuf,
    max_bytes: u64,
    max_files: usize,
}

impl RotatingLogger {
    pub fn new(dir: PathBuf) -> Self {
        Self::with_limits(dir, MAX_LOG_FILE_BYTES, MAX_LOG_FILES)
    }

    pub fn with_limits(dir: PathBuf, max_bytes: u64, max_files: usize) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self {
            dir,
            max_bytes,
            max_files: max_files.max(1),
        }
    }

    pub fn log_dir(&self) -> &Path {
        &self.dir
    }

    pub fn active_log_path(&self) -> PathBuf {
        self.dir.join(CURRENT_LOG_NAME)
    }

    fn rotated_path(&self, index: usize) -> PathBuf {
        if index == 0 {
            self.active_log_path()
        } else {
            self.dir.join(format!("{CURRENT_LOG_NAME}.{index}"))
        }
    }

    /// Write a sanitized log entry, rotating when the active file would exceed `max_bytes`.
    pub fn write_entry(&self, level: &str, scope: &str, message: &str) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| format!("Log dir error: {e}"))?;
        let clean = redact_for_logs(message);
        let line = format!(
            "[{}] [{}] [{}] {}\n",
            now_secs(),
            level.to_ascii_uppercase(),
            scope,
            clean
        );
        let active = self.active_log_path();
        let cur_len = fs::metadata(&active).map(|m| m.len()).unwrap_or(0);
        if cur_len > 0 && cur_len.saturating_add(line.len() as u64) > self.max_bytes {
            self.rotate()?;
        }
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&active)
            .map_err(|e| format!("Log open error: {e}"))?;
        f.write_all(line.as_bytes())
            .map_err(|e| format!("Log write error: {e}"))?;
        let _ = f.flush();
        Ok(())
    }

    fn rotate(&self) -> Result<(), String> {
        // Remove oldest file if at cap.
        let oldest = self.rotated_path(self.max_files - 1);
        if oldest.exists() {
            let _ = fs::remove_file(&oldest);
        }
        for i in (1..self.max_files).rev() {
            let src = self.rotated_path(i - 1);
            let dst = self.rotated_path(i);
            if src.exists() {
                let _ = fs::rename(&src, &dst);
            }
        }
        Ok(())
    }

    /// Return the last `max_lines` sanitized lines from the active log file.
    pub fn read_tail(&self, max_lines: usize) -> Vec<String> {
        let active = self.active_log_path();
        let Ok(raw) = fs::read_to_string(&active) else {
            return Vec::new();
        };
        let lines: Vec<String> = raw
            .lines()
            .rev()
            .take(max_lines)
            .map(redact_for_logs)
            .collect();
        lines.into_iter().rev().collect()
    }

    pub fn flush(&self) {
        if let Ok(f) = File::open(self.active_log_path()) {
            let _ = f.sync_all();
        }
    }
}

/// Apply strict credential, token, query-secret, header, and user-home path redaction.
/// Loops over EVERY occurrence of each sensitive pattern so multi-secret lines are fully scrubbed.
pub fn redact_for_logs(input: &str) -> String {
    let mut s = sanitize(input);
    for key in [
        "authorization:",
        "bearer ",
        "ghp_",
        "gho_",
        "github_pat_",
        "glpat-",
        "azp_",
        "npm_",
        "akia",
        "x-access-token:",
        "access_token=",
        "client_secret=",
        "api_key=",
        "token=",
        "password=",
        "secret=",
    ] {
        let mut cursor = 0usize;
        while cursor < s.len() {
            let lower = s[cursor..].to_ascii_lowercase();
            let Some(rel) = lower.find(key) else {
                break;
            };
            let start = cursor + rel + key.len();
            let end = s[start..]
                .find(|c: char| {
                    c.is_whitespace() || c == '&' || c == '"' || c == '\'' || c == ',' || c == ';'
                })
                .map(|r| start + r)
                .unwrap_or(s.len());
            if end > start && &s[start..end] != "[REDACTED]" {
                s.replace_range(start..end, "[REDACTED]");
                cursor = start + "[REDACTED]".len();
            } else if start > cursor && s.is_char_boundary(start) {
                cursor = start;
            } else {
                cursor += s[cursor..].chars().next().map_or(1, char::len_utf8);
            }
        }
    }
    // Redact user home path prefixes (`C:\Users\<name>` or `/home/<name>` or `/Users/<name>`).
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        if !home.is_empty() {
            s = s.replace(&home, "[USER_HOME]");
            s = s.replace(&home.replace('\\', "/"), "[USER_HOME]");
        }
    }
    s
}

pub fn init_global_logger(app_data_dir: &Path) {
    let logger = RotatingLogger::new(app_data_dir.join("logs"));
    let mutex = LOGGER.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = mutex.lock() {
        *guard = Some(logger);
    }
}

pub fn log_info(scope: &str, message: &str) {
    log_with_level("INFO", scope, message);
}

pub fn log_warn(scope: &str, message: &str) {
    log_with_level("WARN", scope, message);
}

pub fn log_error(scope: &str, message: &str) {
    log_with_level("ERROR", scope, message);
}

fn log_with_level(level: &str, scope: &str, message: &str) {
    if let Some(mutex) = LOGGER.get() {
        if let Ok(guard) = mutex.lock() {
            if let Some(ref logger) = *guard {
                let _ = logger.write_entry(level, scope, message);
            }
        }
    }
}

pub fn flush_global_logger() {
    if let Some(mutex) = LOGGER.get() {
        if let Ok(guard) = mutex.lock() {
            if let Some(ref logger) = *guard {
                logger.flush();
            }
        }
    }
}

pub fn global_log_dir() -> Option<PathBuf> {
    LOGGER
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.as_ref().map(|l| l.log_dir().to_path_buf()))
}

pub fn read_global_log_tail(max_lines: usize) -> Vec<String> {
    LOGGER
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.as_ref().map(|l| l.read_tail(max_lines)))
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize)]
pub struct DiagnosticsBundle {
    pub generated_at: i64,
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub schema_version: i64,
    pub scheduler_paused: bool,
    pub repository_count: i64,
    pub scheduled_jobs: i64,
    pub running_jobs: i64,
    pub push_pending_jobs: i64,
    pub uncertain_jobs: i64,
    pub uncertain_attempts: i64,
    pub manual_override_resolutions: i64,
    pub snapshot_bytes: i64,
    pub snapshot_blobs: i64,
    pub recurring_rules: i64,
    pub sandbox_mode: bool,
    pub log_excerpt: Vec<String>,
    pub privacy_notice: String,
}

pub fn build_diagnostics_bundle(db: &Db, scheduler_paused: bool) -> DiagnosticsBundle {
    let repo_count = db.list_repositories().map(|r| r.len() as i64).unwrap_or(0);
    let (scheduled_jobs, running_jobs, push_pending_jobs, uncertain_jobs) =
        db.delivery_job_shutdown_counts().unwrap_or((0, 0, 0, 0));
    let uncertain_attempts = db.count_uncertain_attempts().unwrap_or(0);
    let manual_override_resolutions = db.count_manual_override_attempts().unwrap_or(0);
    let snap = db.get_snapshot_storage_usage().ok();
    let recurring_rules = db
        .list_recurring_rules(None)
        .map(|r| r.len() as i64)
        .unwrap_or(0);

    DiagnosticsBundle {
        generated_at: now_secs(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        schema_version: crate::db::CURRENT_SCHEMA_VERSION,
        scheduler_paused,
        repository_count: repo_count,
        scheduled_jobs,
        running_jobs,
        push_pending_jobs,
        uncertain_jobs,
        uncertain_attempts,
        manual_override_resolutions,
        snapshot_bytes: snap.as_ref().map(|s| s.total_bytes as i64).unwrap_or(0),
        snapshot_blobs: snap.as_ref().map(|s| s.unique_blob_count as i64).unwrap_or(0),
        recurring_rules,
        sandbox_mode: crate::sandbox::is_sandbox_active(),
        log_excerpt: read_global_log_tail(120),
        privacy_notice: "Local-only sanitized diagnostics. Contains zero repository files, diffs, snapshot bytes, or credentials.".to_string(),
    }
}

pub fn export_bundle_to_file(bundle: &DiagnosticsBundle, output_path: &Path) -> Result<(), String> {
    let parent = output_path
        .parent()
        .ok_or_else(|| "Diagnostics export path must have a parent directory.".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("Failed creating export dir: {e}"))?;
    let json = serde_json::to_string_pretty(bundle)
        .map_err(|e| format!("Failed serializing diagnostics bundle: {e}"))?;
    // Atomic publication: write temp file, fsync, rename into destination.
    let tmp_name = format!(
        ".{}.tmp-{}",
        output_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("diagnostics.json"),
        std::process::id()
    );
    let tmp_path = parent.join(tmp_name);
    let write_res = (|| -> Result<(), String> {
        let mut f =
            File::create(&tmp_path).map_err(|e| format!("Failed creating temp file: {e}"))?;
        f.write_all(json.as_bytes())
            .map_err(|e| format!("Failed writing diagnostics bundle: {e}"))?;
        let _ = f.sync_all();
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    if let Err(e) = fs::rename(&tmp_path, output_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed publishing diagnostics bundle: {e}"));
    }
    Ok(())
}
