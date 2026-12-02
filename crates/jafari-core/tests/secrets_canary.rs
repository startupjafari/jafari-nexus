//! Phase 8 audit (threat model T4, T5, T7): secrets go UI → core only.
//!
//! A master password and SSH passwords with unique canary values go through
//! every path that touches them — vault, saved password, a wrong password,
//! a tunnel that reuses the saved password, "forget password" with the vault
//! locked and unlocked, session logs, history, careless log lines — with
//! application logging at `trace`. Afterwards no event, no API response and
//! no file anywhere under the app's directories may contain a canary.

use std::path::Path;
use std::time::Duration;

use jafari_core::diagnostics::ReportOptions;
use jafari_core::flow::FrameSink;
use jafari_core::security::{KdfParams, SecretString};
use jafari_core::session::{LocalSpawn, SshCredentials, SshSpawn};
use jafari_core::ssh::testing::{HOST_KEY_1, TestServer};
use jafari_core::storage::{SshProfileInput, TunnelInput, TunnelType};
use jafari_core::tunnels::TunnelState;
use jafari_core::{Core, CoreEvent, CoreOptions, Paths, SessionState};
use tokio::sync::{broadcast, mpsc};

const PASSWORD: &str = "Canary-Pw-7f3a9c2e1d";
const WRONG: &str = "Canary-Wrong-c41d88aa";
const MASTER: &str = "Canary-Master-5b8e0a63";
const CANARIES: [&str; 3] = [PASSWORD, WRONG, MASTER];

struct Sink(mpsc::UnboundedSender<Vec<u8>>);
impl FrameSink for Sink {
    fn send(&mut self, f: Vec<u8>) -> Result<(), String> {
        self.0.send(f).map_err(|_| "gone".into())
    }
}

fn assert_clean(what: &str, text: &str) {
    for c in CANARIES {
        assert!(!text.contains(c), "{what} contains canary {c:?}: {text}");
    }
}

fn scan_dir(dir: &Path, files: &mut usize) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            scan_dir(&path, files);
            continue;
        }
        let bytes = std::fs::read(&path).unwrap();
        *files += 1;
        for c in CANARIES {
            // Plain and UTF-16 (just in case), anywhere in the file.
            let utf16: Vec<u8> = c.encode_utf16().flat_map(u16::to_le_bytes).collect();
            for needle in [c.as_bytes().to_vec(), utf16] {
                assert!(
                    !bytes.windows(needle.len()).any(|w| w == needle.as_slice()),
                    "{} contains canary {c:?}",
                    path.display()
                );
            }
        }
    }
}

async fn wait_state(
    ev: &mut broadcast::Receiver<CoreEvent>,
    id: &str,
    want: SessionState,
) -> jafari_core::SessionInfo {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(CoreEvent::SessionChanged { session }) = ev.recv().await
                && session.id == id
                && session.state == want
            {
                return *session;
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("session {id} never reached {want:?}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn no_secret_reaches_events_responses_logs_or_disk() {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::under(dir.path());
    std::fs::create_dir_all(&paths.log_dir).unwrap();
    let guard = jafari_core::logging::init_with_default(&paths.log_dir, "trace").unwrap();
    let core = Core::open_with(
        paths.clone(),
        CoreOptions {
            use_keychain: false,
            vault_kdf: KdfParams::insecure_fast_for_tests(),
            ..Default::default()
        },
    )
    .unwrap();

    // Every event published during the test.
    let mut all = core.events().subscribe();
    let collected = tokio::spawn(async move {
        let mut out = Vec::new();
        while let Ok(e) = all.recv().await {
            out.push(serde_json::to_string(&e).unwrap());
        }
        out
    });
    let mut ev = core.events().subscribe();
    let mut responses: Vec<String> = Vec::new();
    let mut note = |v: &dyn erased::Json| responses.push(v.json());

    note(&core.create_vault(SecretString::new(MASTER)).await.unwrap());
    let server = TestServer::start(HOST_KEY_1, PASSWORD).await;
    let mut input = SshProfileInput::new("canary", "127.0.0.1", "deploy");
    input.port = server.port();
    let profile = core.create_profile(input).await.unwrap();
    note(&profile);

    let open = |creds: SshCredentials| {
        let core = core.clone();
        let pid = profile.id.clone();
        async move {
            let (tx, rx) = mpsc::unbounded_channel();
            let info = core
                .sessions()
                .open_ssh(
                    SshSpawn {
                        profile_id: pid,
                        cols: 80,
                        rows: 24,
                        creds,
                    },
                    Box::new(Sink(tx)),
                )
                .await
                .unwrap();
            (info, rx)
        }
    };
    let pw = |p: &str, save: bool| SshCredentials {
        password: Some(SecretString::new(p)),
        save_password: save,
        ..Default::default()
    };

    // Unknown host key → trust → wrong password → right password, saved.
    let (s1, _rx1) = open(pw(WRONG, false)).await;
    let err = wait_state(&mut ev, &s1.id, SessionState::Error)
        .await
        .error
        .unwrap();
    note(&err);
    note(
        &core
            .trust_host_key(err.details.unwrap()["token"].as_str().unwrap())
            .await
            .unwrap(),
    );
    core.sessions()
        .reconnect(&s1.id, pw(WRONG, false))
        .await
        .unwrap();
    let failed = wait_state(&mut ev, &s1.id, SessionState::Error).await;
    assert_eq!(failed.error.as_ref().unwrap().code, "ssh.auth_failed");
    note(&failed);
    core.sessions()
        .reconnect(&s1.id, pw(PASSWORD, true))
        .await
        .unwrap();
    note(&wait_state(&mut ev, &s1.id, SessionState::Connected).await);
    // The password is saved right after the login, in the background.
    tokio::time::timeout(Duration::from_secs(5), async {
        while !core.list_profiles().await.unwrap()[0].password_saved {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("password saved in the vault");
    note(&core.secret_status());
    note(&core.list_profiles().await.unwrap());

    // Saved password is used by a second session and by a tunnel.
    let (s2, mut rx2) = open(SshCredentials::default()).await;
    note(&wait_state(&mut ev, &s2.id, SessionState::Connected).await);
    note(&core.sessions().set_logging(&s2.id, true).await.unwrap());
    core.sessions()
        .write(&s2.id, b"echo hello-canary-test\r".to_vec())
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        let mut text = String::new();
        while !text.contains("hello-canary-test") {
            let f = rx2.recv().await.unwrap();
            core.ack(&s2.id, f.len() as u64);
            text.push_str(&String::from_utf8_lossy(&f));
        }
    })
    .await
    .unwrap();

    let tunnel = core
        .create_tunnel(TunnelInput {
            name: "t".into(),
            profile_id: profile.id.clone(),
            kind: TunnelType::Dynamic,
            bind_host: "127.0.0.1".into(),
            bind_port: std::net::TcpListener::bind("127.0.0.1:0")
                .unwrap()
                .local_addr()
                .unwrap()
                .port(),
            target_host: String::new(),
            target_port: 0,
            auto_start: false,
        })
        .await
        .unwrap();
    note(
        &core
            .tunnels()
            .start(&tunnel.id, SshCredentials::default())
            .await
            .unwrap(),
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        while core.tunnels().status(&tunnel.id).state != TunnelState::Running {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("tunnel with the saved password");
    note(&core.tunnels().stop(&tunnel.id).await.unwrap());

    // Lock and unlock with the master password; a wrong master is refused.
    note(&core.lock_vault());
    let wrong = core
        .unlock_vault(SecretString::new(WRONG))
        .await
        .unwrap_err();
    note(&wrong.payload());
    note(&core.unlock_vault(SecretString::new(MASTER)).await.unwrap());

    // A local session too, so the log directory has normal content.
    let (tx, _rx) = mpsc::unbounded_channel();
    let local = core
        .sessions()
        .open_local(
            LocalSpawn {
                shell_id: None,
                cols: 80,
                rows: 24,
                cwd: None,
            },
            Box::new(Sink(tx)),
        )
        .await
        .unwrap();
    note(&local);

    note(&core.probe_profile(profile.id.clone()).await.unwrap());

    // "Forget password" needs the vault: locked, it is an error the UI acts
    // on (not a success that leaves the secret behind); unlocked, it works.
    note(&core.lock_vault());
    let locked = core.forget_password(profile.id.clone()).await.unwrap_err();
    assert_eq!(locked.payload().code, "secrets.vault_locked");
    note(&locked.payload());
    assert!(core.list_profiles().await.unwrap()[0].password_saved);
    note(&core.unlock_vault(SecretString::new(MASTER)).await.unwrap());
    core.forget_password(profile.id.clone()).await.unwrap();
    assert!(!core.list_profiles().await.unwrap()[0].password_saved);

    // A careless log line (an error string, a UI report) is redacted before
    // it reaches the file (`logging::Redacting`).
    tracing::warn!("careless: login with password={PASSWORD} failed");
    tracing::error!(target: "ui", message = ?format!("ui: {{\"password\": \"{MASTER}\"}}"));
    tracing::info!(token = PASSWORD, "careless field");
    let plain = core
        .diagnostic_report(ReportOptions { mask: false })
        .await
        .unwrap();
    assert!(plain.contains("127.0.0.1"), "{plain}");
    assert!(
        plain.contains("ssh deploy@127.0.0.1:"),
        "sessions listed: {plain}"
    );
    let masked = core
        .diagnostic_report(ReportOptions { mask: true })
        .await
        .unwrap();
    assert!(!masked.contains("deploy"), "user masked: {masked}");
    assert!(masked.contains("user-1@"), "{masked}");
    note(&plain);
    note(&masked);
    let exported = core
        .export_diagnostic_report(dir.path().to_path_buf(), ReportOptions { mask: false })
        .await
        .unwrap();
    assert!(std::path::Path::new(&exported).is_file());
    for id in [&s1.id, &s2.id, &local.id] {
        core.sessions().close(id).await.unwrap();
    }
    note(&core.list_history(50).await.unwrap());
    note(&core.app_info().await.unwrap());
    note(&core.session_logs());
    server.stop();
    tokio::time::sleep(Duration::from_millis(300)).await;
    drop(core);
    drop(guard); // flush the log writer
    let events = collected.await.unwrap();

    assert!(events.len() > 10, "events were collected: {}", events.len());
    for e in &events {
        assert_clean("event", e);
    }
    for r in &responses {
        assert_clean("response", r);
    }
    let mut files = 0;
    scan_dir(dir.path(), &mut files);
    // Sanity: the scan saw the database, the vault, a session log and app logs.
    let log_text: String = std::fs::read_dir(&paths.log_dir)
        .unwrap()
        .map(|e| std::fs::read_to_string(e.unwrap().path()).unwrap_or_default())
        .collect();
    assert!(
        log_text.contains("TRACE") || log_text.contains("DEBUG"),
        "trace logging was on"
    );
    assert!(files >= 4, "scanned {files} files");
}

/// Small helper so heterogeneous responses can be serialised in one list.
mod erased {
    pub trait Json {
        fn json(&self) -> String;
    }
    impl<T: serde::Serialize> Json for T {
        fn json(&self) -> String {
            serde_json::to_string(self).unwrap()
        }
    }
}
