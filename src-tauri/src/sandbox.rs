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

/// Returns `true` when this binary is compiled with test-isolation support.
#[inline]
pub fn sandbox_feature_enabled() -> bool {
    cfg!(any(debug_assertions, feature = "test-isolation"))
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
/// Always returns `Ok(None)` in release builds without `test-isolation`.
#[cfg(any(debug_assertions, feature = "test-isolation"))]
pub fn active_sandbox_dir(production_dir: Option<&Path>) -> AppResult<Option<PathBuf>> {
    match std::env::var(SANDBOX_ENV_VAR) {
        Ok(val) if !val.trim().is_empty() => validate_sandbox_path(&val, production_dir).map(Some),
        _ => Ok(None),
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
}
