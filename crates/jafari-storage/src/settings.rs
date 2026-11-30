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
    pub terminal: TerminalSettings,
    /// Reopen the last tabs and panes on start (SSH panes wait for the user).
    pub restore_on_startup: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: Theme::Dark,
            terminal: TerminalSettings::default(),
            restore_on_startup: true,
        }
    }
}

/// Terminal behaviour (spec §2 items 3 and 22).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct TerminalSettings {
    pub font_size: u8,
    /// CSS font-family list; empty = the built-in monospace stack.
    pub font_family: String,
    /// Lines kept per terminal. Bounded: scrollback is the main per-tab RAM cost.
    pub scrollback: u32,
    pub cursor_blink: bool,
    /// Copy the selection to the clipboard as soon as it is made.
    pub copy_on_select: bool,
    /// Ask before pasting text that contains line breaks (it may run commands).
    pub confirm_multiline_paste: bool,
    /// Shell id for new local terminals; the system default when empty.
    pub default_shell: String,
}

pub const SCROLLBACK_MIN: u32 = 100;
pub const SCROLLBACK_MAX: u32 = 100_000;

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            font_size: 13,
            font_family: String::new(),
            scrollback: 5_000,
            cursor_blink: true,
            copy_on_select: false,
            confirm_multiline_paste: true,
            default_shell: String::new(),
        }
    }
}

impl Settings {
    pub fn validate(&self) -> StorageResult<()> {
        let t = &self.terminal;
        if !(8..=32).contains(&t.font_size) {
            return Err(StorageError::invalid("terminal.fontSize", "must be 8..=32"));
        }
        if !(SCROLLBACK_MIN..=SCROLLBACK_MAX).contains(&t.scrollback) {
            return Err(StorageError::invalid(
                "terminal.scrollback",
                format!("must be {SCROLLBACK_MIN}..={SCROLLBACK_MAX}"),
            ));
        }
        if t.font_family.chars().count() > 200
            || t.font_family
                .chars()
                .any(|c| c.is_control() || matches!(c, ';' | '{' | '}'))
        {
            return Err(StorageError::invalid(
                "terminal.fontFamily",
                "at most 200 characters, no control characters, ';' or braces",
            ));
        }
        if t.default_shell.len() > 64 || t.default_shell.chars().any(char::is_control) {
            return Err(StorageError::invalid(
                "terminal.defaultShell",
                "invalid shell id",
            ));
        }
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
                ..Settings::default()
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
    fn terminal_settings_are_validated() {
        let s = Storage::open_in_memory().unwrap();
        let mut bad = Settings::default();
        bad.terminal.scrollback = SCROLLBACK_MAX + 1;
        assert!(matches!(
            s.save_settings(&bad),
            Err(StorageError::Invalid { .. })
        ));
        let mut bad = Settings::default();
        bad.terminal.font_size = 4;
        assert!(s.save_settings(&bad).is_err());
        let mut bad = Settings::default();
        bad.terminal.font_family = "x; } body { display:none".into();
        assert!(s.save_settings(&bad).is_err(), "CSS injection rejected");
        let mut ok = Settings::default();
        ok.terminal.scrollback = 20_000;
        ok.terminal.font_family = "'JetBrains Mono', monospace".into();
        assert_eq!(s.save_settings(&ok).unwrap().terminal.scrollback, 20_000);
    }

    #[test]
    fn settings_from_an_older_build_get_terminal_defaults() {
        let s = Storage::open_in_memory().unwrap();
        s.conn()
            .execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, 0)",
                params![KEY, r#"{"theme":"light"}"#],
            )
            .unwrap();
        let loaded = s.load_settings().unwrap();
        assert_eq!(loaded.theme, Theme::Light);
        assert_eq!(loaded.terminal, TerminalSettings::default());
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
