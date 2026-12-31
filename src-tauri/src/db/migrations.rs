//! Transactional SQLite schema migrations with automatic online backup (5C + 5D).

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;

pub const CURRENT_SCHEMA_VERSION: i64 = 10;

/// Create a crash-consistent online SQLite backup via `VACUUM INTO` (includes committed WAL).
/// Verifies the backup file with `PRAGMA quick_check` before returning its path.
pub fn backup_database_before_migration(
    conn: &Connection,
    db_path: &Path,
) -> rusqlite::Result<PathBuf> {
    let parent = db_path.parent().unwrap_or_else(|| Path::new("."));
    let stem = db_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("gitoutbox");
    let backup_dir = parent.join("backups");
    std::fs::create_dir_all(&backup_dir).map_err(|e| {
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_IOERR),
            Some(format!("Failed to create backup directory: {e}")),
        )
    })?;

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let current_ver: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let mut backup_path = backup_dir.join(format!("{stem}-v{current_ver}-backup-{ts}.db"));
    let mut seq = 1u32;
    while backup_path.exists() {
        backup_path = backup_dir.join(format!("{stem}-v{current_ver}-backup-{ts}-{seq}.db"));
        seq += 1;
    }

    let escaped = backup_path.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("VACUUM INTO '{escaped}';"))?;

    // Verify backup integrity before allowing any migration.
    let check_conn = Connection::open(&backup_path)?;
    let check: String = check_conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if check != "ok" {
        let _ = std::fs::remove_file(&backup_path);
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
            Some(format!(
                "Pre-migration backup failed integrity check: {check}"
            )),
        ));
    }

    Ok(backup_path)
}

/// Apply schema migrations atomically. Creates a verified online backup first
/// whenever upgrading an existing on-disk database from an older version.
pub fn migrate_with_backup(conn: &Connection, db_path: Option<&Path>) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > CURRENT_SCHEMA_VERSION {
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
            Some(format!(
                "Database schema version {version} is newer than supported version {CURRENT_SCHEMA_VERSION}. Please update GitOutbox."
            )),
        ));
    }
    if version == CURRENT_SCHEMA_VERSION {
        return Ok(());
    }

    // Only back up existing populated databases that are actually upgrading.
    if version > 0 {
        if let Some(path) = db_path {
            if path.exists() {
                backup_database_before_migration(conn, path)?;
            }
        }
    }

    migrate(conn)
}

/// Idempotent transactional schema migration. Wraps the entire pending upgrade
/// (e.g., V3 -> V4 -> V5) inside a single `BEGIN IMMEDIATE ... COMMIT` so any
/// failure in a later step rolls back the entire upgrade to the original version.
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    migrate_up_to(conn, CURRENT_SCHEMA_VERSION)
}

/// Migrate atomically up to `target_version`. Used by production (`CURRENT_SCHEMA_VERSION`)
/// and integration tests verifying multi-version upgrades and rollback safety.
pub fn migrate_up_to(conn: &Connection, target_version: i64) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > CURRENT_SCHEMA_VERSION {
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
            Some(format!(
                "Database schema version {version} is newer than supported version {CURRENT_SCHEMA_VERSION}."
            )),
        ));
    }
    if version >= target_version {
        return Ok(());
    }

    conn.execute_batch("BEGIN IMMEDIATE;")?;
    let res = (|| {
        if version < 1 && target_version >= 1 {
            conn.execute_batch(SCHEMA_V1)?;
            for (name, tmpl) in super::BUILTIN_TEMPLATES {
                conn.execute(
                    "INSERT OR IGNORE INTO commit_templates (name, template) VALUES (?1, ?2)",
                    (name, tmpl),
                )?;
            }
        }
        if version < 2 && target_version >= 2 {
            migrate_v2(conn)?;
        }
        if version < 3 && target_version >= 3 {
            migrate_v3(conn)?;
        }
        if version < 4 && target_version >= 4 {
            migrate_v4(conn)?;
        }
        if version < 5 && target_version >= 5 {
            migrate_v5(conn)?;
        }
        if version < 6 && target_version >= 6 {
            migrate_v6(conn)?;
        }
        if version < 7 && target_version >= 7 {
            migrate_v7(conn)?;
        }
        if version < 8 && target_version >= 8 {
            migrate_v8(conn)?;
        }
        if version < 9 && target_version >= 9 {
            migrate_v9(conn)?;
        }
        if version < 10 && target_version >= 10 {
            migrate_v10(conn)?;
        }
        conn.pragma_update(None, "user_version", target_version)
    })();
    if let Err(e) = res {
        let _ = conn.execute_batch("ROLLBACK;");
        return Err(e);
    }
    conn.execute_batch("COMMIT;")?;
    Ok(())
}

/// V2 migration: file-ownership constraints, template uniqueness, duplicate cleanup.
fn migrate_v2(conn: &Connection) -> rusqlite::Result<()> {
    // 1. Unique index on queue_item_files(queue_item_id, path) — prevents
    //    duplicate file assignment within a single draft.
    conn.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_qif_item_path ON queue_item_files(queue_item_id, path);"
    )?;

    // 2. Unique index on commit_templates(name) — prevents duplicate template names.
    conn.execute_batch(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_templates_name ON commit_templates(name);",
    )?;

    // 3. Clean up existing duplicate file assignments across different items
    //    in the same repository. For each conflicting (repo, path) pair, keep
    //    the assignment in the OLDEST queue_item (lowest id) and delete the rest.
    //    This is deterministic and preserves Git state (no files deleted).
    conn.execute_batch(
        "DELETE FROM queue_item_files
         WHERE id NOT IN (
             SELECT MIN(qif.id)
             FROM queue_item_files qif
             JOIN queue_items qi ON qi.id = qif.queue_item_id
             JOIN queues q ON q.id = qi.queue_id
             WHERE qi.status IN ('Draft', 'Scheduled')
             GROUP BY q.repository_id, qif.path
         )
         AND queue_item_id IN (
             SELECT qi.id FROM queue_items qi WHERE qi.status IN ('Draft', 'Scheduled')
         );",
    )?;

    // 4. Clean up duplicate template names — keep the lowest-id template for each name.
    conn.execute_batch(
        "DELETE FROM commit_templates
         WHERE id NOT IN (
             SELECT MIN(id) FROM commit_templates GROUP BY name
         );",
    )?;

    Ok(())
}

/// V3 migration: add pre_commit_head for crash recovery.
fn migrate_v3(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("ALTER TABLE queue_items ADD COLUMN pre_commit_head TEXT;")?;
    Ok(())
}

/// V4 migration: secondary indexes for scheduling, queue listing, file batching, and activity queries.
fn migrate_v4(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_queue_items_status_time ON queue_items(status, scheduled_time);
         CREATE INDEX IF NOT EXISTS idx_queue_items_queue_status ON queue_items(queue_id, status);
         CREATE INDEX IF NOT EXISTS idx_qif_queue_item_id ON queue_item_files(queue_item_id);
         CREATE INDEX IF NOT EXISTS idx_activity_events_ts_desc ON activity_events(ts DESC);",
    )
}

/// V5 migration: immutable local draft snapshots and content-addressed blob tracking.
fn migrate_v5(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS snapshot_blobs (
             sha256          TEXT PRIMARY KEY,
             byte_size       INTEGER NOT NULL,
             created_at      INTEGER NOT NULL,
             unreferenced_at INTEGER
         );

         CREATE TABLE IF NOT EXISTS draft_snapshots (
             id            INTEGER PRIMARY KEY AUTOINCREMENT,
             queue_item_id INTEGER NOT NULL REFERENCES queue_items(id) ON DELETE CASCADE,
             repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
             revision      INTEGER NOT NULL,
             target_branch TEXT NOT NULL,
             base_head     TEXT,
             file_count    INTEGER NOT NULL,
             total_bytes   INTEGER NOT NULL,
             status        TEXT NOT NULL DEFAULT 'captured',
             created_at    INTEGER NOT NULL,
             UNIQUE(queue_item_id, revision)
         );

         CREATE TABLE IF NOT EXISTS draft_snapshot_files (
             id            INTEGER PRIMARY KEY AUTOINCREMENT,
             snapshot_id   INTEGER NOT NULL REFERENCES draft_snapshots(id) ON DELETE CASCADE,
             path          TEXT NOT NULL,
             original_path TEXT,
             change_type   TEXT NOT NULL,
             file_mode     TEXT NOT NULL,
             sha256        TEXT REFERENCES snapshot_blobs(sha256),
             byte_size     INTEGER NOT NULL,
             UNIQUE(snapshot_id, path)
         );

         CREATE INDEX IF NOT EXISTS idx_draft_snapshots_item ON draft_snapshots(queue_item_id, revision DESC);
         CREATE INDEX IF NOT EXISTS idx_draft_snapshot_files_snap ON draft_snapshot_files(snapshot_id);
         CREATE INDEX IF NOT EXISTS idx_draft_snapshot_files_sha ON draft_snapshot_files(sha256);

         ALTER TABLE queue_items ADD COLUMN snapshot_id INTEGER REFERENCES draft_snapshots(id) ON DELETE SET NULL;",
    )
}

/// V6 migration: durable execution attempts & crash recovery tracking (Phase 5E).
fn migrate_v6(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS execution_attempts (
             id                   INTEGER PRIMARY KEY AUTOINCREMENT,
             idempotency_key      TEXT NOT NULL UNIQUE,
             queue_item_id        INTEGER REFERENCES queue_items(id) ON DELETE SET NULL,
             delivery_job_id      INTEGER,
             repository_id        INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
             target_branch        TEXT NOT NULL,
             snapshot_id          INTEGER REFERENCES draft_snapshots(id) ON DELETE SET NULL,
             snapshot_revision    INTEGER,
             expected_parent_head TEXT,
             expected_commit_tree TEXT,
             pre_commit_head      TEXT,
             post_commit_head     TEXT,
             phase                TEXT NOT NULL,
             commit_outcome       TEXT NOT NULL DEFAULT 'no',
             push_outcome         TEXT NOT NULL DEFAULT 'no',
             error_code           TEXT,
             sanitized_error      TEXT,
             recovery_hint        TEXT,
             created_at           INTEGER NOT NULL,
             updated_at           INTEGER NOT NULL
         );

         CREATE INDEX IF NOT EXISTS idx_exec_attempts_item ON execution_attempts(queue_item_id, created_at DESC);
         CREATE INDEX IF NOT EXISTS idx_exec_attempts_phase ON execution_attempts(phase);
         CREATE INDEX IF NOT EXISTS idx_exec_attempts_repo ON execution_attempts(repository_id, created_at DESC);",
    )
}

/// V7 migration: independent durable delivery_jobs for commit & push scheduling (Phase 5F).
fn migrate_v7(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS delivery_jobs (
             id                   INTEGER PRIMARY KEY AUTOINCREMENT,
             idempotency_key      TEXT NOT NULL UNIQUE,
             job_kind             TEXT NOT NULL CHECK (job_kind IN ('commit', 'push')),
             repository_id        INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
             queue_item_id        INTEGER REFERENCES queue_items(id) ON DELETE SET NULL,
             depends_on_job_id    INTEGER REFERENCES delivery_jobs(id) ON DELETE SET NULL,
             target_branch        TEXT NOT NULL,
             remote_name          TEXT,
             remote_url_sanitized TEXT,
             target_commit_oid    TEXT,
             status               TEXT NOT NULL,
             scheduled_time       INTEGER,
             schedule_kind        TEXT NOT NULL DEFAULT 'absolute',
             timezone             TEXT,
             commit_outcome       TEXT NOT NULL DEFAULT 'no',
             push_outcome         TEXT NOT NULL DEFAULT 'no',
             last_error           TEXT,
             retry_count          INTEGER NOT NULL DEFAULT 0,
             created_at           INTEGER NOT NULL,
             updated_at           INTEGER NOT NULL
         );

         CREATE INDEX IF NOT EXISTS idx_delivery_jobs_status_time ON delivery_jobs(status, scheduled_time);
         CREATE INDEX IF NOT EXISTS idx_delivery_jobs_repo_status ON delivery_jobs(repository_id, status);
         CREATE INDEX IF NOT EXISTS idx_delivery_jobs_depends ON delivery_jobs(depends_on_job_id);
         CREATE INDEX IF NOT EXISTS idx_delivery_jobs_item ON delivery_jobs(queue_item_id);

         -- Preserve existing Scheduled items as commit delivery jobs (idempotent backfill).
         INSERT OR IGNORE INTO delivery_jobs
             (idempotency_key, job_kind, repository_id, queue_item_id, target_branch, status, scheduled_time, schedule_kind, created_at, updated_at)
         SELECT
             'legacy-commit-' || qi.id,
             'commit',
             q.repository_id,
             qi.id,
             qi.target_branch,
             'pending',
             qi.scheduled_time,
             'absolute',
             qi.created_at,
             qi.updated_at
         FROM queue_items qi
         JOIN queues q ON q.id = qi.queue_id
         WHERE qi.status = 'Scheduled';

         -- Preserve existing PushPending items as push delivery jobs (idempotent backfill).
         INSERT OR IGNORE INTO delivery_jobs
             (idempotency_key, job_kind, repository_id, queue_item_id, target_branch, remote_name, target_commit_oid, status, scheduled_time, schedule_kind, commit_outcome, push_outcome, created_at, updated_at)
         SELECT
             'legacy-push-' || qi.id,
             'push',
             q.repository_id,
             qi.id,
             qi.target_branch,
             'origin',
             qi.commit_hash,
             'pending',
             qi.scheduled_time,
             'absolute',
             'yes',
             'no',
             qi.created_at,
             qi.updated_at
         FROM queue_items qi
         JOIN queues q ON q.id = qi.queue_id
         WHERE qi.status = 'PushPending' AND qi.commit_hash IS NOT NULL;",
    )
}

/// V8 migration: recurring schedules and deterministic occurrence tracking (Phase 5G).
fn migrate_v8(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS recurring_rules (
             id                       INTEGER PRIMARY KEY AUTOINCREMENT,
             repository_id            INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
             name                     TEXT NOT NULL,
             frequency                TEXT NOT NULL CHECK (frequency IN ('daily', 'weekdays', 'weekly', 'custom_days')),
             days_of_week             TEXT NOT NULL,
             local_time               TEXT NOT NULL,
             timezone                 TEXT NOT NULL DEFAULT 'local',
             start_date               TEXT NOT NULL,
             end_date                 TEXT,
             max_occurrences          INTEGER,
             occurrences_materialized INTEGER NOT NULL DEFAULT 0,
             target_branch            TEXT NOT NULL,
             execution_mode           TEXT NOT NULL CHECK (execution_mode IN ('commit_only', 'commit_and_push')),
             remote_name              TEXT,
             status                   TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed')),
             created_at               INTEGER NOT NULL,
             updated_at               INTEGER NOT NULL
         );

         CREATE TABLE IF NOT EXISTS recurring_occurrences (
             id             INTEGER PRIMARY KEY AUTOINCREMENT,
             rule_id        INTEGER NOT NULL REFERENCES recurring_rules(id) ON DELETE CASCADE,
             occurrence_key TEXT NOT NULL UNIQUE,
             local_date     TEXT NOT NULL,
             local_time     TEXT NOT NULL,
             scheduled_time INTEGER NOT NULL,
             dst_note       TEXT,
             queue_item_id  INTEGER REFERENCES queue_items(id) ON DELETE SET NULL,
             status         TEXT NOT NULL DEFAULT 'pending',
             created_at     INTEGER NOT NULL
         );

         CREATE INDEX IF NOT EXISTS idx_recurring_rules_repo_status ON recurring_rules(repository_id, status);
         CREATE INDEX IF NOT EXISTS idx_recurring_occ_rule_time ON recurring_occurrences(rule_id, scheduled_time);",
    )
}

/// V9 migration: explicit recurring draft consumption mode and ordered draft pinning (Phase 6C).
fn migrate_v9(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "ALTER TABLE recurring_rules
             ADD COLUMN consumption_mode TEXT NOT NULL DEFAULT 'fifo'
             CHECK (consumption_mode IN ('fifo', 'selected'));

         CREATE TABLE IF NOT EXISTS recurring_rule_drafts (
             id            INTEGER PRIMARY KEY AUTOINCREMENT,
             rule_id       INTEGER NOT NULL REFERENCES recurring_rules(id) ON DELETE CASCADE,
             queue_item_id INTEGER NOT NULL REFERENCES queue_items(id) ON DELETE CASCADE,
             position      INTEGER NOT NULL,
             created_at    INTEGER NOT NULL,
             UNIQUE(rule_id, queue_item_id),
             UNIQUE(rule_id, position)
         );

         CREATE INDEX IF NOT EXISTS idx_recurring_rule_drafts_rule ON recurring_rule_drafts(rule_id, position);
         CREATE INDEX IF NOT EXISTS idx_recurring_rule_drafts_item ON recurring_rule_drafts(queue_item_id);",
    )
}

/// V10 migration: durable `resolution_source` provenance for execution attempts and delivery jobs (QA8-01).
/// Backfills strictly from reliable structured audit evidence — never fabricates provenance for
/// historical rows whose verification origin cannot be established.
fn migrate_v10(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "ALTER TABLE execution_attempts ADD COLUMN resolution_source TEXT;
         ALTER TABLE delivery_jobs ADD COLUMN resolution_source TEXT;

         UPDATE execution_attempts
         SET resolution_source = 'manual_override',
             push_outcome = 'manual_override'
         WHERE recovery_hint = 'manual_override'
            OR EXISTS (
                SELECT 1 FROM activity_events ae
                WHERE ae.event_type = 'manual_push_override'
                  AND ae.metadata IS NOT NULL
                  AND ae.metadata LIKE '%\"attempt_id\":' || execution_attempts.id || '%'
            );

         UPDATE execution_attempts
         SET resolution_source = 'remote_verified'
         WHERE resolution_source IS NULL
           AND (
               recovery_hint = 'remote_verified'
               OR EXISTS (
                   SELECT 1 FROM activity_events ae
                   WHERE ae.event_type = 'remote_verified_resolution'
                     AND ae.metadata IS NOT NULL
                     AND ae.metadata LIKE '%\"attempt_id\":' || execution_attempts.id || '%'
               )
           );

         UPDATE delivery_jobs
         SET resolution_source = 'manual_override',
             push_outcome = 'manual_override'
         WHERE status = 'completed'
           AND last_error LIKE '%manual_override%';",
    )
}

pub fn migrate_test(conn: &Connection) {
    if let Err(e) = migrate(conn) {
        panic!("test migration failed: {e}");
    }
}

const SCHEMA_V1: &str = r#"
CREATE TABLE IF NOT EXISTS repositories (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    path       TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS queues (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    repository_id INTEGER NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    target_branch TEXT NOT NULL,
    execution_mode TEXT NOT NULL,
    status        TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS queue_items (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_id       INTEGER NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
    title          TEXT NOT NULL,
    commit_message TEXT NOT NULL,
    target_branch  TEXT NOT NULL,
    execution_mode TEXT NOT NULL,
    scheduled_time INTEGER,
    status         TEXT NOT NULL,
    retry_count    INTEGER NOT NULL DEFAULT 0,
    last_error     TEXT,
    commit_hash    TEXT,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS queue_item_files (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    queue_item_id INTEGER NOT NULL REFERENCES queue_items(id) ON DELETE CASCADE,
    path          TEXT NOT NULL,
    original_path TEXT,
    change_type   TEXT NOT NULL,
    fingerprint   TEXT
);

CREATE TABLE IF NOT EXISTS commit_templates (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT NOT NULL,
    template TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_events (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            INTEGER NOT NULL,
    level         TEXT NOT NULL,
    repository_id INTEGER REFERENCES repositories(id) ON DELETE SET NULL,
    queue_id      INTEGER,
    queue_item_id INTEGER,
    event_type    TEXT NOT NULL,
    message       TEXT NOT NULL,
    metadata      TEXT
);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;
