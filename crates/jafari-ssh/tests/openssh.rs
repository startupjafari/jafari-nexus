//! Against real OpenSSH in Docker (scripts/test-ssh-openssh.sh). Skipped
//! with a message when the fixture environment is not present.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use jafari_security::SecretString;
use jafari_ssh::{
    Auth, Connection, HostKeyVerifier, Options, PtyRequest, ServerKey, Shell, ShellEvent, SshError,
    Target, Verification,
};

struct Env {
    host: String,
    port: u16,
    user: String,
    password: String,
    key: PathBuf,
    passphrase: String,
    bastion_container: String,
    target_host: String,
    bastion_fps: String,
}

fn env() -> Option<Env> {
    let get = |k: &str| std::env::var(k).ok();
    Some(Env {
        host: get("JAFARI_TERMINAL_SSH_ADDR_HOST")?,
        port: get("JAFARI_TERMINAL_SSH_ADDR_PORT")?.parse().ok()?,
        user: get("JAFARI_TERMINAL_SSH_USER")?,
        password: get("JAFARI_TERMINAL_SSH_PASSWORD")?,
        key: get("JAFARI_TERMINAL_SSH_KEY")?.into(),
        passphrase: get("JAFARI_TERMINAL_SSH_KEY_PASSPHRASE")?,
        bastion_container: get("JAFARI_TERMINAL_SSH_BASTION_CONTAINER")?,
        target_host: get("JAFARI_TERMINAL_SSH_TARGET_HOST")?,
        bastion_fps: get("JAFARI_TERMINAL_SSH_BASTION_FPS")?,
    })
}

/// `docker pause` affects every test using the bastion: that test runs
/// exclusively, the others share the fixture.
static GATE: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());

macro_rules! fixture {
    () => {
        match env() {
            Some(e) => e,
            None => {
                eprintln!("SKIP: OpenSSH fixture not running (scripts/test-ssh-openssh.sh)");
                return;
            }
        }
    };
}

/// Trust-on-confirm store: tests trust what they decided to trust.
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

fn opts() -> Options {
    Options {
        connect_timeout: Duration::from_secs(10),
        keepalive_interval: None,
        keepalive_max: 3,
    }
}

fn password_target(e: &Env, password: &str) -> Target {
    Target {
        host: e.host.clone(),
        port: e.port,
        username: e.user.clone(),
        auth: Auth::Password(Some(SecretString::new(password))),
    }
}

/// Learns the bastion key the way the UI does: first attempt fails as Unknown.
async fn trusted(e: &Env) -> Arc<Known> {
    let known = Arc::new(Known::default());
    let err = Connection::open(
        &password_target(e, &e.password),
        None,
        &opts(),
        known.clone(),
    )
    .await
    .unwrap_err();
    let SshError::HostKey(p) = err else {
        panic!("expected unknown key, got {err:?}")
    };
    known.trust(&e.host, e.port, &p.key);
    known
}

async fn read_until(shell: &mut Shell, needle: &str) -> String {
    let mut text = String::new();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !text.contains(needle) {
            match shell.next().await {
                ShellEvent::Data(d) => text.push_str(&String::from_utf8_lossy(&d)),
                other => panic!("{other:?} while waiting for {needle:?}; got {text:?}"),
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timeout waiting for {needle:?}; got {text:?}"));
    text
}

#[tokio::test]
async fn host_key_fingerprint_matches_ssh_keygen() {
    let e = fixture!();
    let _gate = GATE.read().await;
    let known = Arc::new(Known::default());
    let err = Connection::open(&password_target(&e, &e.password), None, &opts(), known)
        .await
        .unwrap_err();
    assert_eq!(err.code(), "ssh.hostkey_unknown");
    let SshError::HostKey(p) = err else {
        unreachable!()
    };
    assert!(
        e.bastion_fps
            .split_whitespace()
            .any(|w| w == p.key.fingerprint),
        "{} not in {}",
        p.key.fingerprint,
        e.bastion_fps
    );
    // ADR-0002: the negotiated host key is a modern algorithm, never ssh-rsa/SHA-1.
    assert_ne!(p.key.algorithm, "ssh-rsa");
}

#[tokio::test]
async fn password_shell_utf8_resize_ctrl_c_and_exit_status() {
    let e = fixture!();
    let _gate = GATE.read().await;
    let known = trusted(&e).await;
    let conn = Connection::open(&password_target(&e, &e.password), None, &opts(), known)
        .await
        .unwrap();
    let mut shell = conn
        .shell(&PtyRequest {
            term: "xterm-256color".into(),
            cols: 80,
            rows: 24,
        })
        .await
        .unwrap();
    let w = shell.writer();
    w.write_all(b"echo M1:$TERM:$(stty size)\n").await.unwrap();
    read_until(&mut shell, "M1:xterm-256color:24 80").await;
    w.write_all("printf 'M2:%s\\n' 'мир 🚀 漢字'\n".as_bytes())
        .await
        .unwrap();
    read_until(&mut shell, "M2:мир 🚀 漢字").await;
    w.resize(132, 43).await.unwrap();
    w.write_all(b"echo M3:$(stty size)\n").await.unwrap();
    read_until(&mut shell, "M3:43 132").await;
    w.write_all(b"sleep 30\n").await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    w.write_all(b"\x03").await.unwrap();
    w.write_all(b"echo M4:$?\n").await.unwrap();
    read_until(&mut shell, "M4:130").await;
    w.write_all(b"exit 4\n").await.unwrap();
    let code = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match shell.next().await {
                ShellEvent::Exit { code, .. } => return code,
                ShellEvent::Closed => panic!("closed without status"),
                ShellEvent::Data(_) => {}
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(code, 4);
    conn.close().await;
}

#[tokio::test]
async fn wrong_password_then_key_and_agent() {
    let e = fixture!();
    let _gate = GATE.read().await;
    let known = trusted(&e).await;
    let err = Connection::open(
        &password_target(&e, "definitely-wrong"),
        None,
        &opts(),
        known.clone(),
    )
    .await
    .unwrap_err();
    assert_eq!(err.code(), "ssh.auth_failed");

    let key = |pass: Option<&str>| Target {
        host: e.host.clone(),
        port: e.port,
        username: e.user.clone(),
        auth: Auth::Key {
            path: e.key.clone(),
            passphrase: pass.map(SecretString::new),
        },
    };
    let err = Connection::open(&key(None), None, &opts(), known.clone())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "ssh.passphrase_required");
    let err = Connection::open(&key(Some("nope")), None, &opts(), known.clone())
        .await
        .unwrap_err();
    assert_eq!(err.code(), "ssh.wrong_passphrase");
    let conn = Connection::open(&key(Some(&e.passphrase)), None, &opts(), known.clone())
        .await
        .expect("encrypted key with the right passphrase");
    assert_eq!(conn.exec("whoami").await.unwrap().0.trim(), e.user);
    conn.close().await;

    let agent = Target {
        host: e.host.clone(),
        port: e.port,
        username: e.user.clone(),
        auth: Auth::Agent,
    };
    let conn = Connection::open(&agent, None, &opts(), known)
        .await
        .expect("agent auth");
    let (out, code) = conn.exec("echo agent-ok; exit 3").await.unwrap();
    assert!(out.contains("agent-ok"));
    assert_eq!(code, Some(3));
    conn.close().await;
}

#[tokio::test]
async fn jump_host_verifies_each_hop_independently() {
    let e = fixture!();
    let _gate = GATE.read().await;
    let known = trusted(&e).await;
    let bastion = password_target(&e, &e.password);
    let target = Target {
        host: e.target_host.clone(),
        port: 22,
        username: e.user.clone(),
        auth: Auth::Password(Some(SecretString::new(&e.password))),
    };
    // Bastion trusted, target not: the target's own key is asked for.
    let err = Connection::open(&target, Some(&bastion), &opts(), known.clone())
        .await
        .unwrap_err();
    let SshError::HostKey(p) = err else {
        panic!("{err:?}")
    };
    assert!(!p.via_jump);
    assert_eq!(p.host, e.target_host);
    let bastion_key = known
        .0
        .lock()
        .unwrap()
        .get(&(e.host.clone(), e.port))
        .cloned()
        .unwrap();
    assert_ne!(
        p.key, bastion_key,
        "fixture must give the hops different keys"
    );
    known.trust(&e.target_host, 22, &p.key);
    let conn = Connection::open(&target, Some(&bastion), &opts(), known.clone())
        .await
        .expect("via bastion");
    assert_eq!(
        conn.exec("hostname").await.unwrap().0.trim(),
        "jafari-terminal-target"
    );
    conn.close().await;

    // Unknown bastion key is reported as the jump hop's problem.
    let fresh = Arc::new(Known::default());
    let err = Connection::open(&target, Some(&bastion), &opts(), fresh)
        .await
        .unwrap_err();
    let SshError::HostKey(p) = err else {
        panic!("{err:?}")
    };
    assert!(p.via_jump);
}

/// `docker pause` freezes the server: only keep-alives notice. Then the
/// server comes back and a new connection succeeds (reconnect path).
#[tokio::test]
async fn frozen_server_detected_then_reconnect() {
    let e = fixture!();
    let _gate = GATE.write().await;
    let known = trusted(&e).await;
    let ka = Options {
        keepalive_interval: Some(Duration::from_secs(1)),
        keepalive_max: 3,
        ..opts()
    };
    let conn = Connection::open(&password_target(&e, &e.password), None, &ka, known.clone())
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
    shell.writer().write_all(b"echo READY\n").await.unwrap();
    read_until(&mut shell, "READY").await;
    let docker = |args: &[&str]| {
        assert!(
            std::process::Command::new("docker")
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    };
    docker(&["pause", &e.bastion_container]);
    let started = Instant::now();
    let ev = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            match shell.next().await {
                ShellEvent::Data(_) => continue,
                other => return other,
            }
        }
    })
    .await;
    docker(&["unpause", &e.bastion_container]);
    assert!(matches!(ev, Ok(ShellEvent::Closed)), "{ev:?}");
    let detected = started.elapsed();
    let started = Instant::now();
    let again = Connection::open(&password_target(&e, &e.password), None, &ka, known)
        .await
        .expect("reconnect after the server is back");
    eprintln!(
        "frozen detected after {detected:?}; reconnected in {:?}",
        started.elapsed()
    );
    again.close().await;
}

#[tokio::test]
async fn thirty_concurrent_shells() {
    let e = fixture!();
    let _gate = GATE.read().await;
    let known = trusted(&e).await;
    let started = Instant::now();
    let mut tasks = tokio::task::JoinSet::new();
    for i in 0..30 {
        let target = password_target(&e, &e.password);
        let known = known.clone();
        tasks.spawn(async move {
            let conn = Connection::open(&target, None, &opts(), known)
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
            shell
                .writer()
                .write_all(format!("echo ISO-$((1000+{i}))\n").as_bytes())
                .await
                .unwrap();
            let text = read_until(&mut shell, &format!("ISO-{}", 1000 + i)).await;
            for j in 0..30 {
                if j != i {
                    assert!(
                        !text.contains(&format!("ISO-{}\r", 1000 + j)),
                        "cross-talk {i}/{j}"
                    );
                }
            }
            conn.close().await;
        });
    }
    while let Some(r) = tasks.join_next().await {
        r.unwrap();
    }
    eprintln!(
        "30 concurrent connect+auth+shell+echo: {:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn probe_real_openssh() {
    let e = fixture!();
    let _g = GATE.read().await;
    let known = Arc::new(Known::default());
    let opts = Options {
        connect_timeout: Duration::from_secs(5),
        ..Default::default()
    };
    let r = jafari_ssh::probe::probe(&e.host, e.port, &e.user, &opts, known.clone()).await;
    assert!(
        r.banner.as_deref().unwrap().starts_with("SSH-2.0-OpenSSH"),
        "{r:?}"
    );
    let key = r.host_key.clone().unwrap();
    assert!(
        e.bastion_fps.contains(&key.fingerprint),
        "{} not in {}",
        key.fingerprint,
        e.bastion_fps
    );
    assert_eq!(r.failure.unwrap().code, "ssh.hostkey_unknown");

    known.trust(&e.host, e.port, &key);
    let r = jafari_ssh::probe::probe(&e.host, e.port, &e.user, &opts, known).await;
    assert!(r.ok(), "{r:?}");
    let methods = r.auth_methods.unwrap();
    assert!(methods.contains(&"publickey".to_owned()), "{methods:?}");
    assert!(methods.contains(&"password".to_owned()), "{methods:?}");
}
