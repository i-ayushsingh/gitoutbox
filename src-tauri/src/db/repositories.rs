//! Repository registration, counting, and cleanup queries.

use super::{Db, Repository};
use crate::now_secs;

impl Db {
    pub fn add_repository(&self, path: &str, name: &str) -> rusqlite::Result<Repository> {
        let now = now_secs();
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO repositories (path, name, created_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET name = excluded.name",
            (path, name, now),
        )?;
        let id = conn.query_row("SELECT id FROM repositories WHERE path = ?1", [path], |r| {
            r.get(0)
        })?;
        Ok(Repository {
            id,
            path: path.to_string(),
            name: name.to_string(),
            created_at: now,
        })
    }

    pub fn list_repositories(&self) -> rusqlite::Result<Vec<Repository>> {
        let conn = self.conn()?;
        let mut stmt =
            conn.prepare("SELECT id, path, name, created_at FROM repositories ORDER BY name")?;
        let rows = stmt.query_map([], |r| {
            Ok(Repository {
                id: r.get(0)?,
                path: r.get(1)?,
                name: r.get(2)?,
                created_at: r.get(3)?,
            })
        })?;
        rows.collect()
    }

    pub fn get_repository(&self, repository_id: i64) -> rusqlite::Result<Repository> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT id, path, name, created_at FROM repositories WHERE id = ?1",
            [repository_id],
            |r| {
                Ok(Repository {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    name: r.get(2)?,
                    created_at: r.get(3)?,
                })
            },
        )
    }

    pub fn count_scheduled_items(&self, repository_id: i64) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT COUNT(*) FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             WHERE q.repository_id = ?1 AND qi.status = 'Scheduled'",
            [repository_id],
            |r| r.get(0),
        )
    }

    pub fn has_future_push_at_end_items(
        &self,
        repository_id: i64,
        target_branch: &str,
        current_time: i64,
    ) -> rusqlite::Result<bool> {
        let conn = self.conn()?;
        let global_mode: String = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'execution_mode'",
                [],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "commit".to_string());

        let mut stmt = conn.prepare(
            "SELECT qi.execution_mode FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             WHERE q.repository_id = ?1 AND qi.target_branch = ?2
               AND qi.status = 'Scheduled' AND qi.scheduled_time > ?3",
        )?;
        let mut rows = stmt.query((repository_id, target_branch, current_time))?;
        while let Some(row) = rows.next()? {
            let mode: String = row.get(0)?;
            let resolved_mode = if mode == "commit" {
                &global_mode
            } else {
                &mode
            };
            if resolved_mode == "push_at_end" {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn complete_all_push_pending(
        &self,
        repository_id: i64,
        target_branch: &str,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let now = now_secs();
        conn.execute(
            "UPDATE queue_items SET status = 'Completed', last_error = NULL, updated_at = ?1
             WHERE id IN (
                 SELECT qi.id FROM queue_items qi
                 JOIN queues q ON q.id = qi.queue_id
                 WHERE q.repository_id = ?2 AND qi.target_branch = ?3 AND qi.status = 'PushPending'
             )",
            (now, repository_id, target_branch),
        )?;
        Ok(())
    }

    pub fn remove_repository(&self, id: i64) -> rusqlite::Result<()> {
        let mut conn = self.conn()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let impact = compute_removal_impact_in_conn(&tx, id)?;
        if !impact.can_remove {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(impact.block_reason.unwrap_or_else(|| {
                    "Repository has active or uncertain execution state.".to_string()
                })),
            ));
        }
        tx.execute("DELETE FROM repositories WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn get_repository_removal_impact(
        &self,
        id: i64,
    ) -> rusqlite::Result<RepositoryRemovalImpact> {
        let conn = self.conn()?;
        compute_removal_impact_in_conn(&conn, id)
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RepositoryRemovalImpact {
    pub repository_id: i64,
    pub repository_name: String,
    pub draft_count: i64,
    pub scheduled_count: i64,
    pub active_jobs_count: i64,
    pub uncertain_count: i64,
    pub running_count: i64,
    pub recurring_rules_count: i64,
    pub snapshots_count: i64,
    pub referenced_snapshot_bytes: u64,
    pub reclaimable_snapshot_bytes: u64,
    pub can_remove: bool,
    pub block_reason: Option<String>,
}

fn compute_removal_impact_in_conn(
    conn: &rusqlite::Connection,
    id: i64,
) -> rusqlite::Result<RepositoryRemovalImpact> {
    let repository_name: String =
        conn.query_row("SELECT name FROM repositories WHERE id = ?1", [id], |r| {
            r.get(0)
        })?;
    let draft_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM queue_items qi JOIN queues q ON q.id = qi.queue_id
         WHERE q.repository_id = ?1 AND qi.status = 'Draft'",
        [id],
        |r| r.get(0),
    )?;
    let scheduled_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM queue_items qi JOIN queues q ON q.id = qi.queue_id
         WHERE q.repository_id = ?1 AND qi.status IN ('Scheduled', 'Paused', 'PushPending')",
        [id],
        |r| r.get(0),
    )?;
    let running_items: i64 = conn.query_row(
        "SELECT COUNT(*) FROM queue_items qi JOIN queues q ON q.id = qi.queue_id
         WHERE q.repository_id = ?1 AND qi.status = 'Running'",
        [id],
        |r| r.get(0),
    )?;
    let active_jobs_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM delivery_jobs
         WHERE repository_id = ?1 AND status IN ('pending', 'waiting_dependency', 'running', 'paused', 'uncertain')",
        [id],
        |r| r.get(0),
    )?;
    let running_jobs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM delivery_jobs WHERE repository_id = ?1 AND status = 'running'",
        [id],
        |r| r.get(0),
    )?;
    let uncertain_jobs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM delivery_jobs WHERE repository_id = ?1 AND status = 'uncertain'",
        [id],
        |r| r.get(0),
    )?;
    let uncertain_attempts: i64 = conn.query_row(
        "SELECT COUNT(*) FROM execution_attempts
         WHERE repository_id = ?1 AND phase IN ('committing', 'pushing', 'uncertain')",
        [id],
        |r| r.get(0),
    )?;
    let recurring_rules_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM recurring_rules WHERE repository_id = ?1",
        [id],
        |r| r.get(0),
    )?;
    let snapshots_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM draft_snapshots WHERE repository_id = ?1",
        [id],
        |r| r.get(0),
    )?;
    let referenced_snapshot_bytes: i64 = conn.query_row(
        "SELECT COALESCE(SUM(sb.byte_size), 0)
         FROM snapshot_blobs sb
         WHERE EXISTS (
             SELECT 1 FROM draft_snapshot_files dsf
             JOIN draft_snapshots ds ON ds.id = dsf.snapshot_id
             WHERE ds.repository_id = ?1 AND dsf.sha256 = sb.sha256
         )",
        [id],
        |r| r.get(0),
    )?;
    // Shared-aware reclaimable bytes: blobs used ONLY by this repository.
    let reclaimable_snapshot_bytes: i64 = conn.query_row(
        "SELECT COALESCE(SUM(sb.byte_size), 0)
         FROM snapshot_blobs sb
         WHERE EXISTS (
             SELECT 1 FROM draft_snapshot_files dsf
             JOIN draft_snapshots ds ON ds.id = dsf.snapshot_id
             WHERE ds.repository_id = ?1 AND dsf.sha256 = sb.sha256
         )
         AND NOT EXISTS (
             SELECT 1 FROM draft_snapshot_files dsf
             JOIN draft_snapshots ds ON ds.id = dsf.snapshot_id
             WHERE ds.repository_id != ?1 AND dsf.sha256 = sb.sha256
         )",
        [id],
        |r| r.get(0),
    )?;

    let running_count = running_items + running_jobs;
    let uncertain_count = uncertain_jobs + uncertain_attempts;
    let (can_remove, block_reason) = if running_count > 0 {
        (
            false,
            Some("Cannot remove repository while Git operations are actively running.".to_string()),
        )
    } else if uncertain_count > 0 {
        (
            false,
            Some(format!(
                "Cannot remove repository while {uncertain_count} uncertain execution/push outcome(s) require recovery verification."
            )),
        )
    } else {
        (true, None)
    };

    Ok(RepositoryRemovalImpact {
        repository_id: id,
        repository_name,
        draft_count,
        scheduled_count,
        active_jobs_count,
        uncertain_count,
        running_count,
        recurring_rules_count,
        snapshots_count,
        referenced_snapshot_bytes: referenced_snapshot_bytes.max(0) as u64,
        reclaimable_snapshot_bytes: reclaimable_snapshot_bytes.max(0) as u64,
        can_remove,
        block_reason,
    })
}
