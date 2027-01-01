//! Content-addressed immutable local draft snapshot store (Phase 5D).
//!
//! Blobs live outside user repositories at `<app_data_dir>/snapshots/blobs/<aa>/<sha256>`.
//! Writes use streaming SHA-256 hashing into temp files under `<app_data_dir>/snapshots/tmp/`,
//! `sync_all()`, and atomic rename. Raw file contents are never logged.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use gitoutbox_core::executor as core_exec;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::db::{Db, DraftSnapshot, DraftSnapshotFile, SnapshotStorageUsage};
use crate::now_secs;

// Re-export limits from db::snapshots module.
pub const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
pub const HARD_STORE_BYTES: u64 = 1024 * 1024 * 1024;
pub const ORPHAN_GRACE_SECONDS: i64 = 7 * 24 * 60 * 60;
const STALE_TMP_AGE: Duration = Duration::from_secs(60 * 60);

/// Process-wide lock coordinating snapshot capture and garbage collection.
fn snapshot_gc_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotFileComparison {
    pub path: String,
    pub original_path: Option<String>,
    pub change_type: String,
    pub file_mode: String,
    pub snapshot_sha256: Option<String>,
    pub current_sha256: Option<String>,
    pub state: String, // "matches" | "modified" | "missing_worktree" | "unexpected_worktree" | "blob_missing" | "blob_corrupted" | "unsupported"
    pub byte_size: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotStatusDto {
    pub state: String, // "no_snapshot" | "captured" | "working_tree_changed" | "unavailable" | "corrupted" | "unsupported"
    pub message: Option<String>,
    pub snapshot: Option<DraftSnapshot>,
    pub files: Vec<DraftSnapshotFile>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotComparisonDto {
    pub state: String,
    pub snapshot: DraftSnapshot,
    pub files: Vec<SnapshotFileComparison>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GcResultDto {
    pub deleted_blobs: usize,
    pub freed_bytes: u64,
    pub removed_temp_files: usize,
    pub storage: SnapshotStorageUsage,
}

pub struct SnapshotStore {
    root: PathBuf,
}

impl SnapshotStore {
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            root: app_data_dir.join("snapshots"),
        }
    }

    fn blobs_dir(&self) -> PathBuf {
        self.root.join("blobs")
    }

    fn tmp_dir(&self) -> PathBuf {
        self.root.join("tmp")
    }

    pub fn blob_path(&self, sha256: &str) -> Result<PathBuf, String> {
        if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid SHA-256 blob identifier".to_string());
        }
        let lower = sha256.to_ascii_lowercase();
        Ok(self.blobs_dir().join(&lower[..2]).join(&lower))
    }

    fn ensure_dirs(&self) -> Result<(), String> {
        fs::create_dir_all(self.blobs_dir()).map_err(|e| format!("Snapshot dir error: {e}"))?;
        fs::create_dir_all(self.tmp_dir()).map_err(|e| format!("Snapshot tmp dir error: {e}"))?;
        Ok(())
    }

    /// Stream a file into a temp file while computing SHA-256, enforcing `MAX_FILE_BYTES`,
    /// rejecting LFS pointers, and atomically publishing to content-addressed storage.
    pub fn store_file_streaming(&self, src_path: &Path) -> Result<(String, u64), String> {
        self.ensure_dirs()?;

        let meta = fs::symlink_metadata(src_path)
            .map_err(|e| format!("Cannot stat file for snapshot: {e}"))?;
        if is_symlink_or_reparse(&meta) {
            return Err(
                "Symlinks and Windows reparse points are not supported in snapshots.".to_string(),
            );
        }
        if !meta.is_file() {
            return Err("Only regular files are supported in snapshots (submodules and directories are unsupported).".to_string());
        }
        if meta.len() > MAX_FILE_BYTES {
            return Err(format!(
                "File exceeds the 50 MB snapshot limit ({:.1} MB).",
                meta.len() as f64 / (1024.0 * 1024.0)
            ));
        }

        let mut src = File::open(src_path).map_err(|e| format!("Cannot open file: {e}"))?;
        let tmp_name = format!(
            "cap-{}-{}-{}.tmp",
            std::process::id(),
            now_secs(),
            unique_nonce()
        );
        let tmp_path = self.tmp_dir().join(tmp_name);
        let mut out = File::create(&tmp_path).map_err(|e| format!("Temp file error: {e}"))?;

        let mut hasher = Sha256::new();
        let mut buf = [0u8; 64 * 1024];
        let mut total: u64 = 0;
        let mut header_checked = false;

        let copy_res: Result<(), String> = (|| {
            loop {
                let n = src.read(&mut buf).map_err(|e| format!("Read error: {e}"))?;
                if n == 0 {
                    break;
                }
                if !header_checked {
                    header_checked = true;
                    let head = &buf[..n.min(128)];
                    if head.starts_with(b"version https://git-lfs.github.com/spec/v1") {
                        return Err(
                            "Git LFS pointer files are not yet supported in immutable snapshots."
                                .to_string(),
                        );
                    }
                }
                total = total.saturating_add(n as u64);
                if total > MAX_FILE_BYTES {
                    return Err(
                        "File grew beyond the 50 MB snapshot limit during capture.".to_string()
                    );
                }
                hasher.update(&buf[..n]);
                out.write_all(&buf[..n])
                    .map_err(|e| format!("Write error: {e}"))?;
            }
            out.sync_all().map_err(|e| format!("Sync error: {e}"))?;
            Ok(())
        })();

        if let Err(e) = copy_res {
            drop(out);
            let _ = fs::remove_file(&tmp_path);
            return Err(e);
        }
        drop(out);

        let sha_hex = to_hex(&hasher.finalize());
        let dest = self.blob_path(&sha_hex)?;
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Shard dir error: {e}"))?;
        }

        if dest.exists() {
            // Content already stored (deduplicated); discard temp copy after checking size.
            let _ = fs::remove_file(&tmp_path);
            if !self.verify_blob_integrity(&sha_hex)? {
                return Err(format!(
                    "Existing snapshot blob {sha_hex} failed integrity check."
                ));
            }
        } else {
            fs::rename(&tmp_path, &dest).map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("Atomic blob publish failed: {e}")
            })?;
        }

        Ok((sha_hex, total))
    }

    /// Re-hash a stored blob and confirm it matches `expected_sha256`.
    pub fn verify_blob_integrity(&self, expected_sha256: &str) -> Result<bool, String> {
        let path = self.blob_path(expected_sha256)?;
        if !path.exists() {
            return Ok(false);
        }
        let actual = hash_file_streaming(&path)?;
        Ok(actual.eq_ignore_ascii_case(expected_sha256))
    }

    /// Load validated blob bytes (used by Phase 5E isolated index construction).
    pub fn read_verified_blob(&self, expected_sha256: &str) -> Result<Vec<u8>, String> {
        let path = self.blob_path(expected_sha256)?;
        if !path.exists() {
            return Err(format!("Snapshot blob missing: {expected_sha256}"));
        }
        let data = fs::read(&path).map_err(|e| format!("Failed reading snapshot blob: {e}"))?;
        let actual = to_hex(&Sha256::digest(&data));
        if !actual.eq_ignore_ascii_case(expected_sha256) {
            return Err(format!("Snapshot blob corrupted: {expected_sha256}"));
        }
        Ok(data)
    }

    /// Capture an immutable snapshot for a draft/scheduled item without holding the DB mutex during I/O.
    pub fn capture_for_item(&self, db: &Db, item_id: i64) -> Result<DraftSnapshot, String> {
        let _gc_guard = snapshot_gc_lock()
            .lock()
            .map_err(|_| "Snapshot lock poisoned".to_string())?;

        // 1. Read item context and assigned files under short DB lock.
        let ctx = db
            .get_queue_item_context(item_id)
            .map_err(|e| e.to_string())?;
        let repo_root = PathBuf::from(&ctx.repository.path);
        let repo_canonical =
            fs::canonicalize(&repo_root).map_err(|e| format!("Repository unavailable: {e}"))?;
        let expected_files: Vec<(String, Option<String>, String)> = ctx
            .item
            .files
            .iter()
            .map(|f| {
                (
                    f.path.clone(),
                    f.original_path.clone(),
                    f.change_type.clone(),
                )
            })
            .collect();
        if expected_files.is_empty() {
            return Err("Draft has no assigned files to snapshot.".to_string());
        }

        // 2. Validate ALL assigned paths BEFORE spawning any Git subprocess so traversal
        //    or internal `.git` paths never reach `git check-attr` or `git ls-files`.
        for (rel_path, orig_path, change_type) in &expected_files {
            core_exec::validate_assigned_path(&repo_canonical, rel_path)
                .map_err(|e| format!("Unsafe path '{rel_path}': {e}"))?;
            if rel_path.starts_with(".git/") || rel_path == ".git" {
                return Err(format!(
                    "Refusing to snapshot internal .git path '{rel_path}'."
                ));
            }
            if change_type == "renamed" {
                if let Some(orig) = orig_path.as_deref().filter(|s| !s.is_empty()) {
                    core_exec::validate_assigned_path(&repo_canonical, orig)
                        .map_err(|e| format!("Unsafe rename source '{orig}': {e}"))?;
                }
            }
        }

        // 3. Capture base HEAD, batch-check Git attributes/modes ONCE (eliminates 2N per-file spawns!),
        // and stream file blobs outside the DB mutex.
        let base_head = read_head_oid(&repo_canonical);
        let non_deleted_paths: Vec<&str> = expected_files
            .iter()
            .filter(|(_, _, ct)| ct != "deleted")
            .map(|(p, _, _)| p.as_str())
            .collect();
        let filter_map = batch_check_unsupported_filters(&repo_canonical, &non_deleted_paths)?;
        let mode_map = batch_detect_file_modes(&repo_canonical, &non_deleted_paths)?;
        let mut captured_files = Vec::with_capacity(expected_files.len());
        let mut staged_meta: Vec<(PathBuf, u64, Option<SystemTime>)> = Vec::new();

        for (rel_path, orig_path, change_type) in &expected_files {
            if change_type == "deleted" {
                captured_files.push(crate::db::NewSnapshotFile {
                    path: rel_path.clone(),
                    original_path: orig_path.clone(),
                    change_type: change_type.clone(),
                    file_mode: "deleted".to_string(),
                    sha256: None,
                    byte_size: 0,
                });
                continue;
            }

            // Reject non-trivial git clean/smudge filters (e.g., LFS or custom drivers).
            if filter_map.contains(rel_path.as_str()) {
                return Err(format!(
                    "File '{rel_path}' uses a Git filter driver (e.g., Git LFS or custom clean/smudge), which is unsupported in immutable snapshots."
                ));
            }

            let abs = repo_canonical.join(rel_path);
            let meta_before = fs::symlink_metadata(&abs)
                .map_err(|e| format!("Cannot inspect '{rel_path}': {e}"))?;
            if is_symlink_or_reparse(&meta_before) {
                return Err(format!(
                    "Symlink or reparse point unsupported: '{rel_path}'."
                ));
            }
            // Enforce canonical containment (catches parent-directory symlink/junction escapes).
            let abs_canonical =
                fs::canonicalize(&abs).map_err(|e| format!("Cannot resolve '{rel_path}': {e}"))?;
            if !abs_canonical.starts_with(&repo_canonical) {
                return Err(format!("Path escapes repository root: '{rel_path}'."));
            }

            let mode = resolve_file_mode_from_map(rel_path, &meta_before, &mode_map)?;
            let (sha256, size) = self.store_file_streaming(&abs_canonical)?;
            staged_meta.push((
                abs_canonical,
                meta_before.len(),
                meta_before.modified().ok(),
            ));

            captured_files.push(crate::db::NewSnapshotFile {
                path: rel_path.clone(),
                original_path: orig_path.clone(),
                change_type: change_type.clone(),
                file_mode: mode,
                sha256: Some(sha256),
                byte_size: size as i64,
            });
        }

        // 3. Re-check HEAD and file metadata to guard against concurrent edits mid-capture.
        if read_head_oid(&repo_canonical) != base_head {
            return Err(
                "Repository HEAD changed during snapshot capture; please retry.".to_string(),
            );
        }
        for (abs, len_before, mtime_before) in &staged_meta {
            verify_metadata_unchanged(abs, *len_before, *mtime_before)?;
        }

        // 4. Atomically persist metadata + link queue_items.snapshot_id (revalidates state inside tx).
        db.persist_snapshot_atomic(
            item_id,
            ctx.repository.id,
            &ctx.item.target_branch,
            base_head.as_deref(),
            &expected_files,
            &captured_files,
            HARD_STORE_BYTES,
        )
        .map_err(|e| e.to_string())
    }

    /// Inspect snapshot status and verify blob integrity vs live working tree.
    pub fn get_status(&self, db: &Db, item_id: i64) -> Result<SnapshotStatusDto, String> {
        let snap = db
            .get_snapshot_for_item(item_id)
            .map_err(|e| e.to_string())?;
        let Some(snapshot) = snap else {
            return Ok(SnapshotStatusDto {
                state: "no_snapshot".to_string(),
                message: Some("Legacy draft without an immutable snapshot.".to_string()),
                snapshot: None,
                files: Vec::new(),
            });
        };

        let cmp = self.compare_to_worktree(db, item_id)?;
        let message = match cmp.state.as_str() {
            "captured" => None,
            "working_tree_changed" => {
                Some("Working tree changed since this snapshot was captured.".to_string())
            }
            "unavailable" => {
                Some("One or more snapshot blobs are missing from local storage.".to_string())
            }
            "corrupted" => {
                Some("Snapshot integrity check failed (blob hash mismatch).".to_string())
            }
            "unsupported" => Some("Snapshot contains unsupported entries.".to_string()),
            _ => None,
        };

        let files = db
            .get_snapshot_files(snapshot.id)
            .map_err(|e| e.to_string())?;
        Ok(SnapshotStatusDto {
            state: cmp.state,
            message,
            snapshot: Some(snapshot),
            files,
        })
    }

    /// Compare each file in the item's immutable snapshot against current disk state (read-only).
    pub fn compare_to_worktree(
        &self,
        db: &Db,
        item_id: i64,
    ) -> Result<SnapshotComparisonDto, String> {
        let ctx = db
            .get_queue_item_context(item_id)
            .map_err(|e| e.to_string())?;
        let snapshot = db
            .get_snapshot_for_item(item_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Draft has no snapshot to compare.".to_string())?;
        let files = db
            .get_snapshot_files(snapshot.id)
            .map_err(|e| e.to_string())?;
        let repo_root = PathBuf::from(&ctx.repository.path);
        let repo_canonical = fs::canonicalize(&repo_root).ok();

        let mut overall = "captured";
        let mut results = Vec::with_capacity(files.len());

        for f in files {
            if f.change_type == "deleted" {
                let exists = repo_canonical
                    .as_ref()
                    .map(|r| r.join(&f.path).exists())
                    .unwrap_or(false);
                let state = if exists {
                    "unexpected_worktree"
                } else {
                    "matches"
                };
                if state != "matches" && overall == "captured" {
                    overall = "working_tree_changed";
                }
                results.push(SnapshotFileComparison {
                    path: f.path,
                    original_path: f.original_path,
                    change_type: f.change_type,
                    file_mode: f.file_mode,
                    snapshot_sha256: None,
                    current_sha256: None,
                    state: state.to_string(),
                    byte_size: 0,
                });
                continue;
            }

            let Some(expected_sha) = f.sha256.as_deref() else {
                overall = "unavailable";
                results.push(SnapshotFileComparison {
                    path: f.path,
                    original_path: f.original_path,
                    change_type: f.change_type,
                    file_mode: f.file_mode,
                    snapshot_sha256: None,
                    current_sha256: None,
                    state: "blob_missing".to_string(),
                    byte_size: f.byte_size,
                });
                continue;
            };

            let blob_path = self.blob_path(expected_sha)?;
            if !blob_path.exists() {
                overall = "unavailable";
                results.push(SnapshotFileComparison {
                    path: f.path,
                    original_path: f.original_path,
                    change_type: f.change_type,
                    file_mode: f.file_mode,
                    snapshot_sha256: Some(expected_sha.to_string()),
                    current_sha256: None,
                    state: "blob_missing".to_string(),
                    byte_size: f.byte_size,
                });
                continue;
            }
            if !self.verify_blob_integrity(expected_sha)? {
                overall = "corrupted";
                results.push(SnapshotFileComparison {
                    path: f.path,
                    original_path: f.original_path,
                    change_type: f.change_type,
                    file_mode: f.file_mode,
                    snapshot_sha256: Some(expected_sha.to_string()),
                    current_sha256: None,
                    state: "blob_corrupted".to_string(),
                    byte_size: f.byte_size,
                });
                continue;
            }

            let Some(root) = repo_canonical.as_ref() else {
                results.push(SnapshotFileComparison {
                    path: f.path,
                    original_path: f.original_path,
                    change_type: f.change_type,
                    file_mode: f.file_mode,
                    snapshot_sha256: Some(expected_sha.to_string()),
                    current_sha256: None,
                    state: "missing_worktree".to_string(),
                    byte_size: f.byte_size,
                });
                if overall == "captured" {
                    overall = "working_tree_changed";
                }
                continue;
            };

            let disk = root.join(&f.path);
            if !disk.exists() {
                results.push(SnapshotFileComparison {
                    path: f.path,
                    original_path: f.original_path,
                    change_type: f.change_type,
                    file_mode: f.file_mode,
                    snapshot_sha256: Some(expected_sha.to_string()),
                    current_sha256: None,
                    state: "missing_worktree".to_string(),
                    byte_size: f.byte_size,
                });
                if overall == "captured" {
                    overall = "working_tree_changed";
                }
                continue;
            }

            let cur_sha = hash_file_streaming(&disk).ok();
            let matches = cur_sha
                .as_deref()
                .map(|c| c.eq_ignore_ascii_case(expected_sha))
                .unwrap_or(false);
            if !matches && overall == "captured" {
                overall = "working_tree_changed";
            }
            results.push(SnapshotFileComparison {
                path: f.path,
                original_path: f.original_path,
                change_type: f.change_type,
                file_mode: f.file_mode,
                snapshot_sha256: Some(expected_sha.to_string()),
                current_sha256: cur_sha,
                state: if matches { "matches" } else { "modified" }.to_string(),
                byte_size: f.byte_size,
            });
        }

        Ok(SnapshotComparisonDto {
            state: overall.to_string(),
            snapshot,
            files: results,
        })
    }

    /// Reference-aware garbage collection respecting the 7-day orphan grace period.
    pub fn gc_orphans(&self, db: &Db, grace_seconds: i64) -> Result<GcResultDto, String> {
        let _gc_guard = snapshot_gc_lock()
            .lock()
            .map_err(|_| "Snapshot lock poisoned".to_string())?;

        // 1. Remove stale temp files from interrupted captures.
        let mut removed_temp_files = 0usize;
        if let Ok(entries) = fs::read_dir(self.tmp_dir()) {
            let now_sys = SystemTime::now();
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if let Ok(modified) = meta.modified() {
                        if now_sys.duration_since(modified).unwrap_or_default() >= STALE_TMP_AGE
                            && fs::remove_file(entry.path()).is_ok()
                        {
                            removed_temp_files += 1;
                        }
                    }
                }
            }
        }

        // 2. Find orphan blobs older than grace period and revalidate before deletion.
        let now = now_secs();
        let candidates = db
            .collect_expired_orphan_blobs(now, grace_seconds)
            .map_err(|e| e.to_string())?;

        let mut deleted_blobs = 0usize;
        let mut freed_bytes = 0u64;
        for sha in candidates {
            if db
                .delete_orphan_blob_if_unused(&sha)
                .map_err(|e| e.to_string())?
            {
                if let Ok(path) = self.blob_path(&sha) {
                    if let Ok(meta) = fs::metadata(&path) {
                        freed_bytes = freed_bytes.saturating_add(meta.len());
                    }
                    let _ = fs::remove_file(&path);
                }
                deleted_blobs += 1;
            }
        }

        let storage = db.get_snapshot_storage_usage().map_err(|e| e.to_string())?;
        Ok(GcResultDto {
            deleted_blobs,
            freed_bytes,
            removed_temp_files,
            storage,
        })
    }

    /// Block scheduling of any snapshot-backed draft whose snapshot is corrupted,
    /// missing, or unsupported. Legacy drafts (`no_snapshot`) pass through.
    pub fn validate_schedulable(&self, db: &Db, item_id: i64) -> Result<(), String> {
        let status = self.get_status(db, item_id)?;
        match status.state.as_str() {
            "no_snapshot" | "captured" | "working_tree_changed" => Ok(()),
            "corrupted" => Err(format!(
                "SNAPSHOT_CORRUPTED: Draft #{item_id} snapshot integrity check failed. Revise the snapshot explicitly before scheduling."
            )),
            "unavailable" => Err(format!(
                "SNAPSHOT_UNAVAILABLE: Draft #{item_id} snapshot blob is missing from local storage. Revise the snapshot explicitly before scheduling."
            )),
            "unsupported" => Err(format!(
                "SNAPSHOT_UNSUPPORTED: Draft #{item_id} snapshot contains unsupported entries. Review and revise the draft before scheduling."
            )),
            other => Err(format!(
                "SNAPSHOT_INVALID: Draft #{item_id} snapshot state '{other}' cannot be scheduled."
            )),
        }
    }

    /// Compute a read-only unified diff between immutable snapshot content and
    /// current working-tree disk content (never compares against index or HEAD).
    pub fn diff_file_to_worktree(
        &self,
        db: &Db,
        item_id: i64,
        file_path: &str,
    ) -> Result<crate::commands::diff::FileDiffDto, String> {
        use crate::commands::diff::{DiffHunkDto, DiffLineDto, FileDiffDto};
        use gitoutbox_core::diff::{parse_unified_diff, MAX_DIFF_LINES, MAX_PREVIEW_FILE_BYTES};

        let ctx = db
            .get_queue_item_context(item_id)
            .map_err(|e| e.to_string())?;
        let snapshot = db
            .get_snapshot_for_item(item_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Draft has no snapshot to diff.".to_string())?;
        let files = db
            .get_snapshot_files(snapshot.id)
            .map_err(|e| e.to_string())?;
        let entry = files
            .into_iter()
            .find(|f| f.path == file_path)
            .ok_or_else(|| {
                format!(
                    "File '{file_path}' is not part of snapshot #{}",
                    snapshot.revision
                )
            })?;

        let make_status_dto = |status: &str, message: String| FileDiffDto {
            status: status.to_string(),
            path: entry.path.clone(),
            original_path: entry.original_path.clone(),
            change_type: Some(entry.change_type.clone()),
            comparison_source: "snapshot_vs_worktree".to_string(),
            staged: false,
            additions: 0,
            deletions: 0,
            truncated: false,
            is_empty_file: false,
            line_ending: "none".to_string(),
            message: Some(message),
            hunks: Vec::new(),
        };

        let snap_bytes: Vec<u8> = if entry.change_type == "deleted" {
            Vec::new()
        } else {
            let Some(sha) = entry.sha256.as_deref() else {
                return Ok(make_status_dto(
                    "missing",
                    "Snapshot blob reference is missing.".into(),
                ));
            };
            let bp = self.blob_path(sha)?;
            if !bp.exists() {
                return Ok(make_status_dto(
                    "missing",
                    "Snapshot blob is missing from local storage.".into(),
                ));
            }
            if entry.byte_size as u64 > MAX_PREVIEW_FILE_BYTES {
                return Ok(make_status_dto(
                    "oversized",
                    "Snapshot file exceeds the 1 MB diff preview limit.".into(),
                ));
            }
            match self.read_verified_blob(sha) {
                Ok(b) => b,
                Err(e) => {
                    return Ok(make_status_dto(
                        "error",
                        format!("Snapshot integrity check failed: {e}"),
                    ))
                }
            }
        };

        let repo_root = fs::canonicalize(&ctx.repository.path).ok();
        let disk_path = repo_root.as_ref().map(|r| r.join(&entry.path));
        let disk_bytes: Vec<u8> = match disk_path.as_ref().filter(|p| p.exists()) {
            None => Vec::new(),
            Some(p) => {
                let meta = fs::symlink_metadata(p)
                    .map_err(|e| format!("Cannot stat working-tree file: {e}"))?;
                if is_symlink_or_reparse(&meta) {
                    return Ok(make_status_dto(
                        "unsupported",
                        "Working-tree path is a symlink or reparse point.".into(),
                    ));
                }
                if meta.len() > MAX_PREVIEW_FILE_BYTES {
                    return Ok(make_status_dto(
                        "oversized",
                        "Working-tree file exceeds the 1 MB diff preview limit.".into(),
                    ));
                }
                fs::read(p).map_err(|e| format!("Cannot read working-tree file: {e}"))?
            }
        };

        // Binary sniff (first 8 KB).
        let is_bin = |bytes: &[u8]| bytes.iter().take(8192).any(|&b| b == 0);
        if is_bin(&snap_bytes) || is_bin(&disk_bytes) {
            return Ok(make_status_dto(
                "binary",
                "Binary file — textual diff is unavailable.".into(),
            ));
        }

        if snap_bytes == disk_bytes {
            return Ok(FileDiffDto {
                status: "ok".to_string(),
                path: entry.path,
                original_path: entry.original_path,
                change_type: Some(entry.change_type),
                comparison_source: "snapshot_vs_worktree".to_string(),
                staged: false,
                additions: 0,
                deletions: 0,
                truncated: false,
                is_empty_file: snap_bytes.is_empty(),
                line_ending: detect_line_ending(&snap_bytes).to_string(),
                message: Some("Snapshot matches current working-tree content.".to_string()),
                hunks: Vec::new(),
            });
        }

        // Write temp files under snapshots/tmp/ and run `git diff --no-index`.
        self.ensure_dirs()?;
        let nonce = unique_nonce();
        let pid = std::process::id();
        let left_tmp = self.tmp_dir().join(format!("diff-snap-{pid}-{nonce}.tmp"));
        let right_tmp = self.tmp_dir().join(format!("diff-disk-{pid}-{nonce}.tmp"));
        let _ = fs::write(&left_tmp, &snap_bytes);
        let _ = fs::write(&right_tmp, &disk_bytes);

        let mut cmd = Command::new("git");
        gitoutbox_core::git::configure_no_window(&mut cmd);
        let out = cmd
            .args([
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.pager=cat",
                "-c",
                "diff.external=",
                "-c",
                "core.autocrlf=false",
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--color=never",
                "--unified=3",
            ])
            .arg(&left_tmp)
            .arg(&right_tmp)
            .stdin(std::process::Stdio::null())
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("LC_ALL", "C")
            .output();

        let _ = fs::remove_file(&left_tmp);
        let _ = fs::remove_file(&right_tmp);

        let output = out.map_err(|e| format!("Failed running git diff: {e}"))?;
        // git diff --no-index exits 0 (no diff) or 1 (diff found); >1 is error.
        if !matches!(output.status.code(), Some(0) | Some(1)) {
            return Ok(make_status_dto(
                "error",
                format!(
                    "git diff failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                ),
            ));
        }

        let raw = String::from_utf8_lossy(&output.stdout);
        let (hunks, additions, deletions, truncated) = parse_unified_diff(&raw, MAX_DIFF_LINES);
        Ok(FileDiffDto {
            status: "ok".to_string(),
            path: entry.path,
            original_path: entry.original_path,
            change_type: Some(entry.change_type),
            comparison_source: "snapshot_vs_worktree".to_string(),
            staged: false,
            additions,
            deletions,
            truncated,
            is_empty_file: false,
            line_ending: detect_line_ending(&disk_bytes).to_string(),
            message: if truncated {
                Some(format!("Diff truncated at {MAX_DIFF_LINES} lines."))
            } else {
                None
            },
            hunks: hunks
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
        })
    }
}

fn detect_line_ending(bytes: &[u8]) -> &'static str {
    let has_crlf = bytes.windows(2).any(|w| w == b"\r\n");
    let has_lf = bytes
        .iter()
        .enumerate()
        .any(|(i, &b)| b == b'\n' && (i == 0 || bytes[i - 1] != b'\r'));
    match (has_crlf, has_lf) {
        (true, true) => "mixed",
        (true, false) => "crlf",
        (false, true) => "lf",
        (false, false) => "none",
    }
}

fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

fn unique_nonce() -> u64 {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

fn hash_file_streaming(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("Cannot open file: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Read error: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(to_hex(&hasher.finalize()))
}

pub(crate) fn is_symlink_or_reparse(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

fn git_readonly_cmd(repo_root: &Path) -> Command {
    let mut cmd = Command::new("git");
    gitoutbox_core::git::configure_no_window(&mut cmd);
    cmd.args([
        "-C",
        &repo_root.to_string_lossy(),
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.pager=cat",
        "-c",
        "diff.external=",
    ]);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    cmd
}

fn read_head_oid(repo_root: &Path) -> Option<String> {
    let out = git_readonly_cmd(repo_root)
        .args(["rev-parse", "HEAD"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Parse NUL-delimited `git check-attr -z --stdin filter` output into the set of paths
/// that have an active filter driver. Fails closed on malformed/incomplete triples or
/// when an expected path is missing from the output.
pub fn parse_check_attr_filter_z(
    stdout: &[u8],
    expected_paths: &[&str],
) -> Result<std::collections::HashSet<String>, String> {
    use std::collections::HashSet;

    let mut flagged = HashSet::new();
    if stdout.is_empty() {
        if expected_paths.is_empty() {
            return Ok(flagged);
        }
        return Err(format!(
            "Incomplete git check-attr output: expected {} entries, received 0.",
            expected_paths.len()
        ));
    }
    let Some(trimmed) = stdout.strip_suffix(&[0]) else {
        return Err(
            "Malformed git check-attr output: missing trailing NUL terminator.".to_string(),
        );
    };
    let mut seen: usize = 0;
    let mut parts = trimmed.split(|&b| b == 0);
    while let Some(path_b) = parts.next() {
        if path_b.is_empty() {
            return Err("Malformed git check-attr output: unexpected empty path.".to_string());
        }
        let Some(_attr_b) = parts.next() else {
            return Err("Malformed git check-attr output: truncated attribute name.".to_string());
        };
        let Some(val_b) = parts.next() else {
            return Err("Malformed git check-attr output: truncated attribute value.".to_string());
        };
        seen += 1;
        let val = String::from_utf8_lossy(val_b);
        if !val.is_empty() && val != "unspecified" && val != "unset" {
            flagged.insert(String::from_utf8_lossy(path_b).to_string());
        }
    }
    if seen != expected_paths.len() {
        return Err(format!(
            "Incomplete git check-attr output: expected {} entries, received {seen}.",
            expected_paths.len()
        ));
    }
    Ok(flagged)
}

/// Parse NUL-delimited `git ls-files -s -z` output into a `path -> mode` map.
/// Fails closed on malformed records.
pub fn parse_ls_files_modes_z(
    stdout: &[u8],
) -> Result<std::collections::HashMap<String, String>, String> {
    let mut modes = std::collections::HashMap::new();
    for entry in stdout.split(|&b| b == 0) {
        if entry.is_empty() {
            continue;
        }
        let Some(tab) = entry.iter().position(|&b| b == b'\t') else {
            return Err("Malformed git ls-files -s output: missing tab separator.".to_string());
        };
        let header = String::from_utf8_lossy(&entry[..tab]);
        let path = String::from_utf8_lossy(&entry[tab + 1..]).to_string();
        let Some(mode) = header.split_whitespace().next() else {
            return Err("Malformed git ls-files -s output: missing mode field.".to_string());
        };
        if mode.len() != 6 || !mode.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!(
                "Malformed git ls-files -s output: invalid mode '{mode}'."
            ));
        }
        modes.insert(path, mode.to_string());
    }
    Ok(modes)
}

/// Verify a captured file was not removed or modified on disk during snapshot capture.
pub fn verify_metadata_unchanged(
    abs: &Path,
    len_before: u64,
    mtime_before: Option<SystemTime>,
) -> Result<(), String> {
    let meta_after = fs::symlink_metadata(abs)
        .map_err(|_| "File disappeared during snapshot capture; please retry.".to_string())?;
    if meta_after.len() != len_before || meta_after.modified().ok() != mtime_before {
        return Err("File modified during snapshot capture; please retry.".to_string());
    }
    Ok(())
}

/// Batch-check Git `filter` attribute across all snapshot paths in safe 150-path chunks
/// (prevents stdin/stdout pipe deadlock on Windows and fails closed on Git error).
fn batch_check_unsupported_filters(
    repo_root: &Path,
    rel_paths: &[&str],
) -> Result<std::collections::HashSet<String>, String> {
    use std::collections::HashSet;
    use std::process::Stdio;

    let mut flagged = HashSet::new();
    if rel_paths.is_empty() {
        return Ok(flagged);
    }
    for chunk in rel_paths.chunks(150) {
        let mut cmd = git_readonly_cmd(repo_root);
        cmd.args(["check-attr", "-z", "--stdin", "filter"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed launching git check-attr for snapshot: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let mut payload = Vec::new();
            for p in chunk {
                payload.extend_from_slice(p.as_bytes());
                payload.push(0);
            }
            stdin
                .write_all(&payload)
                .map_err(|e| format!("Failed writing paths to git check-attr: {e}"))?;
        }
        let out = child
            .wait_with_output()
            .map_err(|e| format!("Failed reading git check-attr output: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "git check-attr failed while verifying snapshot filters: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        flagged.extend(parse_check_attr_filter_z(&out.stdout, chunk)?);
    }
    Ok(flagged)
}

/// Batch-read Git index file modes across all snapshot paths (chunked safely for Windows CLI
/// limits and fails closed on Git error).
fn batch_detect_file_modes(
    repo_root: &Path,
    rel_paths: &[&str],
) -> Result<std::collections::HashMap<String, String>, String> {
    let mut modes = std::collections::HashMap::new();
    for chunk in rel_paths.chunks(150) {
        let mut cmd = git_readonly_cmd(repo_root);
        cmd.args(["--literal-pathspecs", "ls-files", "-s", "-z", "--"]);
        for p in chunk {
            cmd.arg(p);
        }
        let out = cmd
            .output()
            .map_err(|e| format!("Failed running git ls-files for snapshot modes: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "git ls-files failed while reading snapshot file modes: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        modes.extend(parse_ls_files_modes_z(&out.stdout)?);
    }
    Ok(modes)
}

fn resolve_file_mode_from_map(
    rel_path: &str,
    meta: &fs::Metadata,
    modes: &std::collections::HashMap<String, String>,
) -> Result<String, String> {
    if !meta.is_file() {
        return Err(format!(
            "Unsupported non-regular file (submodule/directory): '{rel_path}'."
        ));
    }
    if let Some(mode) = modes.get(rel_path) {
        if mode == "160000" {
            return Err(format!(
                "Submodules (mode 160000) are not supported in snapshots: '{rel_path}'."
            ));
        }
        if mode == "120000" {
            return Err(format!(
                "Symlinks (mode 120000) are not supported in snapshots: '{rel_path}'."
            ));
        }
        if mode == "100644" || mode == "100755" {
            return Ok(mode.clone());
        }
        return Err(format!(
            "Unsupported Git file mode '{mode}' for '{rel_path}'."
        ));
    }
    Ok("100644".to_string())
}
