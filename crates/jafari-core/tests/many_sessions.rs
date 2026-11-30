//! 1 / 5 / 10 / 30 concurrent local sessions: isolated output, independent
//! input, and nothing left behind after closing (processes, threads, fds).

#![cfg(target_os = "linux")]

use std::sync::Arc;
use std::time::{Duration, Instant};

use jafari_core::flow::FrameSink;
use jafari_core::session::LocalSpawn;
use jafari_core::{Core, CoreOptions, Paths};
use tokio::sync::mpsc;

struct Sink(mpsc::UnboundedSender<Vec<u8>>);
impl FrameSink for Sink {
    fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
        self.0.send(frame).map_err(|_| "gone".to_owned())
    }
}

fn count(dir: &str) -> usize {
    std::fs::read_dir(dir).map(|d| d.count()).unwrap_or(0)
}

fn children_of_self() -> Vec<u32> {
    let me = std::process::id();
    std::fs::read_dir("/proc")
        .unwrap()
        .filter_map(|e| e.ok()?.file_name().to_str()?.parse::<u32>().ok())
        .filter(|pid| {
            std::fs::read_to_string(format!("/proc/{pid}/stat"))
                .ok()
                .and_then(|s| s.rsplit(')').next().map(str::to_owned))
                .and_then(|rest| {
                    rest.split_whitespace()
                        .nth(1)
                        .and_then(|p| p.parse::<u32>().ok())
                })
                == Some(me)
        })
        .collect()
}

async fn run(n: usize) {
    let dir = tempfile::tempdir().unwrap();
    let core: Arc<Core> = Core::open_with(
        Paths::under(dir.path()),
        CoreOptions {
            use_keychain: false,
            ..Default::default()
        },
    )
    .unwrap();
    let fds_before = count("/proc/self/fd");
    let threads_before = count("/proc/self/task");
    let started = Instant::now();

    let mut uis = Vec::new();
    for _ in 0..n {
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
        uis.push((info.id, rx, String::new()));
    }
    assert_eq!(core.sessions().list().len(), n);
    assert_eq!(children_of_self().len(), n, "one shell per session");

    // Every session gets different input; each must see only its own result.
    for (i, (id, _, _)) in uis.iter().enumerate() {
        core.sessions()
            .write(id, format!("echo ISO-$((5000+{i}))-END\n").into_bytes())
            .await
            .unwrap();
    }
    for (i, (id, rx, text)) in uis.iter_mut().enumerate() {
        let want = format!("ISO-{}-END", 5000 + i);
        tokio::time::timeout(Duration::from_secs(20), async {
            while !text.contains(&want) {
                let f = rx.recv().await.unwrap();
                core.ack(id, f.len() as u64);
                text.push_str(&String::from_utf8_lossy(&f));
            }
        })
        .await
        .unwrap_or_else(|_| panic!("session {i} did not answer"));
    }
    for (i, (_, _, text)) in uis.iter().enumerate() {
        for j in 0..n {
            if i != j {
                assert!(
                    !text.contains(&format!("ISO-{}-END", 5000 + j)),
                    "{i} saw {j}"
                );
            }
        }
    }
    let ready = started.elapsed();

    let reports = core.sessions().shutdown().await;
    assert_eq!(reports.len(), n);
    assert!(reports.iter().all(|r| r.confirmed));
    // Give the manager's cleanup tasks and waiter threads a moment.
    let deadline = Instant::now() + Duration::from_secs(5);
    while (!core.sessions().list().is_empty()
        || !children_of_self().is_empty()
        || count("/proc/self/task") > threads_before)
        && Instant::now() < deadline
    {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(core.sessions().list().is_empty(), "sessions left");
    assert!(core.streams().is_empty(), "flow registrations left");
    assert!(
        children_of_self().is_empty(),
        "shell processes left: {:?}",
        children_of_self()
    );
    assert!(
        count("/proc/self/task") <= threads_before,
        "threads: {} → {}",
        threads_before,
        count("/proc/self/task")
    );
    drop(uis);
    // fds: PTY masters, AsyncFd registrations and pipes must all be closed.
    let fds_after = count("/proc/self/fd");
    assert!(
        fds_after <= fds_before + 2,
        "fds leaked: {fds_before} → {fds_after}"
    );
    eprintln!(
        "{n} sessions: open+echo {ready:?}, closed in {:?}",
        started.elapsed() - ready
    );
}

// One test, sequential sizes: the fd/thread/process counts are per process.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_five_ten_thirty_sessions() {
    for n in [1, 5, 10, 30] {
        run(n).await;
    }
}
