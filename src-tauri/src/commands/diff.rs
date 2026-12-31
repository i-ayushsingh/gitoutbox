//! Bounded read-only Git diff inspection IPC command.

use super::repo::change_type_str;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use gitoutbox_core as core;
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::State;

static ACTIVE_DIFF_PREVIEWS: AtomicUsize = AtomicUsize::new(0);

const MAX_CONCURRENT_DIFF_PREVIEWS: usize = 4;

struct DiffConcurrencyGuard;

impl DiffConcurrencyGuard {
    fn try_acquire() -> Option<Self> {
        let mut current = ACTIVE_DIFF_PREVIEWS.load(Ordering::Relaxed);
        while current < MAX_CONCURRENT_DIFF_PREVIEWS {
            match ACTIVE_DIFF_PREVIEWS.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Relaxed,
            ) {
                Ok(_) => return Some(Self),
                Err(actual) => current = actual,
            }
        }
        None
    }
}

impl Drop for DiffConcurrencyGuard {
    fn drop(&mut self) {
        ACTIVE_DIFF_PREVIEWS.fetch_sub(1, Ordering::AcqRel);
    }
}

#[derive(Serialize)]
pub struct DiffLineDto {
    pub kind: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub content: String,
    pub no_newline: bool,
}

#[derive(Serialize)]
pub struct DiffHunkDto {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLineDto>,
}

#[derive(Serialize)]
pub struct FileDiffDto {
    pub status: String,
    pub path: String,
    pub original_path: Option<String>,
    pub change_type: Option<String>,
    pub comparison_source: String,
    pub staged: bool,
    pub additions: usize,
    pub deletions: usize,
    pub truncated: bool,
    pub is_empty_file: bool,
    pub line_ending: String,
    pub message: Option<String>,
    pub hunks: Vec<DiffHunkDto>,
}

fn to_file_diff_dto(d: core::FileDiff) -> FileDiffDto {
    FileDiffDto {
        status: d.status.as_str().to_string(),
        path: d.path,
        original_path: d.original_path,
        change_type: d.change_type.map(|ct| change_type_str(ct).to_string()),
        comparison_source: d.comparison_source,
        staged: d.staged,
        additions: d.additions,
        deletions: d.deletions,
        truncated: d.truncated,
        is_empty_file: d.is_empty_file,
        line_ending: d.line_ending,
        message: d.message,
        hunks: d
            .hunks
            .into_iter()
            .map(|h| DiffHunkDto {
                header: h.header,
                old_start: h.old_start,
                old_lines: h.old_lines,
                new_start: h.new_start,
                new_lines: h.new_lines,
                lines: h
                    .lines
                    .into_iter()
                    .map(|l| DiffLineDto {
                        kind: l.kind.as_str().to_string(),
                        old_line: l.old_line,
                        new_line: l.new_line,
                        content: l.content,
                        no_newline: l.no_newline,
                    })
                    .collect(),
            })
            .collect(),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn inspect_file_diff(
    db: State<'_, Db>,
    repository_id: i64,
    path: String,
    compare_source: Option<String>,
) -> AppResult<FileDiffDto> {
    let repo = db
        .list_repositories()
        .map_err(AppError::from_db_err)?
        .into_iter()
        .find(|r| r.id == repository_id)
        .ok_or_else(|| {
            AppError::validation(
                "REPO_NOT_REGISTERED",
                "Repository is not registered in GitOutbox.",
                "Select a registered repository.",
            )
        })?;

    let guard = DiffConcurrencyGuard::try_acquire().ok_or_else(|| {
        AppError::validation(
            "DIFF_BUSY",
            "Too many concurrent diff previews in progress. Try again.",
            "Wait for active diff previews to complete.",
        )
    })?;

    let source = core::DiffSource::from_option(compare_source.as_deref());
    let repo_path = repo.path;

    let diff = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        core::inspect_file_diff(Path::new(&repo_path), &path, source)
    })
    .await
    .map_err(|e| {
        AppError::validation(
            "TASK_JOIN_ERROR",
            format!("Diff preview task failed: {e}"),
            "Retry preview.",
        )
    })?;

    Ok(to_file_diff_dto(diff))
}
