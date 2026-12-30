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

    /// Temporary string compatibility helper for IPC commands until Phase 5I.
    pub fn to_ipc_string(&self) -> String {
        self.to_string()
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
