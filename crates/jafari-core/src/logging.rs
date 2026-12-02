//! Application logging: `tracing` to daily-rotated files (bounded count) and,
//! in debug builds, to stderr. Sensitive values are wrapped in [`Sensitive`],
//! which never prints its content; as a last line of defence every formatted
//! line passes [`redact`] (the diagnostics scrubber) before it is written, so
//! a `password=…`, `"token": "…"` or private key block that slipped into an
//! error string, a UI log line or a dependency's debug output never reaches
//! the disk (threat model T7).

use std::borrow::Cow;
use std::fmt;
use std::io::{self, Write};
use std::path::Path;

use tracing_appender::non_blocking::WorkerGuard;
use tracing_appender::rolling::{Builder, Rotation};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

use crate::{CoreError, CoreResult};

/// Env variable with a `tracing` filter, e.g. `JAFARI_TERMINAL_LOG=debug,russh=warn`.
pub const LOG_ENV: &str = "JAFARI_TERMINAL_LOG";
/// How many daily log files are kept.
pub const MAX_LOG_FILES: usize = 7;

/// Keeps the background log writer alive; drop it last to flush.
#[must_use = "dropping the guard stops file logging"]
#[derive(Debug)]
pub struct LoggingGuard {
    _file: WorkerGuard,
}

pub fn init(log_dir: &Path) -> CoreResult<LoggingGuard> {
    init_with_default(log_dir, "info")
}

/// Like [`init`], with the filter used when `JAFARI_TERMINAL_LOG` is not set.
pub fn init_with_default(log_dir: &Path, default_filter: &str) -> CoreResult<LoggingGuard> {
    init_for(
        log_dir,
        "jafari-terminal",
        default_filter,
        cfg!(debug_assertions),
    )
}

/// Full control: file name prefix (`jafari-terminal`, `jafari-terminal-cli`), default filter and
/// whether to mirror to stderr (never for the CLI: stderr is the user's).
pub fn init_for(
    log_dir: &Path,
    prefix: &str,
    default_filter: &str,
    stderr: bool,
) -> CoreResult<LoggingGuard> {
    let appender = Builder::new()
        .rotation(Rotation::DAILY)
        .filename_prefix(prefix)
        .filename_suffix("log")
        .max_log_files(MAX_LOG_FILES)
        .build(log_dir)
        .map_err(|e| CoreError::Internal(format!("cannot open log directory: {e}")))?;
    let (writer, guard) = tracing_appender::non_blocking(appender);
    let filter =
        EnvFilter::try_from_env(LOG_ENV).unwrap_or_else(|_| EnvFilter::new(default_filter));
    let file_layer = tracing_subscriber::fmt::layer()
        .with_writer(Redacting(writer))
        .with_ansi(false)
        .with_target(true);
    let stderr_layer = stderr.then(|| {
        tracing_subscriber::fmt::layer()
            .with_writer(Redacting(std::io::stderr))
            .with_target(true)
    });
    tracing_subscriber::registry()
        .with(filter)
        .with(file_layer)
        .with(stderr_layer)
        .try_init()
        .map_err(|e| CoreError::Internal(format!("logging already initialised: {e}")))?;
    Ok(LoggingGuard { _file: guard })
}

/// Removes credentials from one formatted log line (see
/// [`crate::diagnostics::scrub`]). Values written with `?` arrive with escaped
/// quotes (`{\"password\": \"…\"}`), which the scrubber would not see as a
/// key/value pair: such a line is scrubbed unescaped.
pub fn redact(line: &str) -> Cow<'_, str> {
    let unescaped = line.replace("\\\"", "\"");
    if unescaped != line {
        let clean = crate::diagnostics::scrub(&unescaped);
        if clean != unescaped {
            return Cow::Owned(clean);
        }
    }
    let clean = crate::diagnostics::scrub(line);
    if clean == line {
        Cow::Borrowed(line)
    } else {
        Cow::Owned(clean)
    }
}

/// A `MakeWriter` whose writers pass every formatted event through [`redact`].
/// `tracing-subscriber` writes one whole event per `write_all`, so the
/// scrubber always sees complete lines.
#[derive(Clone, Debug)]
pub struct Redacting<M>(pub M);

impl<'a, M: MakeWriter<'a>> MakeWriter<'a> for Redacting<M> {
    type Writer = RedactingWriter<M::Writer>;

    fn make_writer(&'a self) -> Self::Writer {
        RedactingWriter(self.0.make_writer())
    }

    fn make_writer_for(&'a self, meta: &tracing::Metadata<'_>) -> Self::Writer {
        RedactingWriter(self.0.make_writer_for(meta))
    }
}

/// Writer of [`Redacting`].
#[derive(Debug)]
pub struct RedactingWriter<W>(W);

impl<W: Write> Write for RedactingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let text = String::from_utf8_lossy(buf);
        self.0.write_all(redact(&text).as_bytes())?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

/// Wraps a value that must never reach logs, events or error messages.
///
/// `Debug` and `Display` print `***`; the value is only reachable through
/// [`Sensitive::expose`], which makes every use greppable.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct Sensitive<T>(T);

impl<T> Sensitive<T> {
    pub fn new(value: T) -> Self {
        Self(value)
    }

    pub fn expose(&self) -> &T {
        &self.0
    }
}

impl<T> fmt::Debug for Sensitive<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

impl<T> fmt::Display for Sensitive<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::{Arc, Mutex};

    use super::*;

    #[derive(Clone, Default)]
    struct Capture(Arc<Mutex<Vec<u8>>>);

    impl Write for Capture {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn sensitive_values_never_reach_the_log() {
        let capture = Capture::default();
        let sink = capture.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(move || sink.clone())
            .with_ansi(false)
            .finish();
        let canary = Sensitive::new("canary-c0ffee-5ecret".to_owned());
        tracing::subscriber::with_default(subscriber, || {
            tracing::info!(password = %canary, "connecting");
            tracing::warn!(?canary, "auth failed");
            tracing::error!("details: {canary} / {canary:?}");
        });
        let out = String::from_utf8(capture.0.lock().unwrap().clone()).unwrap();
        assert!(out.contains("***"), "{out}");
        assert!(!out.contains("c0ffee"), "secret leaked: {out}");
        assert_eq!(canary.expose(), "canary-c0ffee-5ecret");
    }

    #[test]
    fn credentials_in_log_lines_are_redacted_before_writing() {
        let capture = Capture::default();
        let sink = capture.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(Redacting(move || sink.clone()))
            .with_ansi(false)
            .finish();
        tracing::subscriber::with_default(subscriber, || {
            tracing::warn!("auth failed: password=Hunter2-c0ffee next");
            tracing::error!(target: "ui", message = ?"save {\"password\": \"Js-c0ffee\"}");
            tracing::info!(token = "tok-c0ffee", "parked");
            tracing::info!(
                "key:\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl-c0ffee\n-----END OPENSSH PRIVATE KEY-----"
            );
            tracing::info!("a password is required; password_saved: true");
        });
        let out = String::from_utf8(capture.0.lock().unwrap().clone()).unwrap();
        assert!(!out.contains("c0ffee"), "secret leaked: {out}");
        assert!(out.contains("password=*** next"), "{out}");
        assert!(out.contains("[private key removed]"), "{out}");
        // Ordinary words around secret-ish keys are left alone.
        assert!(
            out.contains("a password is required; password_saved: true"),
            "{out}"
        );
        assert_eq!(redact("nothing to hide"), "nothing to hide");
    }

    #[test]
    fn file_logging_writes_into_the_log_directory() {
        let dir = tempfile::tempdir().unwrap();
        let appender = Builder::new()
            .rotation(Rotation::DAILY)
            .filename_prefix("jafari-terminal")
            .filename_suffix("log")
            .max_log_files(MAX_LOG_FILES)
            .build(dir.path())
            .unwrap();
        let (writer, guard) = tracing_appender::non_blocking(appender);
        let subscriber = tracing_subscriber::fmt()
            .with_writer(writer)
            .with_ansi(false)
            .finish();
        tracing::subscriber::with_default(subscriber, || tracing::info!("hello-file-log"));
        drop(guard);
        let files: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(files.len(), 1, "{files:?}");
        let name = files[0].file_name().unwrap().to_string_lossy().into_owned();
        assert!(
            name.starts_with("jafari-terminal.") && name.ends_with(".log"),
            "{name}"
        );
        assert!(
            std::fs::read_to_string(&files[0])
                .unwrap()
                .contains("hello-file-log")
        );
    }
}
