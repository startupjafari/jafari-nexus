//! Phase 7 in the core: session logs (no input, no secrets, bounded) and
//! connection history.

use std::sync::Arc;
use std::time::Duration;

use jafari_core::flow::FrameSink;
use jafari_core::security::{KdfParams, SecretString};
use jafari_core::session::{LocalSpawn, SshCredentials, SshSpawn};
use jafari_core::ssh::testing::{HOST_KEY_1, TestServer};
use jafari_core::storage::{HistoryStatus, SshProfileInput};
use jafari_core::{Core, CoreEvent, CoreOptions, Paths, SessionState};
use tokio::sync::mpsc;

struct Sink(mpsc::UnboundedSender<Vec<u8>>);
impl FrameSink for Sink {
    fn send(&mut self, f: Vec<u8>) -> Result<(), String> {
        self.0.send(f).map_err(|_| "gone".into())
    }
}

fn core() -> (tempfile::TempDir, Arc<Core>) {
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
    (dir, core)
}

#[cfg(unix)]
async fn read_until(
    core: &Core,
    id: &str,
    rx: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    needle: &str,
) {
    let mut text = String::new();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !text.contains(needle) {
            let f = rx.recv().await.unwrap();
            core.ack(id, f.len() as u64);
            text.push_str(&String::from_utf8_lossy(&f));
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timeout waiting for {needle:?}: {text:?}"));
}

#[cfg(unix)]
#[tokio::test]
async fn session_log_has_output_without_input_secrets_or_colours() {
    let (dir, core) = core();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let info = core
        .sessions()
        .open_local(
            LocalSpawn {
                shell_id: Some("sh".into()),
                cols: 80,
                rows: 24,
                cwd: None,
            },
            Box::new(Sink(tx)),
        )
        .await
        .unwrap();
    assert_eq!(info.logging, None, "logging is off by default");
    let name = core
        .sessions()
        .set_logging(&info.id, true)
        .await
        .unwrap()
        .expect("log file");
    let w = |s: &str| core.sessions().write(&info.id, s.as_bytes().to_vec());
    w("printf '\\033[31mlogged-red\\033[0m line\\n'\n")
        .await
        .unwrap();
    read_until(&core, &info.id, &mut rx, "logged-red").await;
    // A password typed at a no-echo prompt must not reach the log.
    w("stty -echo; read secret; stty echo; echo done-reading\n")
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    w("canary-5ecret-typed\n").await.unwrap();
    read_until(&core, &info.id, &mut rx, "done-reading").await;
    assert_eq!(
        core.sessions().set_logging(&info.id, false).await.unwrap(),
        None
    );
    w("echo after-logging-off\n").await.unwrap();
    read_until(&core, &info.id, &mut rx, "after-logging-off").await;

    let logs = core.session_logs();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].name, name);
    let text = std::fs::read_to_string(dir.path().join("data/session-logs").join(&name)).unwrap();
    assert!(text.contains("logged-red line"), "{text:?}");
    assert!(!text.contains('\x1b'), "ANSI stripped");
    assert!(
        !text.contains("canary-5ecret-typed"),
        "typed secret leaked: {text:?}"
    );
    assert!(!text.contains("after-logging-off"));

    let export = tempfile::tempdir().unwrap();
    let copied = core
        .export_session_log(&name, export.path().to_path_buf())
        .await
        .unwrap();
    assert!(std::path::Path::new(&copied).is_file());
    assert!(
        core.export_session_log("../etc/passwd", export.path().to_path_buf())
            .await
            .is_err()
    );
    core.delete_session_log(&name).await.unwrap();
    assert!(core.session_logs().is_empty());
    core.sessions().close(&info.id).await.unwrap();
}

#[tokio::test]
async fn auto_log_setting_starts_logging_new_sessions() {
    let (_d, core) = core();
    let mut s = core.settings().await.unwrap();
    s.session_logging.auto_log = true;
    core.save_settings(s).await.unwrap();
    let (tx, _rx) = mpsc::unbounded_channel();
    let mut ev = core.events().subscribe();
    let info = core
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
    let logged = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(CoreEvent::SessionChanged { session }) = ev.recv().await
                && session.id == info.id
                && session.logging.is_some()
            {
                return true;
            }
        }
    })
    .await
    .unwrap();
    assert!(logged);
    core.sessions().close(&info.id).await.unwrap();
}

#[tokio::test]
async fn ssh_connections_are_recorded_in_history() {
    let (_d, core) = core();
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let mut p = SshProfileInput::new("hist", "127.0.0.1", "u");
    p.port = server.port();
    let profile = core.create_profile(p).await.unwrap();
    let mut ev = core.events().subscribe();
    let open = |pw: &str| {
        let core = core.clone();
        let pid = profile.id.clone();
        let creds = SshCredentials {
            password: Some(SecretString::new(pw)),
            ..Default::default()
        };
        async move {
            let (tx, _rx) = mpsc::unbounded_channel();
            core.sessions()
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
                .unwrap()
        }
    };
    let state =
        |ev: &mut tokio::sync::broadcast::Receiver<CoreEvent>, id: String, want: SessionState| {
            let ev = ev.resubscribe();
            async move {
                let mut ev = ev;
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
                .unwrap()
            }
        };
    // Host key first (fails → recorded as failed), then trust and connect.
    let info = open("pw").await;
    let err = state(&mut ev, info.id.clone(), SessionState::Error)
        .await
        .error
        .unwrap();
    core.trust_host_key(err.details.unwrap()["token"].as_str().unwrap())
        .await
        .unwrap();
    core.sessions().close(&info.id).await.unwrap();

    let good = open("pw").await;
    state(&mut ev, good.id.clone(), SessionState::Connected).await;
    let bad = open("wrong").await;
    state(&mut ev, bad.id.clone(), SessionState::Error).await;
    core.sessions().close(&good.id).await.unwrap();
    core.sessions().close(&bad.id).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;

    let h = core.list_history(10).await.unwrap();
    // The host-key prompt is not a failure; the wrong password is.
    assert_eq!(h.len(), 2, "{h:?}");
    let codes: Vec<_> = h.iter().filter_map(|e| e.error_code.as_deref()).collect();
    assert_eq!(codes, ["ssh.auth_failed"]);
    let ok = h.iter().find(|e| e.error_code.is_none()).unwrap();
    assert_eq!(ok.status, HistoryStatus::Disconnected);
    assert!(ok.ended_at.unwrap() >= ok.started_at);
    assert_eq!(ok.profile_name, "hist");
    // Nothing secret is stored.
    let json = serde_json::to_string(&h).unwrap();
    assert!(!json.contains("\"pw\"") && !json.contains("wrong"));
    core.clear_history().await.unwrap();
    assert!(core.list_history(10).await.unwrap().is_empty());
    server.stop();
}

#[cfg(unix)]
#[tokio::test]
async fn broadcast_reaches_every_selected_session_and_reports_missing_ones() {
    let (_d, core) = core();
    let mut sessions = Vec::new();
    for _ in 0..3 {
        let (tx, rx) = mpsc::unbounded_channel();
        let info = core
            .sessions()
            .open_local(
                LocalSpawn {
                    shell_id: Some("sh".into()),
                    cols: 80,
                    rows: 24,
                    cwd: None,
                },
                Box::new(Sink(tx)),
            )
            .await
            .unwrap();
        sessions.push((info.id, rx));
    }
    // Only the first two are selected.
    let ids = vec![
        sessions[0].0.clone(),
        sessions[1].0.clone(),
        "gone".to_owned(),
    ];
    let res = core
        .sessions()
        .broadcast(&ids, b"echo bc-$((40+2))\n".to_vec())
        .await
        .unwrap();
    assert!(res[0].error.is_none() && res[1].error.is_none());
    assert_eq!(res[2].error.as_ref().unwrap().code, "not_found");
    for (id, rx) in sessions.iter_mut().take(2) {
        read_until(&core, id, rx, "bc-42").await;
    }
    // The unselected session saw nothing.
    let (id3, rx3) = &mut sessions[2];
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut seen = String::new();
    while let Ok(f) = rx3.try_recv() {
        core.ack(id3, f.len() as u64);
        seen.push_str(&String::from_utf8_lossy(&f));
    }
    assert!(!seen.contains("bc-42"));
    assert!(core.sessions().broadcast(&[], vec![]).await.is_err());
    assert!(
        core.sessions()
            .broadcast(&[ids[0].clone(), ids[0].clone()], b"x".to_vec())
            .await
            .is_err()
    );
    for (id, _) in &sessions {
        core.sessions().close(id).await.unwrap();
    }
}
