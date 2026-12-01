//! Connection history (spec §2 item 17): when, where, how long, outcome.
//! No passwords or other secrets.

use rusqlite::{Row, params};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::util::{new_id, now_ms};
use crate::{SshProfile, Storage, StorageResult};

/// Rows kept; older ones are pruned on insert.
pub const HISTORY_LIMIT: usize = 500;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum HistoryStatus {
    /// Still connected.
    Connected,
    /// Was connected, then closed or dropped.
    Disconnected,
    /// Never got connected.
    Failed,
}

impl HistoryStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Connected => "connected",
            Self::Disconnected => "disconnected",
            Self::Failed => "failed",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HistoryEntry {
    pub id: String,
    pub profile_id: Option<String>,
    pub profile_name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    #[ts(type = "number")]
    pub started_at: i64,
    #[ts(type = "number | null")]
    pub ended_at: Option<i64>,
    pub status: HistoryStatus,
    pub error_code: Option<String>,
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<HistoryEntry> {
    let status: String = r.get("status")?;
    Ok(HistoryEntry {
        id: r.get("id")?,
        profile_id: r.get("profile_id")?,
        profile_name: r.get("profile_name")?,
        host: r.get("host")?,
        port: r.get("port")?,
        username: r.get("username")?,
        started_at: r.get("started_at")?,
        ended_at: r.get("ended_at")?,
        status: match status.as_str() {
            "connected" => HistoryStatus::Connected,
            "disconnected" => HistoryStatus::Disconnected,
            _ => HistoryStatus::Failed,
        },
        error_code: r.get("error_code")?,
    })
}

impl Storage {
    /// Records the start of a connection (or a failed attempt) and returns its id.
    pub fn history_start(
        &self,
        p: &SshProfile,
        status: HistoryStatus,
        error_code: Option<&str>,
    ) -> StorageResult<String> {
        let id = new_id();
        let now = now_ms();
        let ended = (status == HistoryStatus::Failed).then_some(now);
        let conn = self.conn();
        conn.execute(
            "INSERT INTO connection_history (id, profile_id, profile_name, host, port, username, started_at, ended_at, status, error_code)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![id, p.id, p.name, p.host, p.port, p.username, now, ended, status.as_str(), error_code],
        )?;
        conn.execute(
            "DELETE FROM connection_history WHERE id NOT IN (SELECT id FROM connection_history ORDER BY started_at DESC LIMIT ?1)",
            [HISTORY_LIMIT as i64],
        )?;
        Ok(id)
    }

    pub fn history_end(&self, id: &str) -> StorageResult<()> {
        self.conn().execute(
            "UPDATE connection_history SET ended_at = ?2, status = 'disconnected' WHERE id = ?1 AND ended_at IS NULL",
            params![id, now_ms()],
        )?;
        Ok(())
    }

    pub fn list_history(&self, limit: usize) -> StorageResult<Vec<HistoryEntry>> {
        let conn = self.conn();
        let mut st = conn.prepare_cached(
            "SELECT * FROM connection_history ORDER BY started_at DESC, rowid DESC LIMIT ?1",
        )?;
        let rows = st.query_map([limit.min(HISTORY_LIMIT) as i64], from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn clear_history(&self) -> StorageResult<()> {
        self.conn().execute("DELETE FROM connection_history", [])?;
        Ok(())
    }

    /// Marks rows left "connected" by a crash as disconnected (on start).
    pub fn history_close_dangling(&self) -> StorageResult<()> {
        self.conn().execute(
            "UPDATE connection_history SET status = 'disconnected', ended_at = COALESCE(ended_at, started_at) WHERE status = 'connected'",
            [],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SshProfileInput;

    #[test]
    fn records_lifecycle_failures_and_prunes() {
        let s = Storage::open_in_memory().unwrap();
        let p = s
            .create_profile(SshProfileInput::new("web", "web.example", "deploy"))
            .unwrap();
        let id = s.history_start(&p, HistoryStatus::Connected, None).unwrap();
        s.history_start(&p, HistoryStatus::Failed, Some("ssh.auth_failed"))
            .unwrap();
        let h = s.list_history(10).unwrap();
        assert_eq!(h.len(), 2);
        let failed = h
            .iter()
            .find(|e| e.status == HistoryStatus::Failed)
            .unwrap();
        assert_eq!(failed.error_code.as_deref(), Some("ssh.auth_failed"));
        assert!(failed.ended_at.is_some());
        s.history_end(&id).unwrap();
        let row = s
            .list_history(10)
            .unwrap()
            .into_iter()
            .find(|e| e.id == id)
            .unwrap();
        assert_eq!(row.status, HistoryStatus::Disconnected);
        // The profile can go; history keeps the name.
        s.delete_profile(&p.id).unwrap();
        assert!(
            s.list_history(10)
                .unwrap()
                .iter()
                .all(|e| e.profile_id.is_none() && e.profile_name == "web")
        );
        let p2 = s
            .create_profile(SshProfileInput::new("x", "x.example", "u"))
            .unwrap();
        for _ in 0..HISTORY_LIMIT + 5 {
            s.history_start(&p2, HistoryStatus::Failed, None).unwrap();
        }
        assert_eq!(s.list_history(10_000).unwrap().len(), HISTORY_LIMIT);
        s.clear_history().unwrap();
        assert!(s.list_history(10).unwrap().is_empty());
    }

    #[test]
    fn crash_leftovers_are_closed() {
        let s = Storage::open_in_memory().unwrap();
        let p = s
            .create_profile(SshProfileInput::new("web", "web.example", "deploy"))
            .unwrap();
        s.history_start(&p, HistoryStatus::Connected, None).unwrap();
        s.history_close_dangling().unwrap();
        assert_eq!(
            s.list_history(1).unwrap()[0].status,
            HistoryStatus::Disconnected
        );
    }
}
