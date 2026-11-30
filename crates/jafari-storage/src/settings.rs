//! Application settings, stored as one validated JSON document.
//!
//! Unknown or missing fields fall back to defaults, so older and newer builds
//! can share a database without failing on settings they do not know.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::util::now_ms;
use crate::{Storage, StorageError, StorageResult};

const KEY: &str = "app.settings";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Theme {
    #[default]
    Dark,
    Light,
    System,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct Settings {
    pub theme: Theme,
}

impl Default for Settings {
    fn default() -> Self {
        Self { theme: Theme::Dark }
    }
}

impl Settings {
    pub fn validate(&self) -> StorageResult<()> {
        Ok(())
    }
}

impl Storage {
    pub fn load_settings(&self) -> StorageResult<Settings> {
        let raw: Option<String> = self
            .conn()
            .query_row("SELECT value FROM settings WHERE key = ?1", [KEY], |r| {
                r.get(0)
            })
            .optional()?;
        match raw {
            None => Ok(Settings::default()),
            Some(json) => match serde_json::from_str::<Settings>(&json) {
                Ok(s) if s.validate().is_ok() => Ok(s),
                // A hand-edited or damaged row must not brick the app.
                Ok(_) | Err(_) => {
                    tracing::warn!("stored settings are invalid; using defaults");
                    Ok(Settings::default())
                }
            },
        }
    }

    pub fn save_settings(&self, settings: &Settings) -> StorageResult<Settings> {
        settings.validate()?;
        let json = serde_json::to_string(settings)
            .map_err(|e| StorageError::Corrupt(format!("cannot serialise settings: {e}")))?;
        self.conn().execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![KEY, json, now_ms()],
        )?;
        self.load_settings()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_then_round_trip() {
        let s = Storage::open_in_memory().unwrap();
        assert_eq!(s.load_settings().unwrap(), Settings::default());
        let saved = s
            .save_settings(&Settings {
                theme: Theme::Light,
            })
            .unwrap();
        assert_eq!(saved.theme, Theme::Light);
        assert_eq!(s.load_settings().unwrap().theme, Theme::Light);
    }

    #[test]
    fn damaged_row_falls_back_to_defaults() {
        let s = Storage::open_in_memory().unwrap();
        s.conn()
            .execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, '{not json', 0)",
                [KEY],
            )
            .unwrap();
        assert_eq!(s.load_settings().unwrap(), Settings::default());
    }

    #[test]
    fn unknown_fields_are_ignored() {
        let s = Storage::open_in_memory().unwrap();
        s.conn()
            .execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, 0)",
                params![KEY, r#"{"theme":"light","fromTheFuture":true}"#],
            )
            .unwrap();
        assert_eq!(s.load_settings().unwrap().theme, Theme::Light);
    }
}
