//! SFTP throughput and memory (Phase 8, TEST_STRATEGY §5: "SFTP 1 GiB").
//! Uploads and downloads one large file through the transfer queue over a
//! live SSH session, verifies the bytes and reports MiB/s and the peak RSS.
//!
//! Opt-in (it moves gigabytes): needs the OpenSSH fixture and
//! `JAFARI_TERMINAL_BENCH_SFTP_MIB` (e.g. 1024).
//!   source target/ssh-fixture/env
//!   JAFARI_TERMINAL_BENCH_SFTP_MIB=1024 cargo test --release -p jafari-core --test sftp_bench -- --nocapture

use std::io::{Read, Write};
use std::time::{Duration, Instant};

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

fn status_kib(field: &str) -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .unwrap_or_default()
        .lines()
        .find(|l| l.starts_with(field))
        .and_then(|l| l.split_whitespace().nth(1)?.parse().ok())
        .unwrap_or(0)
}

/// Deterministic incompressible bytes (xorshift), written in 1 MiB blocks.
fn write_file(path: &std::path::Path, mib: usize) -> u64 {
    let mut f = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut sum: u64 = 0;
    let mut block = vec![0u8; 1 << 20];
    for _ in 0..mib {
        for chunk in block.as_chunks_mut::<8>().0 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            chunk.copy_from_slice(&x.to_le_bytes());
            sum = sum.wrapping_mul(31).wrapping_add(x);
        }
        f.write_all(&block).unwrap();
    }
    f.flush().unwrap();
    sum
}

fn checksum(path: &std::path::Path) -> u64 {
    let mut f = std::io::BufReader::new(std::fs::File::open(path).unwrap());
    let mut sum: u64 = 0;
    let mut buf = [0u8; 8];
    while f.read_exact(&mut buf).is_ok() {
        sum = sum.wrapping_mul(31).wrapping_add(u64::from_le_bytes(buf));
    }
    sum
}

async fn wait_done(
    events: &mut tokio::sync::broadcast::Receiver<CoreEvent>,
    id: &str,
) -> TransferState {
    tokio::time::timeout(Duration::from_secs(1800), async {
        loop {
            match events.recv().await {
                Ok(CoreEvent::TransferChanged { transfer })
                    if transfer.id == id && transfer.state.is_finished() =>
                {
                    return transfer.state;
                }
                _ => {}
            }
        }
    })
    .await
    .expect("transfer finished")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sftp_large_file_round_trip() {
    let Some(mib) = std::env::var("JAFARI_TERMINAL_BENCH_SFTP_MIB")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
    else {
        eprintln!("SKIP: set JAFARI_TERMINAL_BENCH_SFTP_MIB to run the SFTP benchmark");
        return;
    };
    let (Some(host), Some(port), Some(user), Some(pass)) = (
        std::env::var("JAFARI_TERMINAL_SSH_ADDR_HOST").ok(),
        std::env::var("JAFARI_TERMINAL_SSH_ADDR_PORT")
            .ok()
            .and_then(|p| p.parse::<u16>().ok()),
        std::env::var("JAFARI_TERMINAL_SSH_USER").ok(),
        std::env::var("JAFARI_TERMINAL_SSH_PASSWORD").ok(),
    ) else {
        eprintln!("SKIP: OpenSSH fixture not running");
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
    let mut input = SshProfileInput::new("bench", &host, &user);
    input.port = port;
    let profile = core.create_profile(input).await.unwrap();
    let mut events = core.events().subscribe();
    let info = core
        .sessions()
        .open_ssh(
            SshSpawn {
                profile_id: profile.id.clone(),
                cols: 80,
                rows: 24,
                creds: SshCredentials {
                    password: Some(SecretString::new(pass)),
                    ..Default::default()
                },
            },
            Box::new(Sink),
        )
        .await
        .unwrap();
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

    let local = tempfile::tempdir().unwrap();
    let src = local.path().join("big.bin");
    let expected = write_file(&src, mib);
    let browser = core.sftp_open(&info.id).await.unwrap();
    let remote_dir = format!("{}/jafari-terminal-bench", browser.home);
    let _ = core.files().remove(&browser.id, &remote_dir).await;
    core.files()
        .mkdir(&browser.id, &browser.home, "jafari-terminal-bench")
        .await
        .unwrap();
    let rss_before = status_kib("VmRSS:");

    let t = Instant::now();
    let up = core
        .files()
        .upload(
            &browser.id,
            &[src.display().to_string()],
            &remote_dir,
            ConflictPolicy::Overwrite,
        )
        .await
        .unwrap()
        .remove(0);
    assert_eq!(wait_done(&mut events, &up.id).await, TransferState::Done);
    let up_s = t.elapsed().as_secs_f64();
    let hwm_up = status_kib("VmHWM:");

    let back = local.path().join("back");
    std::fs::create_dir(&back).unwrap();
    let t = Instant::now();
    let down = core
        .files()
        .download(
            &browser.id,
            &[format!("{remote_dir}/big.bin")],
            &back.display().to_string(),
            ConflictPolicy::Overwrite,
        )
        .await
        .unwrap()
        .remove(0);
    assert_eq!(wait_done(&mut events, &down.id).await, TransferState::Done);
    let down_s = t.elapsed().as_secs_f64();
    let hwm = status_kib("VmHWM:");

    assert_eq!(checksum(&back.join("big.bin")), expected, "bytes survived");
    core.files().remove(&browser.id, &remote_dir).await.unwrap();
    core.sessions().close(&info.id).await.unwrap();
    eprintln!(
        "SFTP {mib} MiB: upload {up_s:.1} s ({:.0} MiB/s), download {down_s:.1} s ({:.0} MiB/s); \
         RSS before {:.1} MiB, peak during upload {:.1} MiB, peak overall {:.1} MiB",
        mib as f64 / up_s,
        mib as f64 / down_s,
        rss_before as f64 / 1024.0,
        hwm_up as f64 / 1024.0,
        hwm as f64 / 1024.0
    );
    // Streaming: memory does not grow with the file size.
    assert!(
        hwm < rss_before + 128 * 1024,
        "peak RSS grew by {} MiB",
        (hwm - rss_before) / 1024
    );
}
