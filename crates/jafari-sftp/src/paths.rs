//! Path rules shared by both sides.

use crate::{SftpError, SftpResult};

/// Reserved device names on Windows (also refused elsewhere, so a profile
/// moved between machines never produces unusable files).
const WINDOWS_RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Checks that `name` is one ordinary path component. Rejects `.`/`..`,
/// separators (`/` and `\`), NUL and control characters, overlong names.
pub fn safe_name(name: &str) -> SftpResult<&str> {
    let bad = name.is_empty()
        || name == "."
        || name == ".."
        || name.len() > 255
        || name.contains(['/', '\\', '\0'])
        || name.chars().any(char::is_control);
    if bad {
        return Err(SftpError::InvalidPath(format!(
            "{name:?} is not a valid file name"
        )));
    }
    Ok(name)
}

/// Like [`safe_name`] plus what Windows cannot store (`:*?"<>|`, reserved
/// names, trailing dot/space). Used for names written to the local disk.
pub fn safe_local_name(name: &str) -> SftpResult<&str> {
    safe_name(name)?;
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if cfg!(windows)
        && (name.contains([':', '*', '?', '"', '<', '>', '|'])
            || WINDOWS_RESERVED.contains(&stem.as_str())
            || name.ends_with(['.', ' ']))
    {
        return Err(SftpError::InvalidPath(format!(
            "{name:?} cannot be stored on Windows"
        )));
    }
    Ok(name)
}

/// A remote path from the user: absolute POSIX, no NUL, normalised (no `.`
/// or empty segments; `..` resolved lexically and never above `/`).
pub fn normalize_remote(path: &str) -> SftpResult<String> {
    if !path.starts_with('/') || path.contains('\0') || path.len() > 4096 {
        return Err(SftpError::InvalidPath(format!(
            "{path:?}: expected an absolute path"
        )));
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    Ok(format!("/{}", parts.join("/")))
}

pub fn join_remote(dir: &str, name: &str) -> SftpResult<String> {
    let name = safe_name(name)?;
    let dir = normalize_remote(dir)?;
    Ok(if dir == "/" {
        format!("/{name}")
    } else {
        format!("{dir}/{name}")
    })
}

pub fn parent_remote(path: &str) -> String {
    match path.trim_end_matches('/').rsplit_once('/') {
        Some(("", _)) | None => "/".into(),
        Some((p, _)) => p.into(),
    }
}

pub fn name_remote(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or("")
}

/// `report.txt` → `report (1).txt`, … — first name not in `taken`.
pub fn unique_name(name: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(name) {
        return name.to_owned();
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s, format!(".{e}")),
        _ => (name, String::new()),
    };
    (1..10_000)
        .map(|i| format!("{stem} ({i}){ext}"))
        .find(|n| !taken(n))
        .unwrap_or_else(|| format!("{stem} ({}){ext}", uuid::Uuid::new_v4()))
}

/// Temporary name a transfer writes to before the final rename.
pub fn part_name(name: &str) -> String {
    format!(".{name}.jafari-terminal-part")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal_and_separators() {
        for bad in [
            "",
            ".",
            "..",
            "a/b",
            "../x",
            "a\\b",
            "a\0b",
            "a\nb",
            &"x".repeat(256),
        ] {
            assert!(safe_name(bad).is_err(), "{bad:?}");
        }
        for ok in ["file.txt", "отчёт 2026.pdf", "🚀", ".bashrc", "a..b", "-rf"] {
            assert!(safe_name(ok).is_ok(), "{ok:?}");
        }
    }

    #[test]
    fn normalizes_remote_paths() {
        assert_eq!(normalize_remote("/a/./b//c/").unwrap(), "/a/b/c");
        assert_eq!(normalize_remote("/a/../../..").unwrap(), "/");
        assert_eq!(normalize_remote("/").unwrap(), "/");
        assert!(normalize_remote("relative").is_err());
        assert!(normalize_remote("/a\0b").is_err());
        assert_eq!(join_remote("/home/u", "f").unwrap(), "/home/u/f");
        assert_eq!(join_remote("/", "f").unwrap(), "/f");
        assert!(join_remote("/home", "../etc").is_err());
        assert_eq!(parent_remote("/home/u/f"), "/home/u");
        assert_eq!(parent_remote("/f"), "/");
        assert_eq!(parent_remote("/"), "/");
        assert_eq!(name_remote("/home/u/f.txt"), "f.txt");
    }

    #[test]
    fn unique_names_keep_the_extension() {
        let taken = ["a.txt", "a (1).txt", "noext"];
        let t = |n: &str| taken.contains(&n);
        assert_eq!(unique_name("a.txt", t), "a (2).txt");
        assert_eq!(unique_name("noext", t), "noext (1)");
        assert_eq!(unique_name("free.txt", t), "free.txt");
        assert_eq!(unique_name(".hidden", |n| n == ".hidden"), ".hidden (1)");
    }

    #[test]
    fn hostile_names_never_escape_by_property() {
        // Every accepted name joined to a directory stays directly inside it.
        let samples = [
            "..",
            "../..",
            "/etc/passwd",
            "a/../../b",
            "..\\..\\win",
            "ok",
            "x..y",
            ". .",
            "....",
        ];
        for s in samples {
            if let Ok(n) = safe_name(s) {
                let joined = join_remote("/base/dir", n).unwrap();
                assert_eq!(parent_remote(&joined), "/base/dir", "{s:?} escaped");
            }
        }
    }
}
