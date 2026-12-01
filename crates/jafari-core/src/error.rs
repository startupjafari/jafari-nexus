//! Core errors with stable codes (ADR-0007). The code is the contract: the UI
//! and CLI exit codes switch on it; the message is for humans and may change.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use jafari_storage::StorageError;

pub type CoreResult<T> = Result<T, CoreError>;

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Conflict(String),
    #[error("invalid {field}: {reason}")]
    Invalid { field: String, reason: String },
    #[error("{0}")]
    Storage(String),
    #[error("{0}")]
    Internal(String),
    /// A domain-specific failure with its own stable code (e.g. `pty.spawn_failed`).
    #[error("{message}")]
    Domain {
        code: &'static str,
        message: String,
        details: Option<serde_json::Value>,
    },
}

/// Wire form of every error crossing IPC: `{ code, message, details? }`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ErrorPayload {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "Record<string, unknown>")]
    pub details: Option<serde_json::Value>,
}

impl CoreError {
    pub fn domain(code: &'static str, message: impl Into<String>) -> Self {
        Self::Domain {
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn domain_with(
        code: &'static str,
        message: impl Into<String>,
        details: serde_json::Value,
    ) -> Self {
        Self::Domain {
            code,
            message: message.into(),
            details: Some(details),
        }
    }

    pub fn invalid(field: impl Into<String>, reason: impl Into<String>) -> Self {
        Self::Invalid {
            field: field.into(),
            reason: reason.into(),
        }
    }

    /// Stable, dotted identifier of the error kind.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "not_found",
            Self::Conflict(_) => "conflict",
            Self::Invalid { .. } => "validation.invalid",
            Self::Storage(_) => "storage.failure",
            Self::Internal(_) => "internal",
            Self::Domain { code, .. } => code,
        }
    }

    pub fn payload(&self) -> ErrorPayload {
        let details = match self {
            Self::Invalid { field, .. } => Some(serde_json::json!({ "field": field })),
            Self::Domain { details, .. } => details.clone(),
            _ => None,
        };
        ErrorPayload {
            code: self.code().to_owned(),
            message: bounded(self.to_string()),
            details,
        }
    }
}

/// Longest error message sent to the UI. Messages may quote input (an id, a
/// name); an oversized input must not come back whole.
pub const MAX_MESSAGE_CHARS: usize = 512;

fn bounded(message: String) -> String {
    if message.chars().count() <= MAX_MESSAGE_CHARS {
        return message;
    }
    let mut cut: String = message.chars().take(MAX_MESSAGE_CHARS).collect();
    cut.push('…');
    cut
}

impl From<StorageError> for CoreError {
    fn from(e: StorageError) -> Self {
        match e {
            StorageError::NotFound { .. } => Self::NotFound(e.to_string()),
            StorageError::Conflict(m) => Self::Conflict(m),
            StorageError::Invalid { field, reason } => Self::Invalid {
                field: field.to_owned(),
                reason,
            },
            // Low-level details go to the log, not to the UI.
            other => {
                tracing::error!(error = %other, "storage failure");
                Self::Storage("database operation failed; see the application log".into())
            }
        }
    }
}

impl From<tokio::task::JoinError> for CoreError {
    fn from(e: tokio::task::JoinError) -> Self {
        tracing::error!(error = %e, "background task failed");
        Self::Internal("background task failed".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_errors_map_to_stable_codes() {
        let e: CoreError = StorageError::NotFound {
            entity: "group",
            id: "x".into(),
        }
        .into();
        assert_eq!(e.code(), "not_found");
        let long = CoreError::NotFound(format!("profile not found: {}", "Я".repeat(10_000)));
        let msg = long.payload().message;
        assert_eq!(msg.chars().count(), MAX_MESSAGE_CHARS + 1);
        assert!(msg.ends_with('…'));
        let e: CoreError = StorageError::Conflict("dup".into()).into();
        assert_eq!(e.payload().code, "conflict");
        let e: CoreError = StorageError::Invalid {
            field: "color",
            reason: "bad".into(),
        }
        .into();
        let p = e.payload();
        assert_eq!(p.code, "validation.invalid");
        assert_eq!(p.details.unwrap()["field"], "color");
    }

    #[test]
    fn low_level_storage_errors_do_not_leak_details() {
        let e: CoreError = StorageError::Corrupt("/home/user/secret/path".into()).into();
        assert_eq!(e.code(), "storage.failure");
        assert!(!e.to_string().contains("/home/user"));
    }

    #[test]
    fn payload_serialises_without_empty_details() {
        let json = serde_json::to_value(CoreError::NotFound("x".into()).payload()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"code": "not_found", "message": "x"})
        );
    }
}
