//! Session Manager with real local shells (Unix): output path, flow control,
//! lifecycle events, independence of concurrent sessions.

#![cfg(unix)]

use std::sync::Arc;
use std::time::Duration;

use jafari_core::flow::FrameSink;
use jafari_core::session::LocalSpawn;
use jafari_core::{Core, CoreEvent, Paths, SessionState};
use tokio::sync::mpsc;

struct ChannelSink(mpsc::UnboundedSender<Vec<u8>>);

impl FrameSink for ChannelSink {
    fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
        self.0
            .send(frame)
            .map_err(|_| "receiver dropped".to_owned())
    }
}

/// Consumer side of one session, like the UI: receives frames and acks them.
struct Ui {
    id: String,
    rx: mpsc::UnboundedReceiver<Vec<u8>>,
    text: String,
    received: u64,
}

impl Ui {
    async fn expect(&mut self, core: &Core, needle: &str, limit: Duration) {
        let deadline = tokio::time::Instant::now() + limit;
        while !self.text.contains(needle) {
            let frame = tokio::time::timeout_at(deadline, self.rx.recv())
                .await
                .unwrap_or_else(|_| {
                    panic!("timeout waiting for {needle:?}; got {:?}", tail(&self.text))
                })
                .expect("stream ended");
            self.received += frame.len() as u64;
            core.ack(&self.id, frame.len() as u64);
            self.text.push_str(&String::from_utf8_lossy(&frame));
            if self.text.len() > 1 << 20 {
                self.text = tail(&self.text);
            }
        }
    }
}

fn tail(s: &str) -> String {
    s.chars()
        .rev()
        .take(2000)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

fn core() -> (tempfile::TempDir, Arc<Core>) {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::open(Paths::under(dir.path())).unwrap();
    (dir, core)
}

async fn open(core: &Core, shell: &str) -> Ui {
    let (tx, rx) = mpsc::unbounded_channel();
    let info = core
        .sessions()
        .open_local(
            LocalSpawn {
                shell_id: Some(shell.into()),
                cols: 100,
                rows: 30,
                cwd: None,
            },
            Box::new(ChannelSink(tx)),
        )
        .await
        .expect("open");
    assert_eq!(info.state, SessionState::Connected);
    Ui {
        id: info.id,
        rx,
        text: String::new(),
        received: 0,
    }
}

async fn write(core: &Core, ui: &Ui, s: &str) {
    core.sessions()
        .write(&ui.id, s.as_bytes().to_vec())
        .await
        .unwrap();
}

#[tokio::test]
async fn round_trip_resize_and_utf8() {
    let (_d, core) = core();
    let mut ui = open(&core, "sh").await;
    write(&core, &ui, "echo R1:$((6*7))\n").await;
    ui.expect(&core, "R1:42", Duration::from_secs(5)).await;
    core.sessions().resize(&ui.id, 120, 40).await.unwrap();
    write(&core, &ui, "echo R2:$(stty size)\n").await;
    ui.expect(&core, "R2:40 120", Duration::from_secs(5)).await;
    write(&core, &ui, "printf 'R3:%s\\n' 'привет 🚀'\n").await;
    ui.expect(&core, "R3:привет 🚀", Duration::from_secs(5))
        .await;
    let err = core.sessions().resize(&ui.id, 0, 0).await.unwrap_err();
    assert_eq!(err.code(), "validation.invalid");
    // Checked by the manager, before any backend: an SSH session would
    // otherwise keep the size for its next PTY request unchecked.
    for (cols, rows) in [(0, 24), (80, 0), (1001, 24), (80, 501)] {
        let err = core
            .sessions()
            .resize("no-such-session", cols, rows)
            .await
            .unwrap_err();
        assert_eq!(err.code(), "validation.invalid", "{cols}x{rows}");
    }
    core.sessions().close(&ui.id).await.unwrap();
}

#[tokio::test]
async fn exit_is_reported_then_close_cleans_up() {
    let (_d, core) = core();
    let mut events = core.events().subscribe();
    let mut ui = open(&core, "sh").await;
    write(&core, &ui, "echo BYE; exit 5\n").await;
    ui.expect(&core, "BYE", Duration::from_secs(5)).await;
    let exited = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(CoreEvent::SessionChanged { session }) = events.recv().await
                && session.state == SessionState::Disconnected
            {
                return session;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(exited.exit.unwrap().code, 5);
    assert_eq!(
        core.sessions().list().len(),
        1,
        "exited session stays until closed"
    );

    let report = core.sessions().close(&ui.id).await.unwrap();
    assert_eq!(report.method, jafari_core::pty::CloseMethod::AlreadyExited);
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if let Ok(CoreEvent::SessionClosed { id }) = events.recv().await {
                assert_eq!(id, ui.id);
                return;
            }
        }
    })
    .await
    .unwrap();
    assert!(core.sessions().list().is_empty());
    assert!(core.streams().is_empty(), "flow registration removed");
    assert_eq!(core.sessions().get(&ui.id).unwrap_err().code(), "not_found");
}

/// Without acks the core must stop reading the PTY: in-flight bytes stay
/// bounded and the producing program blocks. Acks resume the stream.
#[tokio::test]
async fn unacknowledged_output_is_bounded_and_resumes() {
    let (_d, core) = core();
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
            Box::new(ChannelSink(tx)),
        )
        .await
        .unwrap();
    core.sessions()
        .write(
            &info.id,
            b"yes flow-control-check | head -c 20000000; echo FC:DONE\n".to_vec(),
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(800)).await;
    let mut held = 0u64;
    let mut frames = Vec::new();
    while let Ok(f) = rx.try_recv() {
        held += f.len() as u64;
        frames.push(f.len() as u64);
    }
    let limit = jafari_core::flow::DEFAULT_HIGH_WATERMARK + 64 * 1024;
    assert!(held > 0, "some output must arrive");
    assert!(
        held <= limit,
        "{held} bytes delivered without acks (limit {limit})"
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        rx.try_recv().is_err(),
        "stream must stay paused without acks"
    );

    // Acknowledge and keep consuming: the 20 MB finish.
    for n in frames {
        core.ack(&info.id, n);
    }
    let mut text = String::new();
    let mut total = held;
    tokio::time::timeout(Duration::from_secs(30), async {
        while !text.contains("FC:DONE") {
            let f = rx.recv().await.unwrap();
            total += f.len() as u64;
            core.ack(&info.id, f.len() as u64);
            text = tail(&format!("{text}{}", String::from_utf8_lossy(&f)));
        }
    })
    .await
    .expect("stream resumed after acks");
    assert!(total >= 20_000_000, "{total}");
    core.sessions().close(&info.id).await.unwrap();
}

#[tokio::test]
async fn consumer_can_detach_and_reattach() {
    struct Broken;
    impl FrameSink for Broken {
        fn send(&mut self, _: Vec<u8>) -> Result<(), String> {
            Err("window reloaded".into())
        }
    }
    let (_d, core) = core();
    let info = core
        .sessions()
        .open_local(
            LocalSpawn {
                shell_id: Some("sh".into()),
                cols: 80,
                rows: 24,
                cwd: None,
            },
            Box::new(Broken),
        )
        .await
        .unwrap();
    core.sessions()
        .write(&info.id, b"echo LOST\n".to_vec())
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(
        core.sessions().get(&info.id).unwrap().state,
        SessionState::Connected
    );

    let (tx, rx) = mpsc::unbounded_channel();
    core.sessions()
        .attach(&info.id, Box::new(ChannelSink(tx)))
        .await
        .unwrap();
    let mut ui = Ui {
        id: info.id.clone(),
        rx,
        text: String::new(),
        received: 0,
    };
    core.sessions()
        .write(&info.id, b"echo BACK:$((2*21))\n".to_vec())
        .await
        .unwrap();
    ui.expect(&core, "BACK:42", Duration::from_secs(5)).await;
    core.sessions().close(&info.id).await.unwrap();
}

/// 10 concurrent sessions: each sees only its own output (no cross-talk).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn concurrent_sessions_are_independent() {
    let (_d, core) = core();
    let mut uis = Vec::new();
    for _ in 0..10 {
        uis.push(open(&core, "sh").await);
    }
    for (i, ui) in uis.iter().enumerate() {
        write(&core, ui, &format!("echo ISO-$((1000+{i}))-END\n")).await;
    }
    for (i, ui) in uis.iter_mut().enumerate() {
        ui.expect(
            &core,
            &format!("ISO-{}-END", 1000 + i),
            Duration::from_secs(10),
        )
        .await;
    }
    for (i, ui) in uis.iter().enumerate() {
        for j in 0..10 {
            if i != j {
                assert!(
                    !ui.text.contains(&format!("ISO-{}-END", 1000 + j)),
                    "session {i} saw output of {j}"
                );
            }
        }
        assert!(ui.received > 0);
    }
    let reports = core.sessions().shutdown().await;
    assert_eq!(reports.len(), 10);
    assert!(reports.iter().all(|r| r.confirmed), "{reports:?}");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(core.sessions().list().is_empty());
}

#[tokio::test]
async fn rejects_unknown_shell_and_oversized_input() {
    let (_d, core) = core();
    let (tx, _rx) = mpsc::unbounded_channel();
    let err = core
        .sessions()
        .open_local(
            LocalSpawn {
                shell_id: Some("no-such-shell".into()),
                cols: 80,
                rows: 24,
                cwd: None,
            },
            Box::new(ChannelSink(tx)),
        )
        .await
        .unwrap_err();
    assert_eq!(err.code(), "pty.shell_not_found");

    let ui = open(&core, "sh").await;
    let err = core
        .sessions()
        .write(
            &ui.id,
            vec![b'x'; jafari_core::session::MAX_INPUT_BYTES + 1],
        )
        .await
        .unwrap_err();
    assert_eq!(err.code(), "validation.invalid");
    assert_eq!(
        core.sessions()
            .write("missing", b"x".to_vec())
            .await
            .unwrap_err()
            .code(),
        "not_found"
    );
    core.sessions().close(&ui.id).await.unwrap();
}
