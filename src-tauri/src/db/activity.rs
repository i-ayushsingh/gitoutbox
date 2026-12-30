//! Activity event history persistence.

use super::{ActivityEvent, Db};
use crate::now_secs;

impl Db {
    pub fn add_activity_event(
        &self,
        level: &str,
        repository_id: Option<i64>,
        queue_item_id: Option<i64>,
        event_type: &str,
        message: &str,
        metadata: Option<&str>,
    ) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO activity_events (ts, level, repository_id, queue_item_id, event_type, message, metadata)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            (now_secs(), level, repository_id, queue_item_id, event_type, message, metadata),
        )?;
        Ok(())
    }

    /// List activity events, newest first.
    pub fn list_activity_events(&self, limit: i64) -> rusqlite::Result<Vec<ActivityEvent>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(
            "SELECT ae.id, ae.ts, ae.level, ae.repository_id, ae.queue_item_id, ae.event_type, ae.message, ae.metadata,
                    qi.commit_message, qi.commit_hash
             FROM activity_events ae
             LEFT JOIN queue_items qi ON qi.id = ae.queue_item_id
             ORDER BY ae.id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit], |r| {
            Ok(ActivityEvent {
                id: r.get(0)?,
                ts: r.get(1)?,
                level: r.get(2)?,
                repository_id: r.get(3)?,
                queue_item_id: r.get(4)?,
                event_type: r.get(5)?,
                message: r.get(6)?,
                metadata: r.get(7)?,
                commit_message: r.get(8)?,
                commit_hash: r.get(9)?,
            })
        })?;
        rows.collect()
    }
}
