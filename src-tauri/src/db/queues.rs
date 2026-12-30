//! Queue items, draft ownership, scheduling, execution transitions, and startup recovery.

use super::{
    execution_mode_requires_push, get_or_create_queue_in_tx, BatchItem, BatchResult, Db,
    DueItemInfo, FileConflict, QueueItem, QueueItemContext, QueueItemFile, Repository,
};
use crate::now_secs;
use rusqlite::Connection;

impl Db {
    // --- queues / queue items (Phase 2) ---

    /// One implicit draft queue per repository (created lazily). Scheduling in
    /// Phase 3 will set per-item `scheduled_time`; the queue itself stays the
    /// durable container.
    #[allow(dead_code)]
    pub fn get_or_create_default_queue(
        &self,
        repository_id: i64,
        target_branch: &str,
    ) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        if let Ok(id) = conn.query_row(
            "SELECT id FROM queues WHERE repository_id = ?1",
            [repository_id],
            |r| r.get::<_, i64>(0),
        ) {
            return Ok(id);
        }
        let now = now_secs();
        conn.execute(
            "INSERT INTO queues (repository_id, name, target_branch, execution_mode, status, created_at, updated_at)
             VALUES (?1, 'Draft', ?2, 'commit', 'Draft', ?3, ?4)",
            (repository_id, target_branch, now, now),
        )?;
        conn.query_row("SELECT last_insert_rowid()", [], |r| r.get::<_, i64>(0))
    }

    /// List all file paths currently owned by active Draft/Scheduled items in a repository.
    pub fn list_assigned_files(
        &self,
        repository_id: i64,
    ) -> rusqlite::Result<Vec<(String, i64, String)>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT qif.path, qi.id, qi.commit_message
             FROM queue_item_files qif
             JOIN queue_items qi ON qi.id = qif.queue_item_id
             JOIN queues q ON q.id = qi.queue_id
             WHERE q.repository_id = ?1 AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
             ORDER BY qif.path",
        )?;
        let rows = stmt.query_map([repository_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        rows.collect()
    }

    /// Check which paths from the given list are already owned by active items.
    /// Returns the conflicting paths with the owning item details.
    pub fn check_file_conflicts(
        &self,
        repository_id: i64,
        paths: &[String],
    ) -> rusqlite::Result<Vec<FileConflict>> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn()?;
        let mut conflicts = Vec::new();
        // Build a parameterized IN clause.
        let placeholders: Vec<String> = (0..paths.len()).map(|i| format!("?{}", i + 2)).collect();
        let sql = format!(
            "SELECT qif.path, qi.id, qi.commit_message
             FROM queue_item_files qif
             JOIN queue_items qi ON qi.id = qif.queue_item_id
             JOIN queues q ON q.id = qi.queue_id
             WHERE q.repository_id = ?1
               AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
               AND qif.path IN ({})",
            placeholders.join(",")
        );
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        params.push(Box::new(repository_id));
        for p in paths {
            params.push(Box::new(p.clone()));
        }
        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(param_refs.as_slice(), |r| {
            Ok(FileConflict {
                path: r.get(0)?,
                existing_item_id: r.get(1)?,
                existing_message: r.get(2)?,
            })
        })?;
        for row in rows {
            conflicts.push(row?);
        }
        Ok(conflicts)
    }

    /// Create a commit group (queue item) with its assigned files. The whole
    /// group is written in one transaction so partial writes never persist.
    /// Rejects if any file is already owned by an active Draft/Scheduled item.
    pub fn create_queue_item(
        &self,
        repository_id: i64,
        target_branch: &str,
        title: &str,
        commit_message: &str,
        files: &[QueueItemFile],
    ) -> rusqlite::Result<i64> {
        let mut conn = self.conn()?;
        // Validate file ownership before starting the transaction.
        let paths: Vec<String> = files.iter().map(|f| f.path.clone()).collect();
        let conflicts = {
            if paths.is_empty() {
                Vec::new()
            } else {
                let placeholders: Vec<String> =
                    (0..paths.len()).map(|i| format!("?{}", i + 2)).collect();
                let sql = format!(
                    "SELECT qif.path, qi.id, qi.commit_message
                     FROM queue_item_files qif
                     JOIN queue_items qi ON qi.id = qif.queue_item_id
                     JOIN queues q ON q.id = qi.queue_id
                     WHERE q.repository_id = ?1
                    AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
                    AND qif.path IN ({})",
                    placeholders.join(",")
                );
                let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
                params.push(Box::new(repository_id));
                for p in &paths {
                    params.push(Box::new(p.clone()));
                }
                let param_refs: Vec<&dyn rusqlite::types::ToSql> =
                    params.iter().map(|p| p.as_ref()).collect();
                let mut stmt = conn.prepare(&sql)?;
                let rows = stmt.query_map(param_refs.as_slice(), |r| {
                    Ok(FileConflict {
                        path: r.get(0)?,
                        existing_item_id: r.get(1)?,
                        existing_message: r.get(2)?,
                    })
                })?;
                let mut c = Vec::new();
                for row in rows {
                    c.push(row?);
                }
                c
            }
        };
        if !conflicts.is_empty() {
            let paths_str: Vec<String> = conflicts.iter().map(|c| c.path.clone()).collect();
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!(
                    "File already assigned to another draft: {}",
                    paths_str.join(", ")
                )),
            ));
        }
        let tx = conn.transaction()?;
        let queue_id = get_or_create_queue_in_tx(&tx, repository_id, target_branch)?;
        let now = now_secs();
        tx.execute(
            "INSERT INTO queue_items (queue_id, title, commit_message, target_branch, execution_mode, status, retry_count, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'commit', 'Draft', 0, ?5, ?6)",
            (queue_id, title, commit_message, target_branch, now, now),
        )?;
        let item_id: i64 =
            tx.query_row("SELECT last_insert_rowid()", [], |r| r.get::<_, i64>(0))?;
        let mut seen = std::collections::HashSet::new();
        for f in files {
            if !seen.insert(&f.path) {
                continue; // deduplicate within submitted batch
            }
            tx.execute(
                "INSERT INTO queue_item_files (queue_item_id, path, original_path, change_type) VALUES (?1, ?2, ?3, ?4)",
                (item_id, f.path.clone(), f.original_path.clone(), f.change_type.clone()),
            )?;
        }
        tx.commit()?;
        Ok(item_id)
    }

    /// Create N queue items atomically in one transaction. Each item is one
    /// draft with its own files. Validates all file ownership upfront.
    /// Returns all-or-nothing: either all N items are created or zero.
    pub fn batch_create_queue_items(
        &self,
        repository_id: i64,
        target_branch: &str,
        items: &[BatchItem],
    ) -> rusqlite::Result<BatchResult> {
        if items.is_empty() {
            return Ok(BatchResult {
                created_ids: Vec::new(),
                count: 0,
            });
        }
        if target_branch.trim().is_empty() {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("Target branch must not be empty".to_string()),
            ));
        }
        for (idx, item) in items.iter().enumerate() {
            if item.commit_message.trim().is_empty() {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!(
                        "Commit message for group {} must not be empty",
                        idx + 1
                    )),
                ));
            }
            if item.files.is_empty() {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!("Group {} must contain at least one file", idx + 1)),
                ));
            }
        }
        let mut conn = self.conn()?;

        // Collect all paths across the entire batch.
        let all_paths: Vec<String> = items
            .iter()
            .flat_map(|item| item.files.iter().map(|f| f.path.clone()))
            .collect();

        // Deduplicate within batch.
        let mut seen = std::collections::HashSet::new();
        let mut deduped_paths = Vec::new();
        for p in &all_paths {
            if seen.insert(p.clone()) {
                deduped_paths.push(p.clone());
            }
        }

        // Check for duplicates within the batch (same path in multiple items).
        if deduped_paths.len() != all_paths.len() {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("Duplicate file paths within the batch are not allowed".to_string()),
            ));
        }

        // Check ownership against existing active items.
        let conflicts = {
            let placeholders: Vec<String> = (0..deduped_paths.len())
                .map(|i| format!("?{}", i + 2))
                .collect();
            let sql = format!(
                "SELECT qif.path, qi.id, qi.commit_message
                 FROM queue_item_files qif
                 JOIN queue_items qi ON qi.id = qif.queue_item_id
                 JOIN queues q ON q.id = qi.queue_id
                 WHERE q.repository_id = ?1
                   AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
                   AND qif.path IN ({})",
                placeholders.join(",")
            );
            let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
            params.push(Box::new(repository_id));
            for p in &deduped_paths {
                params.push(Box::new(p.clone()));
            }
            let param_refs: Vec<&dyn rusqlite::types::ToSql> =
                params.iter().map(|p| p.as_ref()).collect();
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(param_refs.as_slice(), |r| {
                Ok(FileConflict {
                    path: r.get(0)?,
                    existing_item_id: r.get(1)?,
                    existing_message: r.get(2)?,
                })
            })?;
            let mut c = Vec::new();
            for row in rows {
                c.push(row?);
            }
            c
        };
        if !conflicts.is_empty() {
            let paths_str: Vec<String> = conflicts.iter().map(|c| c.path.clone()).collect();
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!(
                    "File already assigned to another draft: {}",
                    paths_str.join(", ")
                )),
            ));
        }

        // All validation passed — create everything in one transaction.
        let tx = conn.transaction()?;
        let queue_id = get_or_create_queue_in_tx(&tx, repository_id, target_branch)?;
        let now = now_secs();
        let mut created_ids = Vec::new();

        for item in items {
            tx.execute(
                "INSERT INTO queue_items (queue_id, title, commit_message, target_branch, execution_mode, status, retry_count, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'commit', 'Draft', 0, ?5, ?6)",
                (queue_id, &item.title, &item.commit_message, target_branch, now, now),
            )?;
            let item_id: i64 =
                tx.query_row("SELECT last_insert_rowid()", [], |r| r.get::<_, i64>(0))?;
            for f in &item.files {
                tx.execute(
                    "INSERT INTO queue_item_files (queue_item_id, path, original_path, change_type) VALUES (?1, ?2, ?3, ?4)",
                    (item_id, f.path.clone(), f.original_path.clone(), f.change_type.clone()),
                )?;
            }
            created_ids.push(item_id);
        }

        tx.commit()?;
        Ok(BatchResult {
            count: created_ids.len(),
            created_ids,
        })
    }

    /// Get a single queue item with its files.
    pub fn get_queue_item(&self, id: i64) -> rusqlite::Result<QueueItem> {
        let conn = self.conn()?;
        let (qi_id, queue_id, repository_id, title, msg, branch, mode, status, scheduled_time, commit_hash, updated_at, last_error) = conn.query_row(
            "SELECT qi.id, qi.queue_id, q.repository_id, qi.title, qi.commit_message, qi.target_branch, qi.execution_mode, qi.status, qi.scheduled_time, qi.commit_hash, qi.updated_at, qi.last_error
             FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             WHERE qi.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?, r.get(11)?)),
        )?;
        let mut fstmt = conn.prepare(
            "SELECT path, original_path, change_type FROM queue_item_files WHERE queue_item_id = ?1",
        )?;
        let files = fstmt.query_map([id], |r| {
            Ok(QueueItemFile {
                path: r.get(0)?,
                original_path: r.get(1)?,
                change_type: r.get(2)?,
            })
        })?;
        Ok(QueueItem {
            id: qi_id,
            queue_id,
            repository_id,
            title,
            commit_message: msg,
            target_branch: branch,
            execution_mode: mode,
            status,
            scheduled_time,
            commit_hash,
            last_error,
            files: files.collect::<rusqlite::Result<Vec<_>>>()?,
            updated_at,
        })
    }

    /// Load a queue item together with its persisted repository identity.
    pub fn get_queue_item_context(&self, id: i64) -> rusqlite::Result<QueueItemContext> {
        let item = self.get_queue_item(id)?;
        let conn = self.conn()?;
        let repository = conn.query_row(
            "SELECT r.id, r.path, r.name, r.created_at
             FROM repositories r JOIN queues q ON q.repository_id = r.id
             WHERE q.id = ?1",
            [item.queue_id],
            |r| {
                Ok(Repository {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    name: r.get(2)?,
                    created_at: r.get(3)?,
                })
            },
        )?;
        Ok(QueueItemContext { item, repository })
    }

    /// List every commit group in a repository, with its assigned files.
    pub fn list_queue_items(&self, repository_id: i64) -> rusqlite::Result<Vec<QueueItem>> {
        let conn = self.conn()?;
        let mut items = Vec::new();
        let mut stmt = conn.prepare(
            "SELECT qi.id, qi.queue_id, q.repository_id, qi.title, qi.commit_message, qi.target_branch,
                    qi.execution_mode, qi.status, qi.scheduled_time, qi.commit_hash, qi.updated_at, qi.last_error
             FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             WHERE q.repository_id = ?1
             ORDER BY qi.created_at DESC, qi.id DESC",
        )?;
        let rows = stmt.query_map([repository_id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<i64>>(8)?,
                r.get::<_, Option<String>>(9)?,
                r.get::<_, i64>(10)?,
                r.get::<_, Option<String>>(11)?,
            ))
        })?;
        let mut raw_items = Vec::new();
        for row in rows {
            raw_items.push(row?);
        }
        let ids: Vec<i64> = raw_items.iter().map(|r| r.0).collect();
        let mut files_map = load_files_for_items(&conn, &ids)?;
        for (
            id,
            queue_id,
            repo_id,
            title,
            msg,
            branch,
            mode,
            status,
            scheduled_time,
            commit_hash,
            updated_at,
            last_error,
        ) in raw_items
        {
            items.push(QueueItem {
                id,
                queue_id,
                repository_id: repo_id,
                title,
                commit_message: msg,
                target_branch: branch,
                execution_mode: mode,
                status,
                scheduled_time,
                commit_hash,
                last_error,
                files: files_map.remove(&id).unwrap_or_default(),
                updated_at,
            });
        }
        Ok(items)
    }

    pub fn update_queue_item(
        &self,
        id: i64,
        title: &str,
        commit_message: &str,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let status: String =
            conn.query_row("SELECT status FROM queue_items WHERE id = ?1", [id], |r| {
                r.get(0)
            })?;
        if status != "Draft" && status != "Scheduled" {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!(
                    "Only Draft or Scheduled items can be edited (current status: {status})"
                )),
            ));
        }
        conn.execute(
            "UPDATE queue_items SET title = ?1, commit_message = ?2, updated_at = ?3 WHERE id = ?4",
            (title, commit_message, now_secs(), id),
        )?;
        Ok(())
    }

    /// Update a queue item's commit message, target branch, and file list.
    /// Validates file ownership for newly added files. Transactional.
    ///
    /// Safety invariant (Phase 4F.8):
    /// - For `Scheduled` items, message-only (or branch-only) edits preserve
    ///   original stored fingerprints verbatim without re-reading the working tree.
    /// - Changing file membership (paths, original_path, or change_type) on a
    ///   `Scheduled` item requires explicit confirmation (`confirm_refingerprint = true`).
    ///   Even then, unchanged files keep their original stored fingerprints and only
    ///   newly added / metadata-changed files are fingerprinted.
    pub fn update_queue_item_full(
        &self,
        id: i64,
        commit_message: &str,
        target_branch: &str,
        files: &[QueueItemFile],
    ) -> rusqlite::Result<()> {
        self.update_queue_item_full_checked(id, commit_message, target_branch, files, false)
    }

    pub fn update_queue_item_full_checked(
        &self,
        id: i64,
        commit_message: &str,
        target_branch: &str,
        files: &[QueueItemFile],
        confirm_refingerprint: bool,
    ) -> rusqlite::Result<()> {
        if files.is_empty() {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("A draft must have at least one file".to_string()),
            ));
        }
        if commit_message.trim().is_empty() {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("Commit message must not be empty".to_string()),
            ));
        }
        if target_branch.trim().is_empty() {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("Target branch must not be empty".to_string()),
            ));
        }
        let mut conn = self.conn()?;

        // Find which repository this item belongs to and ensure it is still Draft/Scheduled.
        let (repository_id, status): (i64, String) = conn.query_row(
            "SELECT q.repository_id, qi.status FROM queue_items qi JOIN queues q ON q.id = qi.queue_id WHERE qi.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if status != "Draft" && status != "Scheduled" {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!(
                    "Only Draft or Scheduled items can be edited (current status: {status})"
                )),
            ));
        }

        // Load existing membership AND stored fingerprints.
        let existing_rows: std::collections::HashMap<
            String,
            (Option<String>, String, Option<String>),
        > = {
            let mut stmt = conn.prepare(
                "SELECT path, original_path, change_type, fingerprint FROM queue_item_files WHERE queue_item_id = ?1",
            )?;
            let rows = stmt.query_map([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            })?;
            let mut map = std::collections::HashMap::new();
            for row in rows {
                let (path, orig, ct, fp) = row?;
                map.insert(path, (orig, ct, fp));
            }
            map
        };
        let current_paths: std::collections::HashSet<String> =
            existing_rows.keys().cloned().collect();

        let new_paths: Vec<String> = files.iter().map(|f| f.path.clone()).collect();
        let new_path_set: std::collections::HashSet<String> = new_paths.iter().cloned().collect();

        // Only check ownership for files being ADDED (not already in this item).
        let paths_to_check: Vec<String> =
            new_path_set.difference(&current_paths).cloned().collect();

        if !paths_to_check.is_empty() {
            let placeholders: Vec<String> = (0..paths_to_check.len())
                .map(|i| format!("?{}", i + 3))
                .collect();
            let sql = format!(
                "SELECT qif.path, qi.id, qi.commit_message
                 FROM queue_item_files qif
                 JOIN queue_items qi ON qi.id = qif.queue_item_id
                 JOIN queues q ON q.id = qi.queue_id
                  WHERE q.repository_id = ?1
                    AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
                    AND qi.id != ?2
                    AND qif.path IN ({})",
                placeholders.join(",")
            );
            let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
            params.push(Box::new(repository_id));
            params.push(Box::new(id));
            for p in &paths_to_check {
                params.push(Box::new(p.clone()));
            }
            let param_refs: Vec<&dyn rusqlite::types::ToSql> =
                params.iter().map(|p| p.as_ref()).collect();
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(param_refs.as_slice(), |r| {
                Ok(FileConflict {
                    path: r.get(0)?,
                    existing_item_id: r.get(1)?,
                    existing_message: r.get(2)?,
                })
            })?;
            let mut conflicts = Vec::new();
            for row in rows {
                conflicts.push(row?);
            }
            if !conflicts.is_empty() {
                let paths_str: Vec<String> = conflicts.iter().map(|c| c.path.clone()).collect();
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!(
                        "File already assigned to another draft: {}",
                        paths_str.join(", ")
                    )),
                ));
            }
        }

        // Deduplicate within submitted files.
        let mut seen = std::collections::HashSet::new();
        let mut deduped_files = Vec::new();
        for f in files {
            if seen.insert(f.path.clone()) {
                deduped_files.push(f.clone());
            }
        }

        let status: String =
            conn.query_row("SELECT status FROM queue_items WHERE id = ?1", [id], |r| {
                r.get(0)
            })?;
        let repo_path: String = conn.query_row(
            "SELECT path FROM repositories WHERE id = ?1",
            [repository_id],
            |r| r.get(0),
        )?;

        // Determine whether membership or metadata changed relative to stored rows.
        let membership_changed = deduped_files.len() != existing_rows.len()
            || deduped_files
                .iter()
                .any(|f| match existing_rows.get(&f.path) {
                    Some((orig, ct, _)) => orig != &f.original_path || ct != &f.change_type,
                    None => true,
                });

        let mut fingerprints = Vec::with_capacity(deduped_files.len());
        if status == "Scheduled" {
            if membership_changed && !confirm_refingerprint {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(
                        "Changing file membership on a Scheduled item requires explicit confirmation to fingerprint newly added files."
                            .to_string(),
                    ),
                ));
            }

            let needs_new_fp = deduped_files
                .iter()
                .any(|f| match existing_rows.get(&f.path) {
                    Some((orig, ct, Some(_))) => orig != &f.original_path || ct != &f.change_type,
                    Some((_, _, None)) | None => true,
                });

            if needs_new_fp {
                use gitoutbox_core::executor as exec;
                use std::path::Path as StdPath;
                let repo_root = StdPath::new(&repo_path);

                gitoutbox_core::git::inspect_repository(repo_root).map_err(|e| {
                    rusqlite::Error::SqliteFailure(
                        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                        Some(format!("Cannot inspect scheduling repository: {e}")),
                    )
                })?;

                for f in &deduped_files {
                    if let Some((orig, ct, Some(existing_fp))) = existing_rows.get(&f.path) {
                        if orig == &f.original_path && ct == &f.change_type {
                            // Preserve original stored fingerprint for unchanged files.
                            fingerprints.push(Some(existing_fp.clone()));
                            continue;
                        }
                    }
                    exec::validate_assigned_path(repo_root, &f.path).map_err(|e| {
                        rusqlite::Error::SqliteFailure(
                            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                            Some(format!("Fingerprint path validation failed: {e}")),
                        )
                    })?;
                    let fp = exec::compute_fingerprint(
                        repo_root,
                        &f.path,
                        &f.change_type,
                        &f.original_path,
                    )
                    .ok_or_else(|| {
                        rusqlite::Error::SqliteFailure(
                            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                            Some(format!("Cannot compute fingerprint for '{}'", f.path)),
                        )
                    })?;
                    fingerprints.push(Some(fp.to_stored()));
                }
            } else {
                // Message/branch-only edit: preserve every stored fingerprint verbatim.
                for f in &deduped_files {
                    let stored = existing_rows.get(&f.path).and_then(|(_, _, fp)| fp.clone());
                    fingerprints.push(stored);
                }
            }
        }

        let tx = conn.transaction()?;
        let now = now_secs();
        // Derive title from the first line of commit message for backward compat.
        let title = commit_message.lines().next().unwrap_or(commit_message);
        tx.execute(
            "UPDATE queue_items SET title = ?1, commit_message = ?2, target_branch = ?3, updated_at = ?4 WHERE id = ?5",
            (title, commit_message, target_branch, now, id),
        )?;
        // Replace file list atomically.
        // If membership changed, invalidate any previously captured immutable snapshot
        // so stale content approval can never survive edited file assignments.
        if membership_changed {
            tx.execute(
                "UPDATE queue_items SET snapshot_id = NULL WHERE id = ?1",
                [id],
            )?;
        }
        tx.execute(
            "DELETE FROM queue_item_files WHERE queue_item_id = ?1",
            [id],
        )?;
        for (i, f) in deduped_files.iter().enumerate() {
            let fp = if status == "Scheduled" {
                fingerprints.get(i).cloned().flatten()
            } else {
                None
            };
            tx.execute(
                "INSERT INTO queue_item_files (queue_item_id, path, original_path, change_type, fingerprint) VALUES (?1, ?2, ?3, ?4, ?5)",
                (id, f.path.clone(), f.original_path.clone(), f.change_type.clone(), fp),
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn remove_queue_item(&self, id: i64) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        // queue_item_files cascade-deletes via foreign key.
        conn.execute("DELETE FROM queue_items WHERE id = ?1", [id])?;
        Ok(())
    }

    // --- templates (spec §9) ---

    pub fn count_draft_items(&self, repository_id: i64) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT COUNT(*) FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             WHERE q.repository_id = ?1 AND qi.status = 'Draft'",
            [repository_id],
            |r| r.get(0),
        )
    }

    // --- Phase 3: scheduling ---

    /// Schedule a batch of items with automatic fingerprint capture.
    /// This is the ONLY valid scheduling entry point. The caller must NOT
    /// capture fingerprints separately.
    ///
    /// Validates all items → loads file details → computes fingerprints from
    /// current Git state → persists fingerprints + scheduled_time + status
    /// atomically in one transaction.
    ///
    /// If fingerprint capture fails for any file/item: schedules zero items,
    /// persists zero fingerprints, keeps all items Draft.
    pub fn schedule_items_with_fingerprints(
        &self,
        repository_id: i64,
        assignments: &[(i64, i64)], // (item_id, scheduled_time)
        repo_path: &str,
    ) -> rusqlite::Result<()> {
        use gitoutbox_core::executor as exec;
        use std::path::Path as StdPath;

        if assignments.is_empty() {
            return Ok(());
        }

        // Check for duplicate IDs before acquiring any lock.
        let mut seen = std::collections::HashSet::new();
        for &(item_id, _) in assignments {
            if !seen.insert(item_id) {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!("Duplicate item ID in schedule request: {item_id}")),
                ));
            }
        }

        // PHASE 1 (short lock): validate Draft status, ownership, fetch persisted repo path + full identity snapshots.
        struct ItemScheduleSnapshot {
            target_branch: String,
            snapshot_id: Option<i64>,
            commit_message: String,
            files: Vec<(i64, String, Option<String>, String)>,
        }
        let (persisted_path, item_snapshots, execution_mode) = {
            let conn = self.conn()?;
            let mut snapshots: Vec<(i64, ItemScheduleSnapshot)> = Vec::new();
            for &(item_id, _) in assignments {
                let (status, repo_id, target_branch, snapshot_id, commit_message): (
                    String,
                    i64,
                    String,
                    Option<i64>,
                    String,
                ) = conn.query_row(
                    "SELECT qi.status, q.repository_id, qi.target_branch, qi.snapshot_id, qi.commit_message
                     FROM queue_items qi
                     JOIN queues q ON q.id = qi.queue_id
                     WHERE qi.id = ?1",
                    [item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )?;
                if status != "Draft" {
                    return Err(rusqlite::Error::SqliteFailure(
                        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                        Some(format!("Item {item_id} is not a Draft (status: {status})")),
                    ));
                }
                if repo_id != repository_id {
                    return Err(rusqlite::Error::SqliteFailure(
                        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                        Some(format!("Item {item_id} belongs to a different repository")),
                    ));
                }
                let files: Vec<(i64, String, Option<String>, String)> = {
                    let mut stmt = conn.prepare(
                        "SELECT id, path, original_path, change_type
                         FROM queue_item_files WHERE queue_item_id = ?1 ORDER BY id",
                    )?;
                    let rows = stmt.query_map([item_id], |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    })?;
                    rows.collect::<rusqlite::Result<Vec<_>>>()?
                };
                if files.is_empty() {
                    return Err(rusqlite::Error::SqliteFailure(
                        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                        Some(format!("Item {item_id} has no assigned files")),
                    ));
                }
                snapshots.push((
                    item_id,
                    ItemScheduleSnapshot {
                        target_branch,
                        snapshot_id,
                        commit_message,
                        files,
                    },
                ));
            }
            let persisted: String = conn.query_row(
                "SELECT path FROM repositories WHERE id = ?1",
                [repository_id],
                |r| r.get(0),
            )?;
            let mode: String = conn
                .query_row(
                    "SELECT value FROM settings WHERE key = 'execution_mode'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or_else(|_| "commit_only".to_string());
            (persisted, snapshots, mode)
        };
        // DB mutex is RELEASED here (DB-02 fix): Git/filesystem I/O never blocks readers/writers.

        // PHASE 2 (lock-free): verify repository identity and compute fingerprints.
        let repo_root = StdPath::new(repo_path);
        let persisted_canonical = std::fs::canonicalize(&persisted_path).map_err(|e| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!("Persisted repository is unavailable: {e}")),
            )
        })?;
        let supplied_canonical = std::fs::canonicalize(repo_path).map_err(|e| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!("Scheduling repository is unavailable: {e}")),
            )
        })?;
        if persisted_canonical != supplied_canonical {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("Scheduling repository path does not match persisted repository".to_string()),
            ));
        }
        gitoutbox_core::git::inspect_repository(repo_root).map_err(|e| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!("Cannot inspect scheduling repository: {e}")),
            )
        })?;

        let mut all_fingerprints: Vec<(i64, Vec<(i64, String)>)> = Vec::new();
        for (item_id, snap) in &item_snapshots {
            let mut fps = Vec::with_capacity(snap.files.len());
            for (file_id, path, original_path, change_type) in &snap.files {
                exec::validate_assigned_path(repo_root, path).map_err(|e| {
                    rusqlite::Error::SqliteFailure(
                        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                        Some(format!("Fingerprint path validation failed: {e}")),
                    )
                })?;
                if change_type == "renamed" {
                    if let Some(orig) = original_path.as_deref().filter(|s| !s.is_empty()) {
                        exec::validate_assigned_path(repo_root, orig).map_err(|e| {
                            rusqlite::Error::SqliteFailure(
                                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                                Some(format!("Fingerprint original_path validation failed: {e}")),
                            )
                        })?;
                    }
                }
                let fp = exec::compute_fingerprint(repo_root, path, change_type, original_path)
                    .ok_or_else(|| {
                        rusqlite::Error::SqliteFailure(
                            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                            Some(format!("Cannot compute fingerprint for '{path}'")),
                        )
                    })?;
                fps.push((*file_id, fp.to_stored()));
            }
            all_fingerprints.push((*item_id, fps));
        }

        // PHASE 3 (atomic tx): reacquire lock, revalidate status, repo, branch, snapshot revision, message & membership.
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let now = now_secs();

        for (idx, &(item_id, scheduled_time)) in assignments.iter().enumerate() {
            let expected = &item_snapshots[idx].1;
            let (cur_status, cur_repo, cur_branch, cur_snap_id, cur_message): (
                String,
                i64,
                String,
                Option<i64>,
                String,
            ) = tx.query_row(
                "SELECT qi.status, q.repository_id, qi.target_branch, qi.snapshot_id, qi.commit_message
                 FROM queue_items qi
                 JOIN queues q ON q.id = qi.queue_id
                 WHERE qi.id = ?1",
                [item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;
            if cur_status != "Draft" || cur_repo != repository_id {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!(
                        "Stale scheduling state for item {item_id}: status is now '{cur_status}'"
                    )),
                ));
            }
            if cur_branch != expected.target_branch {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!(
                        "Draft {item_id} target branch changed while computing fingerprints; retry scheduling"
                    )),
                ));
            }
            if cur_snap_id != expected.snapshot_id {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!(
                        "Draft {item_id} snapshot revision changed while computing fingerprints; retry scheduling"
                    )),
                ));
            }
            if cur_message != expected.commit_message {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!(
                        "Draft {item_id} commit message changed while computing fingerprints; retry scheduling"
                    )),
                ));
            }

            let cur_files: Vec<(i64, String, Option<String>, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, path, original_path, change_type
                     FROM queue_item_files WHERE queue_item_id = ?1 ORDER BY id",
                )?;
                let rows = stmt.query_map([item_id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            if cur_files != expected.files {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!(
                        "Draft {item_id} file assignments changed while computing fingerprints; retry scheduling"
                    )),
                ));
            }

            tx.execute(
                "UPDATE queue_items SET status = 'Scheduled', scheduled_time = ?1, execution_mode = ?2, updated_at = ?3 WHERE id = ?4",
                (scheduled_time, execution_mode.as_str(), now, item_id),
            )?;

            for (file_id, fp_str) in &all_fingerprints[idx].1 {
                tx.execute(
                    "UPDATE queue_item_files SET fingerprint = ?1 WHERE id = ?2",
                    (fp_str.as_str(), file_id),
                )?;
            }
        }

        tx.commit()?;
        Ok(())
    }

    /// Legacy scheduling helper retained only for the existing database unit
    /// tests. Production commands must use schedule_items_with_fingerprints.
    #[cfg(test)]
    pub fn schedule_items(
        &self,
        repository_id: i64,
        assignments: &[(i64, i64)],
    ) -> rusqlite::Result<()> {
        // This legacy path cannot capture fingerprints without a repo path.
        // It should not be used for real scheduling; use schedule_items_with_fingerprints.
        // For backward compatibility, perform the scheduling without fingerprints.
        if assignments.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn()?;
        for &(item_id, _) in assignments {
            let (status, repo_id): (String, i64) = conn.query_row(
                "SELECT qi.status, q.repository_id FROM queue_items qi JOIN queues q ON q.id = qi.queue_id WHERE qi.id = ?1",
                [item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if status != "Draft" {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!("Item {item_id} is not a Draft (status: {status})")),
                ));
            }
            if repo_id != repository_id {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!("Item {item_id} belongs to a different repository")),
                ));
            }
        }
        let mut seen = std::collections::HashSet::new();
        for &(item_id, _) in assignments {
            if !seen.insert(item_id) {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!("Duplicate item ID: {item_id}")),
                ));
            }
        }
        let tx = conn.transaction()?;
        let now = now_secs();
        for &(item_id, scheduled_time) in assignments {
            tx.execute(
                "UPDATE queue_items SET status = 'Scheduled', scheduled_time = ?1, updated_at = ?2 WHERE id = ?3",
                (scheduled_time, now, item_id),
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Unschedule items: return to Draft, clear scheduled_time AND fingerprints.
    pub fn unschedule_items(&self, item_ids: &[i64]) -> rusqlite::Result<()> {
        if item_ids.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn()?;

        for &item_id in item_ids {
            let (status, commit_hash): (String, Option<String>) = conn.query_row(
                "SELECT status, commit_hash FROM queue_items WHERE id = ?1",
                [item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            if let Some(hash) = commit_hash.filter(|h| !h.trim().is_empty()) {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!("Cannot return item {item_id} to Draft because commit {hash} was already created")),
                ));
            }
            if status != "Scheduled" && status != "Paused" {
                return Err(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some(format!(
                        "Item {item_id} is not Scheduled or Paused (status: {status})"
                    )),
                ));
            }
        }

        let tx = conn.transaction()?;
        let now = now_secs();
        for &item_id in item_ids {
            // Clear scheduled_time, status, and execution state.
            tx.execute(
                "UPDATE queue_items SET status = 'Draft', scheduled_time = NULL, retry_count = 0, last_error = NULL, commit_hash = NULL, updated_at = ?1 WHERE id = ?2",
                (now, item_id),
            )?;
            // Clear fingerprints (draft becomes editable again).
            tx.execute(
                "UPDATE queue_item_files SET fingerprint = NULL WHERE queue_item_id = ?1",
                [item_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// List scheduled items for a repository within a time range (for Today view).
    pub fn list_scheduled_items(
        &self,
        repository_id: i64,
        from_time: i64,
        to_time: i64,
    ) -> rusqlite::Result<Vec<QueueItem>> {
        let conn = self.conn()?;
        self.list_items_with_filter(
            &conn,
            Some(repository_id),
            Some("Scheduled"),
            Some((from_time, to_time)),
        )
    }

    /// List all scheduled items across all repositories (for All Queues view).
    pub fn list_all_scheduled_items(
        &self,
        from_time: Option<i64>,
        to_time: Option<i64>,
    ) -> rusqlite::Result<Vec<QueueItem>> {
        let conn = self.conn()?;
        let mut sql = String::from(
            "SELECT qi.id, qi.queue_id, q.repository_id, qi.title, qi.commit_message, qi.target_branch,
                    qi.execution_mode, qi.status, qi.scheduled_time, qi.commit_hash, qi.updated_at, qi.last_error
             FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             WHERE qi.status IN ('Scheduled', 'Paused', 'Running', 'PushPending')"
        );
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        let param_idx = 1;
        if let Some((from, to)) = from_time.zip(to_time) {
            sql.push_str(&format!(
                " AND qi.scheduled_time >= ?{param_idx} AND qi.scheduled_time < ?{}",
                param_idx + 1
            ));
            params.push(Box::new(from));
            params.push(Box::new(to));
        }
        sql.push_str(" ORDER BY qi.scheduled_time ASC, qi.id ASC");

        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(param_refs.as_slice(), |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<i64>>(8)?,
                r.get::<_, Option<String>>(9)?,
                r.get::<_, i64>(10)?,
                r.get::<_, Option<String>>(11)?,
            ))
        })?;

        let mut raw_items = Vec::new();
        for row in rows {
            raw_items.push(row?);
        }
        let ids: Vec<i64> = raw_items.iter().map(|r| r.0).collect();
        let mut files_map = load_files_for_items(&conn, &ids)?;
        let items = raw_items
            .into_iter()
            .map(
                |(
                    id,
                    queue_id,
                    repository_id,
                    title,
                    msg,
                    branch,
                    mode,
                    status,
                    scheduled_time,
                    commit_hash,
                    updated_at,
                    last_error,
                )| QueueItem {
                    id,
                    queue_id,
                    repository_id,
                    title,
                    commit_message: msg,
                    target_branch: branch,
                    execution_mode: mode,
                    status,
                    scheduled_time,
                    commit_hash,
                    last_error,
                    files: files_map.remove(&id).unwrap_or_default(),
                    updated_at,
                },
            )
            .collect();
        Ok(items)
    }

    // --- Phase 4: execution state machine + activity log ---

    /// Capture fingerprints for an item's assigned files.
    /// Stores the fingerprint in queue_item_files.fingerprint column.
    pub fn capture_fingerprints(
        &self,
        item_id: i64,
        fingerprints: &[Option<String>],
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let mut stmt =
            conn.prepare("SELECT id FROM queue_item_files WHERE queue_item_id = ?1 ORDER BY id")?;
        let file_ids: Vec<i64> = stmt
            .query_map([item_id], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (i, file_id) in file_ids.iter().enumerate() {
            let fp = fingerprints.get(i).and_then(|f| f.as_deref());
            conn.execute(
                "UPDATE queue_item_files SET fingerprint = ?1 WHERE id = ?2",
                (fp, file_id),
            )?;
        }
        Ok(())
    }

    /// Get fingerprints for an item's assigned files.
    pub fn get_item_fingerprints(&self, item_id: i64) -> rusqlite::Result<Vec<Option<String>>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT fingerprint FROM queue_item_files WHERE queue_item_id = ?1 ORDER BY id",
        )?;
        let fps = stmt
            .query_map([item_id], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(fps)
    }

    /// Get the repository ID for a queue item.
    pub fn get_queue_item_repo_id(&self, item_id: i64) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT q.repository_id FROM queue_items qi JOIN queues q ON q.id = qi.queue_id WHERE qi.id = ?1",
            [item_id],
            |r| r.get(0),
        )
    }

    /// Begin execution atomically. Only Scheduled/Paused items may enter
    /// Running; a concurrent caller cannot claim the same item.
    pub fn begin_execution(&self, item_id: i64) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let changed = conn.execute(
            "UPDATE queue_items SET status = 'Running', updated_at = ?1
             WHERE id = ?2 AND status IN ('Scheduled', 'Paused')",
            (now_secs(), item_id),
        )?;
        if changed != 1 {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!(
                    "Item {item_id} is not executable or is already Running"
                )),
            ));
        }
        Ok(())
    }

    /// Complete execution: Running → Completed. Persist commit hash.
    pub fn complete_execution(&self, item_id: i64, commit_hash: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let now = now_secs();
        conn.execute(
            "UPDATE queue_items SET status = 'Completed', commit_hash = ?1, updated_at = ?2 WHERE id = ?3",
            (commit_hash, now, item_id),
        )?;
        Ok(())
    }

    /// Persist the commit hash immediately while leaving the item Running.
    pub fn persist_commit_hash(&self, item_id: i64, commit_hash: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let changed = conn.execute(
            "UPDATE queue_items SET commit_hash = ?1, updated_at = ?2
             WHERE id = ?3 AND status = 'Running'",
            (commit_hash, now_secs(), item_id),
        )?;
        if changed != 1 {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!("Cannot persist commit hash for item {item_id}")),
            ));
        }
        Ok(())
    }

    /// Pause execution: Running/Scheduled → Paused with reason.
    pub fn pause_execution(&self, item_id: i64, reason: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let now = now_secs();
        conn.execute(
            "UPDATE queue_items SET status = 'Paused', last_error = ?1, updated_at = ?2 WHERE id = ?3",
            (reason, now, item_id),
        )?;
        Ok(())
    }

    /// Retry: increment retry_count, set status back to Scheduled.
    /// Returns the new retry_count.
    pub fn retry_execution(&self, item_id: i64) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        let current: i64 = conn.query_row(
            "SELECT retry_count FROM queue_items WHERE id = ?1",
            [item_id],
            |r| r.get(0),
        )?;
        let new_count = current + 1;
        let now = now_secs();
        conn.execute(
            "UPDATE queue_items SET status = 'Scheduled', retry_count = ?1, updated_at = ?2 WHERE id = ?3",
            (new_count, now, item_id),
        )?;
        Ok(new_count)
    }

    /// Set push-pending state: commit succeeded but push not yet done.
    pub fn set_push_pending(&self, item_id: i64, commit_hash: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE queue_items SET status = 'PushPending', commit_hash = ?1, updated_at = ?2 WHERE id = ?3",
            (commit_hash, now_secs(), item_id),
        )?;
        Ok(())
    }

    /// Record a failed push-only retry. The initial post-commit push failure
    /// is not a retry; subsequent failures increment retry_count and pause
    /// after three retries.
    pub fn record_push_retry_failure(&self, item_id: i64, reason: &str) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        let current: i64 = conn.query_row(
            "SELECT retry_count FROM queue_items WHERE id = ?1",
            [item_id],
            |r| r.get(0),
        )?;
        let next = current + 1;
        let status = if next >= 3 { "Paused" } else { "PushPending" };
        conn.execute(
            "UPDATE queue_items SET status = ?1, retry_count = ?2, last_error = ?3, updated_at = ?4 WHERE id = ?5",
            (status, next, reason, now_secs(), item_id),
        )?;
        Ok(next)
    }

    /// Reschedule a Scheduled item to a new time.
    pub fn reschedule_item(&self, item_id: i64, new_time: i64) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let (status, commit_hash): (String, Option<String>) = conn.query_row(
            "SELECT status, commit_hash FROM queue_items WHERE id = ?1",
            [item_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if status != "Scheduled" && status != "Paused" {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!(
                    "Item {item_id} is not Scheduled or Paused (status: {status})"
                )),
            ));
        }
        let next_status = if commit_hash
            .as_deref()
            .map(|h| !h.trim().is_empty())
            .unwrap_or(false)
        {
            "PushPending"
        } else {
            "Scheduled"
        };
        conn.execute(
            "UPDATE queue_items SET status = ?1, scheduled_time = ?2, retry_count = 0, last_error = NULL, updated_at = ?3 WHERE id = ?4",
            (next_status, new_time, now_secs(), item_id),
        )?;
        Ok(())
    }

    /// Retrieve all queue items that are in Scheduled or PushPending status and are due.
    pub fn get_due_items(&self, now: i64) -> rusqlite::Result<Vec<DueItemInfo>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT qi.id, q.repository_id, r.path, qi.status, qi.scheduled_time, qi.execution_mode, qi.retry_count, qi.updated_at
             FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             JOIN repositories r ON r.id = q.repository_id
             WHERE qi.status IN ('Scheduled', 'PushPending') AND qi.scheduled_time <= ?1
             ORDER BY qi.scheduled_time ASC, qi.id ASC"
        )?;
        let rows = stmt.query_map([now], |r| {
            Ok(DueItemInfo {
                id: r.get(0)?,
                repository_id: r.get(1)?,
                repository_path: r.get(2)?,
                status: r.get(3)?,
                scheduled_time: r.get(4)?,
                execution_mode: r.get(5)?,
                retry_count: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    /// Mark specific items as Skipped.
    pub fn mark_items_skipped(&self, item_ids: &[i64]) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        if item_ids.is_empty() {
            return Ok(());
        }
        let placeholders: Vec<String> = (0..item_ids.len()).map(|_| "?".to_string()).collect();
        let sql = format!(
            "UPDATE queue_items SET status = 'Skipped', updated_at = ?1 WHERE id IN ({})",
            placeholders.join(",")
        );
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        params.push(Box::new(now_secs()));
        for id in item_ids {
            params.push(Box::new(*id));
        }
        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p.as_ref()).collect();
        conn.execute(&sql, param_refs.as_slice())?;
        Ok(())
    }

    /// Mark specific items as Paused with a reason.
    pub fn mark_items_paused(&self, item_ids: &[i64], reason: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        if item_ids.is_empty() {
            return Ok(());
        }
        let placeholders: Vec<String> = (0..item_ids.len()).map(|_| "?".to_string()).collect();
        let sql = format!(
            "UPDATE queue_items SET status = 'Paused', last_error = ?1, updated_at = ?2 WHERE id IN ({})",
            placeholders.join(",")
        );
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        params.push(Box::new(reason));
        params.push(Box::new(now_secs()));
        for id in item_ids {
            params.push(Box::new(*id));
        }
        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p.as_ref()).collect();
        conn.execute(&sql, param_refs.as_slice())?;
        Ok(())
    }

    /// Shift the scheduled times of specific items forward by a duration.
    pub fn shift_scheduled_times(&self, item_ids: &[i64], shift_secs: i64) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        if item_ids.is_empty() {
            return Ok(());
        }
        let placeholders: Vec<String> = (0..item_ids.len()).map(|_| "?".to_string()).collect();
        let sql = format!(
            "UPDATE queue_items SET scheduled_time = scheduled_time + ?1, updated_at = ?2 WHERE id IN ({})",
            placeholders.join(",")
        );
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        params.push(Box::new(shift_secs));
        params.push(Box::new(now_secs()));
        for id in item_ids {
            params.push(Box::new(*id));
        }
        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p.as_ref()).collect();
        conn.execute(&sql, param_refs.as_slice())?;
        Ok(())
    }

    /// Fetch assigned file details for a single queue item.
    pub fn get_item_file_details(&self, item_id: i64) -> rusqlite::Result<Vec<QueueItemFile>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT path, original_path, change_type FROM queue_item_files WHERE queue_item_id = ?1 ORDER BY id",
        )?;
        let files = stmt.query_map([item_id], |r| {
            Ok(QueueItemFile {
                path: r.get(0)?,
                original_path: r.get(1)?,
                change_type: r.get(2)?,
            })
        })?;
        files.collect()
    }

    /// Capture fingerprints for an item's assigned files (batch).
    /// Accepts pre-computed fingerprint strings.
    pub fn capture_fingerprints_str(
        &self,
        item_id: i64,
        fingerprints: &[Option<String>],
    ) -> rusqlite::Result<()> {
        if fingerprints.iter().any(Option::is_none) {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("Missing fingerprint is not persistable".to_string()),
            ));
        }
        let conn = self.conn()?;
        let file_ids: Vec<i64> = {
            let mut stmt = conn
                .prepare("SELECT id FROM queue_item_files WHERE queue_item_id = ?1 ORDER BY id")?;
            let rows = stmt.query_map([item_id], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if file_ids.len() != fingerprints.len() {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some("Fingerprint count does not match assigned file count".to_string()),
            ));
        }
        let tx = conn.unchecked_transaction()?;
        for (i, file_id) in file_ids.iter().enumerate() {
            let fp = fingerprints[i].as_deref().ok_or_else(|| {
                rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                    Some("Missing fingerprint is not persistable".to_string()),
                )
            })?;
            tx.execute(
                "UPDATE queue_item_files SET fingerprint = ?1 WHERE id = ?2",
                (fp, file_id),
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Reconcile every stale Running item using the repository persisted for
    /// that specific queue item.
    pub fn reconcile_all_on_startup(&self) -> rusqlite::Result<Vec<(i64, String)>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id FROM queue_items WHERE status IN ('Running', 'Validating', 'Staging', 'Committing', 'Pushing') ORDER BY id",
        )?;
        let ids = stmt
            .query_map([], |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        drop(conn);
        ids.into_iter()
            .map(|id| self.reconcile_running_item(id))
            .collect()
    }

    /// Compatibility entry point used by callers that are reconciling one
    /// repository. The item still resolves and uses its own persisted path.
    pub fn reconcile_on_startup(&self, repo_path: &str) -> rusqlite::Result<Vec<(i64, String)>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT qi.id FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             JOIN repositories r ON r.id = q.repository_id
             WHERE qi.status IN ('Running', 'Validating', 'Staging', 'Committing', 'Pushing') AND r.path = ?1 ORDER BY qi.id",
        )?;
        let ids = stmt
            .query_map([repo_path], |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        drop(conn);
        ids.into_iter()
            .map(|id| self.reconcile_running_item(id))
            .collect()
    }

    fn reconcile_running_item(&self, item_id: i64) -> rusqlite::Result<(i64, String)> {
        let context = self.get_queue_item_context(item_id)?;
        let effective_mode = if context.item.execution_mode == "commit" {
            self.get_execution_mode()
        } else {
            context.item.execution_mode.clone()
        };
        let repo_root = std::path::Path::new(&context.repository.path);
        let (commit_hash, pre_commit_head): (Option<String>, Option<String>) = {
            let conn = self.conn()?;
            conn.query_row(
                "SELECT commit_hash, pre_commit_head FROM queue_items WHERE id = ?1",
                [item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?
        };

        if let Some(hash) = commit_hash.filter(|h| !h.is_empty()) {
            let status = if execution_mode_requires_push(&effective_mode) {
                "PushPending"
            } else {
                "Completed"
            };
            self.update_reconciled_status(item_id, status, Some(&hash), None)?;
            return Ok((item_id, status.to_string()));
        }

        let current_head = match gitoutbox_core::executor::get_head_hash(repo_root) {
            Ok(head) => head,
            Err(_) => {
                self.mark_recovery_ambiguous(
                    item_id,
                    "RECOVERY_AMBIGUOUS: unable to inspect repository HEAD",
                )?;
                return Ok((item_id, "Paused".to_string()));
            }
        };

        let Some(pre) = pre_commit_head else {
            self.mark_recovery_ambiguous(
                item_id,
                "RECOVERY_AMBIGUOUS: missing pre-commit HEAD evidence",
            )?;
            return Ok((item_id, "Paused".to_string()));
        };

        if current_head == pre {
            self.update_reconciled_status(item_id, "Scheduled", None, None)?;
            return Ok((item_id, "Scheduled".to_string()));
        }

        let expected_message = context.item.commit_message.trim_end().to_string();
        let actual_message = gitoutbox_core::executor::get_head_message_full(repo_root).ok();
        let parent_matches = gitoutbox_core::executor::get_head_parent(repo_root)
            .map(|parent| parent == pre)
            .unwrap_or(false);
        let mut expected_paths = Vec::new();
        for file in &context.item.files {
            expected_paths.push(file.path.clone());
            if file.change_type == "renamed" {
                if let Some(original) = &file.original_path {
                    expected_paths.push(original.clone());
                }
            }
        }
        expected_paths.sort();
        expected_paths.dedup();
        let actual_paths = gitoutbox_core::executor::get_head_commit_paths(repo_root).ok();
        let paths_match = actual_paths
            .as_ref()
            .map(|paths| paths.as_slice() == expected_paths.as_slice())
            .unwrap_or(false);

        if parent_matches
            && actual_message.as_deref() == Some(expected_message.as_str())
            && paths_match
        {
            let status = if execution_mode_requires_push(&effective_mode) {
                "PushPending"
            } else {
                "Completed"
            };
            self.update_reconciled_status(item_id, status, Some(&current_head), None)?;
            return Ok((item_id, status.to_string()));
        }

        self.mark_recovery_ambiguous(
            item_id,
            "RECOVERY_AMBIGUOUS: HEAD attribution did not match commit evidence",
        )?;
        Ok((item_id, "Paused".to_string()))
    }

    fn update_reconciled_status(
        &self,
        item_id: i64,
        status: &str,
        commit_hash: Option<&str>,
        error: Option<&str>,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE queue_items SET status = ?1, commit_hash = COALESCE(?2, commit_hash), last_error = ?3, updated_at = ?4 WHERE id = ?5",
            (status, commit_hash, error, now_secs(), item_id),
        )?;
        Ok(())
    }

    fn mark_recovery_ambiguous(&self, item_id: i64, reason: &str) -> rusqlite::Result<()> {
        self.update_reconciled_status(item_id, "Paused", None, Some(reason))
    }

    /// Persist the pre-commit HEAD hash before attempting a commit.
    pub fn persist_pre_commit_head(&self, item_id: i64, head: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let changed = conn.execute(
            "UPDATE queue_items SET pre_commit_head = ?1, updated_at = ?2 WHERE id = ?3",
            (head, now_secs(), item_id),
        )?;
        if changed != 1 {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!("Cannot persist pre-commit HEAD for item {item_id}")),
            ));
        }
        Ok(())
    }

    /// Get items that are PushPending (commit succeeded, push failed).
    pub fn get_push_pending_items(&self, repository_id: i64) -> rusqlite::Result<Vec<QueueItem>> {
        let conn = self.conn()?;
        self.list_items_with_filter(&conn, Some(repository_id), Some("PushPending"), None)
    }
}

impl Db {
    /// Internal helper: list queue items with optional repository, status, and time filters.
    fn list_items_with_filter(
        &self,
        conn: &Connection,
        repository_id: Option<i64>,
        status: Option<&str>,
        time_range: Option<(i64, i64)>,
    ) -> rusqlite::Result<Vec<QueueItem>> {
        let mut sql = String::from(
            "SELECT qi.id, qi.queue_id, q.repository_id, qi.title, qi.commit_message, qi.target_branch,
                    qi.execution_mode, qi.status, qi.scheduled_time, qi.commit_hash, qi.updated_at, qi.last_error
             FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id WHERE 1=1"
        );
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        let mut param_idx = 1;

        if let Some(rid) = repository_id {
            sql.push_str(&format!(" AND q.repository_id = ?{param_idx}"));
            params.push(Box::new(rid));
            param_idx += 1;
        }
        if let Some(s) = status {
            sql.push_str(&format!(" AND qi.status = ?{param_idx}"));
            params.push(Box::new(s.to_string()));
            param_idx += 1;
        }
        if let Some((from, to)) = time_range {
            sql.push_str(&format!(
                " AND qi.scheduled_time >= ?{param_idx} AND qi.scheduled_time < ?{}",
                param_idx + 1
            ));
            params.push(Box::new(from));
            params.push(Box::new(to));
        }

        sql.push_str(" ORDER BY qi.scheduled_time ASC, qi.id ASC");

        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(param_refs.as_slice(), |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<i64>>(8)?,
                r.get::<_, Option<String>>(9)?,
                r.get::<_, i64>(10)?,
                r.get::<_, Option<String>>(11)?,
            ))
        })?;

        let mut raw_items = Vec::new();
        for row in rows {
            raw_items.push(row?);
        }
        let ids: Vec<i64> = raw_items.iter().map(|r| r.0).collect();
        let mut files_map = load_files_for_items(conn, &ids)?;
        let items = raw_items
            .into_iter()
            .map(
                |(
                    id,
                    queue_id,
                    repository_id,
                    title,
                    msg,
                    branch,
                    mode,
                    status,
                    scheduled_time,
                    commit_hash,
                    updated_at,
                    last_error,
                )| QueueItem {
                    id,
                    queue_id,
                    repository_id,
                    title,
                    commit_message: msg,
                    target_branch: branch,
                    execution_mode: mode,
                    status,
                    scheduled_time,
                    commit_hash,
                    last_error,
                    files: files_map.remove(&id).unwrap_or_default(),
                    updated_at,
                },
            )
            .collect();
        Ok(items)
    }

    /// List overdue Scheduled items for missed-schedule policy handling.
    pub fn list_overdue_scheduled_items(
        &self,
        now: i64,
    ) -> rusqlite::Result<Vec<(i64, String, i64)>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT qi.id, qi.title, qi.scheduled_time
             FROM queue_items qi
             WHERE qi.status = 'Scheduled' AND qi.scheduled_time < ?1
             ORDER BY qi.scheduled_time ASC, qi.id ASC",
        )?;
        let rows = stmt.query_map([now], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?;
        rows.collect()
    }

    pub fn count_items_by_status(&self, status: &str) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT COUNT(*) FROM queue_items WHERE status = ?1",
            [status],
            |r| r.get(0),
        )
    }
}

/// Batch-load `QueueItemFile` rows for any number of item IDs in SQLite-safe chunks (PERF-02).
fn load_files_for_items(
    conn: &Connection,
    item_ids: &[i64],
) -> rusqlite::Result<std::collections::HashMap<i64, Vec<QueueItemFile>>> {
    let mut map: std::collections::HashMap<i64, Vec<QueueItemFile>> =
        std::collections::HashMap::new();
    if item_ids.is_empty() {
        return Ok(map);
    }
    const CHUNK_SIZE: usize = 500;
    for chunk in item_ids.chunks(CHUNK_SIZE) {
        let placeholders = (1..=chunk.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT queue_item_id, path, original_path, change_type
             FROM queue_item_files
             WHERE queue_item_id IN ({placeholders})
             ORDER BY queue_item_id ASC, id ASC"
        );
        let params: Vec<&dyn rusqlite::types::ToSql> = chunk
            .iter()
            .map(|id| id as &dyn rusqlite::types::ToSql)
            .collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params.as_slice(), |r| {
            Ok((
                r.get::<_, i64>(0)?,
                QueueItemFile {
                    path: r.get(1)?,
                    original_path: r.get(2)?,
                    change_type: r.get(3)?,
                },
            ))
        })?;
        for row in rows {
            let (item_id, file) = row?;
            map.entry(item_id).or_default().push(file);
        }
    }
    Ok(map)
}
