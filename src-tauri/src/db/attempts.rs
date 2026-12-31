//! SQLite persistence for durable `execution_attempts` (Phase 5E).

use serde::{Deserialize, Serialize};

use super::Db;
use crate::now_secs;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionAttempt {
    pub id: i64,
    pub idempotency_key: String,
    pub queue_item_id: Option<i64>,
    pub delivery_job_id: Option<i64>,
    pub repository_id: i64,
    pub target_branch: String,
    pub snapshot_id: Option<i64>,
    pub snapshot_revision: Option<i64>,
    pub expected_parent_head: Option<String>,
    pub expected_commit_tree: Option<String>,
    pub pre_commit_head: Option<String>,
    pub post_commit_head: Option<String>,
    pub phase: String,
    pub commit_outcome: String,
    pub push_outcome: String,
    pub error_code: Option<String>,
    pub sanitized_error: Option<String>,
    pub recovery_hint: Option<String>,
    pub resolution_source: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct NewExecutionAttempt<'a> {
    pub idempotency_key: &'a str,
    pub queue_item_id: Option<i64>,
    pub delivery_job_id: Option<i64>,
    pub repository_id: i64,
    pub target_branch: &'a str,
    pub snapshot_id: Option<i64>,
    pub snapshot_revision: Option<i64>,
    pub expected_parent_head: Option<&'a str>,
}

fn map_attempt(r: &rusqlite::Row<'_>) -> rusqlite::Result<ExecutionAttempt> {
    Ok(ExecutionAttempt {
        id: r.get(0)?,
        idempotency_key: r.get(1)?,
        queue_item_id: r.get(2)?,
        delivery_job_id: r.get(3)?,
        repository_id: r.get(4)?,
        target_branch: r.get(5)?,
        snapshot_id: r.get(6)?,
        snapshot_revision: r.get(7)?,
        expected_parent_head: r.get(8)?,
        expected_commit_tree: r.get(9)?,
        pre_commit_head: r.get(10)?,
        post_commit_head: r.get(11)?,
        phase: r.get(12)?,
        commit_outcome: r.get(13)?,
        push_outcome: r.get(14)?,
        error_code: r.get(15)?,
        sanitized_error: r.get(16)?,
        recovery_hint: r.get(17)?,
        created_at: r.get(18)?,
        updated_at: r.get(19)?,
        resolution_source: r.get(20)?,
    })
}

const SELECT_COLS: &str = "id, idempotency_key, queue_item_id, delivery_job_id, repository_id,
    target_branch, snapshot_id, snapshot_revision, expected_parent_head, expected_commit_tree,
    pre_commit_head, post_commit_head, phase, commit_outcome, push_outcome,
    error_code, sanitized_error, recovery_hint, created_at, updated_at, resolution_source";

impl Db {
    /// Insert a new execution attempt in `preflight` phase.
    pub fn create_execution_attempt(&self, req: NewExecutionAttempt<'_>) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        let now = now_secs();
        conn.execute(
            "INSERT INTO execution_attempts (
                 idempotency_key, queue_item_id, delivery_job_id, repository_id,
                 target_branch, snapshot_id, snapshot_revision, expected_parent_head,
                 phase, commit_outcome, push_outcome, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'preflight', 'no', 'no', ?9, ?9)",
            (
                req.idempotency_key,
                req.queue_item_id,
                req.delivery_job_id,
                req.repository_id,
                req.target_branch,
                req.snapshot_id,
                req.snapshot_revision,
                req.expected_parent_head,
                now,
            ),
        )?;
        conn.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))
    }

    pub fn update_attempt_phase(
        &self,
        attempt_id: i64,
        phase: &str,
        commit_outcome: &str,
        push_outcome: &str,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE execution_attempts
             SET phase = ?1, commit_outcome = ?2, push_outcome = ?3, updated_at = ?4
             WHERE id = ?5",
            (phase, commit_outcome, push_outcome, now_secs(), attempt_id),
        )?;
        Ok(())
    }

    /// Persist pre-commit intent (`pre_commit_head`, `expected_commit_tree`) BEFORE `git commit`.
    pub fn mark_attempt_committing(
        &self,
        attempt_id: i64,
        pre_commit_head: &str,
        expected_commit_tree: Option<&str>,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE execution_attempts
             SET phase = 'committing',
                 pre_commit_head = ?1,
                 expected_commit_tree = ?2,
                 updated_at = ?3
             WHERE id = ?4",
            (
                pre_commit_head,
                expected_commit_tree,
                now_secs(),
                attempt_id,
            ),
        )?;
        Ok(())
    }

    pub fn mark_attempt_committed(
        &self,
        attempt_id: i64,
        post_commit_head: &str,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE execution_attempts
             SET phase = 'committed',
                 post_commit_head = ?1,
                 commit_outcome = 'yes',
                 updated_at = ?2
             WHERE id = ?3",
            (post_commit_head, now_secs(), attempt_id),
        )?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn finish_attempt(
        &self,
        attempt_id: i64,
        phase: &str,
        commit_outcome: &str,
        push_outcome: &str,
        post_commit_head: Option<&str>,
        error_code: Option<&str>,
        sanitized_error: Option<&str>,
        recovery_hint: Option<&str>,
    ) -> rusqlite::Result<()> {
        self.finish_attempt_with_source(
            attempt_id,
            phase,
            commit_outcome,
            push_outcome,
            post_commit_head,
            error_code,
            sanitized_error,
            recovery_hint,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn finish_attempt_with_source(
        &self,
        attempt_id: i64,
        phase: &str,
        commit_outcome: &str,
        push_outcome: &str,
        post_commit_head: Option<&str>,
        error_code: Option<&str>,
        sanitized_error: Option<&str>,
        recovery_hint: Option<&str>,
        resolution_source: Option<&str>,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE execution_attempts
             SET phase = ?1,
                 commit_outcome = ?2,
                 push_outcome = ?3,
                 post_commit_head = COALESCE(?4, post_commit_head),
                 error_code = ?5,
                 sanitized_error = ?6,
                 recovery_hint = ?7,
                 resolution_source = COALESCE(?8, resolution_source),
                 updated_at = ?9
             WHERE id = ?10",
            (
                phase,
                commit_outcome,
                push_outcome,
                post_commit_head,
                error_code,
                sanitized_error,
                recovery_hint,
                resolution_source,
                now_secs(),
                attempt_id,
            ),
        )?;
        Ok(())
    }

    pub fn get_execution_attempt(&self, attempt_id: i64) -> rusqlite::Result<ExecutionAttempt> {
        let conn = self.conn()?;
        let sql = format!("SELECT {SELECT_COLS} FROM execution_attempts WHERE id = ?1");
        conn.query_row(&sql, [attempt_id], map_attempt)
    }

    pub fn list_execution_attempts(
        &self,
        queue_item_id: Option<i64>,
        repository_id: Option<i64>,
        limit: i64,
    ) -> rusqlite::Result<Vec<ExecutionAttempt>> {
        let conn = self.conn()?;
        let lim = limit.clamp(1, 500);
        let sql = match (queue_item_id, repository_id) {
            (Some(_), _) => format!(
                "SELECT {SELECT_COLS} FROM execution_attempts WHERE queue_item_id = ?1 ORDER BY id DESC LIMIT ?2"
            ),
            (None, Some(_)) => format!(
                "SELECT {SELECT_COLS} FROM execution_attempts WHERE repository_id = ?1 ORDER BY id DESC LIMIT ?2"
            ),
            (None, None) => {
                format!("SELECT {SELECT_COLS} FROM execution_attempts ORDER BY id DESC LIMIT ?1")
            }
        };
        let mut stmt = conn.prepare(&sql)?;
        let rows = match (queue_item_id, repository_id) {
            (Some(item_id), _) => stmt.query_map((item_id, lim), map_attempt)?,
            (None, Some(repo_id)) => stmt.query_map((repo_id, lim), map_attempt)?,
            (None, None) => stmt.query_map([lim], map_attempt)?,
        };
        rows.collect()
    }

    pub fn list_incomplete_attempts(&self) -> rusqlite::Result<Vec<ExecutionAttempt>> {
        let conn = self.conn()?;
        let sql = format!(
            "SELECT {SELECT_COLS} FROM execution_attempts
             WHERE phase IN ('preflight', 'staging', 'committing', 'committed', 'pushing')
             ORDER BY id ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], map_attempt)?;
        rows.collect()
    }

    /// Count active/incomplete or uncertain attempts for graceful shutdown warnings.
    pub fn count_uncertain_attempts(&self) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT COUNT(*) FROM execution_attempts WHERE phase IN ('uncertain', 'committing', 'pushing')",
            [],
            |r| r.get(0),
        )
    }

    /// Count execution attempts resolved via explicit manual override (unverified remote outcome).
    pub fn count_manual_override_attempts(&self) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT COUNT(*) FROM execution_attempts WHERE resolution_source = 'manual_override'",
            [],
            |r| r.get(0),
        )
    }

    /// True if a verified `remote_check_present` activity event exists for this item/commit OID.
    pub fn has_verified_remote_check(&self, queue_item_id: Option<i64>, commit_oid: &str) -> bool {
        let Ok(conn) = self.conn() else {
            return false;
        };
        let short = &commit_oid[..commit_oid.len().min(10)];
        match queue_item_id {
            Some(item_id) => conn
                .query_row(
                    "SELECT EXISTS(
                         SELECT 1 FROM activity_events
                         WHERE queue_item_id = ?1
                           AND event_type = 'remote_check_present'
                           AND (message LIKE '%' || ?2 || '%' OR COALESCE(metadata, '') LIKE '%' || ?2 || '%')
                     )",
                    (item_id, short),
                    |r| r.get::<_, bool>(0),
                )
                .unwrap_or(false),
            None => false,
        }
    }

    /// True if a verified `remote_check_present` event was recorded for a push delivery job.
    pub fn has_verified_remote_check_for_job(&self, job_id: i64, commit_oid: &str) -> bool {
        let Ok(conn) = self.conn() else {
            return false;
        };
        let short = &commit_oid[..commit_oid.len().min(10)];
        conn.query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM activity_events
                 WHERE event_type = 'remote_check_present'
                   AND COALESCE(metadata, '') LIKE '%' || ?1 || '%'
                   AND COALESCE(metadata, '') LIKE '%' || ?2 || '%'
             )",
            (format!("\"job_id\":{job_id}"), short),
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }
}
