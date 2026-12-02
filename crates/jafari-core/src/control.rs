//! Local control channel Jafari Terminal CLI → Jafari Terminal Desktop (ADR-0010, threat model T17).
//!
//! Only for what needs the running window: its sessions, opening a workspace
//! in it, starting/stopping its tunnels. Everything else the CLI does itself
//! on the shared core and database.
//!
//! * Unix: a socket `run/control.sock` in the data directory; `run/` is
//!   `0700`, the socket `0600`, and the peer's uid must be ours.
//! * Windows: a named pipe derived from the data directory, local clients
//!   only, created as the first instance (a squatter makes start fail).
//! * Both: a random token in `run/control.token` (`0600`, rewritten at every
//!   Desktop start) must open each request; compared in constant time.
//! * One JSON request per connection, one JSON reply. Requests are bounded
//!   (64 KiB, 5 s); unknown versions and commands are refused.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};

use crate::session::SshCredentials;
use crate::{Core, CoreError, CoreEvent, CoreResult, ErrorPayload, Paths};

pub const PROTOCOL_VERSION: u32 = 1;
const MAX_REQUEST: usize = 64 << 10;
const IO_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum ControlRequest {
    /// Version and process id of the running Desktop.
    Ping,
    /// Live sessions of the Desktop.
    Sessions,
    /// Open a saved workspace in the window (and bring it to front).
    WorkspaceOpen {
        id: String,
    },
    /// Start a tunnel in the Desktop with saved credentials (agent, key,
    /// saved password).
    TunnelStart {
        id: String,
    },
    TunnelStop {
        id: String,
    },
    TunnelStatuses,
}

#[derive(Debug, Serialize, Deserialize)]
struct Envelope {
    v: u32,
    token: String,
    #[serde(flatten)]
    request: ControlRequest,
}

#[derive(Debug, Serialize, Deserialize)]
struct Reply {
    ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<ErrorPayload>,
}

/// Where the channel lives for a data directory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    pub run_dir: PathBuf,
    pub token_file: PathBuf,
    /// Unix socket path, or Windows pipe name.
    pub address: String,
}

impl Endpoint {
    pub fn for_paths(paths: &Paths) -> Self {
        let run_dir = paths.data_dir.join("run");
        let token_file = run_dir.join("control.token");
        let address = if cfg!(windows) {
            format!(r"\\.\pipe\jafari-terminal-{:016x}", fnv1a(&paths.data_dir))
        } else {
            run_dir.join("control.sock").display().to_string()
        };
        Self {
            run_dir,
            token_file,
            address,
        }
    }
}

/// Stable (not cryptographic) name component: FNV-1a of the path.
fn fnv1a(path: &Path) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in path.to_string_lossy().as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

fn new_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn same_token(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn io_err(what: &str, e: impl std::fmt::Display) -> CoreError {
    CoreError::domain("control.io", format!("{what}: {e}"))
}

/// Writes `data` to a file only the user can read.
fn write_private(path: &Path, data: &str) -> CoreResult<()> {
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp).map_err(|e| io_err("token", e))?;
    std::io::Write::write_all(&mut f, data.as_bytes()).map_err(|e| io_err("token", e))?;
    drop(f);
    std::fs::rename(&tmp, path).map_err(|e| io_err("token", e))
}

fn private_dir(dir: &Path) -> CoreResult<()> {
    std::fs::create_dir_all(dir).map_err(|e| io_err("run directory", e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| io_err("run directory", e))?;
        // Refuse a directory someone else owns (planted before we created it).
        let meta = std::fs::metadata(dir).map_err(|e| io_err("run directory", e))?;
        let parent = dir
            .parent()
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.uid());
        if parent.is_some_and(|uid| uid != meta.uid()) {
            return Err(CoreError::domain(
                "control.insecure",
                "the control directory is owned by another user",
            ));
        }
    }
    Ok(())
}

/// The running server; stops and removes its socket and token when dropped.
#[derive(Debug)]
pub struct ControlServer {
    endpoint: Endpoint,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for ControlServer {
    fn drop(&mut self) {
        self.task.abort();
        let _ = std::fs::remove_file(&self.endpoint.token_file);
        #[cfg(unix)]
        let _ = std::fs::remove_file(&self.endpoint.address);
    }
}

impl ControlServer {
    pub fn endpoint(&self) -> &Endpoint {
        &self.endpoint
    }

    /// Starts listening for this core's data directory. Fails when another
    /// Desktop already serves the same data directory.
    pub async fn start(core: Arc<Core>) -> CoreResult<Self> {
        let endpoint = Endpoint::for_paths(core.paths());
        private_dir(&endpoint.run_dir)?;
        let token = new_token();
        let task = listen(core, &endpoint, token.clone()).await?;
        write_private(&endpoint.token_file, &token)?;
        tracing::info!(address = %endpoint.address, "control channel listening");
        Ok(Self { endpoint, task })
    }
}

#[cfg(unix)]
async fn listen(
    core: Arc<Core>,
    endpoint: &Endpoint,
    token: String,
) -> CoreResult<tokio::task::JoinHandle<()>> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let path = Path::new(&endpoint.address);
    if path.exists() {
        if tokio::net::UnixStream::connect(path).await.is_ok() {
            return Err(CoreError::Conflict(
                "another Jafari Terminal Desktop is already running for this data directory".into(),
            ));
        }
        let _ = std::fs::remove_file(path); // stale, from a crash
    }
    let listener = tokio::net::UnixListener::bind(path).map_err(|e| io_err("bind", e))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
        .map_err(|e| io_err("socket permissions", e))?;
    let own_uid = std::fs::metadata(&endpoint.run_dir)
        .map_err(|e| io_err("run directory", e))?
        .uid();
    Ok(tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            match stream.peer_cred() {
                Ok(c) if c.uid() == own_uid => {}
                other => {
                    tracing::warn!(peer = ?other.map(|c| c.uid()), "control: foreign peer refused");
                    continue;
                }
            }
            let (core, token) = (core.clone(), token.clone());
            tokio::spawn(async move { serve(core, stream, &token).await });
        }
    }))
}

#[cfg(windows)]
async fn listen(
    core: Arc<Core>,
    endpoint: &Endpoint,
    token: String,
) -> CoreResult<tokio::task::JoinHandle<()>> {
    use tokio::net::windows::named_pipe::ServerOptions;
    let name = endpoint.address.clone();
    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .reject_remote_clients(true)
        .create(&name)
        .map_err(|e| {
            CoreError::Conflict(format!(
                "control pipe is taken (another Jafari Terminal Desktop is running?): {e}"
            ))
        })?;
    Ok(tokio::spawn(async move {
        loop {
            if server.connect().await.is_err() {
                continue;
            }
            let connected = server;
            server = match ServerOptions::new()
                .reject_remote_clients(true)
                .create(&name)
            {
                Ok(s) => s,
                Err(e) => {
                    tracing::error!(error = %e, "control pipe: cannot create the next instance");
                    return;
                }
            };
            let (core, token) = (core.clone(), token.clone());
            tokio::spawn(async move { serve(core, connected, &token).await });
        }
    }))
}

async fn serve<S: AsyncRead + AsyncWrite + Unpin>(core: Arc<Core>, stream: S, token: &str) {
    let (rd, mut wr) = tokio::io::split(stream);
    let mut rd = BufReader::new(rd).take(MAX_REQUEST as u64 + 1);
    let mut line = String::new();
    let reply = match tokio::time::timeout(IO_TIMEOUT, rd.read_line(&mut line)).await {
        Err(_) => return,
        Ok(Err(_)) => return,
        Ok(Ok(n)) if n > MAX_REQUEST => error_reply(CoreError::invalid("request", "too large")),
        Ok(Ok(_)) => match serde_json::from_str::<Envelope>(&line) {
            Err(_) => error_reply(CoreError::invalid("request", "malformed")),
            Ok(env) if env.v != PROTOCOL_VERSION => error_reply(CoreError::domain(
                "control.version",
                format!(
                    "protocol v{} is not supported (Desktop speaks v{PROTOCOL_VERSION})",
                    env.v
                ),
            )),
            Ok(env) if !same_token(&env.token, token) => {
                tracing::warn!("control: request with a wrong token refused");
                error_reply(CoreError::domain("control.denied", "access denied"))
            }
            Ok(env) => match handle(&core, env.request).await {
                Ok(data) => Reply {
                    ok: true,
                    data: Some(data),
                    error: None,
                },
                Err(e) => error_reply(e),
            },
        },
    };
    let mut text = serde_json::to_string(&reply).unwrap_or_else(|_| "{\"ok\":false}".into());
    text.push('\n');
    let _ = tokio::time::timeout(IO_TIMEOUT, wr.write_all(text.as_bytes())).await;
    let _ = wr.shutdown().await;
}

fn error_reply(e: CoreError) -> Reply {
    Reply {
        ok: false,
        data: None,
        error: Some(e.payload()),
    }
}

async fn handle(core: &Arc<Core>, req: ControlRequest) -> CoreResult<Value> {
    tracing::info!(?req, "control request");
    let to = |v: &dyn erased::Ser| v.json();
    Ok(match req {
        ControlRequest::Ping => json!({
            "version": env!("CARGO_PKG_VERSION"),
            "pid": std::process::id(),
        }),
        ControlRequest::Sessions => to(&core.sessions().list()),
        ControlRequest::WorkspaceOpen { id } => {
            let storage = core.storage().clone();
            let check = id.clone();
            tokio::task::spawn_blocking(move || storage.get_workspace(&check)).await??;
            core.events()
                .publish(CoreEvent::WorkspaceOpenRequested { id });
            json!(true)
        }
        ControlRequest::TunnelStart { id } => {
            to(&core.tunnels().start(&id, SshCredentials::default()).await?)
        }
        ControlRequest::TunnelStop { id } => to(&core.tunnels().stop(&id).await?),
        ControlRequest::TunnelStatuses => to(&core.tunnels().statuses()),
    })
}

mod erased {
    pub trait Ser {
        fn json(&self) -> serde_json::Value;
    }
    impl<T: serde::Serialize> Ser for T {
        fn json(&self) -> serde_json::Value {
            serde_json::to_value(self).unwrap_or(serde_json::Value::Null)
        }
    }
}

/// Why a request did not get an answer from the Desktop.
#[derive(Debug, thiserror::Error)]
pub enum ControlError {
    #[error("Jafari Terminal Desktop is not running")]
    NotRunning,
    #[error("{}", .0.message)]
    Remote(ErrorPayload),
    #[error("control channel: {0}")]
    Io(String),
}

/// Sends one request to the Desktop serving `paths`.
pub async fn request(paths: &Paths, req: &ControlRequest) -> Result<Value, ControlError> {
    let endpoint = Endpoint::for_paths(paths);
    let token = match std::fs::read_to_string(&endpoint.token_file) {
        Ok(t) => t.trim().to_owned(),
        Err(_) => return Err(ControlError::NotRunning),
    };
    let envelope = Envelope {
        v: PROTOCOL_VERSION,
        token,
        request: req.clone(),
    };
    let mut line = serde_json::to_string(&envelope).map_err(|e| ControlError::Io(e.to_string()))?;
    line.push('\n');
    let reply = tokio::time::timeout(IO_TIMEOUT * 6, exchange(&endpoint, line))
        .await
        .map_err(|_| ControlError::Io("timed out".into()))??;
    let reply: Reply =
        serde_json::from_str(&reply).map_err(|e| ControlError::Io(format!("bad reply: {e}")))?;
    match (reply.ok, reply.data, reply.error) {
        (true, data, _) => Ok(data.unwrap_or(Value::Null)),
        (false, _, Some(e)) => Err(ControlError::Remote(e)),
        (false, _, None) => Err(ControlError::Io("request failed".into())),
    }
}

async fn exchange(endpoint: &Endpoint, line: String) -> Result<String, ControlError> {
    #[cfg(unix)]
    let stream = tokio::net::UnixStream::connect(&endpoint.address)
        .await
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused => {
                ControlError::NotRunning
            }
            _ => ControlError::Io(e.to_string()),
        })?;
    #[cfg(windows)]
    let stream = tokio::net::windows::named_pipe::ClientOptions::new()
        .open(&endpoint.address)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => ControlError::NotRunning,
            _ => ControlError::Io(e.to_string()),
        })?;
    let (rd, mut wr) = tokio::io::split(stream);
    wr.write_all(line.as_bytes())
        .await
        .map_err(|e| ControlError::Io(e.to_string()))?;
    let mut reply = String::new();
    BufReader::new(rd)
        .take(16 << 20)
        .read_line(&mut reply)
        .await
        .map_err(|e| ControlError::Io(e.to_string()))?;
    if reply.is_empty() {
        return Err(ControlError::Io("no reply".into()));
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_comparison() {
        assert!(same_token("abc", "abc"));
        assert!(!same_token("abc", "abd"));
        assert!(!same_token("abc", "abcd"));
        let t = new_token();
        assert_eq!(t.len(), 64);
        assert_ne!(t, new_token());
    }

    #[test]
    fn requests_have_a_stable_wire_form() {
        let env = Envelope {
            v: 1,
            token: "t".into(),
            request: ControlRequest::WorkspaceOpen { id: "w1".into() },
        };
        assert_eq!(
            serde_json::to_value(&env).unwrap(),
            json!({"v": 1, "token": "t", "cmd": "workspace_open", "id": "w1"})
        );
        let back: Envelope =
            serde_json::from_str(r#"{"v":1,"token":"t","cmd":"sessions"}"#).unwrap();
        assert_eq!(back.request, ControlRequest::Sessions);
        assert!(serde_json::from_str::<Envelope>(r#"{"v":1,"token":"t","cmd":"rm_rf"}"#).is_err());
    }

    #[test]
    fn endpoint_is_per_data_directory() {
        let a = Endpoint::for_paths(&Paths::under(Path::new("/tmp/a")));
        let b = Endpoint::for_paths(&Paths::under(Path::new("/tmp/b")));
        assert_ne!(a.address, b.address);
        assert!(a.token_file.ends_with("run/control.token"));
    }
}
