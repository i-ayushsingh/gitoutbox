//! Shared SQLite persistence models.

use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Repository {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub created_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct QueueItemFile {
    pub path: String,
    pub original_path: Option<String>,
    pub change_type: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct QueueItem {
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
    pub files: Vec<QueueItemFile>,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct QueueItemContext {
    pub item: QueueItem,
    pub repository: Repository,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Template {
    pub name: String,
    pub template: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct BatchItem {
    pub title: String,
    pub commit_message: String,
    pub files: Vec<QueueItemFile>,
}

#[derive(Debug, Serialize)]
pub struct BatchResult {
    pub created_ids: Vec<i64>,
    pub count: usize,
}

/// Describes a file-ownership conflict for actionable error messages.
#[derive(Debug, Serialize, Clone)]
pub struct FileConflict {
    pub path: String,
    pub existing_item_id: i64,
    pub existing_message: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ActivityEvent {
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

// Built-in commit message templates (spec §9). Seeded on first launch; user
// templates would be added via `commit_templates` later.
pub const BUILTIN_TEMPLATES: &[(&str, &str)] = &[
    ("feat: add {stem}", "feat: add {stem}"),
    ("fix: update {stem}", "fix: update {stem}"),
    ("chore: update {stem}", "chore: update {stem}"),
    ("docs: update {stem}", "docs: update {stem}"),
    (
        "feat({directory}): add {stem}",
        "feat({directory}): add {stem}",
    ),
];

/// Struct representing a due queue item.
#[derive(Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct DueItemInfo {
    pub id: i64,
    pub repository_id: i64,
    pub repository_path: String,
    pub status: String,
    pub scheduled_time: Option<i64>,
    pub execution_mode: String,
    pub retry_count: i64,
    pub updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AppPreferences {
    pub autostart: bool,
    pub start_minimized: bool,
    pub close_to_tray: bool,
    pub minimize_to_tray: bool,
    pub notify_commit: bool,
    pub notify_push: bool,
    pub notify_failure: bool,
    pub notify_missed: bool,
    pub notify_update: bool,
}

impl Default for AppPreferences {
    fn default() -> Self {
        Self {
            autostart: false,
            start_minimized: false,
            close_to_tray: true,
            minimize_to_tray: false,
            notify_commit: true,
            notify_push: true,
            notify_failure: true,
            notify_missed: true,
            notify_update: true,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DraftSnapshot {
    pub id: i64,
    pub queue_item_id: i64,
    pub repository_id: i64,
    pub revision: i64,
    pub target_branch: String,
    pub base_head: Option<String>,
    pub file_count: i64,
    pub total_bytes: i64,
    pub status: String,
    pub created_at: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DraftSnapshotFile {
    pub id: i64,
    pub snapshot_id: i64,
    pub path: String,
    pub original_path: Option<String>,
    pub change_type: String,
    pub file_mode: String,
    pub sha256: Option<String>,
    pub byte_size: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SnapshotStorageUsage {
    pub total_bytes: u64,
    pub unique_blob_count: usize,
    pub referenced_blob_count: usize,
    pub orphan_blob_count: usize,
    pub orphan_bytes: u64,
    pub warn_limit_bytes: u64,
    pub hard_limit_bytes: u64,
    pub max_file_bytes: u64,
    pub warning_reached: bool,
    pub limit_reached: bool,
}
