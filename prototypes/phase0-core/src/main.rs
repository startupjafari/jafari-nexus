//! Phase 0 prototype for Jafari Terminal.
//!
//! Throwaway code that answers one question: do the candidate core libraries
//! (russh + russh-sftp, portable-pty, rusqlite, keyring-core) cover what the
//! product needs, against a real OpenSSH server? It is NOT product code and is
//! not a member of the product workspace. Run it through `run.sh`.

mod local;
mod ssh;

use std::path::PathBuf;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq)]
pub enum Status {
    Pass,
    Fail,
    /// Observed and recorded, not a pass/fail criterion (e.g. a measurement).
    Info,
}

pub struct Outcome {
    pub status: Status,
    pub detail: String,
}

impl Outcome {
    pub fn pass(detail: impl Into<String>) -> Self {
        Self {
            status: Status::Pass,
            detail: detail.into(),
        }
    }
    pub fn fail(detail: impl Into<String>) -> Self {
        Self {
            status: Status::Fail,
            detail: detail.into(),
        }
    }
    pub fn info(detail: impl Into<String>) -> Self {
        Self {
            status: Status::Info,
            detail: detail.into(),
        }
    }
}

pub struct Env {
    pub work: PathBuf,
    pub addr: String,
    pub user: String,
    pub password: String,
    pub key_passphrase: String,
    pub bastion_container: String,
    pub target_host: String,
    /// `ssh-keygen -lf` output for every host key of the bastion, as OpenSSH prints it.
    pub bastion_fingerprints: String,
}

impl Env {
    fn from_env() -> anyhow::Result<Self> {
        let var =
            |k: &str| std::env::var(k).map_err(|_| anyhow::anyhow!("missing env {k} (use run.sh)"));
        Ok(Self {
            work: PathBuf::from(var("JAFARI_TERMINAL_WORK")?),
            addr: var("JAFARI_TERMINAL_SSH_ADDR")?,
            user: var("JAFARI_TERMINAL_SSH_USER")?,
            password: var("JAFARI_TERMINAL_SSH_PASSWORD")?,
            key_passphrase: var("JAFARI_TERMINAL_KEY_PASSPHRASE")?,
            bastion_container: var("JAFARI_TERMINAL_BASTION_CONTAINER")?,
            target_host: var("JAFARI_TERMINAL_TARGET_HOST")?,
            bastion_fingerprints: var("JAFARI_TERMINAL_BASTION_FINGERPRINTS")?,
        })
    }
}

#[derive(Default)]
pub struct Report {
    rows: Vec<(String, Status, u128, String)>,
}

impl Report {
    pub async fn check<F>(&mut self, id: &str, limit: Duration, f: F)
    where
        F: AsyncFnOnce() -> anyhow::Result<Outcome>,
    {
        let started = Instant::now();
        let outcome = match tokio::time::timeout(limit, f()).await {
            Ok(Ok(o)) => o,
            Ok(Err(e)) => Outcome::fail(format!("error: {e:#}")),
            Err(_) => Outcome::fail(format!("timed out after {limit:?}")),
        };
        let ms = started.elapsed().as_millis();
        let tag = match outcome.status {
            Status::Pass => "PASS",
            Status::Fail => "FAIL",
            Status::Info => "INFO",
        };
        println!("{tag} {id:<34} {ms:>6} ms  {}", outcome.detail);
        self.rows
            .push((id.to_string(), outcome.status, ms, outcome.detail));
    }

    fn summary(&self) -> (usize, usize, usize) {
        let count = |s| self.rows.iter().filter(|r| r.1 == s).count();
        (
            count(Status::Pass),
            count(Status::Fail),
            count(Status::Info),
        )
    }
}

/// Resident set size and its high-water mark of this process, in KiB (Linux).
pub fn rss_kib() -> (u64, u64) {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let field = |name: &str| {
        status
            .lines()
            .find(|l| l.starts_with(name))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0)
    };
    (field("VmRSS:"), field("VmHWM:"))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    if let Some(n) = std::env::var("JAFARI_TERMINAL_PTY_REPEAT")
        .ok()
        .and_then(|v| v.parse().ok())
    {
        tokio::task::spawn_blocking(move || local::close_stress(n)).await?;
        return Ok(());
    }
    let env = Env::from_env()?;
    let (rss, _) = rss_kib();
    println!("# Jafari Terminal phase 0 prototype — baseline RSS {rss} KiB");

    let mut report = Report::default();
    ssh::run(&env, &mut report).await;
    local::run(&env, &mut report).await;

    let (pass, fail, info) = report.summary();
    println!("# summary: {pass} pass, {fail} fail, {info} info");
    if fail > 0 {
        std::process::exit(1);
    }
    Ok(())
}
