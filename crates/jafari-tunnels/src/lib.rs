//! SSH tunnels (spec §2 item 10) over one `jafari_ssh::Connection`:
//!
//! * **local** — listen on `bind_host:bind_port`, each connection becomes a
//!   `direct-tcpip` channel to `target_host:target_port` seen from the server;
//! * **remote** — the server listens (`tcpip-forward`) and each connection
//!   comes back to us and is connected to `target_host:target_port` locally;
//! * **dynamic** — a SOCKS5 proxy on `bind_host:bind_port`.
//!
//! [`Tunnel::stop`] closes the listener and every open connection, so the
//! port is free as soon as it returns.

#![forbid(unsafe_code)]

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

use jafari_ssh::{Connection, ForwardedRx, SshError};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::{JoinHandle, JoinSet};
use ts_rs::TS;

pub mod socks;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum TunnelKind {
    Local,
    Remote,
    Dynamic,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct TunnelSpec {
    pub kind: TunnelKind,
    /// Local listen address (local/dynamic) or the server's (remote).
    pub bind_host: String,
    pub bind_port: u16,
    /// Destination (local/remote); unused for dynamic.
    pub target_host: String,
    pub target_port: u16,
}

#[derive(Debug, thiserror::Error)]
pub enum TunnelError {
    #[error("port {0} is already in use")]
    PortInUse(String),
    #[error("cannot listen on {addr}: {reason}")]
    Bind { addr: String, reason: String },
    #[error("SOCKS: {0}")]
    Socks(String),
    #[error(transparent)]
    Ssh(#[from] SshError),
}

impl TunnelError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::PortInUse(_) => "tunnel.port_in_use",
            Self::Bind { .. } => "tunnel.bind_failed",
            Self::Socks(_) => "tunnel.socks",
            Self::Ssh(e) => e.code(),
        }
    }
}

/// Live counters, readable while the tunnel runs.
#[derive(Debug, Default)]
pub struct Stats {
    pub active: AtomicU32,
    pub total: AtomicU64,
    pub bytes_out: AtomicU64,
    pub bytes_in: AtomicU64,
    pub failed: AtomicU64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct StatsSnapshot {
    pub active: u32,
    #[ts(type = "number")]
    pub total: u64,
    #[ts(type = "number")]
    pub bytes_out: u64,
    #[ts(type = "number")]
    pub bytes_in: u64,
    #[ts(type = "number")]
    pub failed: u64,
}

impl Stats {
    pub fn snapshot(&self) -> StatsSnapshot {
        StatsSnapshot {
            active: self.active.load(Ordering::Relaxed),
            total: self.total.load(Ordering::Relaxed),
            bytes_out: self.bytes_out.load(Ordering::Relaxed),
            bytes_in: self.bytes_in.load(Ordering::Relaxed),
            failed: self.failed.load(Ordering::Relaxed),
        }
    }
}

/// A running tunnel.
pub struct Tunnel {
    /// Where it listens: local socket (local/dynamic) or server port (remote).
    pub listening: String,
    pub stats: Arc<Stats>,
    stop: watch::Sender<bool>,
    task: JoinHandle<()>,
    remote_forward: Option<(Arc<Connection>, String, u16)>,
}

impl std::fmt::Debug for Tunnel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tunnel")
            .field("listening", &self.listening)
            .finish()
    }
}

fn bind_error(addr: &str, e: std::io::Error) -> TunnelError {
    if e.kind() == std::io::ErrorKind::AddrInUse {
        TunnelError::PortInUse(addr.into())
    } else {
        TunnelError::Bind {
            addr: addr.into(),
            reason: e.to_string(),
        }
    }
}

fn sock_addr(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

/// Copies both ways and counts bytes.
async fn pump<A, B>(mut a: A, mut b: B, stats: &Stats)
where
    A: AsyncRead + AsyncWrite + Unpin,
    B: AsyncRead + AsyncWrite + Unpin,
{
    if let Ok((out, inn)) = tokio::io::copy_bidirectional(&mut a, &mut b).await {
        stats.bytes_out.fetch_add(out, Ordering::Relaxed);
        stats.bytes_in.fetch_add(inn, Ordering::Relaxed);
    }
}

struct Active<'a>(&'a Stats);
impl<'a> Active<'a> {
    fn new(s: &'a Stats) -> Self {
        s.active.fetch_add(1, Ordering::Relaxed);
        s.total.fetch_add(1, Ordering::Relaxed);
        Self(s)
    }
}
impl Drop for Active<'_> {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Is `host:port` free to listen on right now?
pub async fn port_available(host: &str, port: u16) -> bool {
    TcpListener::bind(sock_addr(host, port)).await.is_ok()
}

impl Tunnel {
    /// Starts `spec` on `conn`. Remote tunnels need the receiver from
    /// `Connection::open_with_forwarding`.
    pub async fn start(
        conn: Arc<Connection>,
        forwarded: Option<ForwardedRx>,
        spec: &TunnelSpec,
    ) -> Result<Self, TunnelError> {
        let stats = Arc::new(Stats::default());
        let (stop, stop_rx) = watch::channel(false);
        match spec.kind {
            TunnelKind::Local | TunnelKind::Dynamic => {
                let addr = sock_addr(&spec.bind_host, spec.bind_port);
                let listener = TcpListener::bind(&addr)
                    .await
                    .map_err(|e| bind_error(&addr, e))?;
                let listening = listener.local_addr().map(|a| a.to_string()).unwrap_or(addr);
                let task = tokio::spawn(accept_loop(
                    listener,
                    conn,
                    spec.clone(),
                    stats.clone(),
                    stop_rx,
                ));
                Ok(Self {
                    listening,
                    stats,
                    stop,
                    task,
                    remote_forward: None,
                })
            }
            TunnelKind::Remote => {
                let rx = forwarded.ok_or_else(|| TunnelError::Bind {
                    addr: spec.bind_host.clone(),
                    reason: "remote forwarding was not enabled on this connection".into(),
                })?;
                let port = conn
                    .tcpip_forward(&spec.bind_host, spec.bind_port)
                    .await
                    .map_err(|e| match e {
                        SshError::Channel(m) => TunnelError::Bind {
                            addr: sock_addr(&spec.bind_host, spec.bind_port),
                            reason: m,
                        },
                        other => TunnelError::Ssh(other),
                    })?;
                let target = sock_addr(&spec.target_host, spec.target_port);
                let task = tokio::spawn(forwarded_loop(rx, target, stats.clone(), stop_rx));
                Ok(Self {
                    listening: format!("server {}", sock_addr(&spec.bind_host, port)),
                    stats,
                    stop,
                    task,
                    remote_forward: Some((conn, spec.bind_host.clone(), port)),
                })
            }
        }
    }

    /// Resolves when the tunnel task ended on its own (should not happen
    /// unless the listener failed).
    pub fn is_finished(&self) -> bool {
        self.task.is_finished()
    }

    /// Stops listening and closes every connection through the tunnel.
    pub async fn stop(self) {
        let _ = self.stop.send(true);
        if let Some((conn, host, port)) = &self.remote_forward {
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(2),
                conn.cancel_tcpip_forward(host, *port),
            )
            .await;
        }
        let _ = self.task.await;
    }
}

async fn accept_loop(
    listener: TcpListener,
    conn: Arc<Connection>,
    spec: TunnelSpec,
    stats: Arc<Stats>,
    mut stop: watch::Receiver<bool>,
) {
    // Dropping the JoinSet at the end aborts every open connection.
    let mut conns = JoinSet::new();
    loop {
        tokio::select! {
            _ = stop.wait_for(|s| *s) => break,
            Some(_) = conns.join_next(), if !conns.is_empty() => {}
            accepted = listener.accept() => {
                let Ok((socket, peer)) = accepted else { continue };
                let _ = socket.set_nodelay(true);
                let conn = conn.clone();
                let stats = stats.clone();
                let spec = spec.clone();
                conns.spawn(async move { serve(socket, peer, &conn, &spec, &stats).await });
            }
        }
    }
    drop(listener);
    conns.shutdown().await;
}

async fn serve(
    mut socket: TcpStream,
    peer: SocketAddr,
    conn: &Connection,
    spec: &TunnelSpec,
    stats: &Stats,
) {
    let _active = Active::new(stats);
    let (host, port) = match spec.kind {
        TunnelKind::Dynamic => match socks::accept(&mut socket).await {
            Ok(target) => target,
            Err(e) => {
                tracing::debug!(error = %e, "SOCKS request refused");
                stats.failed.fetch_add(1, Ordering::Relaxed);
                return;
            }
        },
        _ => (spec.target_host.clone(), spec.target_port),
    };
    match conn.direct_tcpip(&host, port, peer).await {
        Ok(channel) => {
            if spec.kind == TunnelKind::Dynamic {
                socks::reply(&mut socket, socks::REP_OK).await;
            }
            pump(socket, channel, stats).await;
        }
        Err(e) => {
            tracing::debug!(error = %e, "tunnel channel refused");
            stats.failed.fetch_add(1, Ordering::Relaxed);
            if spec.kind == TunnelKind::Dynamic {
                socks::reply(&mut socket, socks::REP_HOST_UNREACHABLE).await;
            }
        }
    }
}

async fn forwarded_loop(
    mut rx: ForwardedRx,
    target: String,
    stats: Arc<Stats>,
    mut stop: watch::Receiver<bool>,
) {
    let mut conns = JoinSet::new();
    loop {
        tokio::select! {
            _ = stop.wait_for(|s| *s) => break,
            Some(_) = conns.join_next(), if !conns.is_empty() => {}
            ch = rx.recv() => {
                let Some(ch) = ch else { break };
                let target = target.clone();
                let stats = stats.clone();
                conns.spawn(async move {
                    let _active = Active::new(&stats);
                    match TcpStream::connect(&target).await {
                        Ok(local) => pump(ch.stream, local, &stats).await,
                        Err(e) => {
                            tracing::debug!(error = %e, %target, "remote forward: local target unreachable");
                            stats.failed.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                });
            }
        }
    }
    conns.shutdown().await;
}
