//! Saved SSH tunnel profiles (spec §2 item 10).

use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::profiles::validate_host;
use crate::util::{clean_name, new_id, now_ms};
use crate::{Storage, StorageError, StorageResult};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TunnelType {
    /// Local port → (via server) target.
    Local,
    /// Server port → (back to us) local target.
    Remote,
    /// Local SOCKS5 proxy.
    Dynamic,
}

impl TunnelType {
    fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Remote => "remote",
            Self::Dynamic => "dynamic",
        }
    }

    fn parse(s: &str) -> rusqlite::Result<Self> {
        match s {
            "local" => Ok(Self::Local),
            "remote" => Ok(Self::Remote),
            "dynamic" => Ok(Self::Dynamic),
            o => Err(rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                format!("unknown tunnel kind {o}").into(),
            )),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TunnelProfile {
    pub id: String,
    pub name: String,
    pub profile_id: String,
    pub kind: TunnelType,
    pub bind_host: String,
    pub bind_port: u16,
    pub target_host: String,
    pub target_port: u16,
    /// Start when the app starts (needs a saved password, agent or key).
    pub auto_start: bool,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TunnelInput {
    pub name: String,
    pub profile_id: String,
    pub kind: TunnelType,
    pub bind_host: String,
    pub bind_port: u16,
    #[serde(default)]
    pub target_host: String,
    #[serde(default)]
    pub target_port: u16,
    #[serde(default)]
    pub auto_start: bool,
}

impl TunnelInput {
    fn validate(mut self) -> StorageResult<Self> {
        self.name = clean_name("name", &self.name, 100)?;
        self.bind_host = validate_host(&self.bind_host)
            .map_err(|_| StorageError::invalid("bindHost", "not a valid address"))?;
        // Local listeners get a port the user can connect to; a remote
        // forward may ask the server to pick one (0).
        if self.kind != TunnelType::Remote && self.bind_port == 0 {
            return Err(StorageError::invalid("bindPort", "must be 1..=65535"));
        }
        if self.kind == TunnelType::Dynamic {
            self.target_host.clear();
            self.target_port = 0;
        } else {
            self.target_host = validate_host(&self.target_host)
                .map_err(|_| StorageError::invalid("targetHost", "not a valid host"))?;
            if self.target_port == 0 {
                return Err(StorageError::invalid("targetPort", "must be 1..=65535"));
            }
        }
        Ok(self)
    }
}

/// Listening on something other than loopback exposes the tunnel to the network.
pub fn is_loopback(host: &str) -> bool {
    host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<TunnelProfile> {
    let kind: String = r.get("kind")?;
    Ok(TunnelProfile {
        id: r.get("id")?,
        name: r.get("name")?,
        profile_id: r.get("profile_id")?,
        kind: TunnelType::parse(&kind)?,
        bind_host: r.get("bind_host")?,
        bind_port: r.get("bind_port")?,
        target_host: r.get("target_host")?,
        target_port: r.get("target_port")?,
        auto_start: r.get("auto_start")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

fn not_found(id: &str) -> StorageError {
    StorageError::NotFound {
        entity: "tunnel",
        id: id.to_owned(),
    }
}

impl Storage {
    pub fn list_tunnels(&self) -> StorageResult<Vec<TunnelProfile>> {
        let conn = self.conn();
        let mut st = conn.prepare_cached("SELECT * FROM tunnels ORDER BY name COLLATE NOCASE")?;
        let rows = st.query_map([], from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn get_tunnel(&self, id: &str) -> StorageResult<TunnelProfile> {
        self.conn()
            .query_row("SELECT * FROM tunnels WHERE id = ?1", [id], from_row)
            .optional()?
            .ok_or_else(|| not_found(id))
    }

    pub fn create_tunnel(&self, input: TunnelInput) -> StorageResult<TunnelProfile> {
        let i = input.validate()?;
        self.get_profile(&i.profile_id)
            .map_err(|_| StorageError::invalid("profileId", "SSH profile does not exist"))?;
        let id = new_id();
        self.conn().execute(
            "INSERT INTO tunnels (id, name, profile_id, kind, bind_host, bind_port, target_host, target_port, auto_start, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
            params![id, i.name, i.profile_id, i.kind.as_str(), i.bind_host, i.bind_port, i.target_host, i.target_port, i.auto_start, now_ms()],
        )?;
        self.get_tunnel(&id)
    }

    pub fn update_tunnel(&self, id: &str, input: TunnelInput) -> StorageResult<TunnelProfile> {
        let i = input.validate()?;
        self.get_profile(&i.profile_id)
            .map_err(|_| StorageError::invalid("profileId", "SSH profile does not exist"))?;
        let n = self.conn().execute(
            "UPDATE tunnels SET name = ?2, profile_id = ?3, kind = ?4, bind_host = ?5, bind_port = ?6,
                target_host = ?7, target_port = ?8, auto_start = ?9, updated_at = ?10 WHERE id = ?1",
            params![id, i.name, i.profile_id, i.kind.as_str(), i.bind_host, i.bind_port, i.target_host, i.target_port, i.auto_start, now_ms()],
        )?;
        if n == 0 {
            return Err(not_found(id));
        }
        self.get_tunnel(id)
    }

    pub fn delete_tunnel(&self, id: &str) -> StorageResult<()> {
        if self
            .conn()
            .execute("DELETE FROM tunnels WHERE id = ?1", [id])?
            == 0
        {
            return Err(not_found(id));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SshProfileInput;

    fn input(profile: &str, kind: TunnelType) -> TunnelInput {
        TunnelInput {
            name: "db".into(),
            profile_id: profile.into(),
            kind,
            bind_host: "127.0.0.1".into(),
            bind_port: 15432,
            target_host: "db.internal".into(),
            target_port: 5432,
            auto_start: false,
        }
    }

    #[test]
    fn crud_validation_and_cascade() {
        let s = Storage::open_in_memory().unwrap();
        let p = s
            .create_profile(SshProfileInput::new("bastion", "b.example", "u"))
            .unwrap();
        let t = s.create_tunnel(input(&p.id, TunnelType::Local)).unwrap();
        assert_eq!((t.bind_port, t.target_port), (15432, 5432));
        let d = s
            .create_tunnel(TunnelInput {
                name: "socks".into(),
                ..input(&p.id, TunnelType::Dynamic)
            })
            .unwrap();
        assert_eq!(
            (d.target_host.as_str(), d.target_port),
            ("", 0),
            "dynamic has no target"
        );
        let mut r = input(&p.id, TunnelType::Remote);
        r.bind_port = 0;
        assert!(s.create_tunnel(r).is_ok(), "server may pick the port");
        for bad in [
            TunnelInput {
                bind_port: 0,
                ..input(&p.id, TunnelType::Local)
            },
            TunnelInput {
                target_port: 0,
                ..input(&p.id, TunnelType::Local)
            },
            TunnelInput {
                target_host: "-oX".into(),
                ..input(&p.id, TunnelType::Local)
            },
            TunnelInput {
                bind_host: "a b".into(),
                ..input(&p.id, TunnelType::Local)
            },
            input("missing", TunnelType::Local),
        ] {
            assert!(
                matches!(
                    s.create_tunnel(bad.clone()),
                    Err(StorageError::Invalid { .. })
                ),
                "{bad:?}"
            );
        }
        s.update_tunnel(
            &t.id,
            TunnelInput {
                bind_port: 15433,
                ..input(&p.id, TunnelType::Local)
            },
        )
        .unwrap();
        assert_eq!(s.get_tunnel(&t.id).unwrap().bind_port, 15433);
        s.delete_profile(&p.id).unwrap();
        assert!(
            s.list_tunnels().unwrap().is_empty(),
            "tunnels go with their SSH profile"
        );
    }

    #[test]
    fn loopback_detection() {
        assert!(is_loopback("127.0.0.1") && is_loopback("::1") && is_loopback("localhost"));
        assert!(!is_loopback("0.0.0.0") && !is_loopback("192.168.1.5"));
    }
}
