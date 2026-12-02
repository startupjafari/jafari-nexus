//! SSH engine against the in-process server (runs on Linux, Windows, macOS).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use jafari_security::SecretString;
use jafari_ssh::testing::{HOST_KEY_1, HOST_KEY_2, TestServer};
use jafari_ssh::{
    Auth, Connection, HostKeyVerifier, Options, PtyRequest, ServerKey, Shell, ShellEvent, SshError,
    Target, Verification,
};

/// The core's known-hosts store, in memory.
#[derive(Default)]
struct Known(Mutex<HashMap<(String, u16), ServerKey>>);

impl Known {
    fn trust(&self, host: &str, port: u16, key: &ServerKey) {
        self.0
            .lock()
            .unwrap()
            .insert((host.into(), port), key.clone());
    }
}

impl HostKeyVerifier for Known {
    fn verify(&self, host: &str, port: u16, key: &ServerKey) -> Verification {
        match self.0.lock().unwrap().get(&(host.to_owned(), port)) {
            None => Verification::Unknown,
            Some(k) if k.public_key == key.public_key => Verification::Trusted,
            Some(k) => Verification::Changed {
                expected_fingerprint: k.fingerprint.clone(),
            },
        }
    }
}

fn target(port: u16, password: Option<&str>) -> Target {
    Target {
        host: "127.0.0.1".into(),
        port,
        username: "tester".into(),
        auth: Auth::Password(password.map(SecretString::new)),
    }
}

fn opts() -> Options {
    Options {
        connect_timeout: Duration::from_secs(5),
        keepalive_interval: None,
        keepalive_max: 3,
    }
}

async fn read_until(shell: &mut Shell, needle: &str) -> String {
    let mut text = String::new();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !text.contains(needle) {
            match shell.next().await {
                ShellEvent::Data(d) => text.push_str(&String::from_utf8_lossy(&d)),
                other => panic!("unexpected {other:?} while waiting for {needle:?}; got {text:?}"),
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timeout waiting for {needle:?}; got {text:?}"));
    text
}

#[tokio::test]
async fn unknown_key_is_rejected_then_trusted_key_connects() {
    let server = TestServer::start(HOST_KEY_1, "s3cret").await;
    let known = Arc::new(Known::default());
    let err = Connection::open(
        &target(server.port(), Some("s3cret")),
        None,
        &opts(),
        known.clone(),
    )
    .await
    .unwrap_err();
    let SshError::HostKey(problem) = &err else {
        panic!("expected a host key error, got {err:?}");
    };
    assert_eq!(err.code(), "ssh.hostkey_unknown");
    assert_eq!(problem.verification, Verification::Unknown);
    assert_eq!(
        problem.key, server.key,
        "the presented key is reported for the dialog"
    );
    assert!(problem.key.fingerprint.starts_with("SHA256:"));

    known.trust("127.0.0.1", server.port(), &problem.key);
    let conn = Connection::open(&target(server.port(), Some("s3cret")), None, &opts(), known)
        .await
        .expect("connect after trusting");
    let mut shell = conn
        .shell(&PtyRequest {
            term: "xterm-256color".into(),
            cols: 100,
            rows: 30,
        })
        .await
        .unwrap();
    read_until(&mut shell, "jafari-terminal-test-shell").await;
    let w = shell.writer();
    w.write_all("привет 🚀\r".as_bytes()).await.unwrap();
    read_until(&mut shell, "OUT:привет 🚀").await;
    w.write_all(b"size\r").await.unwrap();
    read_until(&mut shell, "SIZE:100x30").await;
    w.resize(132, 43).await.unwrap();
    w.write_all(b"size\r").await.unwrap();
    read_until(&mut shell, "SIZE:132x43").await;
    w.write_all(b"exit 7\r").await.unwrap();
    let exit = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match shell.next().await {
                ShellEvent::Exit { code, .. } => return code,
                ShellEvent::Closed => panic!("closed before exit status"),
                ShellEvent::Data(_) => {}
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(exit, 7);
    conn.close().await;
    server.stop();
}

#[tokio::test]
async fn changed_key_is_blocked() {
    let original = TestServer::start(HOST_KEY_1, "pw").await;
    let known = Arc::new(Known::default());
    known.trust("127.0.0.1", original.port(), &original.key);
    let addr = original.addr;
    original.stop();
    // Same address, different host key: what a MITM would look like.
    tokio::time::sleep(Duration::from_millis(50)).await;
    let impostor = TestServer::start_on(addr, HOST_KEY_2, "pw").await;
    let err = Connection::open(&target(addr.port(), Some("pw")), None, &opts(), known)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "ssh.hostkey_changed");
    let SshError::HostKey(p) = err else {
        unreachable!()
    };
    assert!(matches!(p.verification, Verification::Changed { .. }));
    assert_eq!(p.key, impostor.key);
    impostor.stop();
}

#[tokio::test]
async fn credentials_errors_are_distinct() {
    let server = TestServer::start(HOST_KEY_1, "right").await;
    let known = Arc::new(Known::default());
    known.trust("127.0.0.1", server.port(), &server.key);
    let err = Connection::open(
        &target(server.port(), Some("wrong")),
        None,
        &opts(),
        known.clone(),
    )
    .await
    .unwrap_err();
    assert_eq!(err.code(), "ssh.auth_failed", "{err:?}");
    let err = Connection::open(&target(server.port(), None), None, &opts(), known.clone())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "ssh.password_required");
    let mut key_target = target(server.port(), None);
    key_target.auth = Auth::Key {
        path: std::env::temp_dir().join("jafari-terminal-no-such-key"),
        passphrase: None,
    };
    let err = Connection::open(&key_target, None, &opts(), known)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "ssh.key_unreadable");
    server.stop();
}

#[tokio::test]
async fn network_failures_are_classified_and_bounded() {
    let known: Arc<dyn HostKeyVerifier> = Arc::new(Known::default());
    // Refused: a port nobody listens on.
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    let err = Connection::open(&target(port, Some("x")), None, &opts(), known.clone())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "ssh.refused", "{err:?}");

    // Tarpit: TCP accepts, no SSH banner ever arrives.
    let tarpit = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tport = tarpit.local_addr().unwrap().port();
    let hold = tokio::spawn(async move {
        let _conn = tarpit.accept().await;
        tokio::time::sleep(Duration::from_secs(30)).await;
    });
    let started = Instant::now();
    let short = Options {
        connect_timeout: Duration::from_secs(2),
        ..opts()
    };
    let err = Connection::open(&target(tport, Some("x")), None, &short, known.clone())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "ssh.timeout");
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "{:?}",
        started.elapsed()
    );
    assert!(err.is_transient());
    hold.abort();

    // DNS: reserved TLD that never resolves.
    let mut bad = target(22, Some("x"));
    bad.host = "jafari-terminal-test.invalid".into();
    let err = Connection::open(&bad, None, &opts(), known)
        .await
        .unwrap_err();
    assert!(
        matches!(err.code(), "ssh.dns" | "ssh.unreachable"),
        "unexpected {err:?}"
    );
}

#[tokio::test]
async fn dropped_connection_is_detected() {
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let known = Arc::new(Known::default());
    known.trust("127.0.0.1", server.port(), &server.key);
    let conn = Connection::open(&target(server.port(), Some("pw")), None, &opts(), known)
        .await
        .unwrap();
    let mut shell = conn
        .shell(&PtyRequest {
            term: "xterm".into(),
            cols: 80,
            rows: 24,
        })
        .await
        .unwrap();
    read_until(&mut shell, "jafari-terminal-test-shell").await;
    server.stop();
    let ev = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match shell.next().await {
                ShellEvent::Data(_) => continue,
                other => return other,
            }
        }
    })
    .await
    .expect("drop must be noticed");
    assert!(matches!(ev, ShellEvent::Closed), "{ev:?}");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(conn.is_closed());
}

#[tokio::test]
async fn keepalive_detects_a_frozen_server() {
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let known = Arc::new(Known::default());
    known.trust("127.0.0.1", server.port(), &server.key);
    let ka = Options {
        keepalive_interval: Some(Duration::from_millis(500)),
        keepalive_max: 3,
        ..opts()
    };
    let conn = Connection::open(&target(server.port(), Some("pw")), None, &ka, known)
        .await
        .unwrap();
    let mut shell = conn
        .shell(&PtyRequest {
            term: "xterm".into(),
            cols: 80,
            rows: 24,
        })
        .await
        .unwrap();
    read_until(&mut shell, "jafari-terminal-test-shell").await;
    server.freeze();
    let started = Instant::now();
    let ev = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match shell.next().await {
                ShellEvent::Data(_) => continue,
                other => return other,
            }
        }
    })
    .await
    .expect("keep-alive must detect the silent peer");
    assert!(matches!(ev, ShellEvent::Closed));
    let took = started.elapsed();
    // 3 unanswered keep-alives at 0.5 s → about 1.5–2.5 s.
    assert!(took < Duration::from_secs(5), "{took:?}");
    eprintln!("frozen server detected after {took:?}");
    server.stop();
}

#[tokio::test]
async fn probe_reports_each_stage() {
    use jafari_ssh::probe::{ProbeStage, probe};
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let known = Arc::new(Known::default());

    // Unknown key: every stage up to the key, then a host-key failure.
    let r = probe("127.0.0.1", server.port(), "tester", &opts(), known.clone()).await;
    assert_eq!(r.addresses, vec!["127.0.0.1"]);
    assert!(r.dns_ms.is_some() && r.tcp_ms.is_some());
    assert!(
        r.banner.as_deref().unwrap().starts_with("SSH-2.0-"),
        "{r:?}"
    );
    assert_eq!(
        r.host_key.as_ref().unwrap().fingerprint,
        server.key.fingerprint
    );
    assert_eq!(r.verification, Some(Verification::Unknown));
    let f = r.failure.as_ref().unwrap();
    assert_eq!(
        (f.stage, f.code.as_str()),
        (ProbeStage::HostKey, "ssh.hostkey_unknown")
    );
    assert!(r.auth_methods.is_none());
    // The probe never trusts anything by itself.
    assert_eq!(
        known.verify("127.0.0.1", server.port(), &server.key),
        Verification::Unknown
    );

    // Trusted: methods offered, no login.
    known.trust("127.0.0.1", server.port(), &server.key);
    let r = probe("127.0.0.1", server.port(), "tester", &opts(), known.clone()).await;
    assert!(r.ok(), "{r:?}");
    assert_eq!(r.verification, Some(Verification::Trusted));
    assert_eq!(r.auth_methods, Some(vec!["password".to_owned()]));
    assert!(r.handshake_ms.is_some());

    // Changed key.
    let port = server.port();
    server.stop();
    tokio::time::sleep(Duration::from_millis(100)).await; // abort is asynchronous
    let impostor = TestServer::start_on(
        format!("127.0.0.1:{port}").parse().unwrap(),
        HOST_KEY_2,
        "pw",
    )
    .await;
    let r = probe("127.0.0.1", port, "tester", &opts(), known.clone()).await;
    assert!(matches!(r.verification, Some(Verification::Changed { .. })));
    assert_eq!(r.failure.unwrap().code, "ssh.hostkey_changed");

    // Nothing listening.
    impostor.stop();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let r = probe("127.0.0.1", port, "tester", &opts(), known.clone()).await;
    let f = r.failure.unwrap();
    assert_eq!((f.stage, f.code.as_str()), (ProbeStage::Tcp, "ssh.refused"));

    // Name that cannot resolve (RFC 6761 reserves .invalid).
    let r = probe("no-such-host.invalid", 22, "tester", &opts(), known).await;
    assert_eq!(r.failure.unwrap().stage, ProbeStage::Dns);
}

#[tokio::test]
async fn probe_rejects_a_non_ssh_service() {
    use jafari_ssh::probe::{ProbeStage, probe};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        use tokio::io::AsyncWriteExt;
        while let Ok((mut s, _)) = listener.accept().await {
            let _ = s.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n").await;
            // Keep it open: the probe must not hang on a silent peer either.
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
    let mut o = opts();
    o.connect_timeout = Duration::from_secs(1);
    let r = probe("127.0.0.1", port, "tester", &o, Arc::new(Known::default())).await;
    let f = r.failure.unwrap();
    assert_eq!(f.stage, ProbeStage::Banner, "{f:?}");
}
