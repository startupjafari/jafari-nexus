//! Tunnel Manager with the in-process SSH server (every OS): start, traffic,
//! SSH drop → port closed → reconnect, stop, busy port, host key, cleanup.

use std::sync::Arc;
use std::time::Duration;

use jafari_core::security::{KdfParams, SecretString};
use jafari_core::session::SshCredentials;
use jafari_core::ssh::testing::{HOST_KEY_1, TestServer};
use jafari_core::storage::{SshProfileInput, TunnelInput, TunnelType};
use jafari_core::tunnels::{TunnelState, TunnelStatus};
use jafari_core::{Core, CoreEvent, CoreOptions, Paths};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;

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

async fn echo() -> u16 {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            tokio::spawn(async move {
                let mut b = [0u8; 256];
                while let Ok(n) = s.read(&mut b).await {
                    if n == 0 || s.write_all(&b[..n]).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    port
}

async fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn wait(
    ev: &mut broadcast::Receiver<CoreEvent>,
    id: &str,
    want: TunnelState,
) -> TunnelStatus {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Ok(CoreEvent::TunnelChanged { status }) = ev.recv().await
                && status.id == id
                && status.state == want
            {
                return *status;
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("tunnel never reached {want:?}"))
}

fn pw() -> SshCredentials {
    SshCredentials {
        password: Some(SecretString::new("pw")),
        ..Default::default()
    }
}

async fn trusted_tunnel(
    core: &Core,
    server: &TestServer,
    kind: TunnelType,
    bind: u16,
    target: u16,
) -> String {
    let mut p = SshProfileInput::new("srv", "127.0.0.1", "t");
    p.port = server.port();
    p.keepalive_secs = 1;
    let profile = core.create_profile(p).await.unwrap();
    let t = core
        .create_tunnel(TunnelInput {
            name: "t".into(),
            profile_id: profile.id,
            kind,
            bind_host: "127.0.0.1".into(),
            bind_port: bind,
            target_host: "127.0.0.1".into(),
            target_port: target,
            auto_start: false,
        })
        .await
        .unwrap();
    // First start: unknown host key → error with a token → trust.
    let mut ev = core.events().subscribe();
    core.tunnels().start(&t.id, pw()).await.unwrap();
    let st = wait(&mut ev, &t.id, TunnelState::Error).await;
    let err = st.error.unwrap();
    assert_eq!(err.code, "ssh.hostkey_unknown");
    core.trust_host_key(err.details.unwrap()["token"].as_str().unwrap())
        .await
        .unwrap();
    t.id
}

async fn roundtrip(port: u16, msg: &[u8]) -> Vec<u8> {
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    s.write_all(msg).await.unwrap();
    let mut b = vec![0u8; msg.len()];
    tokio::time::timeout(Duration::from_secs(5), s.read_exact(&mut b))
        .await
        .unwrap()
        .unwrap();
    b
}

#[tokio::test]
async fn local_tunnel_lifecycle_with_ssh_drop_and_reconnect() {
    let (_d, core) = core();
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let target = echo().await;
    let port = free_port().await;
    let id = trusted_tunnel(&core, &server, TunnelType::Local, port, target).await;
    let mut ev = core.events().subscribe();
    core.tunnels().start(&id, pw()).await.unwrap();
    let running = wait(&mut ev, &id, TunnelState::Running).await;
    assert_eq!(
        running.listening.as_deref(),
        Some(format!("127.0.0.1:{port}").as_str())
    );
    assert_eq!(
        roundtrip(port, b"through the tunnel").await,
        b"through the tunnel"
    );
    assert!(
        core.tunnels().start(&id, pw()).await.is_err(),
        "already running"
    );

    // SSH drops: the local port must close (no dead listener), then reconnect.
    let addr = server.addr;
    server.stop();
    wait(&mut ev, &id, TunnelState::Reconnecting).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(
        TcpStream::connect(("127.0.0.1", port)).await.is_err(),
        "port closed while SSH is down"
    );
    let back = TestServer::start_on(addr, HOST_KEY_1, "pw").await;
    wait(&mut ev, &id, TunnelState::Running).await;
    assert_eq!(roundtrip(port, b"again").await, b"again");

    core.tunnels().stop(&id).await.unwrap();
    assert!(
        TcpStream::connect(("127.0.0.1", port)).await.is_err(),
        "no listening port left after stop"
    );
    assert_eq!(core.tunnels().status(&id).state, TunnelState::Stopped);
    // Restart works.
    core.tunnels().start(&id, pw()).await.unwrap();
    wait(&mut ev, &id, TunnelState::Running).await;
    core.tunnels().stop_all().await;
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    back.stop();
}

#[tokio::test]
async fn busy_port_is_reported_and_nothing_stays_open() {
    let (_d, core) = core();
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let busy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = busy.local_addr().unwrap().port();
    let id = trusted_tunnel(&core, &server, TunnelType::Dynamic, port, 0).await;
    let mut ev = core.events().subscribe();
    core.tunnels().start(&id, pw()).await.unwrap();
    let st = wait(&mut ev, &id, TunnelState::Error).await;
    assert_eq!(st.error.unwrap().code, "tunnel.port_in_use");
    drop(busy);
    // Freed by the other program: now it starts.
    core.tunnels().start(&id, pw()).await.unwrap();
    wait(&mut ev, &id, TunnelState::Running).await;
    core.tunnels().stop(&id).await.unwrap();
    server.stop();
}

#[tokio::test]
async fn remote_tunnel_and_missing_password() {
    let (_d, core) = core();
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let target = echo().await;
    let id = trusted_tunnel(&core, &server, TunnelType::Remote, 0, target).await;
    let mut ev = core.events().subscribe();
    // No password saved or given: the UI must ask.
    core.tunnels()
        .start(&id, SshCredentials::default())
        .await
        .unwrap();
    assert_eq!(
        wait(&mut ev, &id, TunnelState::Error)
            .await
            .error
            .unwrap()
            .code,
        "ssh.password_required"
    );
    core.tunnels().start(&id, pw()).await.unwrap();
    let st = wait(&mut ev, &id, TunnelState::Running).await;
    let port: u16 = st
        .listening
        .unwrap()
        .rsplit(':')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    assert_eq!(roundtrip(port, b"server-side").await, b"server-side");
    // Deleting a tunnel stops it.
    core.delete_tunnel(id.clone()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    server.stop();
}

#[tokio::test]
async fn deleting_the_server_stops_its_tunnels_and_a_second_start_conflicts() {
    let (_d, core) = core();
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let target = echo().await;
    let port = free_port().await;
    let id = trusted_tunnel(&core, &server, TunnelType::Local, port, target).await;
    let mut ev = core.events().subscribe();
    core.tunnels().start(&id, pw()).await.unwrap();
    let err = core.tunnels().start(&id, pw()).await.unwrap_err();
    assert_eq!(err.code(), "conflict", "one supervisor per tunnel");
    wait(&mut ev, &id, TunnelState::Running).await;
    assert_eq!(roundtrip(port, b"up").await, b"up");

    let profile = core.list_tunnels().await.unwrap()[0].profile_id.clone();
    core.delete_profile(profile).await.unwrap();
    assert!(core.list_tunnels().await.unwrap().is_empty());
    assert_eq!(core.tunnels().status(&id).state, TunnelState::Stopped);
    assert!(
        TcpStream::connect(("127.0.0.1", port)).await.is_err(),
        "the deleted server's tunnel no longer listens"
    );
    let mut changed = false;
    while let Ok(e) = ev.try_recv() {
        changed |= matches!(e, CoreEvent::TunnelsChanged);
    }
    assert!(changed, "the UI reloads its tunnel list");
    server.stop();
}
