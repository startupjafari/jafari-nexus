//! Host metrics without an agent: fixed, read-only commands run on their own
//! channel of an already connected SSH session (no second login, the shell is
//! untouched). The UI parses the output (`features/metrics`), so a host
//! without `/proc` or `ps` simply yields fewer numbers, never an error.
//!
//! Only these commands can run: the WebView names a kind, never a command.
//! The commands are constants: no part of them comes from the UI, a profile
//! or the server, so there is nothing to inject into. Each probe is bounded
//! in time ([`TIMEOUT`], channel opening included) and in output size.

use std::time::Duration;

use serde::Serialize;
use ts_rs::TS;

use crate::session::SessionManager;
use crate::{CoreError, CoreResult};

/// Load, uptime, CPU and memory counters, the root file system, network
/// counters — one round trip every few seconds. Markers (`@load` …) keep the
/// sections apart even when one of them prints nothing.
///
/// Memory: `MemAvailable` where the kernel has it (≥ 3.14), else `MemFree`,
/// `Buffers` and `Cached` for the classic estimate. Disk: `-k` pins 1024-byte
/// blocks (`-P` alone prints 512-byte blocks when `POSIXLY_CORRECT` is set).
pub const METRICS_COMMAND: &str = "echo @load; cat /proc/loadavg 2>/dev/null; \
echo @uptime; cat /proc/uptime 2>/dev/null; \
echo @cpu; head -1 /proc/stat 2>/dev/null; \
echo @mem; grep -E '^(MemTotal|MemFree|MemAvailable|Buffers|Cached):' /proc/meminfo 2>/dev/null; \
echo @disk; df -Pk / 2>/dev/null | tail -1; \
echo @net; cat /proc/net/dev 2>/dev/null";

/// The five busiest processes (with the header line).
pub const TOP_COMMAND: &str = "ps aux --sort=-%cpu 2>/dev/null | head -6";

/// Once per connection: the OS name, kernel, CPU count (scales Load 1m),
/// login shell, pending updates (Debian/Ubuntu's update-notifier file, if
/// present) and the host name.
pub const INFO_COMMAND: &str = "echo @os; cat /etc/os-release 2>/dev/null; \
echo @kernel; uname -sr 2>/dev/null; \
echo @cpus; nproc 2>/dev/null; \
echo @shell; echo \"$SHELL\"; \
echo @updates; cat /var/lib/update-notifier/updates-available 2>/dev/null; \
echo @host; hostname 2>/dev/null";

/// A probe that takes longer than this — opening the channel included — is
/// abandoned (the host is busy or gone).
pub const TIMEOUT: Duration = Duration::from_secs(10);
/// More output than this is dropped (`/proc/net/dev` on a host with many interfaces).
pub const OUTPUT_LIMIT: usize = 256 * 1024;

/// What a host probe printed and how long one network round trip took.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct HostProbe {
    pub output: String,
    pub rtt_ms: u32,
}

/// The command for a probe kind: `metrics`, `top` or `info`.
pub fn command_for(kind: &str) -> CoreResult<&'static str> {
    match kind {
        "metrics" => Ok(METRICS_COMMAND),
        "top" => Ok(TOP_COMMAND),
        "info" => Ok(INFO_COMMAND),
        other => Err(CoreError::Invalid {
            field: "kind".into(),
            reason: format!("unknown host probe {other:?}"),
        }),
    }
}

/// Runs probe `kind` on the connected SSH session `session_id`.
pub async fn run(sessions: &SessionManager, session_id: &str, kind: &str) -> CoreResult<HostProbe> {
    let command = command_for(kind)?;
    // One deadline for the whole probe: a server that never confirms the
    // channel must not leave the UI's request (and its polling) hanging.
    tokio::time::timeout(TIMEOUT, async {
        let exec = sessions.exec(session_id, command).await?;
        let rtt_ms = u32::try_from(exec.round_trip().as_millis()).unwrap_or(u32::MAX);
        let (output, _status) = exec
            .output(OUTPUT_LIMIT)
            .await
            .map_err(|e| CoreError::domain(e.code(), e.to_string()))?;
        Ok::<_, CoreError>(HostProbe { output, rtt_ms })
    })
    .await
    .map_err(|_| CoreError::domain("probe.timeout", "the host did not answer in time"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_kinds_have_a_command() {
        assert_eq!(command_for("metrics").unwrap(), METRICS_COMMAND);
        assert_eq!(command_for("top").unwrap(), TOP_COMMAND);
        assert_eq!(command_for("info").unwrap(), INFO_COMMAND);
        assert!(command_for("rm -rf /").is_err());
        assert!(command_for("").is_err());
    }

    #[test]
    fn metrics_command_marks_every_section() {
        for marker in ["@load", "@uptime", "@cpu", "@mem", "@disk", "@net"] {
            assert!(METRICS_COMMAND.contains(marker), "{marker}");
        }
    }

    #[test]
    fn probes_are_read_only_and_bounded() {
        // Units the parser relies on: KiB blocks, MemAvailable with a fallback.
        assert!(METRICS_COMMAND.contains("df -Pk /"));
        assert!(METRICS_COMMAND.contains("MemAvailable") && METRICS_COMMAND.contains("MemFree"));
        for command in [METRICS_COMMAND, TOP_COMMAND, INFO_COMMAND] {
            // Nothing writes, deletes or changes state on the host: the only
            // redirections discard errors, nothing is run with privileges.
            for bad in [" > ", ">>", " rm ", "sudo", "tee ", "`", "$("] {
                assert!(!command.contains(bad), "{bad:?} in {command}");
            }
            assert_eq!(
                command.matches('>').count(),
                command.matches("2>/dev/null").count()
            );
        }
        assert_eq!(TIMEOUT, Duration::from_secs(10));
        assert_eq!(OUTPUT_LIMIT, 256 * 1024);
    }
}
