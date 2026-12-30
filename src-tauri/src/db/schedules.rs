//! SQLite persistence for `recurring_rules` and deterministic `recurring_occurrences` (Phase 5G).

use serde::{Deserialize, Serialize};

use super::Db;
use crate::now_secs;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecurringRule {
    pub id: i64,
    pub repository_id: i64,
    pub name: String,
    pub frequency: String, // "daily" | "weekdays" | "weekly" | "custom_days"
    pub days_of_week: String,
    pub local_time: String, // "HH:MM"
    pub timezone: String,
    pub start_date: String, // "YYYY-MM-DD"
    pub end_date: Option<String>,
    pub max_occurrences: Option<i64>,
    pub occurrences_materialized: i64,
    pub target_branch: String,
    pub execution_mode: String, // "commit_only" | "commit_and_push"
    pub remote_name: Option<String>,
    pub status: String, // "active" | "paused" | "completed"
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecurringOccurrenceRecord {
    pub id: i64,
    pub rule_id: i64,
    pub occurrence_key: String,
    pub local_date: String,
    pub local_time: String,
    pub scheduled_time: i64,
    pub dst_note: Option<String>,
    pub queue_item_id: Option<i64>,
    pub status: String, // "pending" | "materialized" | "skipped_empty" | "completed" | "cancelled"
    pub created_at: i64,
}

const RULE_COLS: &str = "id, repository_id, name, frequency, days_of_week, local_time,
    timezone, start_date, end_date, max_occurrences, occurrences_materialized,
    target_branch, execution_mode, remote_name, status, created_at, updated_at";

fn map_rule(r: &rusqlite::Row<'_>) -> rusqlite::Result<RecurringRule> {
    Ok(RecurringRule {
        id: r.get(0)?,
        repository_id: r.get(1)?,
        name: r.get(2)?,
        frequency: r.get(3)?,
        days_of_week: r.get(4)?,
        local_time: r.get(5)?,
        timezone: r.get(6)?,
        start_date: r.get(7)?,
        end_date: r.get(8)?,
        max_occurrences: r.get(9)?,
        occurrences_materialized: r.get(10)?,
        target_branch: r.get(11)?,
        execution_mode: r.get(12)?,
        remote_name: r.get(13)?,
        status: r.get(14)?,
        created_at: r.get(15)?,
        updated_at: r.get(16)?,
    })
}

impl Db {
    #[allow(clippy::too_many_arguments)]
    pub fn create_recurring_rule(
        &self,
        repository_id: i64,
        name: &str,
        frequency: &str,
        days_of_week: &str,
        local_time: &str,
        timezone: &str,
        start_date: &str,
        end_date: Option<&str>,
        max_occurrences: Option<i64>,
        target_branch: &str,
        execution_mode: &str,
        remote_name: Option<&str>,
    ) -> rusqlite::Result<RecurringRule> {
        let conn = self.conn()?;
        let now = now_secs();
        conn.execute(
            "INSERT INTO recurring_rules (
                 repository_id, name, frequency, days_of_week, local_time, timezone,
                 start_date, end_date, max_occurrences, occurrences_materialized,
                 target_branch, execution_mode, remote_name, status, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10, ?11, ?12, 'active', ?13, ?13)",
            (
                repository_id,
                name.trim(),
                frequency,
                days_of_week,
                local_time,
                timezone,
                start_date,
                end_date,
                max_occurrences,
                target_branch.trim(),
                execution_mode,
                remote_name,
                now,
            ),
        )?;
        let id: i64 = conn.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))?;
        conn.query_row(
            &format!("SELECT {RULE_COLS} FROM recurring_rules WHERE id = ?1"),
            [id],
            map_rule,
        )
    }

    pub fn get_recurring_rule(&self, rule_id: i64) -> rusqlite::Result<RecurringRule> {
        let conn = self.conn()?;
        conn.query_row(
            &format!("SELECT {RULE_COLS} FROM recurring_rules WHERE id = ?1"),
            [rule_id],
            map_rule,
        )
    }

    pub fn list_recurring_rules(
        &self,
        repository_id: Option<i64>,
    ) -> rusqlite::Result<Vec<RecurringRule>> {
        let conn = self.conn()?;
        if let Some(rid) = repository_id {
            let mut stmt = conn.prepare(&format!(
                "SELECT {RULE_COLS} FROM recurring_rules WHERE repository_id = ?1 ORDER BY id DESC"
            ))?;
            let rows = stmt.query_map([rid], map_rule)?;
            rows.collect()
        } else {
            let mut stmt = conn.prepare(&format!(
                "SELECT {RULE_COLS} FROM recurring_rules ORDER BY id DESC"
            ))?;
            let rows = stmt.query_map([], map_rule)?;
            rows.collect()
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_recurring_rule(
        &self,
        rule_id: i64,
        name: &str,
        frequency: &str,
        days_of_week: &str,
        local_time: &str,
        end_date: Option<&str>,
        max_occurrences: Option<i64>,
        execution_mode: &str,
        remote_name: Option<&str>,
    ) -> rusqlite::Result<RecurringRule> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE recurring_rules
             SET name = ?1, frequency = ?2, days_of_week = ?3, local_time = ?4,
                 end_date = ?5, max_occurrences = ?6, execution_mode = ?7,
                 remote_name = ?8, updated_at = ?9
             WHERE id = ?10",
            (
                name.trim(),
                frequency,
                days_of_week,
                local_time,
                end_date,
                max_occurrences,
                execution_mode,
                remote_name,
                now_secs(),
                rule_id,
            ),
        )?;
        conn.query_row(
            &format!("SELECT {RULE_COLS} FROM recurring_rules WHERE id = ?1"),
            [rule_id],
            map_rule,
        )
    }

    pub fn set_recurring_rule_status(&self, rule_id: i64, status: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE recurring_rules SET status = ?1, updated_at = ?2 WHERE id = ?3",
            (status, now_secs(), rule_id),
        )?;
        Ok(())
    }

    pub fn delete_recurring_rule(&self, rule_id: i64) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute("DELETE FROM recurring_rules WHERE id = ?1", [rule_id])?;
        Ok(())
    }

    /// Atomically materialize a recurring occurrence using the next explicitly approved
    /// Draft in the target repository/branch. Never generates empty or artificial commits;
    /// if no approved draft exists, records `skipped_empty` deterministically.
    #[allow(clippy::too_many_arguments)]
    pub fn materialize_recurring_occurrence(
        &self,
        rule_id: i64,
        occurrence_key: &str,
        local_date: &str,
        local_time: &str,
        scheduled_time: i64,
        dst_note: Option<&str>,
    ) -> rusqlite::Result<String> {
        let mut conn = self.conn()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let already: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM recurring_occurrences WHERE occurrence_key = ?1)",
            [occurrence_key],
            |r| r.get(0),
        )?;
        if already {
            return Ok("duplicate".to_string());
        }

        let (repo_id, branch, mode, remote_name, max_occ, mat_count, status): (
            i64,
            String,
            String,
            Option<String>,
            Option<i64>,
            i64,
            String,
        ) = tx.query_row(
            "SELECT repository_id, target_branch, execution_mode, remote_name,
                    max_occurrences, occurrences_materialized, status
             FROM recurring_rules WHERE id = ?1",
            [rule_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )?;
        if status != "active" {
            return Ok("rule_inactive".to_string());
        }
        if let Some(m) = max_occ {
            if mat_count >= m {
                tx.execute(
                    "UPDATE recurring_rules SET status = 'completed', updated_at = ?1 WHERE id = ?2",
                    (now_secs(), rule_id),
                )?;
                tx.commit()?;
                return Ok("limit_reached".to_string());
            }
        }

        // Select oldest explicitly approved Draft for this repo + branch (not yet consumed).
        let eligible_draft: Option<i64> = tx
            .query_row(
                "SELECT qi.id
                 FROM queue_items qi
                 JOIN queues q ON q.id = qi.queue_id
                 WHERE q.repository_id = ?1
                   AND qi.target_branch = ?2
                   AND qi.status = 'Draft'
                   AND NOT EXISTS (
                       SELECT 1 FROM recurring_occurrences ro WHERE ro.queue_item_id = qi.id
                   )
                 ORDER BY qi.id ASC
                 LIMIT 1",
                (repo_id, &branch),
                |r| r.get(0),
            )
            .ok();

        let now = now_secs();
        let Some(draft_id) = eligible_draft else {
            tx.execute(
                "INSERT INTO recurring_occurrences
                     (rule_id, occurrence_key, local_date, local_time, scheduled_time, dst_note, queue_item_id, status, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, 'skipped_empty', ?7)",
                (rule_id, occurrence_key, local_date, local_time, scheduled_time, dst_note, now),
            )?;
            tx.commit()?;
            return Ok("skipped_empty".to_string());
        };

        tx.execute(
            "INSERT INTO recurring_occurrences
                 (rule_id, occurrence_key, local_date, local_time, scheduled_time, dst_note, queue_item_id, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'materialized', ?8)",
            (rule_id, occurrence_key, local_date, local_time, scheduled_time, dst_note, draft_id, now),
        )?;

        tx.execute(
            "UPDATE queue_items SET status = 'Scheduled', scheduled_time = ?1, execution_mode = ?2, updated_at = ?3 WHERE id = ?4",
            (scheduled_time, &mode, now, draft_id),
        )?;

        let commit_key = format!("rec-{occurrence_key}-commit");
        tx.execute(
            "INSERT OR IGNORE INTO delivery_jobs
                 (idempotency_key, job_kind, repository_id, queue_item_id, target_branch,
                  status, scheduled_time, schedule_kind, timezone, commit_outcome, push_outcome,
                  created_at, updated_at)
             VALUES (?1, 'commit', ?2, ?3, ?4, 'pending', ?5, 'recurring', 'local', 'no', 'no', ?6, ?6)",
            (&commit_key, repo_id, draft_id, &branch, scheduled_time, now),
        )?;

        if mode == "commit_and_push" {
            let commit_job_id: i64 = tx.query_row(
                "SELECT id FROM delivery_jobs WHERE idempotency_key = ?1",
                [&commit_key],
                |r| r.get(0),
            )?;
            let push_key = format!("rec-{occurrence_key}-push");
            tx.execute(
                "INSERT OR IGNORE INTO delivery_jobs
                     (idempotency_key, job_kind, repository_id, queue_item_id, depends_on_job_id,
                      target_branch, remote_name, status, scheduled_time, schedule_kind, timezone,
                      commit_outcome, push_outcome, created_at, updated_at)
                 VALUES (?1, 'push', ?2, ?3, ?4, ?5, ?6, 'waiting_dependency', ?7, 'recurring', 'local', 'no', 'no', ?8, ?8)",
                (
                    &push_key,
                    repo_id,
                    draft_id,
                    commit_job_id,
                    &branch,
                    remote_name.as_deref().unwrap_or("origin"),
                    scheduled_time,
                    now,
                ),
            )?;
        }

        let new_count = mat_count + 1;
        let next_status = if max_occ.map(|m| new_count >= m).unwrap_or(false) {
            "completed"
        } else {
            "active"
        };
        tx.execute(
            "UPDATE recurring_rules
             SET occurrences_materialized = ?1, status = ?2, updated_at = ?3
             WHERE id = ?4",
            (new_count, next_status, now, rule_id),
        )?;
        tx.commit()?;
        Ok("materialized".to_string())
    }

    pub fn count_eligible_drafts_for_rule(&self, rule_id: i64) -> rusqlite::Result<i64> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT COUNT(*)
             FROM queue_items qi
             JOIN queues q ON q.id = qi.queue_id
             JOIN recurring_rules rr ON rr.repository_id = q.repository_id AND rr.target_branch = qi.target_branch
             WHERE rr.id = ?1
               AND qi.status = 'Draft'
               AND NOT EXISTS (
                   SELECT 1 FROM recurring_occurrences ro WHERE ro.queue_item_id = qi.id
               )",
            [rule_id],
            |r| r.get(0),
        )
    }
}
