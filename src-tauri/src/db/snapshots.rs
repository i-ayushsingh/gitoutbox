//! SQLite persistence for immutable draft snapshots and blob reference tracking (Phase 5D).

use super::{Db, DraftSnapshot, DraftSnapshotFile, SnapshotStorageUsage};
use crate::now_secs;

pub const MAX_SNAPSHOT_FILE_BYTES: u64 = 50 * 1024 * 1024; // 50 MB
pub const WARN_SNAPSHOT_STORE_BYTES: u64 = 500 * 1024 * 1024; // 500 MB
pub const HARD_SNAPSHOT_STORE_BYTES: u64 = 1024 * 1024 * 1024; // 1 GB
#[allow(dead_code)]
pub const ORPHAN_GRACE_SECONDS: i64 = 7 * 24 * 60 * 60; // 7 days

#[derive(Debug, Clone)]
pub struct NewSnapshotFile {
    pub path: String,
    pub original_path: Option<String>,
    pub change_type: String,
    pub file_mode: String,
    pub sha256: Option<String>,
    pub byte_size: i64,
}

impl Db {
    /// Fetch the nullable `snapshot_id` on a queue item.
    pub fn get_queue_item_snapshot_id(&self, item_id: i64) -> rusqlite::Result<Option<i64>> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT snapshot_id FROM queue_items WHERE id = ?1",
            [item_id],
            |r| r.get(0),
        )
    }

    /// Clear `snapshot_id` when a user explicitly changes draft file membership.
    pub fn clear_queue_item_snapshot_id(&self, item_id: i64) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE queue_items SET snapshot_id = NULL, updated_at = ?1 WHERE id = ?2",
            (now_secs(), item_id),
        )?;
        Ok(())
    }

    /// Persist a new immutable snapshot revision and link it to `queue_item_id`.
    /// Validates that the item still belongs to `repository_id`, targets `expected_branch`,
    /// is still editable (`Draft` or `Scheduled`), and matches `expected_files` exactly.
    #[allow(clippy::too_many_arguments)]
    pub fn persist_snapshot_atomic(
        &self,
        queue_item_id: i64,
        repository_id: i64,
        expected_branch: &str,
        base_head: Option<&str>,
        expected_files: &[(String, Option<String>, String)],
        files: &[NewSnapshotFile],
        max_store_bytes: u64,
    ) -> rusqlite::Result<DraftSnapshot> {
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;

        let (status, repo_id, branch): (String, i64, String) = tx.query_row(
            "SELECT qi.status, q.repository_id, qi.target_branch
             FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             WHERE qi.id = ?1",
            [queue_item_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;

        if repo_id != repository_id {
            return Err(constraint_err(
                "Repository mismatch during snapshot capture",
            ));
        }
        if branch != expected_branch {
            return Err(constraint_err(
                "Target branch changed during snapshot capture; retry",
            ));
        }
        if status != "Draft" && status != "Scheduled" {
            return Err(constraint_err(&format!(
                "Cannot capture snapshot for item in status '{status}'"
            )));
        }

        // Revalidate exact assigned membership (capture race protection).
        let current_files: Vec<(String, Option<String>, String)> = {
            let mut stmt = tx.prepare(
                "SELECT path, original_path, change_type
                 FROM queue_item_files
                 WHERE queue_item_id = ?1
                 ORDER BY id",
            )?;
            let rows =
                stmt.query_map([queue_item_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if current_files != expected_files {
            return Err(constraint_err(
                "Draft file list changed during snapshot capture; retry",
            ));
        }

        // Enforce deduplicated hard storage cap before adding new blobs.
        let existing_bytes: i64 = tx.query_row(
            "SELECT COALESCE(SUM(byte_size), 0) FROM snapshot_blobs",
            [],
            |r| r.get(0),
        )?;
        let mut new_bytes: u64 = 0;
        let mut seen_new = std::collections::HashSet::new();
        for f in files {
            if let Some(sha) = f.sha256.as_deref() {
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM snapshot_blobs WHERE sha256 = ?1)",
                    [sha],
                    |r| r.get(0),
                )?;
                if !exists && seen_new.insert(sha) {
                    new_bytes = new_bytes.saturating_add(f.byte_size.max(0) as u64);
                }
            }
        }
        if (existing_bytes.max(0) as u64).saturating_add(new_bytes) > max_store_bytes {
            return Err(constraint_err(
                "Snapshot storage hard limit (1 GB) reached. Clean unused snapshots in Settings before capturing.",
            ));
        }

        let now = now_secs();
        let next_rev: i64 = tx.query_row(
            "SELECT COALESCE(MAX(revision), 0) + 1 FROM draft_snapshots WHERE queue_item_id = ?1",
            [queue_item_id],
            |r| r.get(0),
        )?;

        let total_bytes: i64 = files.iter().map(|f| f.byte_size.max(0)).sum();
        tx.execute(
            "INSERT INTO draft_snapshots
                 (queue_item_id, repository_id, revision, target_branch, base_head, file_count, total_bytes, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'captured', ?8)",
            (
                queue_item_id,
                repository_id,
                next_rev,
                expected_branch,
                base_head,
                files.len() as i64,
                total_bytes,
                now,
            ),
        )?;
        let snapshot_id: i64 = tx.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))?;

        for f in files {
            if let Some(sha) = f.sha256.as_deref() {
                tx.execute(
                    "INSERT INTO snapshot_blobs (sha256, byte_size, created_at, unreferenced_at)
                     VALUES (?1, ?2, ?3, NULL)
                     ON CONFLICT(sha256) DO UPDATE SET unreferenced_at = NULL",
                    (sha, f.byte_size.max(0), now),
                )?;
            }
            tx.execute(
                "INSERT INTO draft_snapshot_files
                     (snapshot_id, path, original_path, change_type, file_mode, sha256, byte_size)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                (
                    snapshot_id,
                    &f.path,
                    &f.original_path,
                    &f.change_type,
                    &f.file_mode,
                    &f.sha256,
                    f.byte_size.max(0),
                ),
            )?;
        }

        // Mark item as linked to this immutable snapshot revision.
        tx.execute(
            "UPDATE queue_items SET snapshot_id = ?1, updated_at = ?2 WHERE id = ?3",
            (snapshot_id, now, queue_item_id),
        )?;

        tx.commit()?;

        Ok(DraftSnapshot {
            id: snapshot_id,
            queue_item_id,
            repository_id,
            revision: next_rev,
            target_branch: expected_branch.to_string(),
            base_head: base_head.map(str::to_string),
            file_count: files.len() as i64,
            total_bytes,
            status: "captured".to_string(),
            created_at: now,
        })
    }

    pub fn get_snapshot_for_item(&self, item_id: i64) -> rusqlite::Result<Option<DraftSnapshot>> {
        let conn = self.conn()?;
        let snapshot_id: Option<i64> = conn.query_row(
            "SELECT snapshot_id FROM queue_items WHERE id = ?1",
            [item_id],
            |r| r.get(0),
        )?;
        let Some(sid) = snapshot_id else {
            return Ok(None);
        };
        let snap = conn.query_row(
            "SELECT id, queue_item_id, repository_id, revision, target_branch, base_head,
                    file_count, total_bytes, status, created_at
             FROM draft_snapshots WHERE id = ?1",
            [sid],
            |r| {
                Ok(DraftSnapshot {
                    id: r.get(0)?,
                    queue_item_id: r.get(1)?,
                    repository_id: r.get(2)?,
                    revision: r.get(3)?,
                    target_branch: r.get(4)?,
                    base_head: r.get(5)?,
                    file_count: r.get(6)?,
                    total_bytes: r.get(7)?,
                    status: r.get(8)?,
                    created_at: r.get(9)?,
                })
            },
        )?;
        Ok(Some(snap))
    }

    pub fn get_snapshot_files(&self, snapshot_id: i64) -> rusqlite::Result<Vec<DraftSnapshotFile>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, snapshot_id, path, original_path, change_type, file_mode, sha256, byte_size
             FROM draft_snapshot_files
             WHERE snapshot_id = ?1
             ORDER BY id",
        )?;
        let rows = stmt.query_map([snapshot_id], |r| {
            Ok(DraftSnapshotFile {
                id: r.get(0)?,
                snapshot_id: r.get(1)?,
                path: r.get(2)?,
                original_path: r.get(3)?,
                change_type: r.get(4)?,
                file_mode: r.get(5)?,
                sha256: r.get(6)?,
                byte_size: r.get(7)?,
            })
        })?;
        rows.collect()
    }

    /// Compute deduplicated snapshot storage usage and orphan counts.
    pub fn get_snapshot_storage_usage(&self) -> rusqlite::Result<SnapshotStorageUsage> {
        let conn = self.conn()?;
        let total_bytes: i64 = conn.query_row(
            "SELECT COALESCE(SUM(byte_size), 0) FROM snapshot_blobs",
            [],
            |r| r.get(0),
        )?;
        let unique_blob_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM snapshot_blobs", [], |r| r.get(0))?;
        let referenced_blob_count: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT dsf.sha256)
             FROM draft_snapshot_files dsf
             JOIN draft_snapshots ds ON ds.id = dsf.snapshot_id
             JOIN queue_items qi ON qi.snapshot_id = ds.id
             WHERE dsf.sha256 IS NOT NULL
               AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')",
            [],
            |r| r.get(0),
        )?;
        let (orphan_blob_count, orphan_bytes): (i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(sb.byte_size), 0)
             FROM snapshot_blobs sb
             WHERE NOT EXISTS (
                 SELECT 1 FROM draft_snapshot_files dsf
                 JOIN draft_snapshots ds ON ds.id = dsf.snapshot_id
                 JOIN queue_items qi ON qi.snapshot_id = ds.id
                 WHERE dsf.sha256 = sb.sha256
                   AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
             )",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        let total_u64 = total_bytes.max(0) as u64;
        Ok(SnapshotStorageUsage {
            total_bytes: total_u64,
            unique_blob_count: unique_blob_count.max(0) as usize,
            referenced_blob_count: referenced_blob_count.max(0) as usize,
            orphan_blob_count: orphan_blob_count.max(0) as usize,
            orphan_bytes: orphan_bytes.max(0) as u64,
            warn_limit_bytes: WARN_SNAPSHOT_STORE_BYTES,
            hard_limit_bytes: HARD_SNAPSHOT_STORE_BYTES,
            max_file_bytes: MAX_SNAPSHOT_FILE_BYTES,
            warning_reached: total_u64 >= WARN_SNAPSHOT_STORE_BYTES,
            limit_reached: total_u64 >= HARD_SNAPSHOT_STORE_BYTES,
        })
    }

    /// Reconcile orphan timestamps and return blob SHA-256s eligible for deletion.
    /// Protects every blob referenced by any Draft, Scheduled, Paused, Running, or PushPending item.
    pub fn collect_expired_orphan_blobs(
        &self,
        now: i64,
        grace_seconds: i64,
    ) -> rusqlite::Result<Vec<String>> {
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;

        // Reset unreferenced_at for any blob currently referenced by an active item,
        // active delivery job, or recoverable execution attempt (Phase 5J contract).
        tx.execute(
            "UPDATE snapshot_blobs
             SET unreferenced_at = NULL
             WHERE unreferenced_at IS NOT NULL
               AND (
                   EXISTS (
                       SELECT 1 FROM draft_snapshot_files dsf
                       JOIN draft_snapshots ds ON ds.id = dsf.snapshot_id
                       JOIN queue_items qi ON qi.snapshot_id = ds.id
                       WHERE dsf.sha256 = snapshot_blobs.sha256
                         AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
                   )
                   OR EXISTS (
                       SELECT 1 FROM draft_snapshot_files dsf
                       JOIN execution_attempts ea ON ea.snapshot_id = dsf.snapshot_id
                       WHERE dsf.sha256 = snapshot_blobs.sha256
                         AND ea.phase IN ('preflight', 'staging', 'committing', 'committed', 'pushing', 'paused', 'uncertain')
                   )
               )",
            [],
        )?;

        // Stamp newly orphaned blobs with `now`.
        tx.execute(
            "UPDATE snapshot_blobs
             SET unreferenced_at = ?1
             WHERE unreferenced_at IS NULL
               AND NOT EXISTS (
                   SELECT 1 FROM draft_snapshot_files dsf
                   JOIN draft_snapshots ds ON ds.id = dsf.snapshot_id
                   JOIN queue_items qi ON qi.snapshot_id = ds.id
                   WHERE dsf.sha256 = snapshot_blobs.sha256
                     AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
               )
               AND NOT EXISTS (
                   SELECT 1 FROM draft_snapshot_files dsf
                   JOIN execution_attempts ea ON ea.snapshot_id = dsf.snapshot_id
                   WHERE dsf.sha256 = snapshot_blobs.sha256
                     AND ea.phase IN ('preflight', 'staging', 'committing', 'committed', 'pushing', 'paused', 'uncertain')
               )",
            [now],
        )?;

        let cutoff = now.saturating_sub(grace_seconds);
        let expired: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT sha256 FROM snapshot_blobs
                 WHERE unreferenced_at IS NOT NULL AND unreferenced_at <= ?1",
            )?;
            let rows = stmt.query_map([cutoff], |r| r.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };

        tx.commit()?;
        Ok(expired)
    }

    /// Revalidate and delete an expired orphan blob row only if it is STILL unreferenced.
    pub fn delete_orphan_blob_if_unused(&self, sha256: &str) -> rusqlite::Result<bool> {
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let still_used: bool = tx.query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM draft_snapshot_files dsf
                 JOIN draft_snapshots ds ON ds.id = dsf.snapshot_id
                 JOIN queue_items qi ON qi.snapshot_id = ds.id
                 WHERE dsf.sha256 = ?1
                   AND qi.status IN ('Draft', 'Scheduled', 'Paused', 'Running', 'PushPending')
             )",
            [sha256],
            |r| r.get(0),
        )?;
        if still_used {
            tx.execute(
                "UPDATE snapshot_blobs SET unreferenced_at = NULL WHERE sha256 = ?1",
                [sha256],
            )?;
            tx.commit()?;
            return Ok(false);
        }
        // Clear FK references from historical unlinked snapshot_files first.
        tx.execute(
            "UPDATE draft_snapshot_files SET sha256 = NULL WHERE sha256 = ?1",
            [sha256],
        )?;
        let deleted = tx.execute("DELETE FROM snapshot_blobs WHERE sha256 = ?1", [sha256])?;
        tx.commit()?;
        Ok(deleted > 0)
    }
}

fn constraint_err(msg: &str) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
        Some(msg.to_string()),
    )
}
