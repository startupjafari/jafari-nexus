//! Trusted SSH host keys (ADR-0003). Our database is the source of truth;
//! `~/.ssh/known_hosts` is only imported on explicit request.

use rusqlite::{Row, params};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::util::{new_id, now_ms};
use crate::{Storage, StorageError, StorageResult};

/// A host key as presented by a server (or read from a known_hosts file).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PresentedKey {
    /// e.g. `ssh-ed25519`, `ecdsa-sha2-nistp256`, `rsa-sha2-512`/`ssh-rsa` (stored as key type).
    pub algorithm: String,
    /// OpenSSH public key line without comment: `<type> <base64>`.
    pub public_key: String,
    /// `SHA256:<base64>` — identical to `ssh-keygen -lf`.
    pub fingerprint: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct KnownHost {
    pub id: String,
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub public_key: String,
    pub fingerprint: String,
    pub source: String,
    pub comment: String,
    #[ts(type = "number")]
    pub added_at: i64,
    #[ts(type = "number | null")]
    pub last_seen_at: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "verdict", rename_all = "camelCase")]
#[ts(export)]
pub enum HostKeyVerdict {
    Trusted,
    /// No key stored for this host:port.
    Unknown,
    /// Keys exist, but none of this algorithm.
    #[serde(rename_all = "camelCase")]
    UnknownAlgorithm {
        known_fingerprints: Vec<String>,
    },
    /// A key of the same algorithm is stored and differs — possible MITM.
    #[serde(rename_all = "camelCase")]
    Changed {
        expected_fingerprint: String,
    },
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<KnownHost> {
    Ok(KnownHost {
        id: r.get("id")?,
        host: r.get("host")?,
        port: r.get("port")?,
        algorithm: r.get("algorithm")?,
        public_key: r.get("public_key")?,
        fingerprint: r.get("fingerprint")?,
        source: r.get("source")?,
        comment: r.get("comment")?,
        added_at: r.get("added_at")?,
        last_seen_at: r.get("last_seen_at")?,
    })
}

/// A host name or address as stored: what the profile connects to. Port 0 and
/// names with blanks or control characters can never be a real target.
fn validate_target(host: &str, port: u16) -> StorageResult<()> {
    if host.is_empty()
        || host.len() > 255
        || host.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(StorageError::invalid("host", "invalid host name"));
    }
    if port == 0 {
        return Err(StorageError::invalid("port", "port must be 1–65535"));
    }
    Ok(())
}

fn validate(key: &PresentedKey) -> StorageResult<()> {
    let ok_algo = !key.algorithm.is_empty()
        && key.algorithm.len() <= 64
        && key
            .algorithm
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-@.".contains(c));
    if !ok_algo {
        return Err(StorageError::invalid("algorithm", "invalid key algorithm"));
    }
    if !key.fingerprint.starts_with("SHA256:")
        || key.public_key.len() > 16 * 1024
        // `<type> <base64>`: the key line must be of the algorithm it is filed under.
        || key.public_key.split_once(' ').map(|(t, _)| t) != Some(key.algorithm.as_str())
    {
        return Err(StorageError::invalid("key", "invalid host key"));
    }
    Ok(())
}

impl Storage {
    pub fn list_known_hosts(&self) -> StorageResult<Vec<KnownHost>> {
        let conn = self.conn();
        let mut st =
            conn.prepare_cached("SELECT * FROM known_hosts ORDER BY host, port, algorithm")?;
        let rows = st.query_map([], from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Decides whether `key` is trusted for `host:port`; on `Trusted` it
    /// records when the key was last seen.
    pub fn verify_host_key(
        &self,
        host: &str,
        port: u16,
        key: &PresentedKey,
    ) -> StorageResult<HostKeyVerdict> {
        let known: Vec<KnownHost> = {
            let conn = self.conn();
            let mut st =
                conn.prepare_cached("SELECT * FROM known_hosts WHERE host = ?1 AND port = ?2")?;
            st.query_map(params![host, port], from_row)?
                .collect::<Result<_, _>>()?
        };
        if known.is_empty() {
            return Ok(HostKeyVerdict::Unknown);
        }
        match known.iter().find(|k| k.algorithm == key.algorithm) {
            Some(k) if k.public_key == key.public_key => {
                self.conn().execute(
                    "UPDATE known_hosts SET last_seen_at = ?2 WHERE id = ?1",
                    params![k.id, now_ms()],
                )?;
                Ok(HostKeyVerdict::Trusted)
            }
            Some(k) => Ok(HostKeyVerdict::Changed {
                expected_fingerprint: k.fingerprint.clone(),
            }),
            None => Ok(HostKeyVerdict::UnknownAlgorithm {
                known_fingerprints: known.into_iter().map(|k| k.fingerprint).collect(),
            }),
        }
    }

    /// Trusts a key after the user confirmed it. A *changed* key is never
    /// replaced here: the old one must be deleted explicitly first (ADR-0003).
    pub fn trust_host_key(
        &self,
        host: &str,
        port: u16,
        key: &PresentedKey,
        source: &str,
    ) -> StorageResult<KnownHost> {
        validate_target(host, port)?;
        validate(key)?;
        if !matches!(source, "user" | "imported") {
            return Err(StorageError::invalid("source", "user | imported"));
        }
        if let HostKeyVerdict::Changed { .. } = self.verify_host_key(host, port, key)? {
            return Err(StorageError::Conflict(
                "a different key of this type is trusted for this host; delete it first".into(),
            ));
        }
        let id = new_id();
        self.conn().execute(
            "INSERT INTO known_hosts (id, host, port, algorithm, public_key, fingerprint, source, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(host, port, algorithm) DO NOTHING",
            params![id, host, port, key.algorithm, key.public_key, key.fingerprint, source, now_ms()],
        )?;
        let stored = self.conn().query_row(
            "SELECT * FROM known_hosts WHERE host = ?1 AND port = ?2 AND algorithm = ?3",
            params![host, port, key.algorithm],
            from_row,
        )?;
        // Another writer stored a different key of this type in between:
        // never report that row as "the key you trusted".
        if stored.public_key != key.public_key {
            return Err(StorageError::Conflict(
                "a different key of this type is trusted for this host; delete it first".into(),
            ));
        }
        Ok(stored)
    }

    pub fn delete_known_host(&self, id: &str) -> StorageResult<()> {
        let n = self
            .conn()
            .execute("DELETE FROM known_hosts WHERE id = ?1", [id])?;
        if n == 0 {
            return Err(StorageError::NotFound {
                entity: "known host",
                id: id.to_owned(),
            });
        }
        Ok(())
    }

    /// Imports parsed known_hosts entries; existing (host, port, algorithm)
    /// rows are kept. Returns (added, already present, conflicting or
    /// malformed) — one bad line does not stop the rest of the file.
    pub fn import_known_hosts(
        &self,
        entries: &[(String, u16, PresentedKey)],
    ) -> StorageResult<(usize, usize)> {
        let mut added = 0;
        let mut skipped = 0;
        for (host, port, key) in entries {
            if validate_target(host, *port).is_err() || validate(key).is_err() {
                skipped += 1;
                continue;
            }
            let n = self.conn().execute(
                "INSERT INTO known_hosts (id, host, port, algorithm, public_key, fingerprint, source, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'imported', ?7)
                 ON CONFLICT(host, port, algorithm) DO NOTHING",
                params![new_id(), host, port, key.algorithm, key.public_key, key.fingerprint, now_ms()],
            )?;
            if n == 1 {
                added += 1;
            } else {
                skipped += 1;
            }
        }
        Ok((added, skipped))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(algo: &str, body: &str) -> PresentedKey {
        PresentedKey {
            algorithm: algo.into(),
            public_key: format!("{algo} {body}"),
            fingerprint: format!("SHA256:{body}"),
        }
    }

    #[test]
    fn verdicts_follow_adr_0003() {
        let s = Storage::open_in_memory().unwrap();
        let ed = key("ssh-ed25519", "AAAA1");
        assert_eq!(
            s.verify_host_key("srv", 22, &ed).unwrap(),
            HostKeyVerdict::Unknown
        );
        s.trust_host_key("srv", 22, &ed, "user").unwrap();
        assert_eq!(
            s.verify_host_key("srv", 22, &ed).unwrap(),
            HostKeyVerdict::Trusted
        );
        assert!(s.list_known_hosts().unwrap()[0].last_seen_at.is_some());
        // Same host, other port: independent.
        assert_eq!(
            s.verify_host_key("srv", 2222, &ed).unwrap(),
            HostKeyVerdict::Unknown
        );
        // Host names compare case-insensitively.
        assert_eq!(
            s.verify_host_key("SRV", 22, &ed).unwrap(),
            HostKeyVerdict::Trusted
        );
        let changed = key("ssh-ed25519", "BBBB2");
        assert_eq!(
            s.verify_host_key("srv", 22, &changed).unwrap(),
            HostKeyVerdict::Changed {
                expected_fingerprint: "SHA256:AAAA1".into()
            }
        );
        let ecdsa = key("ecdsa-sha2-nistp256", "CCCC3");
        assert_eq!(
            s.verify_host_key("srv", 22, &ecdsa).unwrap(),
            HostKeyVerdict::UnknownAlgorithm {
                known_fingerprints: vec!["SHA256:AAAA1".into()]
            }
        );
    }

    #[test]
    fn a_changed_key_is_never_silently_replaced() {
        let s = Storage::open_in_memory().unwrap();
        s.trust_host_key("srv", 22, &key("ssh-ed25519", "OLD"), "user")
            .unwrap();
        let err = s
            .trust_host_key("srv", 22, &key("ssh-ed25519", "NEW"), "user")
            .unwrap_err();
        assert!(matches!(err, StorageError::Conflict(_)));
        let id = s.list_known_hosts().unwrap()[0].id.clone();
        s.delete_known_host(&id).unwrap();
        s.trust_host_key("srv", 22, &key("ssh-ed25519", "NEW"), "user")
            .unwrap();
        assert_eq!(
            s.verify_host_key("srv", 22, &key("ssh-ed25519", "NEW"))
                .unwrap(),
            HostKeyVerdict::Trusted
        );
    }

    #[test]
    fn import_keeps_existing_rows() {
        let s = Storage::open_in_memory().unwrap();
        s.trust_host_key("a", 22, &key("ssh-ed25519", "MINE"), "user")
            .unwrap();
        let (added, skipped) = s
            .import_known_hosts(&[
                ("a".into(), 22, key("ssh-ed25519", "THEIRS")),
                ("b".into(), 22, key("ssh-ed25519", "B")),
                ("b".into(), 2200, key("ssh-rsa", "R")),
            ])
            .unwrap();
        assert_eq!((added, skipped), (2, 1));
        assert_eq!(
            s.verify_host_key("a", 22, &key("ssh-ed25519", "MINE"))
                .unwrap(),
            HostKeyVerdict::Trusted
        );
        assert_eq!(
            s.list_known_hosts()
                .unwrap()
                .iter()
                .filter(|k| k.source == "imported")
                .count(),
            2
        );
    }

    #[test]
    fn port_specific_entries_and_several_key_types_per_host() {
        let s = Storage::open_in_memory().unwrap();
        let ed = key("ssh-ed25519", "ED");
        let rsa = key("ssh-rsa", "RSA");
        let other_port = key("ssh-ed25519", "ED2222");
        s.trust_host_key("srv", 22, &ed, "user").unwrap();
        s.trust_host_key("srv", 22, &rsa, "user").unwrap();
        // `[srv]:2222` is its own entry, with its own key of the same type.
        s.trust_host_key("srv", 2222, &other_port, "user").unwrap();
        assert_eq!(s.list_known_hosts().unwrap().len(), 3);
        for (port, k) in [(22, &ed), (22, &rsa), (2222, &other_port)] {
            assert_eq!(
                s.verify_host_key("srv", port, k).unwrap(),
                HostKeyVerdict::Trusted
            );
        }
        // The key of port 22 is a *changed* key on port 2222, not a match.
        assert!(matches!(
            s.verify_host_key("srv", 2222, &ed).unwrap(),
            HostKeyVerdict::Changed { .. }
        ));

        // Removing one key type leaves the others; the removed type is then
        // "another algorithm" (warned), never silently trusted.
        let rsa_id = s
            .list_known_hosts()
            .unwrap()
            .into_iter()
            .find(|k| k.algorithm == "ssh-rsa")
            .unwrap()
            .id;
        s.delete_known_host(&rsa_id).unwrap();
        assert_eq!(
            s.verify_host_key("srv", 22, &ed).unwrap(),
            HostKeyVerdict::Trusted
        );
        assert_eq!(
            s.verify_host_key("srv", 22, &rsa).unwrap(),
            HostKeyVerdict::UnknownAlgorithm {
                known_fingerprints: vec!["SHA256:ED".into()]
            }
        );
        assert!(matches!(
            s.delete_known_host(&rsa_id),
            Err(StorageError::NotFound { .. })
        ));
    }

    #[test]
    fn rejects_bad_targets() {
        let s = Storage::open_in_memory().unwrap();
        let ed = key("ssh-ed25519", "ED");
        for (host, port) in [("", 22), ("a b", 22), ("a\nb", 22), ("srv", 0)] {
            assert!(
                s.trust_host_key(host, port, &ed, "user").is_err(),
                "{host:?}:{port}"
            );
            assert_eq!(
                s.import_known_hosts(&[(host.into(), port, ed.clone())])
                    .unwrap(),
                (0, 1)
            );
        }
        assert!(s.list_known_hosts().unwrap().is_empty());
    }

    #[test]
    fn rejects_malformed_keys() {
        let s = Storage::open_in_memory().unwrap();
        let mut bad = key("ssh-ed25519", "X");
        bad.fingerprint = "MD5:aa".into();
        assert!(s.trust_host_key("h", 22, &bad, "user").is_err());
        let bad = key("ssh ed25519; drop", "X");
        assert!(s.trust_host_key("h", 22, &bad, "user").is_err());
        // A key line of another type filed under ed25519.
        let mut bad = key("ssh-ed25519", "X");
        bad.public_key = "ssh-rsa X".into();
        assert!(s.trust_host_key("h", 22, &bad, "user").is_err());
    }
}
