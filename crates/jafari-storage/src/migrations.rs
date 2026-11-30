//! Versioned schema. Each entry is one `user_version`; never edit a shipped
//! migration — append a new one.

use rusqlite::Connection;
use rusqlite_migration::{M, Migrations};

use crate::StorageResult;

const SCHEMA: &[&str] = &[
    // v1 — Phase 1: settings and connection groups.
    r#"
    CREATE TABLE settings (
        key         TEXT PRIMARY KEY NOT NULL,
        value       TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE connection_groups (
        id          TEXT PRIMARY KEY NOT NULL,
        name        TEXT NOT NULL COLLATE NOCASE UNIQUE,
        color       TEXT NOT NULL,
        icon        TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        sort_order  INTEGER NOT NULL,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    ) STRICT;

    -- Default groups from the specification (§2, item 11). Users may edit or delete them.
    INSERT INTO connection_groups (id, name, color, icon, description, sort_order, created_at, updated_at) VALUES
        ('00000000-0000-4000-8000-000000000001', 'Production',  '#ef4444', 'shield',   'Боевые серверы',            0, 0, 0),
        ('00000000-0000-4000-8000-000000000002', 'Development', '#22d3ee', 'code',     'Серверы разработки',        1, 0, 0),
        ('00000000-0000-4000-8000-000000000003', 'Testing',     '#f59e0b', 'flask',    'Тестовые стенды',           2, 0, 0),
        ('00000000-0000-4000-8000-000000000004', 'Personal',    '#a78bfa', 'user',     'Личные машины',             3, 0, 0),
        ('00000000-0000-4000-8000-000000000005', 'Databases',   '#34d399', 'database', 'Серверы баз данных',        4, 0, 0);
    "#,
];

fn migrations() -> Migrations<'static> {
    Migrations::new(SCHEMA.iter().map(|sql| M::up(sql)).collect())
}

pub(crate) fn latest_version() -> u32 {
    u32::try_from(SCHEMA.len()).unwrap_or(u32::MAX)
}

pub(crate) fn current_version(conn: &Connection) -> StorageResult<u32> {
    Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?)
}

pub(crate) fn apply(conn: &mut Connection) -> StorageResult<()> {
    let current = current_version(conn)?;
    if current > latest_version() {
        return Err(crate::StorageError::Corrupt(format!(
            "database schema v{current} is newer than this build (v{}); refusing to downgrade",
            latest_version()
        )));
    }
    migrations().to_latest(conn)?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn apply_up_to(conn: &mut Connection, version: usize) -> StorageResult<()> {
    migrations().to_version(conn, version)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_valid() {
        migrations().validate().unwrap();
    }

    #[test]
    fn refuses_a_newer_schema() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "user_version", latest_version() + 1)
            .unwrap();
        assert!(matches!(
            apply(&mut conn),
            Err(crate::StorageError::Corrupt(_))
        ));
    }
}
