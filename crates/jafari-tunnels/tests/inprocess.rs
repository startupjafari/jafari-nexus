//! Tunnels over the in-process SSH server (every OS).

use std::sync::Arc;
use std::time::Duration;

use jafari_security::SecretString;
use jafari_ssh::testing::{HOST_KEY_1, TestServer};
use jafari_ssh::{Auth, Connection, HostKeyVerifier, Options, ServerKey, Target, Verification};
use jafari_tunnels::{Tunnel, TunnelError, TunnelKind, TunnelSpec, port_available};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

struct Trust;
impl HostKeyVerifier for Trust {
    fn verify(&self, _: &str, _: u16, _: &ServerKey) -> Verification {
        Verification::Trusted
    }
}

fn target(port: u16) -> Target {
    Target {
        host: "127.0.0.1".into(),
        port,
        username: "t".into(),
        auth: Auth::Password(Some(SecretString::new("pw"))),
    }
}

/// Echo server that prefixes replies, so we know who answered.
async fn echo() -> (u16, tokio::task::JoinHandle<()>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                while let Ok(n) = s.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    let mut out = b"ECHO:".to_vec();
                    out.extend_from_slice(&buf[..n]);
                    if s.write_all(&out).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    (port, task)
}

async fn roundtrip(addr: &str, msg: &str) -> String {
    let mut s = TcpStream::connect(addr).await.unwrap();
    s.write_all(msg.as_bytes()).await.unwrap();
    let mut buf = vec![0u8; 256];
    let n = tokio::time::timeout(Duration::from_secs(5), s.read(&mut buf))
        .await
        .unwrap()
        .unwrap();
    String::from_utf8_lossy(&buf[..n]).into_owned()
}

async fn setup() -> (TestServer, Arc<Connection>) {
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let conn = Connection::open(
        &target(server.port()),
        None,
        &Options::default(),
        Arc::new(Trust),
    )
    .await
    .unwrap();
    (server, Arc::new(conn))
}

fn spec(kind: TunnelKind, bind_port: u16, target_port: u16) -> TunnelSpec {
    TunnelSpec {
        kind,
        bind_host: "127.0.0.1".into(),
        bind_port,
        target_host: "127.0.0.1".into(),
        target_port,
    }
}

async fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[tokio::test]
async fn local_forward_reaches_the_target_and_stop_frees_the_port() {
    let (server, conn) = setup().await;
    let (echo_port, _e) = echo().await;
    let port = free_port().await;
    let t = Tunnel::start(
        conn.clone(),
        None,
        &spec(TunnelKind::Local, port, echo_port),
    )
    .await
    .unwrap();
    assert_eq!(roundtrip(&t.listening, "hello").await, "ECHO:hello");
    assert_eq!(roundtrip(&t.listening, "привет").await, "ECHO:привет");
    let s = t.stats.snapshot();
    assert_eq!((s.total, s.failed), (2, 0));
    assert!(s.bytes_out >= 5 && s.bytes_in >= 10, "{s:?}");
    // A held-open connection is closed by stop.
    let mut held = TcpStream::connect(&t.listening).await.unwrap();
    held.write_all(b"x").await.unwrap();
    t.stop().await;
    let mut buf = [0u8; 16];
    let r = tokio::time::timeout(Duration::from_secs(3), async {
        let mut total = 0;
        loop {
            match held.read(&mut buf).await {
                Ok(0) | Err(_) => return total,
                Ok(n) => total += n,
            }
        }
    })
    .await;
    assert!(r.is_ok(), "connection through the tunnel closed on stop");
    assert!(
        port_available("127.0.0.1", port).await,
        "no listener left behind"
    );
    server.stop();
}

#[tokio::test]
async fn dynamic_socks5_proxy() {
    let (server, conn) = setup().await;
    let (echo_port, _e) = echo().await;
    let t = Tunnel::start(conn, None, &spec(TunnelKind::Dynamic, 0, 0))
        .await
        .unwrap();
    let mut s = TcpStream::connect(&t.listening).await.unwrap();
    s.write_all(&[5, 1, 0]).await.unwrap();
    let mut hello = [0u8; 2];
    s.read_exact(&mut hello).await.unwrap();
    assert_eq!(hello, [5, 0]);
    let mut req = vec![5, 1, 0, 3, 9];
    req.extend_from_slice(b"127.0.0.1");
    req.extend_from_slice(&echo_port.to_be_bytes());
    s.write_all(&req).await.unwrap();
    let mut rep = [0u8; 10];
    s.read_exact(&mut rep).await.unwrap();
    assert_eq!(rep[1], 0, "SOCKS success");
    s.write_all(b"via-socks").await.unwrap();
    let mut buf = [0u8; 64];
    let n = s.read(&mut buf).await.unwrap();
    assert_eq!(&buf[..n], b"ECHO:via-socks");

    // A target the server cannot reach → host unreachable, tunnel keeps running.
    let dead = free_port().await;
    let mut s = TcpStream::connect(&t.listening).await.unwrap();
    s.write_all(&[5, 1, 0]).await.unwrap();
    s.read_exact(&mut hello).await.unwrap();
    s.write_all(&[5, 1, 0, 1, 127, 0, 0, 1]).await.unwrap();
    s.write_all(&dead.to_be_bytes()).await.unwrap();
    s.read_exact(&mut rep).await.unwrap();
    assert_eq!(rep[1], jafari_tunnels::socks::REP_HOST_UNREACHABLE);
    assert!(!t.is_finished());
    t.stop().await;
    server.stop();
}

#[tokio::test]
async fn remote_forward_comes_back_to_a_local_target() {
    let server = TestServer::start(HOST_KEY_1, "pw").await;
    let (conn, rx) = Connection::open_with_forwarding(
        &target(server.port()),
        None,
        &Options::default(),
        Arc::new(Trust),
    )
    .await
    .unwrap();
    let conn = Arc::new(conn);
    let (echo_port, _e) = echo().await;
    let t = Tunnel::start(
        conn.clone(),
        Some(rx),
        &spec(TunnelKind::Remote, 0, echo_port),
    )
    .await
    .unwrap();
    // The (in-process) server listens on the port it reports.
    let port: u16 = t.listening.rsplit(':').next().unwrap().parse().unwrap();
    assert_eq!(
        roundtrip(&format!("127.0.0.1:{port}"), "from-server").await,
        "ECHO:from-server"
    );
    t.stop().await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(
        TcpStream::connect(("127.0.0.1", port)).await.is_err(),
        "server-side listener cancelled"
    );
    server.stop();
}

#[tokio::test]
async fn busy_port_and_unreachable_target() {
    let (server, conn) = setup().await;
    let busy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = busy.local_addr().unwrap().port();
    assert!(!port_available("127.0.0.1", port).await);
    let err = Tunnel::start(conn.clone(), None, &spec(TunnelKind::Local, port, 1))
        .await
        .unwrap_err();
    assert!(matches!(err, TunnelError::PortInUse(_)), "{err:?}");
    assert_eq!(err.code(), "tunnel.port_in_use");
    drop(busy);

    let dead = free_port().await;
    let t = Tunnel::start(conn, None, &spec(TunnelKind::Local, 0, dead))
        .await
        .unwrap();
    let mut s = TcpStream::connect(&t.listening).await.unwrap();
    let mut buf = [0u8; 8];
    let n = tokio::time::timeout(Duration::from_secs(5), s.read(&mut buf))
        .await
        .unwrap()
        .unwrap_or(0);
    assert_eq!(n, 0, "closed when the server cannot reach the target");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(t.stats.snapshot().failed, 1);
    assert!(
        !t.is_finished(),
        "one bad connection does not stop the tunnel"
    );
    t.stop().await;
    server.stop();
}

#[tokio::test]
async fn ssh_drop_breaks_new_connections_until_restarted() {
    let (server, conn) = setup().await;
    let (echo_port, _e) = echo().await;
    let t = Tunnel::start(conn.clone(), None, &spec(TunnelKind::Local, 0, echo_port))
        .await
        .unwrap();
    assert_eq!(roundtrip(&t.listening, "a").await, "ECHO:a");
    server.stop();
    tokio::time::timeout(Duration::from_secs(5), conn.closed())
        .await
        .expect("drop detected");
    let mut s = TcpStream::connect(&t.listening).await.unwrap();
    let mut buf = [0u8; 8];
    let n = tokio::time::timeout(Duration::from_secs(5), s.read(&mut buf))
        .await
        .unwrap()
        .unwrap_or(0);
    assert_eq!(n, 0);
    let addr = t.listening.clone();
    t.stop().await;
    let port: u16 = addr.rsplit(':').next().unwrap().parse().unwrap();
    assert!(port_available("127.0.0.1", port).await);
}

#[tokio::test]
async fn counters_move_live_and_drop_without_stop_frees_the_port() {
    let (server, conn) = setup().await;
    let (echo_port, _e) = echo().await;
    let t = Tunnel::start(conn, None, &spec(TunnelKind::Local, 0, echo_port))
        .await
        .unwrap();
    let addr = t.listening.clone();
    let port: u16 = addr.rsplit(':').next().unwrap().parse().unwrap();
    // A long-lived connection: its traffic shows before it closes.
    let mut held = TcpStream::connect(&addr).await.unwrap();
    held.write_all(b"live").await.unwrap();
    let mut buf = [0u8; 64];
    let n = tokio::time::timeout(Duration::from_secs(5), held.read(&mut buf))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(&buf[..n], b"ECHO:live");
    let s = t.stats.snapshot();
    assert_eq!(s.active, 1);
    assert!(s.bytes_out >= 4 && s.bytes_in >= 9, "{s:?}");

    // A supervisor cancelled mid-flight drops the tunnel without `stop`.
    drop(t);
    let closed = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            match held.read(&mut buf).await {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
        }
    })
    .await;
    assert!(closed.is_ok(), "open connection closed with the tunnel");
    let mut free = false;
    for _ in 0..30 {
        if port_available("127.0.0.1", port).await {
            free = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(free, "listener closed on drop");
    server.stop();
}
