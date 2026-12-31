//! SQLite persistence — modularized durable source of truth (Phase 5B + 5C + 5D).

mod activity;
mod attempts;
mod jobs;
pub mod migrations;
pub mod models;
mod queues;
mod repositories;
mod schedules;
mod settings;
mod snapshots;
mod templates;

#[cfg(test)]
mod tests;

use std::path::Path;
use std::sync::Mutex;

use crate::now_secs;
use rusqlite::Connection;

pub use attempts::{ExecutionAttempt, NewExecutionAttempt};
pub use jobs::{BulkRescheduleResult, BulkRescheduleSkipped, DeliveryJob};
pub use migrations::{migrate_test, migrate_up_to, CURRENT_SCHEMA_VERSION};
pub use models::*;
pub use repositories::RepositoryRemovalImpact;
pub use schedules::{RecurringOccurrenceRecord, RecurringRule};
pub use snapshots::NewSnapshotFile;

#[derive(Clone)]
pub struct Db(pub std::sync::Arc<std::sync::Mutex<Connection>>);

impl Db {
    /// Acquire the SQLite mutex without panicking on poison.
    pub fn conn(&self) -> rusqlite::Result<std::sync::MutexGuard<'_, Connection>> {
        self.0.lock().map_err(|_| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
                Some("Database mutex is poisoned".to_string()),
            )
        })
    }

    /// Open (or create) the database file, configure durability/busy timeout,
    /// run a quick integrity check, back up before upgrading, and apply migrations atomically.
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let check: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        if check != "ok" {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
                Some(format!("SQLite integrity check failed: {check}")),
            ));
        }
        migrations::migrate_with_backup(&conn, Some(path))?;
        Ok(Db(std::sync::Arc::new(Mutex::new(conn))))
    }
}

fn execution_mode_requires_push(mode: &str) -> bool {
    matches!(mode, "commit_and_push" | "push_at_end" | "push")
}

/// Get or create the default queue for a repository, within an existing transaction.
fn get_or_create_queue_in_tx(
    tx: &rusqlite::Transaction,
    repository_id: i64,
    target_branch: &str,
) -> rusqlite::Result<i64> {
    if let Ok(id) = tx.query_row(
        "SELECT id FROM queues WHERE repository_id = ?1",
        [repository_id],
        |r| r.get::<_, i64>(0),
    ) {
        return Ok(id);
    }
    let now = now_secs();
    tx.execute(
        "INSERT INTO queues (repository_id, name, target_branch, execution_mode, status, created_at, updated_at)
         VALUES (?1, 'Draft', ?2, 'commit', 'Draft', ?3, ?4)",
        (repository_id, target_branch, now, now),
    )?;
    tx.query_row("SELECT last_insert_rowid()", [], |r| r.get::<_, i64>(0))
}
