//! Output pump shared by every session kind: batching (16 ms / 64 KiB),
//! credit flow control and detach/re-attach of the UI consumer (ADR-0007).

use tokio::time::Instant;

use super::{BATCH_BYTES, BATCH_DELAY, Ctx};
use crate::flow::{DEFAULT_LOW_WATERMARK, FlowControl, FrameSink};

pub(crate) struct Pump {
    id: String,
    sink: Option<Box<dyn FrameSink>>,
    flow: FlowControl,
    batch: Vec<u8>,
    flush_at: Option<Instant>,
    paused: bool,
    ctx: Ctx,
    log: Option<super::log::SessionLog>,
}

impl Pump {
    pub(crate) fn new(id: &str, sink: Box<dyn FrameSink>, ctx: Ctx) -> Self {
        let flow = FlowControl::with_defaults();
        ctx.streams.register(id, flow.clone());
        Self {
            id: id.to_owned(),
            sink: Some(sink),
            flow,
            batch: Vec::with_capacity(BATCH_BYTES),
            flush_at: None,
            paused: false,
            ctx,
            log: None,
        }
    }

    /// The backend may be read: a consumer exists and has credit.
    pub(crate) fn can_read(&self) -> bool {
        !self.paused && self.sink.is_some()
    }

    pub(crate) fn push(&mut self, data: &[u8]) {
        if let Some(log) = self.log.as_mut() {
            log.write(data);
        }
        self.batch.extend_from_slice(data);
        if self.batch.len() >= BATCH_BYTES {
            self.flush();
        } else if self.flush_at.is_none() {
            self.flush_at = Some(Instant::now() + BATCH_DELAY);
        }
    }

    /// Sends what is batched now.
    pub(crate) fn flush(&mut self) {
        self.flush_at = None;
        if self.batch.is_empty() {
            return;
        }
        let frame = std::mem::replace(&mut self.batch, Vec::with_capacity(BATCH_BYTES));
        let len = frame.len() as u64;
        if let Some(sink) = self.sink.as_mut() {
            if let Err(e) = sink.send(frame) {
                // The UI went away (reload, crash): keep the session, stop
                // reading until a new consumer attaches.
                tracing::info!(session = %self.id, error = %e, "output consumer detached");
                self.sink = None;
                self.paused = true;
                return;
            }
            self.flow.on_sent(len);
        }
        if self.flow.unacked() > self.flow.high_watermark() {
            self.paused = true;
        }
    }

    /// Status text from Jafari Terminal itself (e.g. "reconnecting"), dimmed.
    pub(crate) fn notice(&mut self, text: &str) {
        self.push(format!("\r\n\x1b[2m[{text}]\x1b[0m\r\n").as_bytes());
        self.flush();
    }

    pub(crate) fn attach(&mut self, sink: Box<dyn FrameSink>) {
        self.flow.close();
        self.flow = FlowControl::with_defaults();
        self.ctx.streams.register(&self.id, self.flow.clone());
        self.sink = Some(sink);
        self.paused = false;
    }

    /// Resolves when the batch timer fires (never if nothing is batched).
    pub(crate) fn flush_timer(&self) -> impl std::future::Future<Output = ()> + use<> {
        let at = self.flush_at;
        async move {
            match at {
                Some(d) => tokio::time::sleep_until(d).await,
                None => std::future::pending().await,
            }
        }
    }

    /// Resolves when a paused stream may continue (never if not paused).
    pub(crate) fn resume(&self) -> impl std::future::Future<Output = ()> + use<> {
        let flow = self.flow.clone();
        let wait = self.paused && self.sink.is_some();
        async move {
            if wait {
                flow.wait_until_at_most(DEFAULT_LOW_WATERMARK).await;
            } else {
                std::future::pending::<()>().await;
            }
        }
    }

    pub(crate) fn on_resume(&mut self) {
        self.paused = false;
    }

    /// Starts (`Some`) or stops (`None`) logging; returns the file name.
    pub(crate) fn set_logging(
        &mut self,
        title: &str,
        enable: bool,
    ) -> crate::CoreResult<Option<String>> {
        if !enable {
            self.log = None;
            return Ok(None);
        }
        if let Some(l) = &self.log {
            return Ok(l
                .path()
                .file_name()
                .map(|n| n.to_string_lossy().into_owned()));
        }
        let cfg = self
            .ctx
            .storage
            .load_settings()
            .map(|s| s.session_logging)
            .unwrap_or_default();
        let log = super::log::SessionLog::open(&self.ctx.log_dir, title, &self.id, &cfg)?;
        let name = log
            .path()
            .file_name()
            .map(|n| n.to_string_lossy().into_owned());
        self.log = Some(log);
        Ok(name)
    }

    /// Whether new sessions should log right away (user setting).
    pub(crate) fn auto_log(&self) -> bool {
        self.ctx
            .storage
            .load_settings()
            .map(|s| s.session_logging.auto_log)
            .unwrap_or(false)
    }

    pub(crate) fn close(&mut self) {
        self.flow.close();
    }
}
