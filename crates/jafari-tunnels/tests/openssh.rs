//! Tunnels against real OpenSSH in Docker (scripts/test-ssh-openssh.sh).

use std::sync::Arc;
use std::time::Duration;

use jafari_security::SecretString;
use jafari_ssh::{Auth, Connection, HostKeyVerifier, Options, ServerKey, Target, Verification};
use jafari_tunnels::{Tunnel, TunnelKind, TunnelSpec, port_available};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

struct Trust;
impl HostKeyVerifier for Trust {
    fn verify(&self, _: &str, _: u16, _: &ServerKey) -> Verification {
        Verification::Trusted
    }
}

fn target() -> Option<Target> {
    Some(Target {
        host: std::env::var("JAFARI_TERMINAL_SSH_ADDR_HOST").ok()?,
        port: std::env::var("JAFARI_TERMINAL_SSH_ADDR_PORT")
            .ok()?
            .parse()
            .ok()?,
        username: std::env::var("JAFARI_TERMINAL_SSH_USER").ok()?,
        auth: Auth::Password(Some(SecretString::new(
            std::env::var("JAFARI_TERMINAL_SSH_PASSWORD").ok()?,
        ))),
    })
}

macro_rules! fixture {
    () => {
        match target() {
            Some(t) => t,
            None => {
                eprintln!("SKIP: OpenSSH fixture not running");
                return;
            }
        }
    };
}

async fn banner(addr: &str) -> String {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let mut b = [0u8; 64];
    let n = tokio::time::timeout(Duration::from_secs(5), s.read(&mut b))
        .await
        .unwrap()
        .unwrap();
    String::from_utf8_lossy(&b[..n]).trim().to_owned()
}

#[tokio::test]
async fn local_and_socks_reach_a_host_behind_the_bastion() {
    let t = fixture!();
    let conn = Arc::new(
        Connection::open(&t, None, &Options::default(), Arc::new(Trust))
            .await
            .unwrap(),
    );
    let target_host = std::env::var("JAFARI_TERMINAL_SSH_TARGET_HOST").unwrap();
    let local = Tunnel::start(
        conn.clone(),
        None,
        &TunnelSpec {
            kind: TunnelKind::Local,
            bind_host: "127.0.0.1".into(),
            bind_port: 0,
            target_host: target_host.clone(),
            target_port: 22,
        },
    )
    .await
    .unwrap();
    assert!(
        banner(&local.listening)
            .await
            .starts_with("SSH-2.0-OpenSSH"),
        "target sshd reached through bastion"
    );

    let socks = Tunnel::start(
        conn.clone(),
        None,
        &TunnelSpec {
            kind: TunnelKind::Dynamic,
            bind_host: "127.0.0.1".into(),
            bind_port: 0,
            target_host: String::new(),
            target_port: 0,
        },
    )
    .await
    .unwrap();
    let mut s = TcpStream::connect(&socks.listening).await.unwrap();
    s.write_all(&[5, 1, 0]).await.unwrap();
    let mut b = [0u8; 2];
    s.read_exact(&mut b).await.unwrap();
    let mut req = vec![5, 1, 0, 3, target_host.len() as u8];
    req.extend_from_slice(target_host.as_bytes());
    req.extend_from_slice(&22u16.to_be_bytes());
    s.write_all(&req).await.unwrap();
    let mut rep = [0u8; 10];
    s.read_exact(&mut rep).await.unwrap();
    assert_eq!(rep[1], 0);
    let mut line = [0u8; 32];
    let n = s.read(&mut line).await.unwrap();
    assert!(
        line[..n].starts_with(b"SSH-2.0-OpenSSH"),
        "SOCKS by host name resolved on the server side"
    );

    let (l1, l2) = (local.listening.clone(), socks.listening.clone());
    local.stop().await;
    socks.stop().await;
    for a in [l1, l2] {
        let port: u16 = a.rsplit(':').next().unwrap().parse().unwrap();
        assert!(port_available("127.0.0.1", port).await);
    }
}

#[tokio::test]
async fn remote_forward_from_the_server_back_to_us() {
    let t = fixture!();
    let (conn, rx) =
        Connection::open_with_forwarding(&t, None, &Options::default(), Arc::new(Trust))
            .await
            .unwrap();
    let conn = Arc::new(conn);
    let local = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let local_port = local.local_addr().unwrap().port();
    let got = tokio::spawn(async move {
        let (mut s, _) = local.accept().await.unwrap();
        let mut buf = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut buf)).await;
        String::from_utf8_lossy(&buf).into_owned()
    });
    let tunnel = Tunnel::start(
        conn.clone(),
        Some(rx),
        &TunnelSpec {
            kind: TunnelKind::Remote,
            bind_host: "127.0.0.1".into(),
            bind_port: 0,
            target_host: "127.0.0.1".into(),
            target_port: local_port,
        },
    )
    .await
    .unwrap();
    let port: u16 = tunnel
        .listening
        .rsplit(':')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    conn.exec(&format!("echo ping-from-server | nc -w 1 127.0.0.1 {port}"))
        .await
        .unwrap();
    assert!(got.await.unwrap().contains("ping-from-server"));
    tunnel.stop().await;
    let (_, code) = conn
        .exec(&format!("nc -z -w 1 127.0.0.1 {port}"))
        .await
        .unwrap();
    assert_ne!(code, Some(0), "server-side port closed after stop");
}
