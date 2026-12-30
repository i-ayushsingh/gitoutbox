//! Structured error type for `gitoutbox-core` (pure `std`, zero dependencies).
//!
//! Every operational error carries a stable code, a sanitized message, explicit
//! commit/push outcomes (`yes` / `no` / `unknown`), and a safe next step.

use std::fmt;

/// Tri-state outcome for a Git side effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OperationOutcome {
    Yes,
    No,
    Unknown,
}

impl OperationOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Yes => "yes",
            Self::No => "no",
            Self::Unknown => "unknown",
        }
    }
}

impl fmt::Display for OperationOutcome {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Structured, dependency-free error shared across core modules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreError {
    pub code: &'static str,
    pub message: String,
    pub commit_created: OperationOutcome,
    pub pushed: OperationOutcome,
    pub safe_next_step: String,
}

impl CoreError {
    pub fn new(
        code: &'static str,
        message: impl Into<String>,
        commit_created: OperationOutcome,
        pushed: OperationOutcome,
        safe_next_step: impl Into<String>,
    ) -> Self {
        let raw_msg = message.into();
        let raw_step = safe_next_step.into();
        Self {
            code,
            message: crate::git::sanitize(&raw_msg),
            commit_created,
            pushed,
            safe_next_step: crate::git::sanitize(&raw_step),
        }
    }

    pub fn no_side_effect(
        code: &'static str,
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

    pub fn format_summary(&self) -> String {
        format!(
            "[{}] {} Commit created: {}. Pushed: {}. {}",
            self.code, self.message, self.commit_created, self.pushed, self.safe_next_step
        )
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.format_summary())
    }
}

impl std::error::Error for CoreError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_error_sanitizes_and_formats_outcomes() {
        let err = CoreError::new(
            "PUSH_FAILED",
            "Remote failed for https://user:secret_tok@example.com/org/repo.git",
            OperationOutcome::Yes,
            OperationOutcome::Unknown,
            "Inspect remote before retrying.",
        );
        assert_eq!(err.code, "PUSH_FAILED");
        assert!(!err.message.contains("secret_tok"));
        assert_eq!(err.commit_created.as_str(), "yes");
        assert_eq!(err.pushed.as_str(), "unknown");
        let text = err.to_string();
        assert!(text.contains("Commit created: yes."));
        assert!(text.contains("Pushed: unknown."));
    }
}
