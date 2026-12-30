//! Application settings & preferences stored in SQLite.

use super::{AppPreferences, Db};

impl Db {
    pub fn get_missed_schedule_policy(&self) -> String {
        let Ok(conn) = self.conn() else {
            return "run_immediately".to_string();
        };
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'missed_schedule_policy'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_else(|_| "run_immediately".to_string())
    }

    /// Set the missed schedule policy setting in SQLite settings.
    pub fn set_missed_schedule_policy(&self, policy: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('missed_schedule_policy', ?1)",
            [policy],
        )?;
        Ok(())
    }

    /// Get the configured execution mode (`commit_only` or `commit_and_push`).
    pub fn get_execution_mode(&self) -> String {
        let Ok(conn) = self.conn() else {
            return "commit_only".to_string();
        };
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'execution_mode'",
            [],
            |r| r.get(0),
        )
        .unwrap_or_else(|_| "commit_only".to_string())
    }

    /// Set the execution mode setting in SQLite settings.
    pub fn set_execution_mode(&self, mode: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('execution_mode', ?1)",
            [mode],
        )?;
        Ok(())
    }

    /// Get the persisted scheduler paused state from SQLite settings.
    pub fn get_scheduler_paused(&self) -> bool {
        let Ok(conn) = self.conn() else {
            return false;
        };
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'scheduler_paused'",
            [],
            |r| r.get::<_, String>(0),
        )
        .map(|v| v == "1" || v == "true")
        .unwrap_or(false)
    }

    /// Persist the scheduler paused state in SQLite settings.
    pub fn set_scheduler_paused(&self, paused: bool) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('scheduler_paused', ?1)",
            [if paused { "1" } else { "0" }],
        )?;
        Ok(())
    }

    /// Get persisted application preferences from SQLite settings.
    pub fn get_app_preferences(&self) -> AppPreferences {
        let Ok(conn) = self.conn() else {
            return AppPreferences::default();
        };
        let json: rusqlite::Result<String> = conn.query_row(
            "SELECT value FROM settings WHERE key = 'app_preferences'",
            [],
            |r| r.get(0),
        );
        match json {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
            Err(_) => AppPreferences::default(),
        }
    }

    /// Persist application preferences as JSON in SQLite settings.
    pub fn set_app_preferences(&self, prefs: &AppPreferences) -> rusqlite::Result<()> {
        let json = serde_json::to_string(prefs)
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
        let conn = self.conn()?;
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('app_preferences', ?1)",
            [json],
        )?;
        Ok(())
    }
}
