//! Local terminal sessions: a shell on a PTY (jafari-pty), driven by an actor.

use std::path::PathBuf;
use std::time::Duration;

use jafari_pty::{Pty, PtyError, PtyReader, PtyWriter, READ_CHUNK, SpawnOptions};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

use super::pump::Pump;
use super::{Command, Ctx, SessionInfo, SessionKind, SessionState, Started, now_ms};
use crate::events::CoreEvent;
use crate::flow::FrameSink;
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
        revision: 0,
        logging: None,
    };
    let (info_tx, info_rx) = watch::channel(info.clone());
    ctx.events.publish(CoreEvent::SessionChanged {
        session: Box::new(info),
    });
    tracing::info!(session = %id, shell = %shell.id, pid = pty.pid(), "local session opened");

    let id_for_pump = id.clone();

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
            pump: Pump::new(&id_for_pump, sink, ctx.clone()),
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
    pump: Pump,
    info: watch::Sender<SessionInfo>,
    ctx: Ctx,
}

impl Actor {
    fn update(&self, f: impl FnOnce(&mut SessionInfo)) {
        self.info.send_modify(|i| {
            f(i);
            i.revision += 1;
        });
        let session = self.info.borrow().clone();
        self.ctx.events.publish(CoreEvent::SessionChanged {
            session: Box::new(session),
        });
    }

    async fn run(mut self, done: oneshot::Sender<()>) {
        if self.pump.auto_log() {
            let title = self.info.borrow().title.clone();
            if let Ok(name) = self.pump.set_logging(&title, true) {
                self.update(|i| i.logging = name);
            }
        }
        let mut buf = vec![0u8; READ_CHUNK];
        let mut drain_until: Option<Instant> = None;
        let mut reading = true;
        let mut exited = false;

        let reply = loop {
            let can_read = reading && self.pump.can_read();
            let flush_timer = self.pump.flush_timer();
            let resume = self.pump.resume();
            let drain = async {
                match drain_until {
                    Some(d) => tokio::time::sleep_until(d).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                biased;
                cmd = self.commands.recv() => match cmd {
                    None => break None,
                    Some(Command::Close(reply)) => break Some(reply),
                    Some(Command::Resize { cols, rows, reply }) => {
                        let _ = reply.send(self.pty.resize(cols, rows).map_err(pty_error));
                    }
                    Some(Command::Attach(sink)) => self.pump.attach(sink),
                    Some(Command::Logging { enable, reply }) => {
                        let title = self.info.borrow().title.clone();
                        let r = self.pump.set_logging(&title, enable);
                        if let Ok(name) = &r {
                            let name = name.clone();
                            self.update(|i| i.logging = name);
                        }
                        let _ = reply.send(r);
                    }
                    Some(Command::Sftp(reply)) => {
                        let _ = reply.send(Err(CoreError::domain(
                            "sftp.unavailable",
                            "SFTP needs an SSH session",
                        )));
                    }
                    Some(Command::Exec { reply, .. }) => {
                        let _ = reply.send(Err(CoreError::domain(
                            "exec.unavailable",
                            "host metrics need an SSH session",
                        )));
                    }
                    Some(Command::Reconnect { reply, .. }) => {
                        let _ = reply.send(Err(CoreError::Conflict(
                            "local terminals cannot reconnect; open a new one".into(),
                        )));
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
                () = flush_timer => self.pump.flush(),
                () = drain, if reading => {
                    reading = false;
                    self.pump.flush();
                }
                () = resume => self.pump.on_resume(),
                read = self.reader.read(&mut buf), if can_read => match read {
                    Ok(0) | Err(_) => {
                        reading = false;
                        self.pump.flush();
                    }
                    Ok(n) => self.pump.push(&buf[..n]),
                },
            }
        };

        // Close: no read is in flight now (the select above has finished).
        self.update(|i| i.state = SessionState::Closing);
        self.writer_task.abort();
        let _ = (&mut self.writer_task).await;
        let report = self.pty.close().await;
        drop(self.reader);
        self.pump.close();
        tracing::info!(session = %self.id, ?report, "local session closed");
        if let Some(reply) = reply {
            let _ = reply.send(report);
        }
        let _ = done.send(());
    }
}
