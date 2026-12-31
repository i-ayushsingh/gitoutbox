//! Repository inspection, registration, and Explorer commands.

use crate::db::{Db, Repository};
use crate::error::{AppError, AppResult};
use gitoutbox_core as core;
use serde::Serialize;
use std::path::Path;
use tauri::State;

#[derive(Serialize)]
pub struct GitCheck {
    pub installed: bool,
    pub version: Option<String>,
    pub user_name: Option<String>,
    pub user_email: Option<String>,
    pub git_path: Option<String>,
    pub default_branch: Option<String>,
}

#[derive(Serialize)]
pub struct ChangeDto {
    pub path: String,
    pub filename: String,
    pub directory: String,
    pub original_path: Option<String>,
    pub change_type: String,
    pub staged: bool,
}

#[derive(Serialize)]
pub struct RepoStatus {
    pub path: String,
    pub current_branch: Option<String>,
    pub operation_in_progress: Option<String>,
    pub changes: Vec<ChangeDto>,
}

pub(super) fn change_type_str(t: core::ChangeType) -> &'static str {
    match t {
        core::ChangeType::Untracked => "untracked",
        core::ChangeType::Modified => "modified",
        core::ChangeType::Deleted => "deleted",
        core::ChangeType::Renamed => "renamed",
    }
}

fn to_dto(c: &core::Change) -> ChangeDto {
    ChangeDto {
        path: c.path.clone(),
        filename: c.filename().to_string(),
        directory: c.directory().to_string(),
        original_path: c.original_path.clone(),
        change_type: change_type_str(c.change_type).to_string(),
        staged: c.staged,
    }
}

#[tauri::command]
pub async fn git_check() -> GitCheck {
    tauri::async_runtime::spawn_blocking(|| {
        if !core::check_git_installed() {
            return GitCheck {
                installed: false,
                version: None,
                user_name: None,
                user_email: None,
                git_path: None,
                default_branch: None,
            };
        }
        let version = core::git_version().ok();
        let identity = core::git_identity().unwrap_or(core::GitIdentity {
            name: None,
            email: None,
        });
        let git_path = core::git_executable_path();
        let default_branch = core::git_default_branch();
        GitCheck {
            installed: true,
            version,
            user_name: identity.name,
            user_email: identity.email,
            git_path,
            default_branch,
        }
    })
    .await
    .unwrap_or(GitCheck {
        installed: false,
        version: None,
        user_name: None,
        user_email: None,
        git_path: None,
        default_branch: None,
    })
}

#[tauri::command]
pub async fn inspect_repository(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    path: String,
) -> AppResult<RepoStatus> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        let info = core::inspect_repository(p).map_err(|e| {
            AppError::validation(
                "REPO_INSPECT_FAILED",
                e.to_string(),
                "Verify the repository folder exists and is a valid Git worktree.",
            )
        })?;
        let changes = core::get_status(p).map_err(|e| {
            AppError::validation(
                "REPO_STATUS_FAILED",
                e.to_string(),
                "Check repository integrity and permissions.",
            )
        })?;
        if let Ok(repos) = db.list_repositories() {
            if let Some(repo) = repos.into_iter().find(|r| r.path == path) {
                crate::events::emit_repo_status(&app, repo.id, info.current_branch.clone());
            }
        }
        Ok(RepoStatus {
            path,
            current_branch: info.current_branch,
            operation_in_progress: info.operation_in_progress,
            changes: changes.iter().map(to_dto).collect(),
        })
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry inspecting the repository.",
        )
    })?
}

#[tauri::command]
pub async fn get_status(path: String) -> AppResult<Vec<ChangeDto>> {
    tauri::async_runtime::spawn_blocking(move || {
        let changes = core::get_status(Path::new(&path)).map_err(|e| {
            AppError::validation(
                "REPO_STATUS_FAILED",
                e.to_string(),
                "Verify the repository path is accessible.",
            )
        })?;
        Ok(changes.iter().map(to_dto).collect())
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Task join error: {e}"),
            "Retry reading repository status.",
        )
    })?
}

#[derive(Serialize)]
pub struct AddRepositoryResult {
    pub repository: Repository,
    /// True when the path was already in the database (no new row created,
    /// duplicate prevention preserved). The UI shows "already added".
    pub already_exists: bool,
}

#[tauri::command]
pub async fn add_repository(db: State<'_, Db>, path: String) -> AppResult<AddRepositoryResult> {
    let p = Path::new(&path);
    // Validate it is a real work tree before persisting.
    core::inspect_repository(p).map_err(|e| {
        AppError::validation(
            "INVALID_REPOSITORY",
            e.to_string(),
            "Select a folder containing a valid Git repository.",
        )
    })?;
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    // `add_repository` is idempotent on path (ON CONFLICT updates name, no
    // duplicate row). Detect the no-insert case to surface feedback.
    let existing = db
        .list_repositories()
        .unwrap_or_default()
        .into_iter()
        .find(|r| r.path == path);
    let repository = db
        .add_repository(&path, &name)
        .map_err(AppError::from_db_err)?;
    let already_exists = existing.map(|e| e.id == repository.id).unwrap_or(false);
    Ok(AddRepositoryResult {
        repository,
        already_exists,
    })
}

#[tauri::command]
pub async fn list_repositories(db: State<'_, Db>) -> AppResult<Vec<Repository>> {
    db.list_repositories().map_err(AppError::from_db_err)
}

#[tauri::command]
pub async fn remove_repository(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    id: i64,
) -> AppResult<()> {
    db.remove_repository(id).map_err(AppError::from_db_err)?;
    locks.remove_lock(id);
    Ok(())
}

#[tauri::command]
pub async fn get_repository_removal_impact(
    db: State<'_, Db>,
    id: i64,
) -> AppResult<crate::db::RepositoryRemovalImpact> {
    db.get_repository_removal_impact(id)
        .map_err(AppError::from_db_err)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn count_draft_items(db: State<'_, Db>, repository_id: i64) -> AppResult<i64> {
    db.count_draft_items(repository_id)
        .map_err(AppError::from_db_err)
}

/// Rejects arbitrary unregistered paths or non-directories.
#[tauri::command]
pub async fn open_in_explorer(db: State<'_, Db>, path: String) -> AppResult<()> {
    let supplied = std::fs::canonicalize(&path).map_err(|e| {
        AppError::validation(
            "PATH_UNAVAILABLE",
            format!("Directory is unavailable: {e}"),
            "Verify the repository folder still exists on disk.",
        )
    })?;
    if !supplied.is_dir() {
        return Err(AppError::validation(
            "NOT_A_DIRECTORY",
            "Path is not a directory",
            "Select a valid directory path.",
        ));
    }
    let repos = db.list_repositories().map_err(AppError::from_db_err)?;
    let is_registered = repos.iter().any(|r| {
        std::fs::canonicalize(&r.path)
            .map(|p| p == supplied)
            .unwrap_or(false)
    });
    if !is_registered {
        return Err(AppError::validation(
            "REPO_NOT_REGISTERED",
            "Refusing to open unregistered path",
            "Only registered repository folders can be opened from GitOutbox.",
        ));
    }
    std::process::Command::new("explorer.exe")
        .arg(&supplied)
        .spawn()
        .map_err(|e| {
            AppError::validation(
                "OPEN_DIR_FAILED",
                format!("Failed to open Explorer: {e}"),
                "Open the repository directory manually.",
            )
        })?;
    Ok(())
}

// --- Phase 3: scheduling ---
