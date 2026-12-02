//! Local PTY, SQLite and OS keyring checks.

use std::io::{Read, Write};
use std::path::Path;
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail};
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};

use crate::{Env, Outcome, Report};

const STEP: Duration = Duration::from_secs(60);

struct Pty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    rx: Receiver<Vec<u8>>,
    reader: std::thread::JoinHandle<usize>,
    out: Vec<u8>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn spawn_bash() -> anyhow::Result<Pty> {
    let pair = native_pty_system().openpty(size(80, 24))?;
    let mut cmd = CommandBuilder::new("bash");
    cmd.args(["--noprofile", "--norc"]);
    cmd.env("TERM", "xterm-256color");
    cmd.env("PS1", "$ ");
    cmd.env("LANG", "C.UTF-8");
    let child = pair.slave.spawn_command(cmd)?;
    // Our copy of the slave must go, otherwise the reader never sees EOF/EIO.
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader()?;
    let writer = pair.master.take_writer()?;
    let (tx, rx) = channel();
    // PTY reads are blocking: one dedicated thread per terminal.
    let reader = std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        let mut total = 0;
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                break;
            }
            total += n;
        }
        total
    });
    Ok(Pty {
        master: pair.master,
        writer,
        child,
        rx,
        reader,
        out: Vec::new(),
    })
}

impl Pty {
    fn send(&mut self, s: &[u8]) -> anyhow::Result<()> {
        self.writer.write_all(s)?;
        self.writer.flush()?;
        Ok(())
    }

    /// Waits for `needle`, scanning only the freshly appended region.
    fn expect(&mut self, needle: &str, limit: Duration) -> anyhow::Result<usize> {
        let deadline = Instant::now() + limit;
        let mut received = 0;
        let mut from = self.out.len();
        loop {
            let hay = &self.out[from.saturating_sub(needle.len())..];
            if hay.windows(needle.len()).any(|w| w == needle.as_bytes()) {
                return Ok(received);
            }
            from = self.out.len();
            let left = deadline.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok(chunk) => {
                    received += chunk.len();
                    self.out.extend_from_slice(&chunk);
                    // Bound what we keep, like a real scrollback would.
                    if self.out.len() > 1 << 20 {
                        let cut = self.out.len() - (64 << 10);
                        self.out.drain(..cut);
                        from = self.out.len().saturating_sub(64 << 10);
                    }
                }
                Err(RecvTimeoutError::Timeout) => bail!("timeout waiting for {needle:?}"),
                Err(RecvTimeoutError::Disconnected) => bail!("pty closed before {needle:?}"),
            }
        }
    }
}

fn alive(pid: u32) -> bool {
    // A reaped process has no /proc entry; a zombie shows state Z.
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => !stat
            .rsplit(')')
            .next()
            .unwrap_or("")
            .trim_start()
            .starts_with('Z'),
        Err(_) => false,
    }
}

fn wait_exit(
    child: &mut Box<dyn portable_pty::Child + Send + Sync>,
    limit: Duration,
) -> anyhow::Result<portable_pty::ExitStatus> {
    let deadline = Instant::now() + limit;
    loop {
        if let Some(st) = child.try_wait()? {
            return Ok(st);
        }
        if Instant::now() > deadline {
            bail!("child still running after {limit:?}");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn pty_interactive() -> anyhow::Result<Outcome> {
    let mut p = spawn_bash()?;
    p.send(b"echo M1:$((6*7))\n")?;
    p.expect("M1:42", Duration::from_secs(5))?;
    p.send("printf 'M2:%s\\n' 'мир héllo 🚀'\n".as_bytes())?;
    p.expect("M2:мир héllo 🚀", Duration::from_secs(5))?;
    p.master.resize(size(100, 30))?;
    p.send(b"echo M3:$(stty size)\n")?;
    p.expect("M3:30 100", Duration::from_secs(5))?;
    p.send(b"sleep 30\n")?;
    std::thread::sleep(Duration::from_millis(300));
    p.send(b"\x03")?;
    p.send(b"echo M4:$((1+1))\n")?;
    p.expect("M4:2", Duration::from_secs(5))?;

    let t = Instant::now();
    p.send(b"seq 1 300000; echo M5:$((2+3))done\n")?;
    let bytes = p.expect("M5:5done", Duration::from_secs(30))?;
    let secs = t.elapsed().as_secs_f64();

    p.send(b"exit 0\n")?;
    let status = wait_exit(&mut p.child, Duration::from_secs(5))?;
    let Pty {
        master,
        writer,
        rx,
        reader,
        ..
    } = p;
    drop((writer, master, rx));
    let reader_done = reader.join().is_ok();
    Ok(Outcome::pass(format!(
        "UTF-8, resize 100x30, Ctrl+C, {:.1} MiB of output at {:.0} MiB/s, exit success={}, reader thread ended={reader_done}",
        bytes as f64 / (1 << 20) as f64,
        bytes as f64 / (1 << 20) as f64 / secs,
        status.success()
    )))
}

/// Starts bash with one background job; returns (pty, shell pid, job pid).
fn bash_with_background_job() -> anyhow::Result<(Pty, u32, u32)> {
    let mut p = spawn_bash()?;
    let shell_pid = p.child.process_id().ok_or_else(|| anyhow!("no pid"))?;
    // Upper-casing keeps the marker out of the echoed command line.
    p.send(b"sleep 1000 & echo M6:$!:pid | tr a-z A-Z\n")?;
    p.expect(":PID", Duration::from_secs(5))?;
    let text = String::from_utf8_lossy(&p.out).into_owned();
    let bg_pid: u32 = text
        .rsplit("M6:")
        .next()
        .and_then(|s| s.split(':').next())
        .and_then(|s| s.trim().parse().ok())
        .ok_or_else(|| anyhow!("could not parse background pid from {text:?}"))?;
    Ok((p, shell_pid, bg_pid))
}

fn finished_within(t: &std::thread::JoinHandle<usize>, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    while !t.is_finished() {
        if Instant::now() > deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    true
}

/// Kernel view of a process that is not reacting: state, signal masks, wait channel.
fn proc_state(pid: u32) -> String {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).unwrap_or_default();
    let wchan = std::fs::read_to_string(format!("/proc/{pid}/wchan")).unwrap_or_default();
    let pick = |k: &str| {
        status
            .lines()
            .find(|l| l.starts_with(k))
            .map(|l| l.split_whitespace().skip(1).collect::<Vec<_>>().join(" "))
            .unwrap_or_default()
    };
    format!(
        "State={} SigPnd={} ShdPnd={} SigBlk={} SigIgn={} SigCgt={} wchan={wchan}",
        pick("State:"),
        pick("SigPnd:"),
        pick("ShdPnd:"),
        pick("SigBlk:"),
        pick("SigIgn:"),
        pick("SigCgt:"),
    )
}

/// `JAFARI_TERMINAL_PTY_REPEAT=N`: run only the close procedure N times and summarise.
pub fn close_stress(n: usize) {
    let mut failures = Vec::new();
    for i in 0..n {
        match pty_hangup_close() {
            Ok(o) if o.status == crate::Status::Pass => {}
            Ok(o) => failures.push(format!("#{i}: {}", o.detail)),
            Err(e) => failures.push(format!("#{i}: error {e:#}")),
        }
    }
    println!("close procedure: {}/{n} clean", n - failures.len());
    for f in failures {
        println!("  {f}");
    }
}

fn signal(pid: i32, sig: i32) {
    // SAFETY: plain kill(2); a stale pid only yields ESRCH.
    unsafe {
        libc::kill(pid, sig);
    }
}

/// Records what "just drop the handles" does to a shell with a background
/// job while the reader thread still owns a clone of the master fd.
/// (portable-pty's writer sends "\n" + VEOF on drop; the master stays open
/// through the reader's clone, so there is no hangup.)
fn pty_naive_close() -> anyhow::Result<Outcome> {
    let (p, shell_pid, bg_pid) = bash_with_background_job()?;
    let Pty {
        master,
        writer,
        mut child,
        rx,
        reader,
        ..
    } = p;
    drop((writer, master));
    std::thread::sleep(Duration::from_secs(2));
    let shell_exited = child.try_wait()?.is_some();
    let bg_alive = alive(bg_pid);
    let reader_blocked = !reader.is_finished();
    let after: Vec<u8> = rx.try_iter().flatten().collect();
    // Clean up after ourselves so the run leaves nothing behind.
    signal(shell_pid as i32, libc::SIGHUP);
    signal(bg_pid as i32, libc::SIGKILL);
    let _ = wait_exit(&mut child, Duration::from_secs(2));
    let reader_freed = finished_within(&reader, Duration::from_secs(2));
    Ok(Outcome::info(format!(
        "2 s after drop(writer, master): shell exited={shell_exited}, bg job alive={bg_alive}, reader blocked={reader_blocked}, tty output after drop={:?}; explicit SIGHUP/SIGKILL then freed reader={reader_freed}",
        String::from_utf8_lossy(&after)
    )))
}

/// SIGHUP the session leader, repeating every 250 ms: bash only *flags* a
/// SIGHUP and acts on it at its next check point, so one that lands just
/// before readline blocks in poll() is never acted on (observed ~1/30). A
/// second SIGHUP before the first is handled makes bash terminate at once.
fn hangup(
    child: &mut Box<dyn portable_pty::Child + Send + Sync>,
    pid: u32,
) -> anyhow::Result<Option<portable_pty::ExitStatus>> {
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut next = Instant::now();
    while Instant::now() < deadline {
        if Instant::now() >= next {
            signal(pid as i32, libc::SIGHUP);
            next += Duration::from_millis(250);
        }
        if let Some(st) = child.try_wait()? {
            return Ok(Some(st));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(None)
}

/// The close procedure the product needs: hang up the session leader the way
/// a terminal hangup does, escalate to SIGKILL on its process group, then
/// release the fds. The reader must end on its own within a bound.
fn pty_hangup_close() -> anyhow::Result<Outcome> {
    let (p, shell_pid, bg_pid) = bash_with_background_job()?;
    let Pty {
        master,
        writer,
        mut child,
        rx,
        reader,
        ..
    } = p;
    let t = Instant::now();
    let mut stuck_state = String::new();
    let status = match hangup(&mut child, shell_pid)? {
        Some(st) => st,
        None => {
            stuck_state = proc_state(shell_pid);
            signal(-(shell_pid as i32), libc::SIGKILL);
            wait_exit(&mut child, Duration::from_secs(2))?
        }
    };
    drop((writer, master, rx));
    let reader_ended = finished_within(&reader, Duration::from_secs(2));
    let took = t.elapsed();
    std::thread::sleep(Duration::from_millis(200));
    let (shell_alive, bg_alive) = (alive(shell_pid), alive(bg_pid));
    if bg_alive {
        signal(bg_pid as i32, libc::SIGKILL);
    }

    // Explicit kill path for a process that ignores the hangup.
    let pair = native_pty_system().openpty(size(80, 24))?;
    let mut cmd = CommandBuilder::new("bash");
    cmd.args(["-c", "trap '' HUP; sleep 1000"]);
    let mut stubborn = pair.slave.spawn_command(cmd)?;
    drop(pair.slave);
    let pid = stubborn.process_id().ok_or_else(|| anyhow!("no pid"))?;
    std::thread::sleep(Duration::from_millis(200));
    stubborn.kill()?;
    let _ = wait_exit(&mut stubborn, Duration::from_secs(5))?;
    drop(pair.master);
    let stubborn_alive = alive(pid);

    let mut detail = format!(
        "SIGHUP (repeated every 250 ms)→shell exited {status:?} in {took:.0?}; shell alive={shell_alive}, bg job alive={bg_alive}, reader ended={reader_ended}; kill() on HUP-ignoring child → alive={stubborn_alive}"
    );
    if !stuck_state.is_empty() {
        detail.push_str(&format!("; shell survived 2 s of SIGHUPs: {stuck_state}"));
    }
    Ok(
        if !shell_alive && !bg_alive && reader_ended && !stubborn_alive {
            Outcome::pass(detail)
        } else {
            Outcome::fail(detail)
        },
    )
}

fn sqlite_crud(dir: &Path) -> anyhow::Result<Outcome> {
    let conn = rusqlite::Connection::open(dir.join("phase0.sqlite"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         CREATE TABLE profile (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, host TEXT NOT NULL, port INTEGER NOT NULL);",
    )?;
    let t = Instant::now();
    let tx = conn.unchecked_transaction()?;
    {
        let mut ins = tx.prepare("INSERT INTO profile (name, host, port) VALUES (?1, ?2, ?3)")?;
        for i in 0..1000 {
            ins.execute(rusqlite::params![
                format!("сервер-{i}"),
                format!("10.0.{}.{}", i / 250, i % 250),
                22
            ])?;
        }
    }
    tx.commit()?;
    let insert = t.elapsed();
    conn.execute(
        "UPDATE profile SET port = 2222 WHERE name = ?1",
        ["сервер-7"],
    )?;
    let port: i64 = conn.query_row(
        "SELECT port FROM profile WHERE name = ?1",
        ["сервер-7"],
        |r| r.get(0),
    )?;
    let dup = conn
        .execute(
            "INSERT INTO profile (name, host, port) VALUES ('сервер-7', 'x', 22)",
            [],
        )
        .is_err();
    conn.execute("DELETE FROM profile WHERE id % 2 = 0", [])?;
    let left: i64 = conn.query_row("SELECT count(*) FROM profile", [], |r| r.get(0))?;
    let version: String = conn.query_row("SELECT sqlite_version()", [], |r| r.get(0))?;
    let detail = format!(
        "SQLite {version} (bundled), 1000 inserts in one tx {insert:.1?}, update/unique/delete ok, {left} left"
    );
    Ok(if port == 2222 && dup && left == 500 {
        Outcome::pass(detail)
    } else {
        Outcome::fail(detail)
    })
}

fn keyring_probe() -> anyhow::Result<Outcome> {
    let store = match zbus_secret_service_keyring_store::Store::new() {
        Ok(s) => s,
        Err(e) => {
            return Ok(Outcome::info(format!(
                "Secret Service not available on this host ({e}); the product needs the encrypted fallback vault here"
            )));
        }
    };
    keyring_core::set_default_store(store);
    let entry = keyring_core::Entry::new("jafari-terminal-phase0", "probe")?;
    entry.set_password("phase0-probe-value")?;
    let back = entry.get_password()?;
    entry.delete_credential()?;
    Ok(if back == "phase0-probe-value" {
        Outcome::pass("Secret Service set/get/delete round trip")
    } else {
        Outcome::fail("value mismatch")
    })
}

async fn blocking<F>(f: F) -> anyhow::Result<Outcome>
where
    F: FnOnce() -> anyhow::Result<Outcome> + Send + 'static,
{
    tokio::task::spawn_blocking(f).await?
}

pub async fn run(env: &Env, r: &mut Report) {
    r.check("pty.local_bash_interactive", STEP, async || {
        blocking(pty_interactive).await
    })
    .await;
    r.check("pty.naive_close_pitfall", STEP, async || {
        blocking(pty_naive_close).await
    })
    .await;
    r.check("pty.hangup_close_no_leftovers", STEP, async || {
        blocking(pty_hangup_close).await
    })
    .await;
    let dir = env.work.clone();
    r.check("sqlite.crud_bundled", STEP, async || {
        blocking(move || sqlite_crud(&dir)).await
    })
    .await;
    r.check(
        "keyring.secret_service",
        Duration::from_secs(15),
        async || blocking(keyring_probe).await,
    )
    .await;
}
