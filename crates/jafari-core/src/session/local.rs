//! Local terminal sessions: a shell on a PTY (jafari-pty), driven by an actor.

use std::path::PathBuf;
use std::time::Duration;

use jafari_pty::{Pty, PtyError, PtyReader, PtyWriter, READ_CHUNK, SpawnOptions};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

use super::{
    BATCH_BYTES, BATCH_DELAY, Command, Ctx, SessionInfo, SessionKind, SessionState, now_ms,
};
use crate::events::CoreEvent;
use crate::flow::{DEFAULT_LOW_WATERMARK, FlowControl, FrameSink};
use crate::{CoreError, CoreResult};

/// After the shell exits, output still in the PTY is drained for this long.
/// (A detached `nohup` process may keep the PTY open forever.)
const DRAIN_AFTER_EXIT: Duration = Duration::from_millis(250);

#[derive(Clone, Debug, Default)]
pub struct LocalSpawn {
    /// Shell id from [`jafari_pty::discover_shells`]; the default shell when `None`.
    pub shell_id: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub cwd: Option<PathBuf>,
}

pub(crate) struct Started {
    pub commands: mpsc::Sender<Command>,
    pub input: mpsc::Sender<Vec<u8>>,
    pub info: watch::Receiver<SessionInfo>,
    pub finished: oneshot::Receiver<()>,
}

pub(crate) fn pty_error(e: PtyError) -> CoreError {
    match e {
        PtyError::InvalidSize { .. } => CoreError::invalid("size", e.to_string()),
        PtyError::Closed => CoreError::Conflict("terminal is closed".into()),
        PtyError::Spawn { .. } | PtyError::Open(_) => {
            CoreError::domain("pty.spawn_failed", e.to_string())
        }
        PtyError::Io(_) => CoreError::domain("pty.io", e.to_string()),
    }
}

pub(crate) fn start(
    id: String,
    spawn: LocalSpawn,
    sink: Box<dyn FrameSink>,
    ctx: Ctx,
) -> CoreResult<Started> {
    let shells = jafari_pty::discover_shells();
    let shell = match &spawn.shell_id {
        Some(want) => shells.into_iter().find(|s| &s.id == want).ok_or_else(|| {
            CoreError::domain(
                "pty.shell_not_found",
                format!("shell \"{want}\" is not available"),
            )
        })?,
        None => shells.into_iter().next().ok_or_else(|| {
            CoreError::domain("pty.shell_not_found", "no shell found on this system")
        })?,
    };
    if let Some(cwd) = &spawn.cwd
        && !cwd.is_dir()
    {
        return Err(CoreError::invalid("cwd", "not a directory"));
    }
    let (pty, reader, writer) = Pty::spawn(SpawnOptions {
        shell: shell.clone(),
        cols: spawn.cols,
        rows: spawn.rows,
        cwd: spawn.cwd,
        env: Vec::new(),
    })
    .map_err(pty_error)?;

    let info = SessionInfo {
        id: id.clone(),
        kind: SessionKind::Local {
            shell_id: shell.id.clone(),
            shell_name: shell.name.clone(),
        },
        title: shell.name.clone(),
        state: SessionState::Connected,
        exit: None,
        error: None,
        created_at: now_ms(),
    };
    let (info_tx, info_rx) = watch::channel(info.clone());
    ctx.events
        .publish(CoreEvent::SessionChanged { session: info });
    tracing::info!(session = %id, shell = %shell.id, pid = pty.pid(), "local session opened");

    let flow = FlowControl::with_defaults();
    ctx.streams.register(&id, flow.clone());

    let (input_tx, input_rx) = mpsc::channel(256);
    let writer_task = tokio::spawn(pump_input(writer, input_rx));
    let (cmd_tx, cmd_rx) = mpsc::channel(32);
    let (done_tx, done_rx) = oneshot::channel();
    tokio::spawn(
        Actor {
            id,
            pty,
            reader,
            writer_task,
            commands: cmd_rx,
            sink: Some(sink),
            flow,
            info: info_tx,
            ctx,
        }
        .run(done_tx),
    );
    Ok(Started {
        commands: cmd_tx,
        input: input_tx,
        info: info_rx,
        finished: done_rx,
    })
}

/// User input runs separately from the actor: a program that does not read
/// its input must never stop us from reading its output (deadlock).
async fn pump_input(writer: PtyWriter, mut input: mpsc::Receiver<Vec<u8>>) {
    while let Some(data) = input.recv().await {
        if writer.write_all(&data).await.is_err() {
            break;
        }
    }
}

struct Actor {
    id: String,
    pty: Pty,
    reader: PtyReader,
    writer_task: tokio::task::JoinHandle<()>,
    commands: mpsc::Receiver<Command>,
    sink: Option<Box<dyn FrameSink>>,
    flow: FlowControl,
    info: watch::Sender<SessionInfo>,
    ctx: Ctx,
}

async fn at(deadline: Option<Instant>) {
    match deadline {
        Some(d) => tokio::time::sleep_until(d).await,
        None => std::future::pending().await,
    }
}

impl Actor {
    fn update(&self, f: impl FnOnce(&mut SessionInfo)) {
        self.info.send_modify(f);
        let session = self.info.borrow().clone();
        self.ctx
            .events
            .publish(CoreEvent::SessionChanged { session });
    }

    /// Sends the pending batch. Returns whether the stream must pause.
    fn flush(&mut self, batch: &mut Vec<u8>) -> bool {
        if batch.is_empty() {
            return false;
        }
        let frame = std::mem::replace(batch, Vec::with_capacity(BATCH_BYTES));
        let len = frame.len() as u64;
        if let Some(sink) = self.sink.as_mut() {
            if let Err(e) = sink.send(frame) {
                // The UI went away (reload, crash). Keep the shell, stop
                // reading until a new consumer attaches.
                tracing::info!(session = %self.id, error = %e, "output consumer detached");
                self.sink = None;
                return true;
            }
            self.flow.on_sent(len);
        }
        self.flow.unacked() > self.flow.high_watermark()
    }

    async fn run(mut self, done: oneshot::Sender<()>) {
        let mut buf = vec![0u8; READ_CHUNK];
        let mut batch: Vec<u8> = Vec::with_capacity(BATCH_BYTES);
        let mut flush_at: Option<Instant> = None;
        let mut drain_until: Option<Instant> = None;
        let mut paused = false;
        let mut reading = true;
        let mut exited = false;

        let reply = loop {
            let can_read = reading && !paused && self.sink.is_some();
            let flow = self.flow.clone();
            tokio::select! {
                biased;
                cmd = self.commands.recv() => match cmd {
                    None => break None,
                    Some(Command::Close(reply)) => break Some(reply),
                    Some(Command::Resize { cols, rows, reply }) => {
                        let _ = reply.send(self.pty.resize(cols, rows).map_err(pty_error));
                    }
                    Some(Command::Attach(sink)) => {
                        self.flow.close();
                        self.flow = FlowControl::with_defaults();
                        self.ctx.streams.register(&self.id, self.flow.clone());
                        self.sink = Some(sink);
                        paused = false;
                    }
                },
                exit = self.pty.wait_exit(), if !exited => {
                    exited = true;
                    drain_until = Some(Instant::now() + DRAIN_AFTER_EXIT);
                    tracing::info!(session = %self.id, code = exit.code, "shell exited");
                    self.update(|i| {
                        i.state = SessionState::Disconnected;
                        i.exit = Some(exit);
                    });
                }
                _ = at(flush_at), if flush_at.is_some() => {
                    flush_at = None;
                    paused = self.flush(&mut batch);
                }
                _ = at(drain_until), if drain_until.is_some() && reading => {
                    reading = false;
                    flush_at = None;
                    paused = self.flush(&mut batch);
                }
                _ = flow.wait_until_at_most(DEFAULT_LOW_WATERMARK), if paused && self.sink.is_some() => {
                    paused = false;
                }
                read = self.reader.read(&mut buf), if can_read => match read {
                    Ok(0) | Err(_) => {
                        reading = false;
                        flush_at = None;
                        paused = self.flush(&mut batch);
                    }
                    Ok(n) => {
                        batch.extend_from_slice(&buf[..n]);
                        if batch.len() >= BATCH_BYTES {
                            flush_at = None;
                            paused = self.flush(&mut batch);
                        } else if flush_at.is_none() {
                            flush_at = Some(Instant::now() + BATCH_DELAY);
                        }
                    }
                },
            }
        };

        // Close: no read is in flight now (the select above has finished).
        self.update(|i| i.state = SessionState::Closing);
        self.writer_task.abort();
        let _ = (&mut self.writer_task).await;
        let report = self.pty.close().await;
        drop(self.reader);
        self.flow.close();
        tracing::info!(session = %self.id, ?report, "local session closed");
        if let Some(reply) = reply {
            let _ = reply.send(report);
        }
        let _ = done.send(());
    }
}
