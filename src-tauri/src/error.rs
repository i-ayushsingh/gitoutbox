//! Structured application error type for Tauri backend and IPC.
//!
//! Carries stable codes, sanitized messages, explicit commit/push outcomes,
//! and a safe next step. Until Phase 5I migrates frontend error parsing,
//! IPC commands convert `AppError` to its formatted display string via
//! `AppError::to_ipc_string()` (preserving exact existing `Result<T, String>` compatibility).

use std::fmt;

use gitoutbox_core::error::{CoreError, OperationOutcome};
use gitoutbox_core::git::sanitize;
use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub commit_created: &'static str,
    pub pushed: &'static str,
    pub safe_next_step: String,
}

impl AppError {
    pub fn new(
        code: impl Into<String>,
        message: impl Into<String>,
        commit_created: OperationOutcome,
        pushed: OperationOutcome,
        safe_next_step: impl Into<String>,
    ) -> Self {
        Self {
            code: code.into(),
            message: sanitize(&message.into()),
            commit_created: commit_created.as_str(),
            pushed: pushed.as_str(),
            safe_next_step: sanitize(&safe_next_step.into()),
        }
    }

    pub fn no_side_effect(
        code: impl Into<String>,
        message: impl Into<String>,
        safe_next_step: impl Into<String>,
    ) -> Self {
        Self::new(
            code,
            message,
            OperationOutcome::No,
            OperationOutcome::No,
            safe_next_step,
        )
    }

    pub fn db(message: impl Into<String>) -> Self {
        Self::no_side_effect(
            "DB_ERROR",
            message,
            "No Git operation was run. Retry or inspect local database health.",
        )
    }

    pub fn lock_poisoned(scope: &str) -> Self {
        Self::no_side_effect(
            "LOCK_POISONED",
            format!("Internal lock poisoned ({scope})."),
            "Restart GitOutbox to recover cleanly.",
        )
    }

    pub fn snapshot(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::no_side_effect(
            code,
            message,
            "Review the file or snapshot state before scheduling.",
        )
    }

    pub fn validation(
        code: impl Into<String>,
        message: impl Into<String>,
        safe_next_step: impl Into<String>,
    ) -> Self {
        Self::no_side_effect(code, message, safe_next_step)
    }

    /// Map a legacy formatted string (e.g. `[CODE] msg Commit created: yes. Pushed: no. ...`)
    /// into a structured `AppError` at the backend IPC boundary so the frontend always
    /// receives structured JSON rather than having to parse English text.
    pub fn from_ipc_str(code: impl Into<String>, raw: impl AsRef<str>) -> Self {
        let default_code = code.into();
        let text = raw.as_ref().trim();
        let (parsed_code, rest) = if let Some(after_open) = text.strip_prefix('[') {
            if let Some(close) = after_open.find(']') {
                let c = after_open[..close].trim();
                let r = after_open[close + 1..].trim();
                if !c.is_empty()
                    && c.chars()
                        .all(|ch| ch.is_ascii_uppercase() || ch.is_ascii_digit() || ch == '_')
                {
                    (c.to_string(), r)
                } else {
                    (default_code, text)
                }
            } else {
                (default_code, text)
            }
        } else {
            (default_code, text)
        };

        let parse_outcome = |marker: &str| -> Option<OperationOutcome> {
            let lower = rest.to_ascii_lowercase();
            let idx = lower.find(marker)?;
            let after = lower[idx + marker.len()..].trim_start();
            if after.starts_with("yes") {
                Some(OperationOutcome::Yes)
            } else if after.starts_with("no") {
                Some(OperationOutcome::No)
            } else if after.starts_with("unknown") {
                Some(OperationOutcome::Unknown)
            } else {
                None
            }
        };

        let commit_created = parse_outcome("commit created:").unwrap_or(OperationOutcome::No);
        let pushed = parse_outcome("pushed:").unwrap_or(OperationOutcome::No);
        let safe_next_step = match (commit_created, pushed) {
            (OperationOutcome::Yes, OperationOutcome::Unknown) => {
                "Commit already exists locally. Check remote state before retrying push."
            }
            (OperationOutcome::Unknown, _) => {
                "Inspect repository HEAD and recent execution attempts before retrying."
            }
            _ => "Review the details and retry when safe.",
        };

        Self::new(parsed_code, rest, commit_created, pushed, safe_next_step)
    }

    pub fn from_db_err(err: rusqlite::Error) -> Self {
        match &err {
            rusqlite::Error::SqliteFailure(ffi, msg)
                if ffi.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                let detail = msg
                    .as_deref()
                    .filter(|s| {
                        !s.to_ascii_lowercase().contains("select ")
                            && !s.to_ascii_lowercase().contains("insert into ")
                    })
                    .unwrap_or("Database constraint violation.");
                Self::no_side_effect(
                    "DB_CONFLICT",
                    detail,
                    "Refresh state and resolve conflicts before retrying.",
                )
            }
            rusqlite::Error::QueryReturnedNoRows => Self::no_side_effect(
                "NOT_FOUND",
                "Requested record was not found.",
                "Refresh and verify the item still exists.",
            ),
            _ => Self::db("Local database operation failed."),
        }
    }

    /// Temporary string compatibility helper for internal non-IPC callers.
    pub fn to_ipc_string(&self) -> String {
        self.to_string()
    }
}

impl From<String> for AppError {
    fn from(s: String) -> Self {
        Self::from_ipc_str("OPERATION_FAILED", s)
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "[{}] {} Commit created: {}. Pushed: {}. {}",
            self.code, self.message, self.commit_created, self.pushed, self.safe_next_step
        )
    }
}

impl std::error::Error for AppError {}

impl From<CoreError> for AppError {
    fn from(err: CoreError) -> Self {
        Self {
            code: err.code.to_string(),
            message: err.message,
            commit_created: err.commit_created.as_str(),
            pushed: err.pushed.as_str(),
            safe_next_step: err.safe_next_step,
        }
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        Self::db(err.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        Self::no_side_effect(
            "IO_ERROR",
            err.to_string(),
            "Verify disk space and permissions.",
        )
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_error_serializes_required_fields_and_sanitizes() {
        let err = AppError::new(
            "DB_CONFLICT",
            "Failed accessing https://tok:supersecret@example.com/a.git",
            OperationOutcome::No,
            OperationOutcome::No,
            "Retry after inspecting queue state.",
        );
        let json = serde_json::to_value(&err).expect("serialize AppError");
        assert_eq!(json["code"], "DB_CONFLICT");
        assert_eq!(json["commit_created"], "no");
        assert_eq!(json["pushed"], "no");
        assert!(!json["message"]
            .as_str()
            .unwrap_or("")
            .contains("supersecret"));
        assert!(json["safe_next_step"]
            .as_str()
            .unwrap_or("")
            .contains("Retry"));
    }

    #[test]
    fn app_error_from_core_error_preserves_outcomes() {
        let core = CoreError::new(
            "COMMIT_UNCERTAIN",
            "git commit timed out",
            OperationOutcome::Unknown,
            OperationOutcome::No,
            "Inspect HEAD.",
        );
        let app: AppError = core.into();
        assert_eq!(app.code, "COMMIT_UNCERTAIN");
        assert_eq!(app.commit_created, "unknown");
        assert_eq!(app.pushed, "no");
    }
}
