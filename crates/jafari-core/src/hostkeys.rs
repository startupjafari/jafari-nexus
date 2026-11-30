//! Host key decisions for the SSH engine (ADR-0003): the known-hosts table
//! in SQLite is the source of truth; keys the user has not confirmed are
//! parked under a one-time token for the trust dialog.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use jafari_ssh::{HostKeyProblem, HostKeyVerifier, ServerKey, Verification};
use jafari_storage::{HostKeyVerdict, PresentedKey, Storage};

/// Verifier backed by the known-hosts table.
pub(crate) struct StorageVerifier(pub Storage);

impl HostKeyVerifier for StorageVerifier {
    fn verify(&self, host: &str, port: u16, key: &ServerKey) -> Verification {
        match self.0.verify_host_key(host, port, &presented(key)) {
            Ok(HostKeyVerdict::Trusted) => Verification::Trusted,
            Ok(HostKeyVerdict::Unknown) => Verification::Unknown,
            Ok(HostKeyVerdict::UnknownAlgorithm { known_fingerprints }) => {
                Verification::UnknownAlgorithm { known_fingerprints }
            }
            Ok(HostKeyVerdict::Changed {
                expected_fingerprint,
            }) => Verification::Changed {
                expected_fingerprint,
            },
            Err(e) => {
                // Fail closed: if we cannot read the store, trust nothing.
                tracing::error!(error = %e, "known hosts lookup failed");
                Verification::Unknown
            }
        }
    }
}

pub(crate) fn presented(key: &ServerKey) -> PresentedKey {
    PresentedKey {
        algorithm: key.algorithm.clone(),
        public_key: key.public_key.clone(),
        fingerprint: key.fingerprint.clone(),
    }
}

const PENDING_TTL: Duration = Duration::from_secs(15 * 60);

/// Keys shown in a trust dialog. The UI gets a token, never the ability to
/// submit an arbitrary key: trusting = "the key the server really presented".
#[derive(Clone, Debug, Default)]
pub(crate) struct HostKeys {
    pending: Arc<Mutex<HashMap<String, (HostKeyProblem, Instant)>>>,
}

impl HostKeys {
    pub(crate) fn park(&self, problem: HostKeyProblem) -> String {
        let token = uuid::Uuid::new_v4().to_string();
        let mut map = self.pending.lock().unwrap_or_else(|p| p.into_inner());
        map.retain(|_, (_, at)| at.elapsed() < PENDING_TTL);
        map.insert(token.clone(), (problem, Instant::now()));
        token
    }

    pub(crate) fn take(&self, token: &str) -> Option<HostKeyProblem> {
        let mut map = self.pending.lock().unwrap_or_else(|p| p.into_inner());
        map.remove(token)
            .filter(|(_, at)| at.elapsed() < PENDING_TTL)
            .map(|(p, _)| p)
    }
}
