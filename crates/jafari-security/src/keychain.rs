//! OS keychain through `keyring-core` with the native store of each OS.

use std::sync::Arc;

use keyring_core::{CredentialStore, Entry, Error};

use crate::{SecretString, SecurityError, SecurityResult};

const SERVICE: &str = "dev.jafari.terminal";

pub(crate) struct Keychain {
    store: Arc<CredentialStore>,
}

impl std::fmt::Debug for Keychain {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Keychain")
    }
}

fn platform_store() -> Result<Arc<CredentialStore>, String> {
    #[cfg(target_os = "linux")]
    {
        zbus_secret_service_keyring_store::Store::new()
            .map(|s| s as Arc<CredentialStore>)
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        apple_native_keyring_store::keychain::Store::new()
            .map(|s| s as Arc<CredentialStore>)
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "windows")]
    {
        windows_native_keyring_store::Store::new()
            .map(|s| s as Arc<CredentialStore>)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        Err("no keychain support on this OS".into())
    }
}

fn err(e: Error) -> SecurityError {
    SecurityError::Keychain(e.to_string())
}

impl Keychain {
    /// Opens the platform store and checks it actually answers.
    pub(crate) fn probe() -> Result<Self, String> {
        let store = platform_store()?;
        let entry = Entry::new_in_store(&store, SERVICE, "__jafari_terminal_probe__")
            .map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(_) | Err(Error::NoEntry) => Ok(Self { store }),
            Err(e) => Err(e.to_string()),
        }
    }

    fn entry(&self, key: &str) -> SecurityResult<Entry> {
        Entry::new_in_store(&self.store, SERVICE, key).map_err(err)
    }

    pub(crate) fn set(&self, key: &str, secret: &SecretString) -> SecurityResult<()> {
        self.entry(key)?.set_password(secret.expose()).map_err(err)
    }

    pub(crate) fn get(&self, key: &str) -> SecurityResult<Option<SecretString>> {
        match self.entry(key)?.get_password() {
            Ok(p) => Ok(Some(SecretString::new(p))),
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(err(e)),
        }
    }

    pub(crate) fn delete(&self, key: &str) -> SecurityResult<()> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(e) => Err(err(e)),
        }
    }
}
