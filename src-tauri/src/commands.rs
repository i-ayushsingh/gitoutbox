//! Tauri command wrappers. Thin: they delegate to `gitoutbox_core` (inspection)
//! and the SQLite layer (durable state). No scheduler-critical Git logic here.

use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::State;

use crate::db::{Db, Repository};
use gitoutbox_core as core;

pub static SCHEDULER_PAUSED: AtomicBool = AtomicBool::new(false);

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

fn change_type_str(t: core::ChangeType) -> &'static str {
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
pub async fn inspect_repository(path: String) -> Result<RepoStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        let info = core::inspect_repository(p).map_err(|e| e.to_string())?;
        let changes = core::get_status(p).map_err(|e| e.to_string())?;
        Ok(RepoStatus {
            path,
            current_branch: info.current_branch,
            operation_in_progress: info.operation_in_progress,
            changes: changes.iter().map(to_dto).collect(),
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn get_status(path: String) -> Result<Vec<ChangeDto>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let changes = core::get_status(Path::new(&path)).map_err(|e| e.to_string())?;
        Ok(changes.iter().map(to_dto).collect())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[derive(Serialize)]
pub struct AddRepositoryResult {
    pub repository: Repository,
    /// True when the path was already in the database (no new row created,
    /// duplicate prevention preserved). The UI shows "already added".
    pub already_exists: bool,
}

#[tauri::command]
pub async fn add_repository(
    db: State<'_, Db>,
    path: String,
) -> Result<AddRepositoryResult, String> {
    let p = Path::new(&path);
    // Validate it is a real work tree before persisting.
    core::inspect_repository(p).map_err(|e| e.to_string())?;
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
    let repository = db.add_repository(&path, &name).map_err(|e| e.to_string())?;
    let already_exists = existing.map(|e| e.id == repository.id).unwrap_or(false);
    Ok(AddRepositoryResult {
        repository,
        already_exists,
    })
}

#[tauri::command]
pub async fn list_repositories(db: State<'_, Db>) -> Result<Vec<Repository>, String> {
    db.list_repositories().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_repository(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    id: i64,
) -> Result<(), String> {
    db.remove_repository(id).map_err(|e| e.to_string())?;
    locks.remove_lock(id);
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn count_draft_items(db: State<'_, Db>, repository_id: i64) -> Result<i64, String> {
    db.count_draft_items(repository_id)
        .map_err(|e| e.to_string())
}

// --- Phase 2: draft commits (durable queue persistence) ---

#[derive(Serialize)]
pub struct TemplateDto {
    pub name: String,
    pub template: String,
}

fn template_to_dto(t: crate::db::Template) -> TemplateDto {
    TemplateDto {
        name: t.name,
        template: t.template,
    }
}

#[tauri::command]
pub async fn list_templates(db: State<'_, Db>) -> Result<Vec<TemplateDto>, String> {
    db.list_templates()
        .map(|ts| ts.into_iter().map(template_to_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_template(
    db: State<'_, Db>,
    name: String,
    template: String,
) -> Result<(), String> {
    db.create_template(&name, &template)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_template(
    db: State<'_, Db>,
    name: String,
    template: String,
) -> Result<(), String> {
    db.update_template(&name, &template)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn duplicate_template(db: State<'_, Db>, source_name: String) -> Result<String, String> {
    db.duplicate_template(&source_name)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_template(db: State<'_, Db>, name: String) -> Result<(), String> {
    db.delete_template(&name).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct QueueItemFileDto {
    pub path: String,
    pub original_path: Option<String>,
    pub change_type: String,
}

#[derive(Serialize)]
pub struct QueueItemDto {
    pub id: i64,
    pub queue_id: i64,
    pub repository_id: i64,
    pub title: String,
    pub commit_message: String,
    pub target_branch: String,
    pub execution_mode: String,
    pub status: String,
    pub scheduled_time: Option<i64>,
    pub commit_hash: Option<String>,
    pub last_error: Option<String>,
    pub files: Vec<QueueItemFileDto>,
    pub updated_at: i64,
}

#[derive(Serialize)]
pub struct AssignedFileDto {
    pub path: String,
    pub item_id: i64,
    pub commit_message: String,
}

#[derive(Serialize)]
pub struct BatchResultDto {
    pub created_ids: Vec<i64>,
    pub count: usize,
}

#[derive(Serialize)]
pub struct FileConflictDto {
    pub path: String,
    pub existing_item_id: i64,
    pub existing_message: String,
}

fn item_file_to_dto(f: crate::db::QueueItemFile) -> QueueItemFileDto {
    QueueItemFileDto {
        path: f.path,
        original_path: f.original_path,
        change_type: f.change_type,
    }
}

fn item_to_dto(i: crate::db::QueueItem) -> QueueItemDto {
    QueueItemDto {
        id: i.id,
        queue_id: i.queue_id,
        repository_id: i.repository_id,
        title: i.title,
        commit_message: i.commit_message,
        target_branch: i.target_branch,
        execution_mode: i.execution_mode,
        status: i.status,
        scheduled_time: i.scheduled_time,
        commit_hash: i.commit_hash,
        last_error: i.last_error,
        files: i.files.into_iter().map(item_file_to_dto).collect(),
        updated_at: i.updated_at,
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_queue_item(
    db: State<'_, Db>,
    repository_id: i64,
    target_branch: String,
    files: Vec<crate::db::QueueItemFile>,
    title: String,
    commit_message: String,
) -> Result<i64, String> {
    db.create_queue_item(
        repository_id,
        &target_branch,
        &title,
        &commit_message,
        &files,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn batch_create_queue_items(
    db: State<'_, Db>,
    repository_id: i64,
    target_branch: String,
    items: Vec<crate::db::BatchItem>,
) -> Result<BatchResultDto, String> {
    db.batch_create_queue_items(repository_id, &target_branch, &items)
        .map(|r| BatchResultDto {
            created_ids: r.created_ids,
            count: r.count,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_queue_item(db: State<'_, Db>, id: i64) -> Result<QueueItemDto, String> {
    db.get_queue_item(id)
        .map(item_to_dto)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_queue_items(
    db: State<'_, Db>,
    repository_id: i64,
) -> Result<Vec<QueueItemDto>, String> {
    db.list_queue_items(repository_id)
        .map(|is| is.into_iter().map(item_to_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_assigned_files(
    db: State<'_, Db>,
    repository_id: i64,
) -> Result<Vec<AssignedFileDto>, String> {
    db.list_assigned_files(repository_id)
        .map(|fs| {
            fs.into_iter()
                .map(|(path, item_id, commit_message)| AssignedFileDto {
                    path,
                    item_id,
                    commit_message,
                })
                .collect()
        })
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_file_conflicts(
    db: State<'_, Db>,
    repository_id: i64,
    paths: Vec<String>,
) -> Result<Vec<FileConflictDto>, String> {
    db.check_file_conflicts(repository_id, &paths)
        .map(|cs| {
            cs.into_iter()
                .map(|c| FileConflictDto {
                    path: c.path,
                    existing_item_id: c.existing_item_id,
                    existing_message: c.existing_message,
                })
                .collect()
        })
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_queue_item(
    db: State<'_, Db>,
    id: i64,
    title: String,
    commit_message: String,
) -> Result<(), String> {
    db.update_queue_item(id, &title, &commit_message)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_queue_item_full(
    db: State<'_, Db>,
    id: i64,
    commit_message: String,
    target_branch: String,
    files: Vec<crate::db::QueueItemFile>,
) -> Result<(), String> {
    db.update_queue_item_full(id, &commit_message, &target_branch, &files)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_queue_item(db: State<'_, Db>, id: i64) -> Result<(), String> {
    db.remove_queue_item(id).map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn open_app_data_dir(app_handle: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Explorer is only supported on Windows".to_string())
    }
}

/// Open a registered repository directory in Windows Explorer.
/// Rejects arbitrary unregistered paths or non-directories.
#[tauri::command]
pub async fn open_in_explorer(db: State<'_, Db>, path: String) -> Result<(), String> {
    let supplied =
        std::fs::canonicalize(&path).map_err(|e| format!("Directory is unavailable: {e}"))?;
    if !supplied.is_dir() {
        return Err("Path is not a directory".to_string());
    }
    let repos = db.list_repositories().map_err(|e| e.to_string())?;
    let is_registered = repos.iter().any(|r| {
        std::fs::canonicalize(&r.path)
            .map(|p| p == supplied)
            .unwrap_or(false)
    });
    if !is_registered {
        return Err("Refusing to open unregistered path".to_string());
    }
    std::process::Command::new("explorer.exe")
        .arg(&supplied)
        .spawn()
        .map_err(|e| format!("Failed to open Explorer: {}", e))?;
    Ok(())
}

// --- Phase 3: scheduling ---

#[derive(serde::Deserialize)]
pub struct ScheduleAssignmentInput {
    pub item_id: i64,
    pub scheduled_time: i64,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn schedule_items(
    db: State<'_, Db>,
    repository_id: i64,
    assignments: Vec<ScheduleAssignmentInput>,
    repo_path: String,
) -> Result<(), String> {
    let db = db.inner().clone();
    let pairs: Vec<(i64, i64)> = assignments
        .iter()
        .map(|a| (a.item_id, a.scheduled_time))
        .collect();
    tauri::async_runtime::spawn_blocking(move || {
        db.schedule_items_with_fingerprints(repository_id, &pairs, &repo_path)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn unschedule_items(db: State<'_, Db>, item_ids: Vec<i64>) -> Result<(), String> {
    db.unschedule_items(&item_ids).map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_scheduled_items(
    db: State<'_, Db>,
    repository_id: i64,
    from_time: i64,
    to_time: i64,
) -> Result<Vec<QueueItemDto>, String> {
    db.list_scheduled_items(repository_id, from_time, to_time)
        .map(|is| is.into_iter().map(item_to_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_all_scheduled_items(
    db: State<'_, Db>,
    from_time: Option<i64>,
    to_time: Option<i64>,
) -> Result<Vec<QueueItemDto>, String> {
    db.list_all_scheduled_items(from_time, to_time)
        .map(|is| is.into_iter().map(item_to_dto).collect())
        .map_err(|e| e.to_string())
}

// --- Phase 4: execution, activity, reschedule ---

#[derive(Serialize)]
pub struct ActivityEventDto {
    pub id: i64,
    pub ts: i64,
    pub level: String,
    pub repository_id: Option<i64>,
    pub queue_item_id: Option<i64>,
    pub event_type: String,
    pub message: String,
    pub metadata: Option<String>,
    pub commit_message: Option<String>,
    pub commit_hash: Option<String>,
}

fn activity_to_dto(e: crate::db::ActivityEvent) -> ActivityEventDto {
    ActivityEventDto {
        id: e.id,
        ts: e.ts,
        level: e.level,
        repository_id: e.repository_id,
        queue_item_id: e.queue_item_id,
        event_type: e.event_type,
        message: e.message,
        metadata: e.metadata,
        commit_message: e.commit_message,
        commit_hash: e.commit_hash,
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_activity_events(
    db: State<'_, Db>,
    limit: Option<i64>,
) -> Result<Vec<ActivityEventDto>, String> {
    let bounded = limit.unwrap_or(100).clamp(1, 1000);
    db.list_activity_events(bounded)
        .map(|es| es.into_iter().map(activity_to_dto).collect())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_execution_mode(db: State<'_, Db>) -> Result<String, String> {
    Ok(db.get_execution_mode())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_execution_mode(db: State<'_, Db>, mode: String) -> Result<(), String> {
    if !["commit_only", "commit_and_push", "push_at_end"].contains(&mode.as_str()) {
        return Err(format!("Invalid execution mode: {mode}"));
    }
    db.set_execution_mode(&mode).map_err(|e| e.to_string())
}

/// Execute one item through the shared Phase 4 orchestration.
#[tauri::command(rename_all = "snake_case")]
pub async fn execute_item(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_id: i64,
    repository_path: String,
) -> Result<String, String> {
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::execution::execute_item(&db, &locks, item_id, &repository_path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// Execute a push-at-end batch through the shared Phase 4 orchestration.
#[tauri::command(rename_all = "snake_case")]
pub async fn execute_batch(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_ids: Vec<i64>,
    repository_path: String,
) -> Result<Vec<(i64, String)>, String> {
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::execution::execute_batch(&db, &locks, &item_ids, &repository_path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn reschedule_item(db: State<'_, Db>, item_id: i64, new_time: i64) -> Result<(), String> {
    db.reschedule_item(item_id, new_time)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn capture_fingerprints(
    db: State<'_, Db>,
    item_id: i64,
    repository_path: String,
) -> Result<(), String> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        use gitoutbox_core::executor;

        let context = db
            .get_queue_item_context(item_id)
            .map_err(|e| e.to_string())?;
        let persisted = std::fs::canonicalize(&context.repository.path)
            .map_err(|e| format!("Persisted repository is unavailable: {e}"))?;
        let supplied = std::fs::canonicalize(&repository_path)
            .map_err(|e| format!("Supplied repository is unavailable: {e}"))?;
        if persisted != supplied {
            return Err("Repository identity mismatch".to_string());
        }
        let file_details = db
            .get_item_file_details(item_id)
            .map_err(|e| e.to_string())?;
        let fp_details: Vec<gitoutbox_core::git::FileForFingerprint> = file_details
            .iter()
            .map(|f| gitoutbox_core::git::FileForFingerprint {
                path: f.path.clone(),
                change_type: f.change_type.clone(),
                original_path: f.original_path.clone(),
            })
            .collect();
        let expected_paths = executor::expected_index_paths(&fp_details);
        executor::validate_all_paths(&supplied, &expected_paths)
            .map_err(|e| format!("Path validation failed: {e}"))?;
        let paths: Vec<String> = file_details.iter().map(|f| f.path.clone()).collect();
        let change_types: Vec<String> =
            file_details.iter().map(|f| f.change_type.clone()).collect();
        let original_paths: Vec<Option<String>> = file_details
            .iter()
            .map(|f| f.original_path.clone())
            .collect();
        let fps = executor::compute_fingerprints(&supplied, &paths, &change_types, &original_paths);
        let stored: Vec<Option<String>> = fps
            .iter()
            .map(|f| f.as_ref().map(|fp| fp.to_stored()))
            .collect();
        db.capture_fingerprints_str(item_id, &stored)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn get_missed_schedule_policy(db: State<'_, Db>) -> Result<String, String> {
    Ok(db.get_missed_schedule_policy())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_missed_schedule_policy(db: State<'_, Db>, policy: String) -> Result<(), String> {
    if !["run_immediately", "skip", "ask", "redistribute"].contains(&policy.as_str()) {
        return Err(format!("Invalid missed schedule policy: {policy}"));
    }
    db.set_missed_schedule_policy(&policy)
        .map_err(|e| e.to_string())
}

#[derive(serde::Deserialize)]
pub struct DayConfigInput {
    pub day_start: i64,
    pub window_start_offset: i64,
    pub window_end_offset: i64,
    pub item_count: usize,
}

#[derive(serde::Deserialize)]
pub struct GenerateScheduleInput {
    pub mode: String,
    pub distribution: String,
    pub item_count: usize,
    pub exact_times: Vec<i64>,
    pub window_start: i64,
    pub window_end: i64,
    pub interval_start: i64,
    pub interval_seconds: i64,
    pub days: Vec<DayConfigInput>,
    pub min_gap_seconds: i64,
    pub seed: Option<u64>,
}

#[derive(serde::Serialize)]
pub struct ScheduleAssignmentDto {
    pub item_index: usize,
    pub scheduled_time: i64,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn compute_schedule(
    input: GenerateScheduleInput,
) -> Result<Vec<ScheduleAssignmentDto>, String> {
    use gitoutbox_core::scheduler::{
        generate_schedule, DayConfig, Distribution, ScheduleInput, ScheduleMode,
    };

    let mode = match input.mode.as_str() {
        "exact" => ScheduleMode::Exact,
        "window" => ScheduleMode::Window,
        "interval" => ScheduleMode::Interval,
        "multiday" => ScheduleMode::MultiDay,
        _ => return Err(format!("Invalid mode: {}", input.mode)),
    };
    let distribution = match input.distribution.as_str() {
        "even" => Distribution::Even,
        "variable" => Distribution::Variable,
        _ => return Err(format!("Invalid distribution: {}", input.distribution)),
    };
    let days = input
        .days
        .into_iter()
        .map(|d| DayConfig {
            day_start: d.day_start,
            window_start_offset: d.window_start_offset,
            window_end_offset: d.window_end_offset,
            item_count: d.item_count,
        })
        .collect();

    let schedule_input = ScheduleInput {
        mode,
        distribution,
        item_count: input.item_count,
        exact_times: input.exact_times,
        window_start: input.window_start,
        window_end: input.window_end,
        interval_start: input.interval_start,
        interval_seconds: input.interval_seconds,
        days,
        min_gap_seconds: input.min_gap_seconds,
        seed: input.seed,
    };

    let output = generate_schedule(&schedule_input).map_err(|e| e.to_string())?;
    Ok(output
        .assignments
        .into_iter()
        .map(|a| ScheduleAssignmentDto {
            item_index: a.item_index,
            scheduled_time: a.scheduled_time,
        })
        .collect())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn count_scheduled_items(db: State<'_, Db>, repository_id: i64) -> Result<i64, String> {
    db.count_scheduled_items(repository_id)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn retry_paused_items(
    db: State<'_, Db>,
    locks: State<'_, crate::ExecutionLocks>,
    item_ids: Vec<i64>,
    repository_path: String,
) -> Result<(), String> {
    let db = db.inner().clone();
    let locks = locks.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut errors = Vec::new();
        for id in item_ids {
            if let Err(err) = crate::execution::execute_item(&db, &locks, id, &repository_path) {
                errors.push(format!("Item {id}: {err}"));
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_app_preferences(db: State<'_, Db>) -> Result<crate::db::AppPreferences, String> {
    Ok(db.get_app_preferences())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_app_preferences(
    db: State<'_, Db>,
    prefs: crate::db::AppPreferences,
) -> Result<(), String> {
    let prev = db.get_app_preferences();
    if prefs.autostart != prev.autostart {
        sync_windows_autostart(prefs.autostart)?;
    }
    db.set_app_preferences(&prefs).map_err(|e| e.to_string())?;
    crate::CLOSE_TO_TRAY.store(prefs.close_to_tray, std::sync::atomic::Ordering::Relaxed);
    crate::MINIMIZE_TO_TRAY.store(prefs.minimize_to_tray, std::sync::atomic::Ordering::Relaxed);
    Ok(())
}

#[cfg(target_os = "windows")]
fn sync_windows_autostart(enabled: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

    let mut cmd = std::process::Command::new("reg.exe");
    cmd.creation_flags(CREATE_NO_WINDOW);
    if enabled {
        let exe = std::env::current_exe()
            .map_err(|e| format!("Failed to resolve executable path: {e}"))?;
        let quoted = format!("\"{}\"", exe.display());
        cmd.args([
            "ADD",
            RUN_KEY,
            "/v",
            "GitOutbox",
            "/t",
            "REG_SZ",
            "/d",
            &quoted,
            "/f",
        ]);
        let out = cmd
            .output()
            .map_err(|e| format!("Failed to run reg.exe: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(format!("Failed to enable autostart: {stderr}"));
        }
    } else {
        cmd.args(["DELETE", RUN_KEY, "/v", "GitOutbox", "/f"]);
        let _ = cmd.output();
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn sync_windows_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_scheduler_paused() -> Result<bool, String> {
    Ok(SCHEDULER_PAUSED.load(Ordering::Relaxed))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn set_scheduler_paused(
    db: State<'_, Db>,
    tray_pause: State<'_, crate::TrayPauseItem>,
    paused: bool,
) -> Result<bool, String> {
    SCHEDULER_PAUSED.store(paused, Ordering::Relaxed);
    db.set_scheduler_paused(paused).map_err(|e| e.to_string())?;
    let _ = tray_pause.0.set_text(if paused {
        "Resume Scheduler"
    } else {
        "Pause Scheduler"
    });
    Ok(paused)
}

// --- Phase 4E.3: Read-only Git diff preview (registered repositories only) ---

static ACTIVE_DIFF_PREVIEWS: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);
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
) -> Result<FileDiffDto, String> {
    let repo = db
        .list_repositories()
        .map_err(|e| format!("Failed to read registered repositories: {e}"))?
        .into_iter()
        .find(|r| r.id == repository_id)
        .ok_or_else(|| "Repository is not registered in GitOutbox.".to_string())?;

    let guard = DiffConcurrencyGuard::try_acquire()
        .ok_or_else(|| "Too many concurrent diff previews in progress. Try again.".to_string())?;

    let source = core::DiffSource::from_option(compare_source.as_deref());
    let repo_path = repo.path;

    let diff = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        core::inspect_file_diff(Path::new(&repo_path), &path, source)
    })
    .await
    .map_err(|e| format!("Diff preview task failed: {e}"))?;

    Ok(to_file_diff_dto(diff))
}
