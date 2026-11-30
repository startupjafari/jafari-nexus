//! Parser for OpenSSH `known_hosts` files (import only — we never write them).

use serde::Serialize;
use ts_rs::TS;

use crate::ServerKey;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ImportStats {
    pub entries: usize,
    /// `|1|…` hashed host names cannot be listed by name.
    pub skipped_hashed: usize,
    /// Wildcards / negations (`*`, `?`, `!`) — patterns, not hosts.
    pub skipped_patterns: usize,
    /// `@cert-authority` / `@revoked` lines (out of scope for v1).
    pub skipped_markers: usize,
    pub invalid: usize,
}

/// Parses known_hosts text into `(host, port, key)` triples.
pub fn parse(text: &str) -> (Vec<(String, u16, ServerKey)>, ImportStats) {
    let mut out = Vec::new();
    let mut stats = ImportStats::default();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('@') {
            stats.skipped_markers += 1;
            continue;
        }
        let mut parts = line.split_whitespace();
        let (Some(hosts), Some(_kind), Some(b64)) = (parts.next(), parts.next(), parts.next())
        else {
            stats.invalid += 1;
            continue;
        };
        let key = match russh::keys::parse_public_key_base64(b64) {
            Ok(k) => ServerKey::from_public_key(&k),
            Err(_) => {
                stats.invalid += 1;
                continue;
            }
        };
        for host in hosts.split(',') {
            if host.starts_with("|1|") {
                stats.skipped_hashed += 1;
                continue;
            }
            if host.contains(['*', '?', '!']) {
                stats.skipped_patterns += 1;
                continue;
            }
            let (name, port) = match host.strip_prefix('[').and_then(|h| h.split_once("]:")) {
                Some((name, port)) => match port.parse::<u16>() {
                    Ok(p) if p > 0 => (name, p),
                    _ => {
                        stats.invalid += 1;
                        continue;
                    }
                },
                None => (host, 22),
            };
            if name.is_empty() {
                stats.invalid += 1;
                continue;
            }
            out.push((name.to_ascii_lowercase(), port, key.clone()));
            stats.entries += 1;
        }
    }
    (out, stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Real ed25519 public key (test vector, not tied to any host).
    const KEY: &str = "AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

    #[test]
    fn parses_plain_bracketed_and_multi_host_lines() {
        let text = format!(
            "# comment\n\
             github.com ssh-ed25519 {KEY}\n\
             [db.internal]:2222,10.0.0.7 ssh-ed25519 {KEY} root@db\n\
             |1|abc=|def= ssh-ed25519 {KEY}\n\
             *.example.com ssh-ed25519 {KEY}\n\
             @cert-authority *.corp ssh-ed25519 {KEY}\n\
             broken-line\n\
             host ssh-ed25519 not-base64!!\n"
        );
        let (entries, stats) = parse(&text);
        let hosts: Vec<_> = entries.iter().map(|(h, p, _)| format!("{h}:{p}")).collect();
        assert_eq!(hosts, ["github.com:22", "db.internal:2222", "10.0.0.7:22"]);
        assert_eq!(entries[0].2.algorithm, "ssh-ed25519");
        assert!(entries[0].2.fingerprint.starts_with("SHA256:"));
        assert!(entries[0].2.public_key.starts_with("ssh-ed25519 AAAA"));
        assert_eq!(
            stats,
            ImportStats {
                entries: 3,
                skipped_hashed: 1,
                skipped_patterns: 1,
                skipped_markers: 1,
                invalid: 2,
            }
        );
    }
}
