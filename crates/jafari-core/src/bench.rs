//! IPC throughput benchmark (ADR-0007 requires measuring the Channel path on
//! each WebView). The core streams synthetic frames through the same flow
//! control terminal output will use, so the number reflects the real path:
//! core → channel → WebView → ack.

use std::time::Instant;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::flow::{FlowControl, StreamRegistry};
use crate::{CoreError, CoreResult};

pub const MAX_TOTAL_BYTES: u64 = 512 << 20;
pub const MIN_FRAME: usize = 1 << 10;
pub const MAX_FRAME: usize = 1 << 20;
const DRAIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// Delivers one frame to the consumer. An error means the consumer is gone.
pub trait FrameSink: Send {
    fn send(&mut self, frame: Vec<u8>) -> Result<(), String>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BenchRequest {
    #[ts(type = "number")]
    pub total_bytes: u64,
    pub frame_bytes: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BenchReport {
    #[ts(type = "number")]
    pub bytes: u64,
    pub frames: u32,
    pub elapsed_ms: f64,
    pub mib_per_sec: f64,
    /// Highest number of bytes in flight (sent, not yet acknowledged).
    #[ts(type = "number")]
    pub peak_unacked: u64,
    #[ts(type = "number")]
    pub high_watermark: u64,
}

impl BenchRequest {
    pub fn validate(&self) -> CoreResult<()> {
        if self.total_bytes == 0 || self.total_bytes > MAX_TOTAL_BYTES {
            return Err(CoreError::invalid(
                "totalBytes",
                format!("must be 1..={MAX_TOTAL_BYTES}"),
            ));
        }
        let frame = self.frame_bytes as usize;
        if !(MIN_FRAME..=MAX_FRAME).contains(&frame) {
            return Err(CoreError::invalid(
                "frameBytes",
                format!("must be {MIN_FRAME}..={MAX_FRAME}"),
            ));
        }
        Ok(())
    }
}

/// Streams `total_bytes` in frames and waits for the consumer to acknowledge
/// everything. Acks arrive through `registry.ack(stream_id, n)`.
pub async fn run(
    req: BenchRequest,
    stream_id: &str,
    registry: &StreamRegistry,
    mut sink: impl FrameSink,
) -> CoreResult<BenchReport> {
    req.validate()?;
    let flow = FlowControl::with_defaults();
    registry.register(stream_id, flow.clone());
    let _unregister = Unregister(registry, stream_id);

    let mut frame = vec![0u8; req.frame_bytes as usize];
    // Printable payload, so a terminal consumer could render it too.
    for (i, b) in frame.iter_mut().enumerate() {
        *b = b'a' + (i % 26) as u8;
    }
    let started = Instant::now();
    let mut sent = 0u64;
    let mut frames = 0u32;
    while sent < req.total_bytes {
        if !flow.wait_for_capacity().await {
            return Err(CoreError::Internal("benchmark consumer went away".into()));
        }
        let n = (req.total_bytes - sent).min(frame.len() as u64) as usize;
        sink.send(frame[..n].to_vec())
            .map_err(|e| CoreError::Internal(format!("benchmark channel closed: {e}")))?;
        flow.on_sent(n as u64);
        sent += n as u64;
        frames += 1;
    }
    // Done when the consumer has processed everything.
    let drained = tokio::time::timeout(DRAIN_TIMEOUT, flow.wait_until_at_most(0)).await;
    if !matches!(drained, Ok(true)) {
        return Err(CoreError::Internal(
            "benchmark consumer stopped acknowledging".into(),
        ));
    }
    let elapsed = started.elapsed().as_secs_f64();
    Ok(BenchReport {
        bytes: sent,
        frames,
        elapsed_ms: elapsed * 1000.0,
        mib_per_sec: sent as f64 / (1u64 << 20) as f64 / elapsed.max(1e-9),
        peak_unacked: flow.peak(),
        high_watermark: flow.high_watermark(),
    })
}

struct Unregister<'a>(&'a StreamRegistry, &'a str);
impl Drop for Unregister<'_> {
    fn drop(&mut self) {
        self.0.remove(self.1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Consumer that acknowledges every frame after "processing" it.
    struct AckingSink {
        registry: StreamRegistry,
        id: String,
        received: u64,
    }

    impl FrameSink for AckingSink {
        fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
            self.received += frame.len() as u64;
            let (registry, id, n) = (self.registry.clone(), self.id.clone(), frame.len() as u64);
            tokio::spawn(async move {
                tokio::task::yield_now().await;
                registry.ack(&id, n);
            });
            Ok(())
        }
    }

    #[tokio::test]
    async fn streams_everything_within_the_watermark() {
        let registry = StreamRegistry::default();
        let sink = AckingSink {
            registry: registry.clone(),
            id: "b1".into(),
            received: 0,
        };
        let req = BenchRequest {
            total_bytes: 8 << 20,
            frame_bytes: 64 << 10,
        };
        let report = run(req, "b1", &registry, sink).await.unwrap();
        assert_eq!(report.bytes, 8 << 20);
        assert_eq!(report.frames, 128);
        assert!(
            report.peak_unacked <= report.high_watermark + (64 << 10),
            "in-flight bytes bounded: {report:?}"
        );
        assert!(registry.is_empty(), "stream unregistered at the end");
    }

    #[tokio::test]
    async fn stalls_without_acks_instead_of_buffering() {
        struct Silent(u64);
        impl FrameSink for Silent {
            fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
                self.0 += frame.len() as u64;
                Ok(())
            }
        }
        let registry = StreamRegistry::default();
        let req = BenchRequest {
            total_bytes: 64 << 20,
            frame_bytes: 64 << 10,
        };
        let task = tokio::spawn({
            let registry = registry.clone();
            async move { run(req, "b2", &registry, Silent(0)).await }
        });
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(!task.is_finished(), "producer must block on the watermark");
        registry.remove("b2"); // consumer disappears
        let err = tokio::time::timeout(std::time::Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err();
        assert_eq!(err.code(), "internal");
    }

    #[test]
    fn rejects_out_of_range_requests() {
        for (total, frame) in [
            (0, 4096),
            (MAX_TOTAL_BYTES + 1, 4096),
            (1024, 10),
            (1024, 2 << 20),
        ] {
            let req = BenchRequest {
                total_bytes: total,
                frame_bytes: frame,
            };
            assert_eq!(req.validate().unwrap_err().code(), "validation.invalid");
        }
    }
}
