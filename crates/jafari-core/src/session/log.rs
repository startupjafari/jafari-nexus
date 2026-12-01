//! Session logs (spec §2 item 16). Only what the session *printed* is
//! written — never keyboard input, so a password typed at a remote prompt
//! (echo off) does not reach the file. Off by default; bounded by size with
//! rotation.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use jafari_storage::SessionLogSettings;
use serde::Serialize;
use ts_rs::TS;

use crate::{CoreError, CoreResult};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct LogFileInfo {
    pub name: String,
    #[ts(type = "number")]
    pub size: u64,
    #[ts(type = "number | null")]
    pub modified: Option<i64>,
}

/// Removes ANSI/VT control sequences and normalises line ends; keeps UTF-8.
#[derive(Debug, Default)]
pub struct AnsiStripper {
    state: State,
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
enum State {
    #[default]
    Normal,
    Esc,
    Csi,
    Osc,
    OscEsc,
    /// DCS/SOS/PM/APC: skip until ST.
    Str,
    StrEsc,
    Cr,
}

impl AnsiStripper {
    pub fn feed(&mut self, input: &[u8], out: &mut Vec<u8>) {
        for &b in input {
            self.state = match self.state {
                State::Normal | State::Cr => {
                    let was_cr = self.state == State::Cr;
                    match b {
                        0x1b => State::Esc,
                        b'\r' => State::Cr,
                        b'\n' => {
                            out.push(b'\n');
                            State::Normal
                        }
                        b'\t' => {
                            out.push(b);
                            State::Normal
                        }
                        0x08 => {
                            // Backspace: drop the last visible byte of this line.
                            if out.last().is_some_and(|c| *c != b'\n') {
                                out.pop();
                            }
                            State::Normal
                        }
                        c if c < 0x20 || c == 0x7f => State::Normal,
                        c => {
                            // A lone CR (progress bars) starts the line over: keep
                            // it simple and emit a newline instead of overwriting.
                            if was_cr {
                                out.push(b'\n');
                            }
                            out.push(c);
                            State::Normal
                        }
                    }
                }
                State::Esc => match b {
                    b'[' => State::Csi,
                    b']' => State::Osc,
                    b'P' | b'X' | b'^' | b'_' => State::Str,
                    _ => State::Normal,
                },
                State::Csi => {
                    if (0x40..=0x7e).contains(&b) {
                        State::Normal
                    } else {
                        State::Csi
                    }
                }
                State::Osc => match b {
                    0x07 => State::Normal,
                    0x1b => State::OscEsc,
                    _ => State::Osc,
                },
                State::OscEsc => {
                    if b == b'\\' {
                        State::Normal
                    } else {
                        State::Osc
                    }
                }
                State::Str => {
                    if b == 0x1b {
                        State::StrEsc
                    } else {
                        State::Str
                    }
                }
                State::StrEsc => {
                    if b == b'\\' {
                        State::Normal
                    } else {
                        State::Str
                    }
                }
            };
        }
    }
}

/// Civil date from a Unix time (UTC), for file names.
pub(crate) fn stamp(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Howard Hinnant's days-from-civil inverse.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

fn safe_part(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    if cleaned.is_empty() {
        "session".into()
    } else {
        cleaned
    }
}

#[derive(Debug)]
pub struct SessionLog {
    path: PathBuf,
    file: File,
    written: u64,
    max: u64,
    keep: u32,
    strip: Option<AnsiStripper>,
    buf: Vec<u8>,
}

impl SessionLog {
    pub fn open(dir: &Path, title: &str, id: &str, cfg: &SessionLogSettings) -> CoreResult<Self> {
        std::fs::create_dir_all(dir)
            .map_err(|e| CoreError::Internal(format!("cannot create {}: {e}", dir.display())))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let name = format!(
            "{}_{}_{}.log",
            stamp(now),
            safe_part(title),
            id.chars().take(8).collect::<String>()
        );
        let path = dir.join(name);
        let file = open_private(&path)?;
        Ok(Self {
            path,
            file,
            written: 0,
            max: u64::from(cfg.max_file_mib) * 1024 * 1024,
            keep: cfg.keep_files.max(1),
            strip: cfg.strip_ansi.then(AnsiStripper::default),
            buf: Vec::new(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn write(&mut self, data: &[u8]) {
        let mut buf = std::mem::take(&mut self.buf);
        let bytes: &[u8] = match &mut self.strip {
            Some(st) => {
                buf.clear();
                st.feed(data, &mut buf);
                &buf
            }
            None => data,
        };
        if !bytes.is_empty() {
            if self.written + bytes.len() as u64 > self.max && self.written > 0 {
                self.rotate();
            }
            if self.file.write_all(bytes).is_ok() {
                self.written += bytes.len() as u64;
            }
        }
        self.buf = buf;
    }

    /// `x.log` → `x.log.1` → … → `x.log.{keep-1}` (oldest dropped).
    fn rotate(&mut self) {
        let _ = self.file.flush();
        let name = |i: u32| PathBuf::from(format!("{}.{i}", self.path.display()));
        if self.keep <= 1 {
            let _ = std::fs::remove_file(&self.path);
        } else {
            let _ = std::fs::remove_file(name(self.keep - 1));
            for i in (1..self.keep - 1).rev() {
                let _ = std::fs::rename(name(i), name(i + 1));
            }
            let _ = std::fs::rename(&self.path, name(1));
        }
        if let Ok(f) = open_private(&self.path) {
            self.file = f;
            self.written = 0;
        }
    }
}

impl Drop for SessionLog {
    fn drop(&mut self) {
        let _ = self.file.flush();
    }
}

fn open_private(path: &Path) -> CoreResult<File> {
    let mut o = OpenOptions::new();
    o.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(path)
        .map_err(|e| CoreError::Internal(format!("cannot open {}: {e}", path.display())))
}

pub fn list(dir: &Path) -> Vec<LogFileInfo> {
    let mut out: Vec<LogFileInfo> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter_map(|e| {
                    let meta = e.metadata().ok()?;
                    meta.is_file().then(|| LogFileInfo {
                        name: e.file_name().to_string_lossy().into_owned(),
                        size: meta.len(),
                        modified: meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_secs() as i64),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.name.cmp(&b.name)));
    out
}

/// A log file by name, only inside `dir` (no paths from the UI).
pub fn resolve(dir: &Path, name: &str) -> CoreResult<PathBuf> {
    jafari_sftp::paths::safe_name(name)
        .map_err(|_| CoreError::invalid("name", "not a log file name"))?;
    let p = dir.join(name);
    if !p.is_file() {
        return Err(CoreError::NotFound(format!("log not found: {name}")));
    }
    Ok(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strip(s: &[u8]) -> String {
        let mut st = AnsiStripper::default();
        let mut out = Vec::new();
        st.feed(s, &mut out);
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn strips_colours_titles_and_controls() {
        assert_eq!(strip(b"\x1b[1;31mred\x1b[0m ok\r\n"), "red ok\n");
        assert_eq!(
            strip("\x1b]0;user@host: ~\x07$ привет\r\n".as_bytes()),
            "$ привет\n"
        );
        assert_eq!(
            strip(b"\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\\n"),
            "link\n"
        );
        assert_eq!(strip(b"abc\x08\x08d\n"), "ad\n");
        assert_eq!(strip(b"10%\r20%\r100%\n"), "10%\n20%\n100%\n");
        assert_eq!(strip(b"\x1bP1$r0m\x1b\\after"), "after");
        // Split across chunks.
        let mut st = AnsiStripper::default();
        let mut out = Vec::new();
        st.feed(b"\x1b[3", &mut out);
        st.feed(b"2mgreen", &mut out);
        assert_eq!(String::from_utf8(out).unwrap(), "green");
    }

    #[test]
    fn file_names_are_dated_and_safe() {
        assert_eq!(stamp(0), "19700101-000000");
        assert_eq!(stamp(1_764_547_200), "20251201-000000");
        assert_eq!(safe_part("../../etc/passwd"), "______etc_passwd");
        assert_eq!(safe_part("Прод web-1"), "Прод_web-1");
    }

    #[test]
    fn rotates_at_the_size_limit_and_keeps_n_files() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = SessionLogSettings {
            auto_log: false,
            strip_ansi: false,
            max_file_mib: 1,
            keep_files: 3,
        };
        let mut log = SessionLog::open(dir.path(), "t", "abcdef0123", &cfg).unwrap();
        let chunk = vec![b'x'; 256 * 1024];
        for _ in 0..20 {
            log.write(&chunk); // 5 MiB in total
        }
        drop(log);
        let files = list(dir.path());
        assert_eq!(files.len(), 3, "{files:?}");
        assert!(files.iter().all(|f| f.size <= 1024 * 1024));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let p = dir.path().join(&files[0].name);
            assert_eq!(
                std::fs::metadata(p).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert!(resolve(dir.path(), "../x").is_err());
        assert!(resolve(dir.path(), &files[0].name).is_ok());
    }
}
