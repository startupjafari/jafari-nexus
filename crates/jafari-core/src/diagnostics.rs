//! Diagnostics (spec §2 item 26, threat model T7/T22): connection probes for
//! a saved profile and a text report the user can read before exporting.
//!
//! The report never contains secrets: it is built from data that holds none
//! (secrets live in the keychain/vault and are never read here), and the
//! application log tail is scrubbed anyway. With `mask` on, host names, IP
//! addresses, user names, profile names and the home directory are replaced
//! by stable placeholders (`host-1`, `user-1`, …).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use jafari_ssh::probe::ProbeReport;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::hostkeys::StorageVerifier;
use crate::{Core, CoreError, CoreResult};

/// Probe of a profile: the jump host (if any) and the target. A target
/// behind a jump host is usually unreachable directly, so only the jump
/// host is probed in that case.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ProfileProbe {
    pub profile_id: String,
    pub jump: Option<ProbeReport>,
    pub target: Option<ProbeReport>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct ReportOptions {
    /// Replace hosts, addresses, user and profile names with placeholders.
    pub mask: bool,
}

/// Lines of the newest application log included in the report.
pub const LOG_TAIL_LINES: usize = 300;
/// Longest line kept from the log.
const LOG_LINE_MAX: usize = 2000;

impl Core {
    pub async fn probe_profile(&self, id: String) -> CoreResult<ProfileProbe> {
        let storage = self.storage().clone();
        let (profile, jump) = tokio::task::spawn_blocking(move || -> CoreResult<_> {
            let p = storage.get_profile(&id)?;
            let j = match &p.jump_profile_id {
                Some(j) => Some(storage.get_profile(j)?),
                None => None,
            };
            Ok((p, j))
        })
        .await??;
        let verifier = Arc::new(StorageVerifier(self.storage().clone()));
        let opts = |secs: u32| jafari_ssh::Options {
            connect_timeout: Duration::from_secs(u64::from(secs.clamp(1, 120))),
            keepalive_interval: None,
            keepalive_max: 0,
        };
        let probe = |p: &jafari_storage::SshProfile| {
            let verifier = verifier.clone();
            let (host, port, user, o) = (
                p.host.clone(),
                p.port,
                p.username.clone(),
                opts(p.connect_timeout_secs),
            );
            async move { jafari_ssh::probe::probe(&host, port, &user, &o, verifier).await }
        };
        let (jump_report, target_report) = match &jump {
            Some(j) => (Some(probe(j).await), None),
            None => (None, Some(probe(&profile).await)),
        };
        tracing::info!(
            profile = %profile.id,
            ok = jump_report.as_ref().or(target_report.as_ref()).is_some_and(ProbeReport::ok),
            "connection probe"
        );
        Ok(ProfileProbe {
            profile_id: profile.id,
            jump: jump_report,
            target: target_report,
        })
    }

    /// The report as the user will see it (and export it).
    pub async fn diagnostic_report(&self, opts: ReportOptions) -> CoreResult<String> {
        let info = self.app_info().await?;
        let storage = self.storage().clone();
        let data = tokio::task::spawn_blocking(move || -> CoreResult<_> {
            Ok((
                storage.list_profiles()?,
                storage.list_known_hosts()?,
                storage.list_tunnels()?,
                storage.list_snippets()?.len(),
                storage.list_workspaces()?.len(),
                storage.list_groups()?.len(),
                storage.load_settings()?,
            ))
        })
        .await??;
        let (profiles, known, tunnels, snippets, workspaces, groups, settings) = data;
        let secrets = self.secret_status();
        let sessions = self.sessions().list();
        let statuses = self.tunnels().statuses();

        let mut r = String::new();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs() as i64);
        let line = |r: &mut String, k: &str, v: &str| r.push_str(&format!("{k:<22} {v}\n"));
        r.push_str("# Jafari Terminal diagnostic report\n\n");
        line(&mut r, "generated (UTC)", &crate::session::log::stamp(now));
        line(&mut r, "masked", if opts.mask { "yes" } else { "no" });
        r.push_str("\n## Build\n");
        line(
            &mut r,
            "version",
            &format!(
                "{}{}",
                info.version,
                if info.debug_build { " (debug)" } else { "" }
            ),
        );
        line(&mut r, "platform", &format!("{} / {}", info.os, info.arch));
        line(
            &mut r,
            "sqlite",
            &format!("{}, schema v{}", info.sqlite_version, info.schema_version),
        );
        line(
            &mut r,
            "portable",
            if self.paths().portable { "yes" } else { "no" },
        );
        line(&mut r, "data dir", &info.data_dir);
        line(&mut r, "log dir", &info.log_dir);

        r.push_str("\n## Secrets (status only)\n");
        line(
            &mut r,
            "keychain",
            &match (&secrets.keychain_available, &secrets.keychain_error) {
                (true, _) => "available".to_owned(),
                (false, Some(e)) => format!("unavailable: {e}"),
                (false, None) => "disabled".to_owned(),
            },
        );
        line(
            &mut r,
            "vault",
            match (secrets.vault_exists, secrets.vault_unlocked) {
                (false, _) => "none",
                (true, true) => "unlocked",
                (true, false) => "locked",
            },
        );

        r.push_str("\n## Data\n");
        line(&mut r, "profiles", &profiles.len().to_string());
        line(&mut r, "groups", &groups.to_string());
        line(&mut r, "known hosts", &known.len().to_string());
        line(&mut r, "tunnels", &tunnels.len().to_string());
        line(&mut r, "snippets", &snippets.to_string());
        line(&mut r, "workspaces", &workspaces.to_string());

        r.push_str("\n## Settings\n");
        line(
            &mut r,
            "scrollback",
            &settings.terminal.scrollback.to_string(),
        );
        line(
            &mut r,
            "session logs",
            if settings.session_logging.auto_log {
                "automatic"
            } else {
                "manual"
            },
        );
        line(
            &mut r,
            "custom hotkeys",
            &settings.keybindings.len().to_string(),
        );

        r.push_str(&format!("\n## Sessions ({})\n", sessions.len()));
        for s in &sessions {
            let what = match &s.kind {
                crate::SessionKind::Local { shell_name, .. } => format!("local {shell_name}"),
                crate::SessionKind::Ssh {
                    host,
                    port,
                    username,
                    via_jump,
                    ..
                } => format!(
                    "ssh {username}@{host}:{port}{}",
                    if *via_jump { " via jump" } else { "" }
                ),
            };
            let err = s.error.as_ref().map(|e| format!(" [{}]", e.code));
            r.push_str(&format!(
                "- {what}: {:?}{}\n",
                s.state,
                err.unwrap_or_default()
            ));
        }

        r.push_str(&format!("\n## Tunnels ({})\n", tunnels.len()));
        for t in &tunnels {
            let st = statuses.iter().find(|s| s.id == t.id);
            let state = st.map_or("stopped".to_owned(), |s| format!("{:?}", s.state));
            let err = st
                .and_then(|s| s.error.as_ref())
                .map(|e| format!(" [{}]", e.code))
                .unwrap_or_default();
            r.push_str(&format!(
                "- {} {:?} {}:{} -> {}:{}: {state}{err}\n",
                t.name, t.kind, t.bind_host, t.bind_port, t.target_host, t.target_port
            ));
        }

        r.push_str(&format!(
            "\n## Application log (last {LOG_TAIL_LINES} lines)\n```\n"
        ));
        for l in log_tail(&self.paths().log_dir, LOG_TAIL_LINES) {
            r.push_str(&l);
            r.push('\n');
        }
        r.push_str("```\n");

        let mut text = scrub(&r);
        if opts.mask {
            let mut m = Masker::default();
            for p in &profiles {
                m.add("profile", &p.name);
                m.add("host", &p.host);
                m.add("user", &p.username);
                if !p.key_path.is_empty() {
                    m.add("key", &p.key_path);
                }
            }
            for k in &known {
                m.add("host", &k.host);
            }
            for t in &tunnels {
                m.add("tunnel", &t.name);
                m.add("host", &t.target_host);
            }
            if let Some(home) = directories::BaseDirs::new().map(|b| b.home_dir().to_owned()) {
                m.home = Some(home.display().to_string());
            }
            text = m.apply(&text);
        }
        Ok(text)
    }

    /// Writes the report into an existing absolute directory.
    pub async fn export_diagnostic_report(
        &self,
        dest_dir: PathBuf,
        opts: ReportOptions,
    ) -> CoreResult<String> {
        if !dest_dir.is_absolute() || !dest_dir.is_dir() {
            return Err(CoreError::invalid(
                "destDir",
                "must be an existing absolute directory",
            ));
        }
        let text = self.diagnostic_report(opts).await?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs() as i64);
        let dest = dest_dir.join(format!(
            "jafari-terminal-diagnostics-{}.md",
            crate::session::log::stamp(now)
        ));
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&dest)
            .map_err(|e| CoreError::domain("diagnostics.io", format!("cannot create: {e}")))?;
        std::io::Write::write_all(&mut f, text.as_bytes())
            .map_err(|e| CoreError::domain("diagnostics.io", format!("cannot write: {e}")))?;
        Ok(dest.display().to_string())
    }
}

/// Last `n` lines of the newest `jafari-terminal.*.log` file.
fn log_tail(dir: &Path, n: usize) -> Vec<String> {
    let newest = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            name.starts_with("jafari-terminal") && name.ends_with(".log")
        })
        .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
    let Some(file) = newest else {
        return vec!["(no application log)".into()];
    };
    let text = match std::fs::read(file.path()) {
        Ok(b) => String::from_utf8_lossy(&b).into_owned(),
        Err(e) => return vec![format!("(cannot read the log: {e})")],
    };
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..]
        .iter()
        .map(|l| l.chars().take(LOG_LINE_MAX).collect())
        .collect()
}

/// Words after which a value is treated as secret.
const SECRET_KEYS: &[&str] = &[
    "password",
    "passphrase",
    "passwd",
    "secret",
    "token",
    "master",
    "authorization",
    "private_key",
    "privatekey",
];

/// Removes anything that looks like a credential: values after secret-ish
/// keys (`password=…`, `"token": "…"`, `token: String("…")`) and PEM/OpenSSH
/// private key blocks.
pub fn scrub(text: &str) -> String {
    let text = scrub_pem(text);
    let lower = text.to_ascii_lowercase();
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        let hit = SECRET_KEYS
            .iter()
            .find(|k| lower[i..].starts_with(*k) && !word_char_before(bytes, i));
        let Some(key) = hit else {
            let ch = text[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            i += ch.len_utf8();
            continue;
        };
        // Key (and the rest of an identifier such as `password_saved`).
        let mut j = i + key.len();
        while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
            j += 1;
        }
        out.push_str(&text[i..j]);
        // Separator: quotes (also escaped ones, as in JSON inside a JSON
        // string: `\"password\":\"…\"`), spaces, then `=` or `:`.
        let mut k = j;
        while k < bytes.len() && matches!(bytes[k], b'"' | b'\'' | b'\\' | b' ' | b'\t') {
            k += 1;
        }
        if k >= bytes.len() || !matches!(bytes[k], b'=' | b':') {
            i = j;
            continue;
        }
        k += 1;
        while k < bytes.len() && matches!(bytes[k], b' ' | b'\t') {
            k += 1;
        }
        // Booleans and numbers (`password_saved: true`) are not secrets.
        let rest = &lower[k..];
        if ["true", "false", "none", "null", "some(true)", "some(false)"]
            .iter()
            .any(|w| rest.starts_with(w))
        {
            i = j;
            continue;
        }
        // Value: optional wrapper like `String(` / `Some(`, optional quote.
        for wrapper in ["some(", "string("] {
            if lower[k..].starts_with(wrapper) {
                k += wrapper.len();
            }
        }
        let is_quote = |b: Option<&u8>| matches!(b, Some(b'"' | b'\''));
        // `\"value\"`: the value's quotes are themselves escaped.
        let escaped = bytes.get(k) == Some(&b'\\') && is_quote(bytes.get(k + 1));
        if escaped {
            k += 1;
        }
        let quote = bytes.get(k).copied().filter(|b| *b == b'"' || *b == b'\'');
        if quote.is_some() {
            k += 1;
        }
        out.push_str(&text[j..k]);
        let mut end = k;
        while end < bytes.len() {
            let b = bytes[end];
            match quote {
                // Ends at `\"`; nothing inside is skipped as an escape.
                Some(q) if escaped => {
                    if b == b'\n' || (b == b'\\' && bytes.get(end + 1) == Some(&q)) {
                        break;
                    }
                }
                Some(q) => {
                    if b == q || b == b'\n' {
                        break;
                    }
                    // An escaped quote inside the value does not end it.
                    if b == b'\\' && end + 1 < bytes.len() && bytes[end + 1] != b'\n' {
                        end += 1;
                    }
                }
                None => {
                    if b.is_ascii_whitespace() || matches!(b, b',' | b'}' | b')' | b';' | b'&') {
                        break;
                    }
                }
            }
            end += 1;
        }
        // `Authorization: Bearer <token>`: the scheme is followed by the secret.
        if quote.is_none() && matches!(&lower[k..end], "bearer" | "basic") {
            while end < bytes.len() && bytes[end] == b' ' {
                end += 1;
            }
            while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
                end += 1;
            }
        }
        if end > k {
            out.push_str("***");
        }
        // Keep the wrappers' closing characters out: continue after value.
        i = end;
    }
    out
}

fn word_char_before(bytes: &[u8], i: usize) -> bool {
    i > 0 && (bytes[i - 1].is_ascii_alphanumeric())
}

fn scrub_pem(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("-----BEGIN ") {
        let header_end = rest[start..]
            .find("-----\n")
            .or(rest[start + 11..].find("-----").map(|p| p + 11));
        let is_private = rest[start..]
            .lines()
            .next()
            .is_some_and(|l| l.contains("PRIVATE KEY"));
        out.push_str(&rest[..start]);
        if !is_private || header_end.is_none() {
            out.push_str("-----BEGIN ");
            rest = &rest[start + 11..];
            continue;
        }
        match rest[start..].find("-----END ") {
            Some(e) => {
                let after = &rest[start + e + 9..];
                let close = after.find("-----").map_or(after.len(), |p| p + 5);
                out.push_str("[private key removed]");
                rest = &after[close..];
            }
            None => {
                out.push_str("[private key removed]");
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// Replaces identifying strings with stable placeholders.
#[derive(Default)]
struct Masker {
    /// (needle, placeholder), longest first when applied.
    pairs: Vec<(String, String)>,
    counters: std::collections::HashMap<&'static str, usize>,
    home: Option<String>,
}

impl Masker {
    fn add(&mut self, kind: &'static str, value: &str) {
        let value = value.trim();
        // Too short to be identifying, and would mangle ordinary words.
        if value.chars().count() < 3 || self.pairs.iter().any(|(v, _)| v == value) {
            return;
        }
        let n = self.counters.entry(kind).or_default();
        *n += 1;
        self.pairs.push((value.to_owned(), format!("{kind}-{n}")));
    }

    fn apply(&self, text: &str) -> String {
        let mut text = text.to_owned();
        if let Some(home) = &self.home
            && home.len() > 1
        {
            text = text.replace(home.as_str(), "~");
        }
        let mut pairs = self.pairs.clone();
        pairs.sort_by_key(|(v, _)| std::cmp::Reverse(v.len()));
        for (v, p) in &pairs {
            text = text.replace(v.as_str(), p);
        }
        mask_ipv4(&text)
    }
}

/// `192.168.1.10` → `ip-1` (same address → same placeholder). Loopback stays.
fn mask_ipv4(text: &str) -> String {
    let mut seen: Vec<String> = Vec::new();
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() && (i == 0 || !is_addr_char(bytes[i - 1])) {
            let mut j = i;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                j += 1;
            }
            let cand = text[i..j].trim_end_matches('.');
            let end = i + cand.len();
            let followed_ok = end >= bytes.len() || !is_addr_char(bytes[end]);
            if followed_ok
                && let Ok(ip) = cand.parse::<std::net::Ipv4Addr>()
                && !ip.is_loopback()
                && !ip.is_unspecified()
            {
                let n = match seen.iter().position(|s| s == cand) {
                    Some(p) => p + 1,
                    None => {
                        seen.push(cand.to_owned());
                        seen.len()
                    }
                };
                out.push_str(&format!("ip-{n}"));
                i = end;
                continue;
            }
            out.push_str(&text[i..j]);
            i = j;
            continue;
        }
        let ch = text[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn is_addr_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'.'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_secret_values_in_common_shapes() {
        let cases = [
            ("password=Hunter2 next", "password=*** next"),
            ("\"password\": \"Hunter 2\", x", "\"password\": \"***\", x"),
            ("token: String(\"ab-12\") }", "token: String(\"***\") }"),
            ("Authorization: Bearer abc.def x", "Authorization: *** x"),
            ("master_password = s3cr3t;", "master_password = ***;"),
            ("password_saved: true", "password_saved: true"),
            ("passwords are never logged", "passwords are never logged"),
            ("a password is required", "a password is required"),
            (
                "jump_passphrase: Some(\"x\")",
                "jump_passphrase: Some(\"***\")",
            ),
            // JSON inside a JSON string (a logged request body).
            (
                r#"{"body":"{\"password\":\"Hunter 2\",\"user\":\"u\"}"}"#,
                r#"{"body":"{\"password\":\"***\",\"user\":\"u\"}"}"#,
            ),
            (r#""password": "Hun\"ter2", x"#, r#""password": "***", x"#),
        ];
        for (input, want) in cases {
            let got = scrub(input);
            assert!(!got.contains("Hunter"), "{got}");
            assert_eq!(got, want, "input {input:?}");
        }
    }

    #[test]
    fn removes_private_key_blocks() {
        let pem = "before\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\nAAAA\n-----END OPENSSH PRIVATE KEY-----\nafter -----BEGIN PUBLIC KEY----- stays";
        let got = scrub(pem);
        assert!(!got.contains("b3BlbnNzaC1rZXk"), "{got}");
        assert!(
            got.contains("before\n[private key removed]\nafter"),
            "{got}"
        );
        assert!(got.contains("BEGIN PUBLIC KEY"), "{got}");
        // Unterminated block: everything after the header goes.
        let got = scrub("x -----BEGIN RSA PRIVATE KEY-----\nMIIE");
        assert_eq!(got, "x [private key removed]");
    }

    #[test]
    fn masks_identifiers_and_addresses() {
        let mut m = Masker::default();
        m.add("host", "db.internal.example");
        m.add("host", "db"); // too short, ignored
        m.add("user", "deploy");
        m.home = Some("/home/alice".into());
        let got = m.apply(
            "ssh deploy@db.internal.example:22 from 10.0.0.5 and 10.0.0.5, 10.0.0.6; \
             127.0.0.1 v1.2.3.4.5 /home/alice/.ssh/id",
        );
        assert_eq!(
            got,
            "ssh user-1@host-1:22 from ip-1 and ip-1, ip-2; 127.0.0.1 v1.2.3.4.5 ~/.ssh/id"
        );
    }
}
