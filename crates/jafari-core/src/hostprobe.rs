//! Host metrics without an agent: fixed, read-only commands run on their own
//! channel of an already connected SSH session (no second login, the shell is
//! untouched). The UI parses the output (`features/metrics`), so a host
//! without `/proc` or `ps` simply yields fewer numbers, never an error.
//!
//! Only these commands can run: the WebView names a kind, never a command.

use std::time::Duration;

use serde::Serialize;
use ts_rs::TS;

use crate::session::SessionManager;
use crate::{CoreError, CoreResult};

/// Load, uptime, CPU and memory counters, the root file system, network
/// counters — one round trip every few seconds. Markers (`@load` …) keep the
/// sections apart even when one of them prints nothing.
pub const METRICS_COMMAND: &str = "echo @load; cat /proc/loadavg 2>/dev/null; \
echo @uptime; cat /proc/uptime 2>/dev/null; \
echo @cpu; head -1 /proc/stat 2>/dev/null; \
echo @mem; grep -E 'MemTotal|MemAvailable' /proc/meminfo 2>/dev/null; \
echo @disk; df -P / 2>/dev/null | tail -1; \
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

/// A probe that takes longer than this is abandoned (the host is busy or gone).
const TIMEOUT: Duration = Duration::from_secs(10);
/// More output than this is dropped (`/proc/net/dev` on a host with many interfaces).
const OUTPUT_LIMIT: usize = 256 * 1024;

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
    let exec = sessions.exec(session_id, command).await?;
    let rtt_ms = u32::try_from(exec.round_trip().as_millis()).unwrap_or(u32::MAX);
    let (output, _status) = tokio::time::timeout(TIMEOUT, exec.output(OUTPUT_LIMIT))
        .await
        .map_err(|_| CoreError::domain("probe.timeout", "the host did not answer in time"))?
        .map_err(|e| CoreError::domain(e.code(), e.to_string()))?;
    Ok(HostProbe { output, rtt_ms })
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
}
