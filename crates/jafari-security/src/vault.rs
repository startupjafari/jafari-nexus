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

    /// Parameters read from a vault file must stay within sane bounds: a
    /// swapped or damaged header must neither make the derivation trivially
    /// cheap nor ask for gigabytes of memory / hours of CPU (the header is
    /// authenticated, but the key is derived *before* that check can run).
    fn check_file_bounds(self) -> SecurityResult<()> {
        let min = Self::insecure_fast_for_tests();
        if self.m_kib < min.m_kib || self.t < min.t || self.p < min.p {
            return Err(SecurityError::VaultCorrupt(
                "KDF parameters too weak".into(),
            ));
        }
        if self.m_kib > MAX_M_KIB || self.t > MAX_T || self.p > MAX_P {
            return Err(SecurityError::VaultCorrupt(
                "KDF parameters out of range".into(),
            ));
        }
        Ok(())
    }
}

/// Upper bounds for KDF parameters accepted from a vault file: 1 GiB, 16
/// passes, 16 lanes (the defaults are 64 MiB, 3, 1).
const MAX_M_KIB: u32 = 1024 * 1024;
const MAX_T: u32 = 16;
const MAX_P: u32 = 16;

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
    // Our own work memory, wiped on drop: the last Argon2 blocks are as good
    // as the key (the crate frees its own buffer without clearing it).
    let mut memory = Zeroizing::new(vec![argon2::Block::default(); params.block_count()]);
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon
        .hash_password_into_with_memory(
            master.expose().as_bytes(),
            salt,
            key.as_mut(),
            memory.as_mut_slice(),
        )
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
        // Not on disk = no vault: never report "unlocked" for a file that
        // could not be written.
        self.persist().inspect_err(|_| self.unlocked = None)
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
        // Refuse parameters far below our minimum (downgrade by file swap)
        // or far above any sane cost (memory/CPU exhaustion).
        h.kdf_params.check_file_bounds()?;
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
        // A leftover temp file (crash, or planted with wider permissions)
        // must not lend its mode to the vault: start from a fresh file.
        match std::fs::remove_file(&tmp) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        let written = (|| -> std::io::Result<()> {
            let mut f = open_private(&tmp)?;
            f.write_all(&json)?;
            f.sync_all()?;
            drop(f);
            std::fs::rename(&tmp, &self.path)
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        written?;
        Ok(())
    }
}

#[cfg(unix)]
fn open_private(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(unix))]
fn open_private(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    // Windows: the per-user data directory already has a user-only ACL.
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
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
    fn kdf_parameters_from_the_file_are_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let mut v = vault(dir.path());
        v.create(&SecretString::new("master-password")).unwrap();
        let path = dir.path().join("vault.json");
        let good: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        // Huge memory / passes / lanes would exhaust the machine before the
        // AEAD check could reject the header: refused up front.
        for (field, value) in [
            ("m_kib", 64 * 1024 * 1024),
            ("t", 1000),
            ("p", 255),
            ("m_kib", 8),
        ] {
            let mut bad = good.clone();
            bad["header"]["kdf_params"][field] = value.into();
            std::fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
            let mut v = vault(dir.path());
            assert!(
                matches!(
                    v.unlock(&SecretString::new("master-password")),
                    Err(SecurityError::VaultCorrupt(_))
                ),
                "{field}={value}"
            );
            assert!(!v.is_unlocked());
        }
    }

    #[test]
    fn a_vault_that_cannot_be_written_is_not_unlocked() {
        let dir = tempfile::tempdir().unwrap();
        // The parent "directory" is a regular file: nothing can be created.
        let blocker = dir.path().join("file");
        std::fs::write(&blocker, b"x").unwrap();
        let mut v = Vault::new(
            blocker.join("vault.json"),
            KdfParams::insecure_fast_for_tests(),
        );
        assert!(v.create(&SecretString::new("master-password")).is_err());
        assert!(!v.is_unlocked() && !v.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_stale_temp_file_does_not_widen_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let tmp = dir.path().join("vault.tmp");
        std::fs::write(&tmp, b"leftover").unwrap();
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o644)).unwrap();
        let mut v = vault(dir.path());
        v.create(&SecretString::new("master-password")).unwrap();
        v.insert("k", &SecretString::new("v")).unwrap();
        let mode = std::fs::metadata(dir.path().join("vault.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        assert!(!tmp.exists());
    }

    #[test]
    fn default_kdf_is_strong() {
        let p = KdfParams::default();
        assert!(p.m_kib >= 19 * 1024 && p.t >= 2, "{p:?}");
    }
}
