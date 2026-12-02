//! In-process SSH server for tests on every OS (no Docker on Windows/macOS
//! CI runners). It is a toy: password auth, a PTY "shell" that echoes input
//! line by line and understands `size` and `exit <n>`. Compiled only with the
//! `test-server` feature.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::keys::PrivateKey;
use russh::server::{Auth, Msg, Session};
use russh::{Channel, ChannelId};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use crate::ServerKey;

/// Throwaway ed25519 host keys generated for these tests only.
pub const HOST_KEY_1: &str = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\nQyNTUxOQAAACDQPDS/DvKbKWoC4Nb//NkLnNeaySfjwvTSOOQIFxJw4gAAAJgb8myrG/Js\nqwAAAAtzc2gtZWQyNTUxOQAAACDQPDS/DvKbKWoC4Nb//NkLnNeaySfjwvTSOOQIFxJw4g\nAAAEALwXwxFVICtsbITEA+iWFJtVlRCMj1O4ASnew1o9IU5tA8NL8O8pspagLg1v/82Quc\n15rJJ+PC9NI45AgXEnDiAAAAEW5leHVzLXRlc3QtaG9zdC0xAQIDBA==\n-----END OPENSSH PRIVATE KEY-----";
pub const HOST_KEY_2: &str = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\nQyNTUxOQAAACDhB9lx7Kr4cpVWhsAnYcRGGYassn6v8Muvt00NfdZL1wAAAJgU8zcaFPM3\nGgAAAAtzc2gtZWQyNTUxOQAAACDhB9lx7Kr4cpVWhsAnYcRGGYassn6v8Muvt00NfdZL1w\nAAAEDmbcXiM5ugsToJ1Y2z9/iuAuDQyJML5i1/4Hv90/obSuEH2XHsqvhylVaGwCdhxEYZ\nhqyyfq/wy6+3TQ191kvXAAAAEW5leHVzLXRlc3QtaG9zdC0yAQIDBA==\n-----END OPENSSH PRIVATE KEY-----";

pub struct TestServer {
    pub addr: SocketAddr,
    pub key: ServerKey,
    accept: JoinHandle<()>,
    /// Per-connection TCP proxies: aborting one cuts that connection.
    conns: Arc<Mutex<Vec<JoinHandle<()>>>>,
    frozen: tokio::sync::watch::Sender<bool>,
}

impl std::fmt::Debug for TestServer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TestServer")
            .field("addr", &self.addr)
            .finish()
    }
}

/// Listener tasks of active `tcpip-forward` requests, by port.
type Forwards = Arc<Mutex<Vec<(u32, JoinHandle<()>)>>>;

#[derive(Clone)]
struct Handler {
    password: String,
    size: (u32, u32),
    line: Vec<u8>,
    /// Listeners opened by `tcpip-forward`, by port.
    forwards: Forwards,
    /// Channels running the toy shell; forwarded channels are not echoed.
    shells: std::collections::HashSet<ChannelId>,
}

impl TestServer {
    /// Starts on a free localhost port.
    pub async fn start(host_key_pem: &str, password: &str) -> Self {
        Self::start_on("127.0.0.1:0".parse().expect("addr"), host_key_pem, password).await
    }

    /// Starts on a given address (to "restart" a server on the same port).
    pub async fn start_on(addr: SocketAddr, host_key_pem: &str, password: &str) -> Self {
        let key: PrivateKey = russh::keys::decode_secret_key(host_key_pem, None).expect("host key");
        let server_key = ServerKey::from_public_key(key.public_key());
        let config = Arc::new(russh::server::Config {
            keys: vec![key],
            auth_rejection_time: Duration::from_millis(10),
            auth_rejection_time_initial: Some(Duration::ZERO),
            methods: russh::MethodSet::from(&[russh::MethodKind::Password][..]),
            ..Default::default()
        });
        let listener = TcpListener::bind(addr).await.expect("bind");
        let addr = listener.local_addr().expect("local addr");
        let conns: Arc<Mutex<Vec<JoinHandle<()>>>> = Arc::default();
        let (frozen, frozen_rx) = tokio::sync::watch::channel(false);
        let password = password.to_owned();
        let accept = tokio::spawn({
            let conns = conns.clone();
            async move {
                while let Ok((mut socket, _)) = listener.accept().await {
                    let handler = Handler {
                        password: password.clone(),
                        size: (80, 24),
                        line: Vec::new(),
                        forwards: Arc::default(),
                        shells: Default::default(),
                    };
                    let config = config.clone();
                    // russh runs the session on its own task; a proxy in front
                    // of it lets tests cut or freeze the network path.
                    let (mut near, far) = tokio::io::duplex(256 * 1024);
                    tokio::spawn(async move {
                        if let Ok(session) = russh::server::run_stream(config, far, handler).await {
                            let _ = session.await;
                        }
                    });
                    let mut frozen = frozen_rx.clone();
                    let task = tokio::spawn(async move {
                        let freeze = tokio::select! {
                            _ = tokio::io::copy_bidirectional(&mut socket, &mut near) => false,
                            _ = frozen.wait_for(|f| *f) => true,
                        };
                        if freeze {
                            // Keep the socket open but silent, like a hung server.
                            std::future::pending::<()>().await;
                        }
                    });
                    conns.lock().unwrap().push(task);
                }
            }
        });
        Self {
            addr,
            key: server_key,
            accept,
            conns,
            frozen,
        }
    }

    pub fn port(&self) -> u16 {
        self.addr.port()
    }

    /// Stops forwarding traffic but keeps sockets open: a frozen server or a
    /// silently dropped network path (only keep-alives can detect it).
    pub fn freeze(&self) {
        let _ = self.frozen.send(true);
    }

    /// Stops listening and drops every connection (simulates a dead server).
    pub fn stop(self) {
        self.accept.abort();
        for c in self.conns.lock().unwrap().drain(..) {
            c.abort();
        }
    }
}

impl russh::server::Handler for Handler {
    type Error = russh::Error;

    async fn auth_password(&mut self, _user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(if password == self.password {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn channel_open_session(
        &mut self,
        _channel: Channel<Msg>,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn pty_request(
        &mut self,
        channel: ChannelId,
        _term: &str,
        cols: u32,
        rows: u32,
        _pw: u32,
        _ph: u32,
        _modes: &[(russh::Pty, u32)],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.size = (cols, rows);
        session.channel_success(channel)?;
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.shells.insert(channel);
        session.channel_success(channel)?;
        session.data(channel, b"jafari-terminal-test-shell\r\n$ ".to_vec())?;
        Ok(())
    }

    async fn window_change_request(
        &mut self,
        channel: ChannelId,
        cols: u32,
        rows: u32,
        _pw: u32,
        _ph: u32,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.size = (cols, rows);
        session.channel_success(channel)?;
        Ok(())
    }

    /// Local forwards / SOCKS: connect where the client asked and pipe.
    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host: &str,
        port: u32,
        _orig: &str,
        _orig_port: u32,
        reply: russh::server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        match tokio::net::TcpStream::connect(format!("{host}:{port}")).await {
            Ok(mut tcp) => {
                reply.accept().await;
                tokio::spawn(async move {
                    let mut stream = channel.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut stream, &mut tcp).await;
                });
            }
            Err(_) => reply.reject(russh::ChannelOpenFailure::ConnectFailed).await,
        }
        Ok(())
    }

    /// Remote forwards: listen and open forwarded-tcpip channels back.
    async fn tcpip_forward(
        &mut self,
        address: &str,
        port: &mut u32,
        session: &mut Session,
    ) -> Result<bool, Self::Error> {
        let Ok(listener) = tokio::net::TcpListener::bind(format!("{address}:{port}")).await else {
            return Ok(false);
        };
        let bound = listener
            .local_addr()
            .map(|a| u32::from(a.port()))
            .unwrap_or(*port);
        *port = bound;
        let handle = session.handle();
        let address = address.to_owned();
        let task = tokio::spawn(async move {
            while let Ok((mut tcp, peer)) = listener.accept().await {
                let handle = handle.clone();
                let address = address.clone();
                tokio::spawn(async move {
                    if let Ok(ch) = handle
                        .channel_open_forwarded_tcpip(
                            address,
                            bound,
                            peer.ip().to_string(),
                            u32::from(peer.port()),
                        )
                        .await
                    {
                        let mut stream = ch.into_stream();
                        let _ = tokio::io::copy_bidirectional(&mut stream, &mut tcp).await;
                    }
                });
            }
        });
        self.forwards.lock().unwrap().push((bound, task));
        Ok(true)
    }

    async fn cancel_tcpip_forward(
        &mut self,
        _address: &str,
        port: u32,
        _session: &mut Session,
    ) -> Result<bool, Self::Error> {
        self.forwards.lock().unwrap().retain(|(p, t)| {
            if *p == port {
                t.abort();
                false
            } else {
                true
            }
        });
        Ok(true)
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if !self.shells.contains(&channel) {
            return Ok(());
        }
        // Echo like a tty in canonical mode, then act on complete lines.
        session.data(channel, data.to_vec())?;
        for &b in data {
            if b != b'\r' && b != b'\n' {
                self.line.push(b);
                continue;
            }
            let line = String::from_utf8_lossy(&std::mem::take(&mut self.line)).into_owned();
            let line = line.trim();
            if line == "size" {
                session.data(
                    channel,
                    format!("\r\nSIZE:{}x{}\r\n$ ", self.size.0, self.size.1).into_bytes(),
                )?;
            } else if let Some(code) = line.strip_prefix("exit") {
                let code = code.trim().parse().unwrap_or(0);
                session.exit_status_request(channel, code)?;
                session.eof(channel)?;
                session.close(channel)?;
            } else if !line.is_empty() {
                session.data(channel, format!("\r\nOUT:{line}\r\n$ ").into_bytes())?;
            }
        }
        Ok(())
    }
}
