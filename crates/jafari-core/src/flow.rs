//! Credit-based flow control for streams from the core to a consumer
//! (terminal output, benchmark frames). ADR-0007:
//!
//! * the producer counts bytes it has sent (`on_sent`);
//! * the consumer acknowledges bytes it has processed (`ack`);
//! * when unacknowledged bytes exceed `high`, the producer stops reading its
//!   source until they drop to `low` — backpressure reaches the PTY / SSH
//!   channel instead of memory growing in between.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::Notify;

/// Delivers one frame to the consumer (a Tauri Channel in Desktop). An error
/// means the consumer is gone.
pub trait FrameSink: Send {
    fn send(&mut self, frame: Vec<u8>) -> Result<(), String>;
}

pub const DEFAULT_HIGH_WATERMARK: u64 = 1 << 20;
pub const DEFAULT_LOW_WATERMARK: u64 = 256 << 10;

#[derive(Clone, Debug)]
pub struct FlowControl {
    inner: Arc<FlowInner>,
}

#[derive(Debug)]
struct FlowInner {
    unacked: AtomicU64,
    peak: AtomicU64,
    high: u64,
    low: u64,
    closed: AtomicBool,
    notify: Notify,
}

impl FlowControl {
    pub fn new(high: u64, low: u64) -> Self {
        assert!(low <= high, "low watermark must not exceed high");
        Self {
            inner: Arc::new(FlowInner {
                unacked: AtomicU64::new(0),
                peak: AtomicU64::new(0),
                high,
                low,
                closed: AtomicBool::new(false),
                notify: Notify::new(),
            }),
        }
    }

    pub fn with_defaults() -> Self {
        Self::new(DEFAULT_HIGH_WATERMARK, DEFAULT_LOW_WATERMARK)
    }

    pub fn on_sent(&self, bytes: u64) {
        let now = self.inner.unacked.fetch_add(bytes, Ordering::AcqRel) + bytes;
        self.inner.peak.fetch_max(now, Ordering::AcqRel);
    }

    /// Consumer processed `bytes`. Over-acknowledging is clamped, so a buggy
    /// or hostile consumer cannot underflow the counter.
    pub fn ack(&self, bytes: u64) {
        let mut cur = self.inner.unacked.load(Ordering::Acquire);
        loop {
            let next = cur.saturating_sub(bytes);
            match self.inner.unacked.compare_exchange_weak(
                cur,
                next,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => break,
                Err(actual) => cur = actual,
            }
        }
        self.inner.notify.notify_waiters();
    }

    pub fn unacked(&self) -> u64 {
        self.inner.unacked.load(Ordering::Acquire)
    }

    /// Highest number of unacknowledged bytes seen so far.
    pub fn peak(&self) -> u64 {
        self.inner.peak.load(Ordering::Acquire)
    }

    pub fn high_watermark(&self) -> u64 {
        self.inner.high
    }

    /// Returns at once while under the high watermark; otherwise waits until
    /// the consumer catches up to the low watermark (hysteresis), or the
    /// stream is closed. Returns `false` if closed.
    pub async fn wait_for_capacity(&self) -> bool {
        if self.is_closed() {
            return false;
        }
        if self.unacked() <= self.inner.high {
            return true;
        }
        self.wait_until_at_most(self.inner.low).await
    }

    /// Waits until at most `limit` bytes are unacknowledged (`0` = fully
    /// drained). Returns `false` if the stream was closed first.
    pub async fn wait_until_at_most(&self, limit: u64) -> bool {
        loop {
            let notified = self.inner.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.is_closed() {
                return false;
            }
            if self.unacked() <= limit {
                return true;
            }
            notified.await;
        }
    }

    /// Wakes any waiting producer for good (consumer went away).
    pub fn close(&self) {
        self.inner.closed.store(true, Ordering::Release);
        self.inner.notify.notify_waiters();
    }

    pub fn is_closed(&self) -> bool {
        self.inner.closed.load(Ordering::Acquire)
    }
}

/// Live streams that accept acknowledgements from the UI, by stream id.
#[derive(Clone, Debug, Default)]
pub struct StreamRegistry {
    flows: Arc<Mutex<HashMap<String, FlowControl>>>,
}

impl StreamRegistry {
    pub fn register(&self, id: &str, flow: FlowControl) {
        self.lock().insert(id.to_owned(), flow);
    }

    pub fn remove(&self, id: &str) {
        if let Some(flow) = self.lock().remove(id) {
            flow.close();
        }
    }

    /// Returns false for unknown (already finished) streams; late acks are normal.
    pub fn ack(&self, id: &str, bytes: u64) -> bool {
        match self.lock().get(id) {
            Some(flow) => {
                flow.ack(bytes);
                true
            }
            None => false,
        }
    }

    pub fn len(&self) -> usize {
        self.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, FlowControl>> {
        self.flows.lock().unwrap_or_else(|p| p.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[tokio::test]
    async fn passes_under_the_high_watermark() {
        let f = FlowControl::new(100, 10);
        f.on_sent(100);
        assert!(f.wait_for_capacity().await);
    }

    #[tokio::test]
    async fn blocks_until_low_watermark_then_resumes() {
        let f = FlowControl::new(100, 10);
        f.on_sent(150);
        let waiter = tokio::spawn({
            let f = f.clone();
            async move { f.wait_for_capacity().await }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiter.is_finished(), "must wait above high watermark");
        f.ack(100); // 50 left: below high but above low — hysteresis keeps waiting
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiter.is_finished(), "must wait until the low watermark");
        f.ack(45); // 5 left
        assert!(
            tokio::time::timeout(Duration::from_secs(1), waiter)
                .await
                .unwrap()
                .unwrap()
        );
    }

    #[tokio::test]
    async fn close_releases_a_blocked_producer() {
        let f = FlowControl::new(10, 0);
        f.on_sent(11);
        let waiter = tokio::spawn({
            let f = f.clone();
            async move { f.wait_for_capacity().await }
        });
        tokio::time::sleep(Duration::from_millis(10)).await;
        f.close();
        assert!(
            !tokio::time::timeout(Duration::from_secs(1), waiter)
                .await
                .unwrap()
                .unwrap()
        );
    }

    #[test]
    fn over_ack_is_clamped_and_peak_is_kept() {
        let f = FlowControl::new(10, 0);
        f.on_sent(7);
        f.ack(1_000);
        assert_eq!(f.unacked(), 0);
        assert_eq!(f.peak(), 7);
    }

    #[test]
    fn registry_routes_acks_and_forgets_finished_streams() {
        let r = StreamRegistry::default();
        let f = FlowControl::new(10, 0);
        f.on_sent(8);
        r.register("s1", f.clone());
        assert!(r.ack("s1", 5));
        assert_eq!(f.unacked(), 3);
        r.remove("s1");
        assert!(f.is_closed());
        assert!(!r.ack("s1", 1));
        assert!(r.is_empty());
    }
}
