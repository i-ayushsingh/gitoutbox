//! SQLite persistence for independent durable `delivery_jobs` (Phase 5F).

use serde::{Deserialize, Serialize};

use super::Db;
use crate::now_secs;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeliveryJob {
    pub id: i64,
    pub idempotency_key: String,
    pub job_kind: String, // "commit" | "push"
    pub repository_id: i64,
    pub queue_item_id: Option<i64>,
    pub depends_on_job_id: Option<i64>,
    pub target_branch: String,
    pub remote_name: Option<String>,
    pub remote_url_sanitized: Option<String>,
    pub target_commit_oid: Option<String>,
    pub status: String, // "pending" | "waiting_dependency" | "running" | "completed" | "paused" | "uncertain" | "cancelled" | "failed"
    pub scheduled_time: Option<i64>,
    pub schedule_kind: String, // "absolute" | "recurring"
    pub timezone: Option<String>,
    pub commit_outcome: String,
    pub push_outcome: String,
    pub resolution_source: Option<String>,
    pub last_error: Option<String>,
    pub retry_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkRescheduleSkipped {
    pub id: i64,
    pub kind: String, // "item" | "job"
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkRescheduleResult {
    pub updated_items: Vec<i64>,
    pub updated_jobs: Vec<i64>,
    pub skipped: Vec<BulkRescheduleSkipped>,
}

const JOB_COLS: &str = "id, idempotency_key, job_kind, repository_id, queue_item_id,
    depends_on_job_id, target_branch, remote_name, remote_url_sanitized, target_commit_oid,
    status, scheduled_time, schedule_kind, timezone, commit_outcome, push_outcome,
    last_error, retry_count, created_at, updated_at, resolution_source";

fn map_job(r: &rusqlite::Row<'_>) -> rusqlite::Result<DeliveryJob> {
    Ok(DeliveryJob {
        id: r.get(0)?,
        idempotency_key: r.get(1)?,
        job_kind: r.get(2)?,
        repository_id: r.get(3)?,
        queue_item_id: r.get(4)?,
        depends_on_job_id: r.get(5)?,
        target_branch: r.get(6)?,
        remote_name: r.get(7)?,
        remote_url_sanitized: r.get(8)?,
        target_commit_oid: r.get(9)?,
        status: r.get(10)?,
        scheduled_time: r.get(11)?,
        schedule_kind: r.get(12)?,
        timezone: r.get(13)?,
        commit_outcome: r.get(14)?,
        push_outcome: r.get(15)?,
        last_error: r.get(16)?,
        retry_count: r.get(17)?,
        created_at: r.get(18)?,
        updated_at: r.get(19)?,
        resolution_source: r.get(20)?,
    })
}

fn constraint(msg: impl Into<String>) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
        Some(msg.into()),
    )
}

fn validate_dependency_in_tx(
    tx: &rusqlite::Transaction<'_>,
    depends_on: i64,
    repo_id: i64,
    new_job_id: Option<i64>,
) -> rusqlite::Result<String> {
    let (dep_repo, dep_status): (i64, String) = tx
        .query_row(
            "SELECT repository_id, status FROM delivery_jobs WHERE id = ?1",
            [depends_on],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| constraint(format!("Dependency job #{depends_on} does not exist.")))?;
    if dep_repo != repo_id {
        return Err(constraint(
            "Dependency job belongs to a different repository.",
        ));
    }
    if dep_status == "cancelled" || dep_status == "failed" {
        return Err(constraint(format!(
            "Cannot depend on job #{depends_on} in terminal status '{dep_status}'."
        )));
    }
    // Walk ancestors to guard against cycles.
    let mut visited = std::collections::HashSet::new();
    let mut cursor = Some(depends_on);
    while let Some(cur) = cursor {
        if let Some(self_id) = new_job_id {
            if cur == self_id {
                return Err(constraint("Circular delivery job dependency rejected."));
            }
        }
        if !visited.insert(cur) {
            return Err(constraint("Circular delivery job dependency detected."));
        }
        cursor = tx
            .query_row(
                "SELECT depends_on_job_id FROM delivery_jobs WHERE id = ?1",
                [cur],
                |r| r.get::<_, Option<i64>>(0),
            )
            .ok()
            .flatten();
    }
    Ok(dep_status)
}

impl Db {
    #[allow(clippy::too_many_arguments)]
    pub fn create_commit_job(
        &self,
        idempotency_key: &str,
        repository_id: i64,
        queue_item_id: Option<i64>,
        target_branch: &str,
        scheduled_time: Option<i64>,
        schedule_kind: &str,
        timezone: Option<&str>,
    ) -> rusqlite::Result<DeliveryJob> {
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let now = now_secs();
        tx.execute(
            "INSERT INTO delivery_jobs
                 (idempotency_key, job_kind, repository_id, queue_item_id, target_branch,
                  status, scheduled_time, schedule_kind, timezone, commit_outcome, push_outcome,
                  created_at, updated_at)
             VALUES (?1, 'commit', ?2, ?3, ?4, 'pending', ?5, ?6, ?7, 'no', 'no', ?8, ?8)",
            (
                idempotency_key,
                repository_id,
                queue_item_id,
                target_branch,
                scheduled_time,
                schedule_kind,
                timezone,
                now,
            ),
        )?;
        let id: i64 = tx.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))?;
        let job = tx.query_row(
            &format!("SELECT {JOB_COLS} FROM delivery_jobs WHERE id = ?1"),
            [id],
            map_job,
        )?;
        tx.commit()?;
        Ok(job)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_push_job(
        &self,
        idempotency_key: &str,
        repository_id: i64,
        queue_item_id: Option<i64>,
        depends_on_job_id: Option<i64>,
        target_branch: &str,
        remote_name: &str,
        remote_url_sanitized: Option<&str>,
        target_commit_oid: Option<&str>,
        scheduled_time: Option<i64>,
    ) -> rusqlite::Result<DeliveryJob> {
        if remote_name.trim().is_empty() {
            return Err(constraint("Push job requires an explicit remote name."));
        }
        if depends_on_job_id.is_none() && target_commit_oid.unwrap_or("").trim().is_empty() {
            return Err(constraint(
                "Push job requires either a dependency commit job or an explicit commit OID.",
            ));
        }

        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let initial_status = if let Some(dep_id) = depends_on_job_id {
            let dep_status = validate_dependency_in_tx(&tx, dep_id, repository_id, None)?;
            if dep_status == "completed" {
                "pending"
            } else {
                "waiting_dependency"
            }
        } else {
            "pending"
        };

        let now = now_secs();
        let commit_outcome = if target_commit_oid.is_some() {
            "yes"
        } else {
            "no"
        };
        tx.execute(
            "INSERT INTO delivery_jobs
                 (idempotency_key, job_kind, repository_id, queue_item_id, depends_on_job_id,
                  target_branch, remote_name, remote_url_sanitized, target_commit_oid,
                  status, scheduled_time, schedule_kind, commit_outcome, push_outcome,
                  created_at, updated_at)
             VALUES (?1, 'push', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'absolute', ?11, 'no', ?12, ?12)",
            (
                idempotency_key,
                repository_id,
                queue_item_id,
                depends_on_job_id,
                target_branch,
                remote_name,
                remote_url_sanitized,
                target_commit_oid,
                initial_status,
                scheduled_time,
                commit_outcome,
                now,
            ),
        )?;
        let id: i64 = tx.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))?;
        let job = tx.query_row(
            &format!("SELECT {JOB_COLS} FROM delivery_jobs WHERE id = ?1"),
            [id],
            map_job,
        )?;
        tx.commit()?;
        Ok(job)
    }

    /// Atomically create a commit job and a dependent push job (e.g., independent times or commit-now + push-later).
    #[allow(clippy::too_many_arguments)]
    pub fn create_commit_and_push_jobs(
        &self,
        base_key: &str,
        repository_id: i64,
        queue_item_id: Option<i64>,
        target_branch: &str,
        remote_name: &str,
        remote_url_sanitized: Option<&str>,
        commit_time: Option<i64>,
        push_time: Option<i64>,
    ) -> rusqlite::Result<(DeliveryJob, DeliveryJob)> {
        if remote_name.trim().is_empty() {
            return Err(constraint(
                "Independent push job requires an explicit remote name.",
            ));
        }
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let now = now_secs();
        let c_key = format!("{base_key}-commit");
        let p_key = format!("{base_key}-push");

        tx.execute(
            "INSERT INTO delivery_jobs
                 (idempotency_key, job_kind, repository_id, queue_item_id, target_branch,
                  status, scheduled_time, schedule_kind, commit_outcome, push_outcome,
                  created_at, updated_at)
             VALUES (?1, 'commit', ?2, ?3, ?4, 'pending', ?5, 'absolute', 'no', 'no', ?6, ?6)",
            (
                c_key,
                repository_id,
                queue_item_id,
                target_branch,
                commit_time,
                now,
            ),
        )?;
        let commit_id: i64 = tx.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))?;

        tx.execute(
            "INSERT INTO delivery_jobs
                 (idempotency_key, job_kind, repository_id, queue_item_id, depends_on_job_id,
                  target_branch, remote_name, remote_url_sanitized,
                  status, scheduled_time, schedule_kind, commit_outcome, push_outcome,
                  created_at, updated_at)
             VALUES (?1, 'push', ?2, ?3, ?4, ?5, ?6, ?7, 'waiting_dependency', ?8, 'absolute', 'no', 'no', ?9, ?9)",
            (
                p_key,
                repository_id,
                queue_item_id,
                commit_id,
                target_branch,
                remote_name,
                remote_url_sanitized,
                push_time,
                now,
            ),
        )?;
        let push_id: i64 = tx.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))?;

        let commit_job = tx.query_row(
            &format!("SELECT {JOB_COLS} FROM delivery_jobs WHERE id = ?1"),
            [commit_id],
            map_job,
        )?;
        let push_job = tx.query_row(
            &format!("SELECT {JOB_COLS} FROM delivery_jobs WHERE id = ?1"),
            [push_id],
            map_job,
        )?;
        tx.commit()?;
        Ok((commit_job, push_job))
    }

    pub fn get_delivery_job(&self, job_id: i64) -> rusqlite::Result<DeliveryJob> {
        let conn = self.conn()?;
        conn.query_row(
            &format!("SELECT {JOB_COLS} FROM delivery_jobs WHERE id = ?1"),
            [job_id],
            map_job,
        )
    }

    pub fn list_delivery_jobs(
        &self,
        repository_id: Option<i64>,
        status: Option<&str>,
    ) -> rusqlite::Result<Vec<DeliveryJob>> {
        let conn = self.conn()?;
        let mut clauses: Vec<String> = Vec::new();
        let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        if let Some(rid) = repository_id {
            clauses.push("repository_id = ?".to_string());
            params.push(Box::new(rid));
        }
        if let Some(st) = status.filter(|s| !s.is_empty() && *s != "all") {
            clauses.push("status = ?".to_string());
            params.push(Box::new(st.to_string()));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT {JOB_COLS} FROM delivery_jobs {where_sql} ORDER BY COALESCE(scheduled_time, created_at) ASC, id ASC"
        );
        let refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), map_job)?;
        rows.collect()
    }

    /// Atomically claim one due pending delivery job (prevents duplicate execution).
    pub fn claim_next_due_delivery_job(
        &self,
        now: i64,
        shutdown_active: bool,
    ) -> rusqlite::Result<Option<DeliveryJob>> {
        if shutdown_active {
            return Ok(None);
        }
        let mut conn = self.conn()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let candidate: Option<i64> = tx
            .query_row(
                "SELECT id FROM delivery_jobs
                 WHERE status = 'pending'
                   AND (scheduled_time IS NULL OR scheduled_time <= ?1)
                 ORDER BY COALESCE(scheduled_time, 0) ASC, id ASC
                 LIMIT 1",
                [now],
                |r| r.get(0),
            )
            .ok();
        let Some(job_id) = candidate else {
            return Ok(None);
        };
        let updated = tx.execute(
            "UPDATE delivery_jobs SET status = 'running', updated_at = ?1 WHERE id = ?2 AND status = 'pending'",
            (now, job_id),
        )?;
        if updated != 1 {
            return Ok(None);
        }
        let job = tx.query_row(
            &format!("SELECT {JOB_COLS} FROM delivery_jobs WHERE id = ?1"),
            [job_id],
            map_job,
        )?;
        tx.commit()?;
        Ok(Some(job))
    }

    /// Mark a commit job completed and release any dependent push jobs with the resulting OID.
    pub fn complete_commit_job_and_release_dependents(
        &self,
        job_id: i64,
        commit_oid: &str,
    ) -> rusqlite::Result<()> {
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let now = now_secs();
        tx.execute(
            "UPDATE delivery_jobs
             SET status = 'completed', commit_outcome = 'yes', target_commit_oid = ?1, updated_at = ?2
             WHERE id = ?3",
            (commit_oid, now, job_id),
        )?;
        tx.execute(
            "UPDATE delivery_jobs
             SET status = 'pending',
                 target_commit_oid = COALESCE(target_commit_oid, ?1),
                 commit_outcome = 'yes',
                 updated_at = ?2
             WHERE depends_on_job_id = ?3 AND status = 'waiting_dependency'",
            (commit_oid, now, job_id),
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Mark a commit job failed/paused and block dependent push jobs from executing.
    pub fn block_dependent_push_jobs(
        &self,
        commit_job_id: i64,
        reason: &str,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE delivery_jobs
             SET status = 'paused', last_error = ?1, updated_at = ?2
             WHERE depends_on_job_id = ?3 AND status = 'waiting_dependency'",
            (reason, now_secs(), commit_job_id),
        )?;
        Ok(())
    }

    pub fn update_delivery_job_status(
        &self,
        job_id: i64,
        status: &str,
        commit_outcome: &str,
        push_outcome: &str,
        target_commit_oid: Option<&str>,
        last_error: Option<&str>,
    ) -> rusqlite::Result<()> {
        self.update_delivery_job_status_with_source(
            job_id,
            status,
            commit_outcome,
            push_outcome,
            target_commit_oid,
            last_error,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_delivery_job_status_with_source(
        &self,
        job_id: i64,
        status: &str,
        commit_outcome: &str,
        push_outcome: &str,
        target_commit_oid: Option<&str>,
        last_error: Option<&str>,
        resolution_source: Option<&str>,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE delivery_jobs
             SET status = ?1,
                 commit_outcome = ?2,
                 push_outcome = ?3,
                 target_commit_oid = COALESCE(?4, target_commit_oid),
                 last_error = ?5,
                 resolution_source = COALESCE(?6, resolution_source),
                 updated_at = ?7
             WHERE id = ?8",
            (
                status,
                commit_outcome,
                push_outcome,
                target_commit_oid,
                last_error,
                resolution_source,
                now_secs(),
                job_id,
            ),
        )?;
        Ok(())
    }

    /// Cancel a delivery job. Canceling a push job strictly preserves any completed commit.
    pub fn cancel_delivery_job(&self, job_id: i64) -> rusqlite::Result<()> {
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let (kind, status): (String, String) = tx.query_row(
            "SELECT job_kind, status FROM delivery_jobs WHERE id = ?1",
            [job_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if status == "completed" {
            return Err(constraint("Cannot cancel a completed delivery job."));
        }
        if status == "running" {
            return Err(constraint(
                "Cannot cancel a job while it is actively executing.",
            ));
        }
        let now = now_secs();
        tx.execute(
            "UPDATE delivery_jobs SET status = 'cancelled', updated_at = ?1 WHERE id = ?2",
            (now, job_id),
        )?;
        if kind == "commit" {
            // Dependent pushes must never run if their commit job was cancelled.
            tx.execute(
                "UPDATE delivery_jobs
                 SET status = 'cancelled',
                     last_error = 'Dependent commit job was cancelled.',
                     updated_at = ?1
                 WHERE depends_on_job_id = ?2 AND status IN ('waiting_dependency', 'pending')",
                (now, job_id),
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn reschedule_delivery_job(&self, job_id: i64, new_time: i64) -> rusqlite::Result<()> {
        let mut conn = self.conn()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let (status, depends_on): (String, Option<i64>) = tx.query_row(
            "SELECT status, depends_on_job_id FROM delivery_jobs WHERE id = ?1",
            [job_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if !matches!(status.as_str(), "pending" | "waiting_dependency" | "paused") {
            return Err(constraint(format!(
                "Cannot reschedule delivery job in status '{status}'."
            )));
        }
        if let Some(up_id) = depends_on {
            if let Ok((up_status, up_time)) = tx.query_row(
                "SELECT status, scheduled_time FROM delivery_jobs WHERE id = ?1",
                [up_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)),
            ) {
                if up_status != "completed" {
                    if let Some(ut) = up_time {
                        if new_time < ut {
                            return Err(constraint(format!(
                                "Cannot schedule job #{job_id} earlier than uncompleted dependency job #{up_id}."
                            )));
                        }
                    }
                }
            }
        }
        tx.execute(
            "UPDATE delivery_jobs SET scheduled_time = ?1, updated_at = ?2 WHERE id = ?3",
            (new_time, now_secs(), job_id),
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Revalidate and reschedule a batch of legacy `queue_items` and independent `delivery_jobs`.
    /// Never modifies completed, executing, or uncertain entries; reports per-entry exclusions.
    pub fn bulk_reschedule_deliveries(
        &self,
        item_assignments: &[(i64, i64)],
        job_assignments: &[(i64, i64)],
    ) -> rusqlite::Result<BulkRescheduleResult> {
        let mut conn = self.conn()?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let now = now_secs();
        let mut updated_items = Vec::new();
        let mut updated_jobs = Vec::new();
        let mut skipped = Vec::new();

        for &(item_id, new_time) in item_assignments {
            let row: Option<(String, Option<i64>)> = tx
                .query_row(
                    "SELECT status, scheduled_time FROM queue_items WHERE id = ?1",
                    [item_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();
            let Some((status, current_time)) = row else {
                skipped.push(BulkRescheduleSkipped {
                    id: item_id,
                    kind: "item".to_string(),
                    reason: "Item no longer exists.".to_string(),
                });
                continue;
            };
            if status != "Scheduled" && status != "Paused" {
                let readable = match status.as_str() {
                    "PushPending" => "Push pending",
                    other => other,
                };
                skipped.push(BulkRescheduleSkipped {
                    id: item_id,
                    kind: "item".to_string(),
                    reason: format!("Status '{readable}' cannot be bulk rescheduled."),
                });
                continue;
            }
            if current_time.map(|c| c.div_euclid(60)) == Some(new_time.div_euclid(60)) {
                skipped.push(BulkRescheduleSkipped {
                    id: item_id,
                    kind: "item".to_string(),
                    reason: "Proposed time matches current scheduled time.".to_string(),
                });
                continue;
            }
            tx.execute(
                "UPDATE queue_items SET scheduled_time = ?1, updated_at = ?2 WHERE id = ?3",
                (new_time, now, item_id),
            )?;
            updated_items.push(item_id);
        }

        // Build map of proposed times for dependency validation across the batch.
        let proposed_jobs: std::collections::HashMap<i64, i64> =
            job_assignments.iter().copied().collect();

        for &(job_id, new_time) in job_assignments {
            let row: Option<(String, Option<i64>, Option<i64>)> = tx
                .query_row(
                    "SELECT status, scheduled_time, depends_on_job_id FROM delivery_jobs WHERE id = ?1",
                    [job_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .ok();
            let Some((status, current_time, depends_on)) = row else {
                skipped.push(BulkRescheduleSkipped {
                    id: job_id,
                    kind: "job".to_string(),
                    reason: "Delivery job no longer exists.".to_string(),
                });
                continue;
            };
            if !matches!(status.as_str(), "pending" | "waiting_dependency" | "paused") {
                let readable = match status.as_str() {
                    "waiting_dependency" => "Waiting on commit",
                    "uncertain" => "Needs remote check",
                    other => other,
                };
                skipped.push(BulkRescheduleSkipped {
                    id: job_id,
                    kind: "job".to_string(),
                    reason: format!("Job status '{readable}' cannot be bulk rescheduled."),
                });
                continue;
            }
            if current_time.map(|c| c.div_euclid(60)) == Some(new_time.div_euclid(60)) {
                skipped.push(BulkRescheduleSkipped {
                    id: job_id,
                    kind: "job".to_string(),
                    reason: "Proposed time matches current scheduled time.".to_string(),
                });
                continue;
            }
            if let Some(up_id) = depends_on {
                if let Ok((up_status, up_db_time)) = tx.query_row(
                    "SELECT status, scheduled_time FROM delivery_jobs WHERE id = ?1",
                    [up_id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)),
                ) {
                    let effective_up_time = proposed_jobs.get(&up_id).copied().or(up_db_time);
                    if up_status != "completed" {
                        if let Some(ut) = effective_up_time {
                            if new_time < ut {
                                skipped.push(BulkRescheduleSkipped {
                                    id: job_id,
                                    kind: "job".to_string(),
                                    reason: format!(
                                        "Earlier than uncompleted dependency job #{up_id}."
                                    ),
                                });
                                continue;
                            }
                        }
                    }
                }
            }
            tx.execute(
                "UPDATE delivery_jobs SET scheduled_time = ?1, updated_at = ?2 WHERE id = ?3",
                (new_time, now, job_id),
            )?;
            updated_jobs.push(job_id);
        }

        tx.commit()?;
        Ok(BulkRescheduleResult {
            updated_items,
            updated_jobs,
            skipped,
        })
    }

    /// Summary counts for graceful shutdown warning dialog (Phase 5I).
    pub fn delivery_job_shutdown_counts(&self) -> rusqlite::Result<(i64, i64, i64, i64)> {
        let conn = self.conn()?;
        let scheduled: i64 = conn.query_row(
            "SELECT COUNT(*) FROM delivery_jobs WHERE status IN ('pending', 'waiting_dependency')",
            [],
            |r| r.get(0),
        )?;
        let running: i64 = conn.query_row(
            "SELECT COUNT(*) FROM delivery_jobs WHERE status = 'running'",
            [],
            |r| r.get(0),
        )?;
        let push_pending: i64 = conn.query_row(
            "SELECT COUNT(*) FROM delivery_jobs WHERE job_kind = 'push' AND status IN ('pending', 'waiting_dependency', 'paused')",
            [],
            |r| r.get(0),
        )?;
        let uncertain: i64 = conn.query_row(
            "SELECT COUNT(*) FROM delivery_jobs WHERE status = 'uncertain'",
            [],
            |r| r.get(0),
        )?;
        Ok((scheduled, running, push_pending, uncertain))
    }

    /// True if a non-terminal delivery_job manages this queue item (prevents simultaneous legacy dispatch).
    pub fn has_active_delivery_job_for_item(&self, item_id: i64) -> rusqlite::Result<bool> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM delivery_jobs
                 WHERE queue_item_id = ?1
                   AND status IN ('pending', 'waiting_dependency', 'running', 'paused', 'uncertain')
             )",
            [item_id],
            |r| r.get(0),
        )
    }

    /// Ensure no push job remains stuck in `waiting_dependency` if its dependency commit job already completed.
    pub fn reconcile_released_dependencies(&self) -> rusqlite::Result<usize> {
        let conn = self.conn()?;
        let now = now_secs();
        let released = conn.execute(
            "UPDATE delivery_jobs
             SET status = 'pending',
                 commit_outcome = 'yes',
                 target_commit_oid = COALESCE(
                     target_commit_oid,
                     (SELECT d2.target_commit_oid FROM delivery_jobs d2 WHERE d2.id = delivery_jobs.depends_on_job_id)
                 ),
                 updated_at = ?1
             WHERE status = 'waiting_dependency'
               AND depends_on_job_id IN (
                   SELECT id FROM delivery_jobs WHERE status = 'completed'
               )",
            [now],
        )?;
        Ok(released)
    }

    /// Atomically create N commit jobs + 1 push job at the end depending on the final commit job.
    #[allow(clippy::too_many_arguments)]
    pub fn create_batch_commit_and_push_at_end(
        &self,
        base_key: &str,
        repository_id: i64,
        item_schedule: &[(i64, String, Option<i64>)], // (queue_item_id, branch, scheduled_time)
        remote_name: &str,
        remote_url_sanitized: Option<&str>,
        push_time: Option<i64>,
    ) -> rusqlite::Result<(Vec<DeliveryJob>, DeliveryJob)> {
        if item_schedule.is_empty() {
            return Err(constraint(
                "Select at least one draft for batch commit + push.",
            ));
        }
        if remote_name.trim().is_empty() {
            return Err(constraint(
                "Batch push-at-end requires an explicit remote name.",
            ));
        }
        let mut conn = self.conn()?;
        let tx = conn.transaction()?;
        let now = now_secs();
        let mut commit_jobs = Vec::with_capacity(item_schedule.len());
        let mut last_commit_id: Option<i64> = None;
        let last_branch = item_schedule
            .last()
            .map(|(_, b, _)| b.as_str())
            .unwrap_or("main");

        for (idx, (item_id, branch, sched_t)) in item_schedule.iter().enumerate() {
            let key = format!("{base_key}-commit-{idx}-{item_id}");
            tx.execute(
                "INSERT INTO delivery_jobs
                     (idempotency_key, job_kind, repository_id, queue_item_id, target_branch,
                      status, scheduled_time, schedule_kind, commit_outcome, push_outcome,
                      created_at, updated_at)
                 VALUES (?1, 'commit', ?2, ?3, ?4, 'pending', ?5, 'absolute', 'no', 'no', ?6, ?6)",
                (&key, repository_id, item_id, branch, sched_t, now),
            )?;
            let cid: i64 = tx.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))?;
            last_commit_id = Some(cid);
            let cj = tx.query_row(
                &format!("SELECT {JOB_COLS} FROM delivery_jobs WHERE id = ?1"),
                [cid],
                map_job,
            )?;
            commit_jobs.push(cj);
        }

        let push_key = format!("{base_key}-push-end");
        tx.execute(
            "INSERT INTO delivery_jobs
                 (idempotency_key, job_kind, repository_id, queue_item_id, depends_on_job_id,
                  target_branch, remote_name, remote_url_sanitized,
                  status, scheduled_time, schedule_kind, commit_outcome, push_outcome,
                  created_at, updated_at)
             VALUES (?1, 'push', ?2, NULL, ?3, ?4, ?5, ?6, 'waiting_dependency', ?7, 'absolute', 'no', 'no', ?8, ?8)",
            (
                &push_key,
                repository_id,
                last_commit_id,
                last_branch,
                remote_name,
                remote_url_sanitized,
                push_time,
                now,
            ),
        )?;
        let pid: i64 = tx.query_row("SELECT last_insert_rowid()", [], |r| r.get(0))?;
        let push_job = tx.query_row(
            &format!("SELECT {JOB_COLS} FROM delivery_jobs WHERE id = ?1"),
            [pid],
            map_job,
        )?;
        tx.commit()?;
        Ok((commit_jobs, push_job))
    }
}
