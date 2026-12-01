//! Phase 8 stress (threat model T16): many SSH sessions opened and closed
//! repeatedly, a server that dies under live sessions, automatic reconnects
//! to a server that comes back — and afterwards no file descriptors, threads
//! or tasks are left behind. In-process SSH server; fd/thread accounting
//! uses /proc, so Linux only.

#![cfg(target_os = "linux")]

use std::sync::Arc;
use std::time::{Duration, Instant};

use jafari_core::flow::FrameSink;
use jafari_core::security::{KdfParams, SecretString};
use jafari_core::session::{SshCredentials, SshSpawn};
use jafari_core::ssh::testing::{HOST_KEY_1, TestServer};
use jafari_core::storage::SshProfileInput;
use jafari_core::{Core, CoreEvent, CoreOptions, Paths, SessionState};
use tokio::sync::{broadcast, mpsc};

const SESSIONS: usize = 30;
const CYCLES: usize = 3;

struct Sink(mpsc::UnboundedSender<Vec<u8>>);
impl FrameSink for Sink {
    fn send(&mut self, f: Vec<u8>) -> Result<(), String> {
        self.0.send(f).map_err(|_| "gone".into())
    }
}

fn count(dir: &str) -> usize {
    std::fs::read_dir(dir).map(|d| d.count()).unwrap_or(0)
}

/// Waits until fds/threads drop back to (about) the baseline: closing is
/// asynchronous, runtime worker threads may linger briefly.
async fn settle(fds0: usize, threads0: usize) -> (usize, usize) {
    let until = Instant::now() + Duration::from_secs(15);
    loop {
        let (fds, threads) = (count("/proc/self/fd"), count("/proc/self/task"));
        if (fds <= fds0 + 2 && threads <= threads0 + 2) || Instant::now() > until {
            return (fds, threads);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Closed sessions leave the registry once their actor has finished.
async fn gone(core: &Core) -> bool {
    let until = Instant::now() + Duration::from_secs(5);
    while !core.sessions().list().is_empty() {
        if Instant::now() > until {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    true
}

async fn wait_state(
    events: &mut broadcast::Receiver<CoreEvent>,
    ids: &[String],
    want: SessionState,
) {
    let mut left: std::collections::HashSet<&str> = ids.iter().map(String::as_str).collect();
    tokio::time::timeout(Duration::from_secs(30), async {
        while !left.is_empty() {
            match events.recv().await {
                Ok(CoreEvent::SessionChanged { session }) if session.state == want => {
                    left.remove(session.id.as_str());
                }
                Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                Err(e) => panic!("{e}"),
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("{} sessions never reached {want:?}", left.len()));
}

async fn expect(core: &Core, id: &str, rx: &mut mpsc::UnboundedReceiver<Vec<u8>>, needle: &str) {
    let mut text = String::new();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !text.contains(needle) {
            let f = rx.recv().await.expect("stream ended");
            core.ack(id, f.len() as u64);
            text.push_str(&String::from_utf8_lossy(&f));
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timeout waiting for {needle:?}; got {text:?}"));
}

fn creds() -> SshCredentials {
    SshCredentials {
        password: Some(SecretString::new("pw")),
        ..Default::default()
    }
}

async fn open_all(
    core: &Core,
    profile_id: &str,
) -> Vec<(String, mpsc::UnboundedReceiver<Vec<u8>>)> {
    let mut out = Vec::new();
    for _ in 0..SESSIONS {
        let (tx, rx) = mpsc::unbounded_channel();
        let info = core
            .sessions()
            .open_ssh(
                SshSpawn {
                    profile_id: profile_id.into(),
                    cols: 80,
                    rows: 24,
                    creds: creds(),
                },
                Box::new(Sink(tx)),
            )
            .await
            .unwrap();
        out.push((info.id, rx));
    }
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn open_close_cycles_and_server_loss_leave_nothing_behind() {
    let dir = tempfile::tempdir().unwrap();
    let core: Arc<Core> = Core::open_with(
        Paths::under(dir.path()),
        CoreOptions {
            use_keychain: false,
            vault_kdf: KdfParams::insecure_fast_for_tests(),
            ..Default::default()
        },
    )
    .unwrap();
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let addr = format!("127.0.0.1:{}", server.port()).parse().unwrap();
    let mut input = SshProfileInput::new("churn", "127.0.0.1", "tester");
    input.port = server.port();
    input.auto_reconnect = true;
    input.keepalive_secs = 1;
    input.connect_timeout_secs = 5;
    let pid = core.create_profile(input).await.unwrap().id;

    // Trust the host key once, outside the measured window.
    let mut events = core.events().subscribe();
    let (tx, _rx) = mpsc::unbounded_channel();
    let first = core
        .sessions()
        .open_ssh(
            SshSpawn {
                profile_id: pid.clone(),
                cols: 80,
                rows: 24,
                creds: creds(),
            },
            Box::new(Sink(tx)),
        )
        .await
        .unwrap();
    let token = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(CoreEvent::SessionChanged { session }) = events.recv().await
                && session.state == SessionState::Error
            {
                let d = session.error.unwrap().details.unwrap();
                return d["token"].as_str().unwrap().to_owned();
            }
        }
    })
    .await
    .unwrap();
    core.trust_host_key(&token).await.unwrap();
    core.sessions().close(&first.id).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;

    let fds0 = count("/proc/self/fd");
    let threads0 = count("/proc/self/task");

    for cycle in 0..CYCLES {
        let started = Instant::now();
        let mut events = core.events().subscribe();
        let mut open = open_all(&core, &pid).await;
        let ids: Vec<String> = open.iter().map(|(id, _)| id.clone()).collect();
        wait_state(&mut events, &ids, SessionState::Connected).await;
        let connected = started.elapsed();
        for (i, (id, rx)) in open.iter_mut().enumerate() {
            let marker = format!("churn-{cycle}-{i}");
            core.sessions()
                .write(id, format!("{marker}\r").into_bytes())
                .await
                .unwrap();
            expect(&core, id, rx, &marker).await;
        }
        for id in &ids {
            core.sessions().close(id).await.unwrap();
        }
        assert!(gone(&core).await, "cycle {cycle}: sessions left");
        let (fds, threads) = settle(fds0, threads0).await;
        eprintln!(
            "cycle {cycle}: {SESSIONS} connected in {connected:?}; fds {fds0}→{fds}, threads {threads0}→{threads}"
        );
        assert!(fds <= fds0 + 2, "cycle {cycle}: fd leak {fds0} → {fds}");
        assert!(
            threads <= threads0 + 2,
            "cycle {cycle}: thread leak {threads0} → {threads}"
        );
    }

    // The server dies under live sessions; they go to Reconnecting, the
    // server comes back on the same port, they reconnect by themselves.
    let mut events = core.events().subscribe();
    let mut open = open_all(&core, &pid).await;
    let ids: Vec<String> = open.iter().map(|(id, _)| id.clone()).collect();
    wait_state(&mut events, &ids, SessionState::Connected).await;
    server.stop();
    wait_state(&mut events, &ids, SessionState::Reconnecting).await;
    let back = TestServer::start_on(addr, HOST_KEY_1, "pw").await;
    wait_state(&mut events, &ids, SessionState::Connected).await;
    for (id, rx) in &mut open {
        core.sessions()
            .write(id, b"after-reconnect\r".to_vec())
            .await
            .unwrap();
        expect(&core, id, rx, "after-reconnect").await;
    }
    // Lose it again and close while they are retrying.
    back.stop();
    wait_state(&mut events, &ids, SessionState::Reconnecting).await;
    for id in &ids {
        core.sessions().close(id).await.unwrap();
    }
    assert!(gone(&core).await, "sessions left after server loss");
    let (fds, threads) = settle(fds0, threads0).await;
    eprintln!("server loss: fds {fds0}→{fds}, threads {threads0}→{threads}");
    assert!(fds <= fds0 + 2, "fd leak after reconnects {fds0} → {fds}");
    assert!(
        threads <= threads0 + 2,
        "thread leak after reconnects {threads0} → {threads}"
    );
}
