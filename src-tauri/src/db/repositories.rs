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
        let conn = self.conn()?;
        conn.execute("DELETE FROM repositories WHERE id = ?1", [id])?;
        Ok(())
    }
}
