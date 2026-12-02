//! Phase 8 (threat model T15): a server that floods output cannot grow our
//! memory. Without acknowledgements from the UI the stream pauses at the
//! high watermark and stops reading the SSH channel, so the window fills and
//! the server is throttled by SSH/TCP flow control. Real OpenSSH in Docker;
//! skipped when the fixture is not running.

use std::time::{Duration, Instant};

use jafari_core::flow::{DEFAULT_HIGH_WATERMARK, FrameSink};
use jafari_core::security::{KdfParams, SecretString};
use jafari_core::session::{SshCredentials, SshSpawn};
use jafari_core::storage::SshProfileInput;
use jafari_core::{Core, CoreEvent, CoreOptions, Paths, SessionState};
use tokio::sync::mpsc;

struct Sink(mpsc::UnboundedSender<Vec<u8>>);
impl FrameSink for Sink {
    fn send(&mut self, f: Vec<u8>) -> Result<(), String> {
        self.0.send(f).map_err(|_| "gone".into())
    }
}

fn rss_mib() -> f64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    status
        .lines()
        .find(|l| l.starts_with("VmRSS:"))
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|kb| kb.parse::<f64>().ok())
        .map_or(0.0, |kb| kb / 1024.0)
}

/// Reads (and acknowledges) frames for `ms`; returns bytes and the first 64 KiB of text.
async fn drain(
    core: &Core,
    id: &str,
    rx: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    ms: u64,
) -> (usize, String) {
    let mut n = 0usize;
    let mut text = String::new();
    let until = Instant::now() + Duration::from_millis(ms);
    while let Ok(Some(f)) = tokio::time::timeout_at(until.into(), rx.recv()).await {
        n += f.len();
        core.ack(id, f.len() as u64);
        if text.len() < 1 << 16 {
            text.push_str(&String::from_utf8_lossy(&f));
        } else {
            // Keep the tail: the marker comes last.
            text = text[text.len() - (1 << 15)..].to_owned();
            text.push_str(&String::from_utf8_lossy(&f));
        }
    }
    (n, text)
}

#[tokio::test(flavor = "multi_thread")]
async fn flooding_server_is_throttled_and_memory_stays_bounded() {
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
    let mut input = SshProfileInput::new("flood", &host, &user);
    input.port = port;
    let profile = core.create_profile(input).await.unwrap();
    let mut events = core.events().subscribe();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let creds = SshCredentials {
        password: Some(SecretString::new(pass)),
        ..Default::default()
    };
    let info = core
        .sessions()
        .open_ssh(
            SshSpawn {
                profile_id: profile.id,
                cols: 120,
                rows: 40,
                creds,
            },
            Box::new(Sink(tx)),
        )
        .await
        .unwrap();
    let id = info.id.clone();
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Ok(CoreEvent::SessionChanged { session }) = events.recv().await {
                if session.id != id {
                    continue;
                }
                match session.state {
                    SessionState::Connected => break,
                    SessionState::Error => {
                        let token = session.error.unwrap().details.unwrap()["token"]
                            .as_str()
                            .unwrap()
                            .to_owned();
                        core.trust_host_key(&token).await.unwrap();
                        core.sessions()
                            .reconnect(&id, SshCredentials::default())
                            .await
                            .unwrap();
                    }
                    _ => {}
                }
            }
        }
    })
    .await
    .expect("connected");

    // Drain the login banner, then start an endless stream.
    drain(&core, &id, &mut rx, 1500).await;
    let rss_before = rss_mib();
    core.sessions()
        .write(
            &id,
            b"yes 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n".to_vec(),
        )
        .await
        .unwrap();

    // Phase A: nobody acknowledges for 3 s.
    tokio::time::sleep(Duration::from_secs(3)).await;
    let mut held = 0usize;
    let mut unacked = Vec::new();
    while let Ok(f) = rx.try_recv() {
        held += f.len();
        unacked.push(f.len());
    }
    let rss_paused = rss_mib();
    eprintln!(
        "paused: {held} bytes delivered without acks; RSS {rss_before:.1} → {rss_paused:.1} MiB"
    );
    assert!(
        held as u64 <= DEFAULT_HIGH_WATERMARK + 256 * 1024,
        "{held} bytes delivered without acks"
    );
    assert!(
        rss_paused - rss_before < 48.0,
        "RSS grew {:.1} MiB while paused",
        rss_paused - rss_before
    );

    // Phase B: acknowledge everything and keep consuming.
    for n in unacked {
        core.ack(&id, n as u64);
    }
    let started = Instant::now();
    let (flowed, _) = drain(&core, &id, &mut rx, 3000).await;
    let mib_s = flowed as f64 / (1 << 20) as f64 / started.elapsed().as_secs_f64();
    let rss_flow = rss_mib();
    eprintln!("flowing: {:.1} MiB/s; RSS {rss_flow:.1} MiB", mib_s);
    assert!(mib_s > 1.0, "stream resumed after acks ({mib_s:.2} MiB/s)");
    assert!(
        rss_flow - rss_before < 64.0,
        "RSS grew {:.1} MiB while flowing",
        rss_flow - rss_before
    );

    // Phase C: Ctrl+C stops it and the session still answers.
    core.sessions().write(&id, vec![3]).await.unwrap();
    drain(&core, &id, &mut rx, 1500).await;
    core.sessions()
        .write(&id, b"echo flood-done-$((40+2))\n".to_vec())
        .await
        .unwrap();
    let (_, text) = drain(&core, &id, &mut rx, 5000).await;
    assert!(
        text.contains("flood-done-42"),
        "session responsive after flood: {:?}",
        &text[text.len().saturating_sub(300)..]
    );
    core.sessions().close(&id).await.unwrap();
}
