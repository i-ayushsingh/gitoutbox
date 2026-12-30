//! GitOutbox core: pure-std Git inspection, change detection, and safety logic.
//!
//! No native dependencies so it can be unit/integration tested without the
//! Tauri/MSVC toolchain. The local Git CLI is the source of truth; every Git
//! command is built as an argument array (never shell string concatenation).

pub mod change;
pub mod diff;
pub mod error;
pub mod executor;
pub mod git;
pub mod push;
pub mod recurrence;
pub mod scheduler;
pub mod snapshot_exec;
pub mod template;

pub use change::{parse_status, Change, ChangeType};
pub use diff::{
    inspect_file_diff, DiffHunk, DiffLine, DiffLineKind, DiffSource, DiffStatus, FileDiff,
};
pub use error::{CoreError, OperationOutcome};
pub use git::{
    check_git_installed, get_current_branch, get_status, git_default_branch, git_executable_path,
    git_identity, git_version, inspect_repository, is_operation_in_progress, GitError, GitIdentity,
    GitOutput, RepoInspection,
};
