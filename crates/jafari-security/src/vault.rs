//! Encrypted vault file: Argon2id(master password) → 256-bit key →
//! XChaCha20-Poly1305 over a JSON map of secrets. The header (format,
//! version, KDF parameters) is authenticated as associated data, so it cannot
//! be swapped for weaker parameters without detection.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::{SecretString, SecurityError, SecurityResult};

const FORMAT: &str = "jafari-terminal-vault";
const VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KdfParams {
    /// Memory in KiB.
    pub m_kib: u32,
    pub t: u32,
    pub p: u32,
}

impl Default for KdfParams {
    /// 64 MiB, 3 passes, 1 lane (above the OWASP minimum for Argon2id).
    fn default() -> Self {
        Self {
            m_kib: 64 * 1024,
            t: 3,
            p: 1,
        }
    }
}

impl KdfParams {
    /// Cheap parameters so unit tests stay fast. Never use outside tests.
    pub fn insecure_fast_for_tests() -> Self {
        Self {
            m_kib: 64,
            t: 1,
            p: 1,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Header {
    format: String,
    version: u32,
    kdf: String,
    kdf_params: KdfParams,
    salt: String,
}

#[derive(Serialize, Deserialize)]
struct File {
    header: Header,
    nonce: String,
    ciphertext: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Plain {
    secrets: BTreeMap<String, String>,
}

impl Drop for Plain {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        for v in self.secrets.values_mut() {
            v.zeroize();
        }
    }
}

struct Unlocked {
    key: Zeroizing<[u8; 32]>,
    header: Header,
    plain: Plain,
}

pub(crate) struct Vault {
    path: PathBuf,
    kdf: KdfParams,
    unlocked: Option<Unlocked>,
}

impl std::fmt::Debug for Vault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Vault")
            .field("path", &self.path)
            .field("unlocked", &self.unlocked.is_some())
            .finish()
    }
}

fn random<const N: usize>() -> SecurityResult<[u8; N]> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| SecurityError::Io(std::io::Error::other(e.to_string())))?;
    Ok(b)
}

fn derive(master: &SecretString, salt: &[u8], p: KdfParams) -> SecurityResult<Zeroizing<[u8; 32]>> {
    let params = argon2::Params::new(p.m_kib, p.t, p.p, Some(32))
        .map_err(|e| SecurityError::VaultCorrupt(format!("bad KDF parameters: {e}")))?;
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon
        .hash_password_into(master.expose().as_bytes(), salt, key.as_mut())
        .map_err(|e| SecurityError::VaultCorrupt(format!("key derivation failed: {e}")))?;
    Ok(key)
}

fn aad(header: &Header) -> SecurityResult<Vec<u8>> {
    serde_json::to_vec(header).map_err(|e| SecurityError::VaultCorrupt(e.to_string()))
}

impl Vault {
    pub(crate) fn new(path: PathBuf, kdf: KdfParams) -> Self {
        Self {
            path,
            kdf,
            unlocked: None,
        }
    }

    pub(crate) fn exists(&self) -> bool {
        self.path.is_file()
    }

    pub(crate) fn is_unlocked(&self) -> bool {
        self.unlocked.is_some()
    }

    pub(crate) fn create(&mut self, master: &SecretString) -> SecurityResult<()> {
        if self.exists() {
            return Err(SecurityError::VaultExists);
        }
        let salt = random::<16>()?;
        let header = Header {
            format: FORMAT.into(),
            version: VERSION,
            kdf: "argon2id".into(),
            kdf_params: self.kdf,
            salt: B64.encode(salt),
        };
        let key = derive(master, &salt, self.kdf)?;
        self.unlocked = Some(Unlocked {
            key,
            header,
            plain: Plain::default(),
        });
        self.persist()
    }

    pub(crate) fn unlock(&mut self, master: &SecretString) -> SecurityResult<()> {
        if !self.exists() {
            return Err(SecurityError::VaultMissing);
        }
        let raw = std::fs::read(&self.path)?;
        let file: File = serde_json::from_slice(&raw)
            .map_err(|e| SecurityError::VaultCorrupt(format!("unreadable: {e}")))?;
        let h = &file.header;
        if h.format != FORMAT || h.version != VERSION || h.kdf != "argon2id" {
            return Err(SecurityError::VaultCorrupt("unsupported format".into()));
        }
        // Refuse parameters far below our minimum (downgrade by file swap).
        if h.kdf_params.m_kib < KdfParams::insecure_fast_for_tests().m_kib || h.kdf_params.t == 0 {
            return Err(SecurityError::VaultCorrupt(
                "KDF parameters too weak".into(),
            ));
        }
        let salt = B64
            .decode(&h.salt)
            .map_err(|_| SecurityError::VaultCorrupt("bad salt".into()))?;
        let nonce = B64
            .decode(&file.nonce)
            .map_err(|_| SecurityError::VaultCorrupt("bad nonce".into()))?;
        let ciphertext = B64
            .decode(&file.ciphertext)
            .map_err(|_| SecurityError::VaultCorrupt("bad ciphertext".into()))?;
        let nonce = XNonce::try_from(nonce.as_slice())
            .map_err(|_| SecurityError::VaultCorrupt("bad nonce length".into()))?;
        let key = derive(master, &salt, h.kdf_params)?;
        let cipher = XChaCha20Poly1305::new_from_slice(key.as_ref())
            .map_err(|_| SecurityError::VaultCorrupt("bad key".into()))?;
        let aad = aad(h)?;
        // Authentication failure = wrong password (or tampering — indistinguishable).
        let plain = Zeroizing::new(
            cipher
                .decrypt(
                    &nonce,
                    Payload {
                        msg: &ciphertext,
                        aad: &aad,
                    },
                )
                .map_err(|_| SecurityError::WrongMasterPassword)?,
        );
        let plain: Plain = serde_json::from_slice(&plain)
            .map_err(|e| SecurityError::VaultCorrupt(format!("bad content: {e}")))?;
        self.unlocked = Some(Unlocked {
            key,
            header: file.header,
            plain,
        });
        Ok(())
    }

    pub(crate) fn lock(&mut self) {
        self.unlocked = None;
    }

    pub(crate) fn get(&self, key: &str) -> SecurityResult<Option<SecretString>> {
        let u = self.unlocked.as_ref().ok_or(SecurityError::VaultLocked)?;
        Ok(u.plain
            .secrets
            .get(key)
            .map(|v| SecretString::new(v.clone())))
    }

    pub(crate) fn insert(&mut self, key: &str, secret: &SecretString) -> SecurityResult<()> {
        let u = self.unlocked.as_mut().ok_or(SecurityError::VaultLocked)?;
        if let Some(mut old) = u
            .plain
            .secrets
            .insert(key.to_owned(), secret.expose().to_owned())
        {
            zeroize::Zeroize::zeroize(&mut old);
        }
        self.persist()
    }

    pub(crate) fn remove(&mut self, key: &str) -> SecurityResult<()> {
        let u = self.unlocked.as_mut().ok_or(SecurityError::VaultLocked)?;
        match u.plain.secrets.remove(key) {
            Some(mut old) => {
                zeroize::Zeroize::zeroize(&mut old);
                self.persist()
            }
            None => Ok(()),
        }
    }

    /// Re-encrypts everything with a fresh nonce; atomic replace, mode 0600.
    fn persist(&self) -> SecurityResult<()> {
        let u = self.unlocked.as_ref().ok_or(SecurityError::VaultLocked)?;
        let cipher = XChaCha20Poly1305::new_from_slice(u.key.as_ref())
            .map_err(|_| SecurityError::VaultCorrupt("bad key".into()))?;
        let nonce_bytes = random::<24>()?;
        let nonce = XNonce::try_from(&nonce_bytes[..])
            .map_err(|_| SecurityError::VaultCorrupt("bad nonce length".into()))?;
        let plain = Zeroizing::new(
            serde_json::to_vec(&u.plain).map_err(|e| SecurityError::VaultCorrupt(e.to_string()))?,
        );
        let aad = aad(&u.header)?;
        let ciphertext = cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: &plain,
                    aad: &aad,
                },
            )
            .map_err(|_| SecurityError::VaultCorrupt("encryption failed".into()))?;
        let file = File {
            header: Header {
                format: u.header.format.clone(),
                version: u.header.version,
                kdf: u.header.kdf.clone(),
                kdf_params: u.header.kdf_params,
                salt: u.header.salt.clone(),
            },
            nonce: B64.encode(nonce_bytes),
            ciphertext: B64.encode(ciphertext),
        };
        let json = serde_json::to_vec_pretty(&file)
            .map_err(|e| SecurityError::VaultCorrupt(e.to_string()))?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("tmp");
        {
            let mut f = open_private(&tmp)?;
            f.write_all(&json)?;
            f.sync_all()?;
        }
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }
}

#[cfg(unix)]
fn open_private(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(unix))]
fn open_private(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    // Windows: the per-user data directory already has a user-only ACL.
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault(dir: &std::path::Path) -> Vault {
        Vault::new(dir.join("vault.json"), KdfParams::insecure_fast_for_tests())
    }

    #[test]
    fn tampering_is_detected() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = vault(dir.path());
        v.create(&SecretString::new("master-password")).unwrap();
        v.insert("k", &SecretString::new("value")).unwrap();
        let path = dir.path().join("vault.json");
        let mut file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();

        // Flip one byte of ciphertext.
        let mut ct = B64.decode(file["ciphertext"].as_str().unwrap()).unwrap();
        ct[0] ^= 1;
        let mut bad = file.clone();
        bad["ciphertext"] = B64.encode(&ct).into();
        std::fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
        let mut v = vault(dir.path());
        assert!(matches!(
            v.unlock(&SecretString::new("master-password")),
            Err(SecurityError::WrongMasterPassword)
        ));

        // Swap the KDF parameters (header is authenticated as AAD).
        file["header"]["kdf_params"]["t"] = 2.into();
        std::fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
        assert!(v.unlock(&SecretString::new("master-password")).is_err());

        std::fs::write(&path, b"{not json").unwrap();
        assert!(matches!(
            v.unlock(&SecretString::new("master-password")),
            Err(SecurityError::VaultCorrupt(_))
        ));
    }

    #[test]
    fn every_save_uses_a_fresh_nonce() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = vault(dir.path());
        v.create(&SecretString::new("master-password")).unwrap();
        let path = dir.path().join("vault.json");
        let read_nonce = || -> String {
            let f: serde_json::Value =
                serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            f["nonce"].as_str().unwrap().to_owned()
        };
        let a = read_nonce();
        v.insert("k", &SecretString::new("v")).unwrap();
        let b = read_nonce();
        assert_ne!(a, b);
        assert!(
            !dir.path().join("vault.tmp").exists(),
            "temp file cleaned up by rename"
        );
    }

    #[test]
    fn default_kdf_is_strong() {
        let p = KdfParams::default();
        assert!(p.m_kib >= 19 * 1024 && p.t >= 2, "{p:?}");
    }
}
