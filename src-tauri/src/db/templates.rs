//! Commit message template CRUD.

use super::{Db, Template};

impl Db {
    pub fn list_templates(&self) -> rusqlite::Result<Vec<Template>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare("SELECT name, template FROM commit_templates ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(Template {
                name: r.get(0)?,
                template: r.get(1)?,
            })
        })?;
        rows.collect()
    }

    pub fn create_template(&self, name: &str, template: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO commit_templates (name, template) VALUES (?1, ?2)",
            (name, template),
        )?;
        Ok(())
    }

    pub fn update_template(&self, name: &str, template: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        let changed = conn.execute(
            "UPDATE commit_templates SET template = ?1 WHERE name = ?2",
            (template, name),
        )?;
        if changed == 0 {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_NOTFOUND),
                Some(format!("Template '{}' not found", name)),
            ));
        }
        Ok(())
    }

    pub fn duplicate_template(&self, source_name: &str) -> rusqlite::Result<String> {
        let conn = self.conn()?;
        let source: Template = conn.query_row(
            "SELECT name, template FROM commit_templates WHERE name = ?1",
            [source_name],
            |r| {
                Ok(Template {
                    name: r.get(0)?,
                    template: r.get(1)?,
                })
            },
        )?;
        let new_name = format!("{} (copy)", source.name);
        // If " (copy)" already exists, append a number.
        let mut final_name = new_name.clone();
        let mut counter = 2;
        loop {
            let exists: bool = conn
                .query_row(
                    "SELECT COUNT(*) FROM commit_templates WHERE name = ?1",
                    [&final_name],
                    |r| r.get::<_, i64>(0),
                )
                .map(|c| c > 0)
                .unwrap_or(false);
            if !exists {
                break;
            }
            final_name = format!("{} ({})", source.name, counter);
            counter += 1;
        }
        conn.execute(
            "INSERT INTO commit_templates (name, template) VALUES (?1, ?2)",
            (&final_name, &source.template),
        )?;
        Ok(final_name)
    }

    pub fn delete_template(&self, name: &str) -> rusqlite::Result<()> {
        let conn = self.conn()?;
        conn.execute("DELETE FROM commit_templates WHERE name = ?1", [name])?;
        Ok(())
    }
}
