//! SFTP through a live SSH session in the core (real OpenSSH in Docker;
//! skipped when the fixture is not running).

use std::time::Duration;

use jafari_core::flow::FrameSink;
use jafari_core::security::{KdfParams, SecretString};
use jafari_core::session::{SshCredentials, SshSpawn};
use jafari_core::sftp::{ConflictPolicy, TransferState};
use jafari_core::storage::SshProfileInput;
use jafari_core::{Core, CoreEvent, CoreOptions, Paths, SessionState};

struct Sink;
impl FrameSink for Sink {
    fn send(&mut self, _: Vec<u8>) -> Result<(), String> {
        Ok(())
    }
}

#[tokio::test]
async fn sftp_browser_and_transfer_through_a_session() {
    let (Some(host), Some(port), Some(user), Some(pass)) = (
        std::env::var("JAFARI_TERMINAL_SSH_ADDR_HOST").ok(),
        std::env::var("JAFARI_TERMINAL_SSH_ADDR_PORT")
            .ok()
            .and_then(|p| p.parse::<u16>().ok()),
        std::env::var("JAFARI_TERMINAL_SSH_USER").ok(),
        std::env::var("JAFARI_TERMINAL_SSH_PASSWORD").ok(),
    ) else {
        eprintln!("SKIP: OpenSSH fixture not running (scripts/test-ssh-openssh.sh)");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let core = Core::open_with(
        Paths::under(dir.path()),
        CoreOptions {
            use_keychain: false,
            vault_kdf: KdfParams::insecure_fast_for_tests(),
            ..Default::default()
        },
    )
    .unwrap();
    let mut input = SshProfileInput::new("fixture", &host, &user);
    input.port = port;
    let profile = core.create_profile(input).await.unwrap();
    let mut events = core.events().subscribe();
    let creds = SshCredentials {
        password: Some(SecretString::new(pass)),
        ..Default::default()
    };
    let info = core
        .sessions()
        .open_ssh(
            SshSpawn {
                profile_id: profile.id.clone(),
                cols: 80,
                rows: 24,
                creds,
            },
            Box::new(Sink),
        )
        .await
        .unwrap();
    // First connect: unknown host key → trust → reconnect → connected.
    let mut trusted = false;
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Ok(CoreEvent::SessionChanged { session }) = events.recv().await {
                if session.id != info.id {
                    continue;
                }
                if session.state == SessionState::Error && !trusted {
                    let token = session.error.unwrap().details.unwrap()["token"]
                        .as_str()
                        .unwrap()
                        .to_owned();
                    core.trust_host_key(&token).await.unwrap();
                    trusted = true;
                    core.sessions()
                        .reconnect(&info.id, SshCredentials::default())
                        .await
                        .unwrap();
                } else if session.state == SessionState::Connected {
                    return;
                }
            }
        }
    })
    .await
    .expect("connected");

    let browser = core.sftp_open(&info.id).await.unwrap();
    assert!(browser.home.starts_with('/'));
    let work = core
        .files()
        .mkdir(&browser.id, &browser.home, "core-sftp")
        .await
        .unwrap_or_else(|_| format!("{}/core-sftp", browser.home));
    let local = tempfile::tempdir().unwrap();
    let f = local.path().join("hello.txt");
    std::fs::write(&f, "привет из Jafari Terminal").unwrap();
    let t = core
        .files()
        .upload(
            &browser.id,
            &[f.display().to_string()],
            &work,
            ConflictPolicy::Overwrite,
        )
        .await
        .unwrap()
        .remove(0);
    // Progress reaches the UI as TransferChanged events.
    let done = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Ok(CoreEvent::TransferChanged { transfer }) = events.recv().await
                && transfer.id == t.id
                && transfer.state.is_finished()
            {
                return transfer;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(done.state, TransferState::Done);
    let names: Vec<_> = core
        .files()
        .list(&browser.id, &work)
        .await
        .unwrap()
        .into_iter()
        .map(|e| e.name)
        .collect();
    assert!(names.contains(&"hello.txt".to_owned()));
    core.files().remove(&browser.id, &work).await.unwrap();

    // The SFTP channel lives on the session's connection.
    core.sessions().close(&info.id).await.unwrap();
    let err = core
        .files()
        .list(&browser.id, &browser.home)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "sftp.disconnected", "{err:?}");
    let err = core.sftp_reopen(&browser.id).await.unwrap_err();
    assert_eq!(err.code(), "not_found", "the session is gone");
    core.files().close(&browser.id);
}
