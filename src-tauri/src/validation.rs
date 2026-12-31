//! Centralized Rust-side IPC input validation (Phase 7B).
//!
//! Enforces strict validation for repository IDs, branch names, remote names,
//! full Git OIDs, diagnostic export paths, external HTTPS URLs, and timestamps.
//! Never relies solely on frontend validation.

use std::path::{Path, PathBuf};

use gitoutbox_core::push;

use crate::error::{AppError, AppResult};

/// Approved external documentation origin allowlist.
pub const ALLOWED_EXTERNAL_URLS: &[&str] = &[
    "https://github.com/i-ayushsingh/gitoutbox",
    "https://github.com/i-ayushsingh/gitoutbox/blob/main/CHANGELOG.md",
    "https://github.com/i-ayushsingh/gitoutbox/issues",
    "https://github.com/i-ayushsingh/gitoutbox/blob/main/docs/SMARTSCREEN_GUIDE.md",
    "https://github.com/i-ayushsingh/gitoutbox/blob/main/LICENSE",
];

pub const ALLOWED_RELEASE_PREFIX: &str = "https://github.com/i-ayushsingh/gitoutbox/releases/";

pub fn validate_positive_id(label: &str, id: i64) -> AppResult<i64> {
    if id <= 0 {
        return Err(AppError::validation(
            "INVALID_ID",
            format!("{label} must be a positive integer."),
            "Select a valid item and retry.",
        ));
    }
    Ok(id)
}

/// Validates a Git branch name against `git check-ref-format --branch` safety rules.
pub fn validate_branch_name(branch: &str) -> AppResult<&str> {
    let b = branch.trim();
    if b.is_empty()
        || b.starts_with('-')
        || b.starts_with('/')
        || b.ends_with('/')
        || b.ends_with('.')
        || b.ends_with(".lock")
        || b.contains("..")
        || b.contains("@{")
        || b.contains("//")
        || b.chars().any(|c| {
            c.is_control()
                || c.is_whitespace()
                || matches!(c, '\\' | ':' | '?' | '*' | '[' | '~' | '^')
        })
    {
        return Err(AppError::validation(
            "INVALID_BRANCH_NAME",
            format!("Branch name '{b}' contains invalid characters or syntax."),
            "Choose a valid Git branch name.",
        ));
    }
    Ok(b)
}

/// Validates a Git remote name (disallows leading '-', URLs, slashes, and whitespace).
pub fn validate_remote_name(remote: &str) -> AppResult<&str> {
    let r = remote.trim();
    if r.is_empty()
        || r.starts_with('-')
        || r.contains("://")
        || r.contains('/')
        || r.contains('\\')
        || r.contains('@')
        || r.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(AppError::validation(
            "INVALID_REMOTE_NAME",
            format!("Remote name '{r}' is invalid."),
            "Select a configured Git remote by name (for example, 'origin').",
        ));
    }
    Ok(r)
}

/// Confirms the supplied remote name exists in the registered repository's configured remotes.
pub fn validate_configured_remote(repo_path: &Path, remote: &str) -> AppResult<String> {
    let clean = validate_remote_name(remote)?;
    let remotes = push::list_remotes(repo_path).map_err(|e| {
        AppError::validation(
            "REMOTE_LIST_FAILED",
            e,
            "Verify repository integrity and configured remotes.",
        )
    })?;
    remotes
        .into_iter()
        .find(|r| r.name == clean)
        .map(|r| r.sanitized_url)
        .ok_or_else(|| {
            AppError::validation(
                "REMOTE_NOT_CONFIGURED",
                format!("Remote '{clean}' is not configured on this repository."),
                "Select one of the repository's configured Git remotes.",
            )
        })
}

/// Validates a full SHA-1 (40 hex) or SHA-256 (64 hex) Git commit object ID.
pub fn validate_full_oid(oid: &str) -> AppResult<&str> {
    let o = oid.trim();
    let valid_len = o.len() == 40 || o.len() == 64;
    if !valid_len || !o.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::validation(
            "INVALID_COMMIT_OID",
            "A full 40-character (SHA-1) or 64-character (SHA-256) hexadecimal commit OID is required.",
            "Select a valid commit from repository history.",
        ));
    }
    Ok(o)
}

/// Validates a Unix timestamp (seconds) falls within plausible scheduling bounds (2020–2100).
pub fn validate_schedule_timestamp(ts: i64) -> AppResult<i64> {
    const MIN_TS: i64 = 1_577_836_800; // 2020-01-01T00:00:00Z
    const MAX_TS: i64 = 4_102_444_800; // 2100-01-01T00:00:00Z
    if !(MIN_TS..=MAX_TS).contains(&ts) {
        return Err(AppError::validation(
            "INVALID_TIMESTAMP",
            "Scheduled timestamp is outside the supported date range (2020–2100).",
            "Choose a valid local date and time.",
        ));
    }
    Ok(ts)
}

/// Validates an external URL against the explicit HTTPS documentation allowlist.
pub fn validate_external_url(url: &str) -> AppResult<&str> {
    let u = url.trim();
    if u.starts_with("https://")
        && (ALLOWED_EXTERNAL_URLS.contains(&u) || u.starts_with(ALLOWED_RELEASE_PREFIX))
        && !u.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Ok(u);
    }
    Err(AppError::validation(
        "EXTERNAL_URL_BLOCKED",
        "Only approved GitOutbox HTTPS documentation or release URLs may be opened.",
        "Open external links manually in your browser if needed.",
    ))
}

/// Validates a user-supplied diagnostics export destination path:
/// - Must be absolute when explicitly supplied
/// - Rejects overwriting `.git`, registered repository worktrees, or SQLite DB files
/// - Rejects symlink/reparse targets
pub fn validate_export_path(
    dest: &Path,
    app_data_dir: &Path,
    repo_paths: &[PathBuf],
) -> AppResult<PathBuf> {
    if !dest.is_absolute() {
        return Err(AppError::validation(
            "INVALID_EXPORT_PATH",
            "Diagnostics export path must be absolute.",
            "Choose a full destination file path ending in .json.",
        ));
    }
    let ext = dest
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    if ext.as_deref() != Some("json") {
        return Err(AppError::validation(
            "INVALID_EXPORT_PATH",
            "Diagnostics export filename must end in .json.",
            "Save the diagnostics bundle as a .json file.",
        ));
    }
    let lower_name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if lower_name.ends_with(".db") || lower_name.contains("gitoutbox.db") {
        return Err(AppError::validation(
            "UNSAFE_EXPORT_PATH",
            "Refusing to overwrite database files.",
            "Choose a dedicated diagnostics .json filename.",
        ));
    }
    if dest.exists() {
        let meta = std::fs::symlink_metadata(dest).map_err(|e| {
            AppError::validation("INVALID_EXPORT_PATH", e.to_string(), "Choose another path.")
        })?;
        if crate::snapshot_store::is_symlink_or_reparse(&meta) {
            return Err(AppError::validation(
                "UNSAFE_EXPORT_PATH",
                "Refusing to export diagnostics through a symlink or Windows reparse point.",
                "Choose a regular directory path.",
            ));
        }
    }
    let parent = dest.parent().ok_or_else(|| {
        AppError::validation(
            "INVALID_EXPORT_PATH",
            "Export path must include a parent directory.",
            "Choose a valid writable folder.",
        )
    })?;
    let norm_dest = if parent.exists() {
        let canon_parent = std::fs::canonicalize(parent).map_err(|e| {
            AppError::validation(
                "INVALID_EXPORT_PATH",
                e.to_string(),
                "Choose a valid folder.",
            )
        })?;
        canon_parent.join(dest.file_name().unwrap_or_default())
    } else {
        dest.to_path_buf()
    };

    for repo in repo_paths {
        let canon_repo = std::fs::canonicalize(repo).unwrap_or_else(|_| repo.clone());
        if norm_dest.starts_with(&canon_repo) {
            return Err(AppError::validation(
                "UNSAFE_EXPORT_PATH",
                "Refusing to write diagnostics inside a registered Git repository.",
                "Export diagnostics to Downloads or another folder outside your repositories.",
            ));
        }
    }
    let canon_app =
        std::fs::canonicalize(app_data_dir).unwrap_or_else(|_| app_data_dir.to_path_buf());
    if norm_dest.starts_with(&canon_app) && !norm_dest.starts_with(canon_app.join("diagnostics")) {
        return Err(AppError::validation(
            "UNSAFE_EXPORT_PATH",
            "Refusing to write diagnostics into internal application storage outside diagnostics/.",
            "Choose a folder outside internal application data.",
        ));
    }
    Ok(norm_dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_branches_remotes_and_oids() {
        assert!(validate_branch_name("main").is_ok());
        assert!(validate_branch_name("feature/my-branch_1").is_ok());
        assert!(validate_branch_name("--upload-pack=bad").is_err());
        assert!(validate_branch_name("bad..ref").is_err());
        assert!(validate_branch_name("refs/a.lock").is_err());

        assert!(validate_remote_name("origin").is_ok());
        assert!(validate_remote_name("upstream-2").is_ok());
        assert!(validate_remote_name("-c").is_err());
        assert!(validate_remote_name("https://evil.com/r.git").is_err());
        assert!(validate_remote_name("a/b").is_err());

        assert!(validate_full_oid("0123456789abcdef0123456789abcdef01234567").is_ok());
        assert!(validate_full_oid("short").is_err());
        assert!(validate_full_oid("zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz").is_err());
    }

    #[test]
    fn validates_external_urls() {
        assert!(validate_external_url("https://github.com/i-ayushsingh/gitoutbox").is_ok());
        assert!(validate_external_url(
            "https://github.com/i-ayushsingh/gitoutbox/releases/tag/v0.2.2"
        )
        .is_ok());
        assert!(validate_external_url("http://github.com/i-ayushsingh/gitoutbox").is_err());
        assert!(validate_external_url("https://evil.example/phish").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
    }
}
