use std::time::{SystemTime, UNIX_EPOCH};

/// Milliseconds since the Unix epoch.
pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

pub(crate) fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// `#rrggbb` (lower or upper case).
pub(crate) fn is_hex_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Trims and checks a user-visible name: non-empty, bounded, no control characters.
pub(crate) fn clean_name(
    field: &'static str,
    raw: &str,
    max_chars: usize,
) -> Result<String, crate::StorageError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(crate::StorageError::invalid(field, "must not be empty"));
    }
    if name.chars().count() > max_chars {
        return Err(crate::StorageError::invalid(
            field,
            format!("must be at most {max_chars} characters"),
        ));
    }
    if name.chars().any(char::is_control) {
        return Err(crate::StorageError::invalid(
            field,
            "must not contain control characters",
        ));
    }
    Ok(name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_colors() {
        assert!(is_hex_color("#22d3ee"));
        assert!(is_hex_color("#ABCDEF"));
        assert!(!is_hex_color("22d3ee"));
        assert!(!is_hex_color("#22d3e"));
        assert!(!is_hex_color("#22d3eg"));
        assert!(!is_hex_color("red"));
    }

    #[test]
    fn names_are_trimmed_and_bounded() {
        assert_eq!(clean_name("name", "  Prod  ", 10).unwrap(), "Prod");
        assert!(clean_name("name", "   ", 10).is_err());
        assert!(clean_name("name", "a\u{7}b", 10).is_err());
        assert!(
            clean_name("name", "сервер", 6).is_ok(),
            "counts chars, not bytes"
        );
        assert!(clean_name("name", "сервер!", 6).is_err());
    }
}
