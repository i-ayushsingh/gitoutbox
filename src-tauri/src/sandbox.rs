//! Compile-gated isolated native test sandbox (Phase 7B).
//!
//! `GITOUTBOX_TEST_APP_DATA_DIR` is ONLY honored in debug builds or when the
//! `test-isolation` Cargo feature is explicitly enabled. Release builds without
//! `test-isolation` completely ignore the variable and never alter storage paths.

use std::path::{Path, PathBuf};

use tauri::Manager;

use crate::error::{AppError, AppResult};

pub const SANDBOX_ENV_VAR: &str = "GITOUTBOX_TEST_APP_DATA_DIR";
pub const SANDBOX_MARKER_FILE: &str = ".gitoutbox-test-sandbox";
pub const APP_IDENTIFIER: &str = "app.gitoutbox.desktop";

/// Returns `true` when this binary is compiled with test-isolation support.
#[inline]
pub fn sandbox_feature_enabled() -> bool {
    cfg!(any(debug_assertions, feature = "test-isolation"))
}

/// Returns `true` when this binary is a dedicated `qa-native` artifact that
/// strictly requires a validated `GITOUTBOX_TEST_APP_DATA_DIR` on every launch.
#[inline]
pub fn sandbox_required() -> bool {
    cfg!(feature = "qa-native")
}

/// Returns `true` when this binary embeds the bundled frontend via Tauri's
/// custom protocol (false in dev server builds). Uses `tauri::is_dev()` rather
/// than a custom Cargo feature so production `tauri build` artifacts report
/// accurately.
#[inline]
pub fn custom_protocol_enabled() -> bool {
    !tauri::is_dev()
}

/// Validates optional output path for `--gitoutbox-build-info [out_path]`.
/// Rejects symlinks/reparse points, non-`.json` extensions, and database filenames.
pub fn validate_build_info_output_path(dest: &Path) -> AppResult<PathBuf> {
    let ext = dest
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    if ext.as_deref() != Some("json") {
        return Err(AppError::validation(
            "INVALID_BUILD_INFO_PATH",
            "Build-info output path must end in .json.",
            "Pass a dedicated .json output file path.",
        ));
    }
    let lower_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if lower_name.ends_with(".db") || lower_name.contains("gitoutbox.db") {
        return Err(AppError::validation(
            "UNSAFE_BUILD_INFO_PATH",
            "Refusing to overwrite a database file.",
            "Choose a separate .json output file.",
        ));
    }
    if dest.exists() {
        let meta = std::fs::symlink_metadata(dest).map_err(|e| {
            AppError::validation(
                "INVALID_BUILD_INFO_PATH",
                format!("Cannot inspect build-info output path: {e}"),
                "Choose a regular writable file path.",
            )
        })?;
        if crate::snapshot_store::is_symlink_or_reparse(&meta) {
            return Err(AppError::validation(
                "UNSAFE_BUILD_INFO_PATH",
                "Refusing to write build info through a symlink or Windows reparse point.",
                "Choose a regular directory path.",
            ));
        }
    }
    Ok(dest.to_path_buf())
}

/// Machine-readable compile-time build identity emitted by `--gitoutbox-build-info`.
/// Used by QA launchers and E2E harnesses to fail closed on wrong or stale artifacts
/// before starting any WebView2, SQLite, or repository workflow.
pub fn build_info_json() -> String {
    let profile = if cfg!(debug_assertions) {
        "debug"
    } else {
        "release"
    };
    format!(
        "{{\"name\":\"gitoutbox\",\"version\":\"{}\",\"profile\":\"{profile}\",\"test_isolation\":{},\"custom_protocol\":{},\"require_sandbox\":{},\"schema_version\":{}}}",
        env!("CARGO_PKG_VERSION"),
        sandbox_feature_enabled(),
        custom_protocol_enabled(),
        sandbox_required(),
        crate::db::migrations::CURRENT_SCHEMA_VERSION,
    )
}

/// Best-effort app data directory resolved before Tauri initializes plugins or
/// WebView2, so preflight validation rejects overlapping paths immediately.
pub fn app_data_dir_hint(identifier: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("APPDATA").map(|base| PathBuf::from(base).join(identifier))
    }
    #[cfg(target_os = "macos")]
    {
        std::env::var_os("HOME").map(|home| {
            PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join(identifier)
        })
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|s| !s.is_empty()) {
            return Some(PathBuf::from(xdg).join(identifier));
        }
        std::env::var_os("HOME").map(|home| {
            PathBuf::from(home)
                .join(".local")
                .join("share")
                .join(identifier)
        })
    }
}

/// Best-effort production app data directory hint.
pub fn production_app_data_dir_hint() -> Option<PathBuf> {
    app_data_dir_hint(APP_IDENTIFIER)
}

/// Validates a candidate sandbox directory against production storage boundaries.
pub fn validate_sandbox_path(raw: &str, production_dir: Option<&Path>) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation(
            "INVALID_SANDBOX_DIR",
            "GITOUTBOX_TEST_APP_DATA_DIR is set but empty.",
            "Provide an absolute temp directory or unset the variable.",
        ));
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err(AppError::validation(
            "INVALID_SANDBOX_DIR",
            "GITOUTBOX_TEST_APP_DATA_DIR must be an absolute path.",
            "Use a full path inside the OS temp directory.",
        ));
    }
    if candidate.exists() {
        let meta = std::fs::symlink_metadata(&candidate).map_err(|e| {
            AppError::validation(
                "INVALID_SANDBOX_DIR",
                format!("Cannot inspect sandbox directory: {e}"),
                "Ensure the directory is accessible and not a symlink or junction.",
            )
        })?;
        if crate::snapshot_store::is_symlink_or_reparse(&meta) {
            return Err(AppError::validation(
                "UNSAFE_SANDBOX_DIR",
                "Refusing to use a symlink or Windows reparse point as test sandbox.",
                "Use a real directory inside the OS temp directory.",
            ));
        }
        if !meta.is_dir() {
            return Err(AppError::validation(
                "INVALID_SANDBOX_DIR",
                "GITOUTBOX_TEST_APP_DATA_DIR must point to a directory.",
                "Create a directory and try again.",
            ));
        }
    }

    let temp_root =
        std::fs::canonicalize(std::env::temp_dir()).unwrap_or_else(|_| std::env::temp_dir());
    let marker = candidate.join(SANDBOX_MARKER_FILE);
    let has_marker = marker.is_file();

    let canonical_candidate = if candidate.exists() {
        std::fs::canonicalize(&candidate).map_err(|e| {
            AppError::validation(
                "INVALID_SANDBOX_DIR",
                format!("Cannot canonicalize sandbox directory: {e}"),
                "Choose an accessible directory.",
            )
        })?
    } else {
        candidate.clone()
    };

    let under_temp = canonical_candidate.starts_with(&temp_root);
    if !under_temp && !has_marker {
        return Err(AppError::validation(
            "UNSAFE_SANDBOX_DIR",
            "Sandbox directory must reside under the OS temp directory or contain a '.gitoutbox-test-sandbox' marker file.",
            "Move the sandbox inside %TEMP% or create the marker file explicitly.",
        ));
    }

    if let Some(prod) = production_dir {
        let canon_prod = std::fs::canonicalize(prod).unwrap_or_else(|_| prod.to_path_buf());
        if canonical_candidate == canon_prod
            || canonical_candidate.starts_with(&canon_prod)
            || canon_prod.starts_with(&canonical_candidate)
        {
            return Err(AppError::validation(
                "SANDBOX_OVERLAPS_PRODUCTION",
                "Refusing to start test sandbox overlapping production GitOutbox app data.",
                "Choose a separate disposable directory inside %TEMP%.",
            ));
        }
    }

    Ok(canonical_candidate)
}

/// Returns the validated sandbox override directory if active in this build.
/// - Dedicated `qa-native` builds ALWAYS require a valid sandbox and fail closed if unset/empty.
/// - Debug / `test-isolation` builds validate when set and return `Ok(None)` when unset.
/// - Release builds without `test-isolation` always return `Ok(None)`.
#[cfg(feature = "qa-native")]
pub fn active_sandbox_dir(production_dir: Option<&Path>) -> AppResult<Option<PathBuf>> {
    match std::env::var(SANDBOX_ENV_VAR) {
        Ok(val) => validate_sandbox_path(&val, production_dir).map(Some),
        Err(_) => Err(AppError::validation(
            "SANDBOX_REQUIRED",
            "This dedicated qa-native binary requires GITOUTBOX_TEST_APP_DATA_DIR and refuses to access production storage.",
            "Launch through tools/launch-sandbox.ps1 or tools/qa-native-e2e.mjs with a disposable temp directory.",
        )),
    }
}

#[cfg(all(
    any(debug_assertions, feature = "test-isolation"),
    not(feature = "qa-native")
))]
pub fn active_sandbox_dir(production_dir: Option<&Path>) -> AppResult<Option<PathBuf>> {
    match std::env::var(SANDBOX_ENV_VAR) {
        Ok(val) if !val.trim().is_empty() => validate_sandbox_path(&val, production_dir).map(Some),
        Ok(_) => Err(AppError::validation(
            "INVALID_SANDBOX_DIR",
            "GITOUTBOX_TEST_APP_DATA_DIR is set but empty.",
            "Provide an absolute temp directory or unset the variable.",
        )),
        Err(_) => Ok(None),
    }
}

#[cfg(not(any(debug_assertions, feature = "test-isolation")))]
pub fn active_sandbox_dir(_production_dir: Option<&Path>) -> AppResult<Option<PathBuf>> {
    Ok(None)
}

/// Centralized application data directory resolver used across setup, scheduler, and IPC.
pub fn resolve_app_data_dir(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let prod_dir = app.path().app_data_dir().map_err(|e| {
        AppError::validation(
            "PATH_RESOLVE_FAILED",
            format!("Failed resolving app data dir: {e}"),
            "Verify application storage permissions.",
        )
    })?;
    if let Some(sandbox) = active_sandbox_dir(Some(&prod_dir))? {
        return Ok(sandbox);
    }
    Ok(prod_dir)
}

/// Check if sandbox mode is currently active (used by diagnostics & UI header badge).
pub fn is_sandbox_active() -> bool {
    #[cfg(any(debug_assertions, feature = "test-isolation"))]
    {
        std::env::var(SANDBOX_ENV_VAR)
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
    }
    #[cfg(not(any(debug_assertions, feature = "test-isolation")))]
    {
        false
    }
}

/// Acquire a sandbox-scoped single-instance lock file so test instances never collide
/// with production or with each other sharing the same sandbox directory.
pub fn acquire_sandbox_lock(sandbox_dir: &Path) -> AppResult<std::fs::File> {
    std::fs::create_dir_all(sandbox_dir).map_err(|e| {
        AppError::validation(
            "SANDBOX_INIT_FAILED",
            format!("Failed creating sandbox directory: {e}"),
            "Verify temp directory permissions.",
        )
    })?;
    let lock_path = sandbox_dir.join(".instance.lock");
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).truncate(false).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Exclusive handle lock (zero sharing) prevents concurrent instances in the same sandbox
        // and is automatically released by the OS if the owning process terminates.
        opts.share_mode(0);
    }
    opts.open(&lock_path).map_err(|e| {
        AppError::validation(
            "SANDBOX_LOCK_FAILED",
            format!("Failed acquiring sandbox lock: {e}"),
            "Ensure no conflicting sandbox process is using the directory.",
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_relative_and_overlapping_production_paths() {
        let prod = std::env::temp_dir().join("gitoutbox-fake-prod");
        let _ = std::fs::create_dir_all(&prod);

        assert!(validate_sandbox_path("", Some(&prod)).is_err());
        assert!(validate_sandbox_path("relative/path", Some(&prod)).is_err());
        assert!(validate_sandbox_path(&prod.to_string_lossy(), Some(&prod)).is_err());
        assert!(
            validate_sandbox_path(&prod.join("nested").to_string_lossy(), Some(&prod)).is_err()
        );

        let valid =
            std::env::temp_dir().join(format!("gitoutbox-valid-sandbox-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&valid);
        assert!(validate_sandbox_path(&valid.to_string_lossy(), Some(&prod)).is_ok());

        let _ = std::fs::remove_dir_all(&valid);
        let _ = std::fs::remove_dir_all(&prod);
    }

    #[test]
    fn build_info_json_is_valid_and_reports_schema() {
        let raw = build_info_json();
        let parsed: serde_json::Value = serde_json::from_str(&raw).expect("valid build info json");
        assert_eq!(parsed["name"], "gitoutbox");
        assert_eq!(parsed["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(
            parsed["schema_version"],
            crate::db::migrations::CURRENT_SCHEMA_VERSION
        );
        assert_eq!(parsed["require_sandbox"], sandbox_required());
        assert_eq!(parsed["test_isolation"], sandbox_feature_enabled());
        assert!(production_app_data_dir_hint().is_some());
    }
}
