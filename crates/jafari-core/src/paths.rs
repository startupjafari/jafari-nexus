//! Where Jafari Terminal keeps its data on each OS.

use std::path::{Path, PathBuf};

use crate::{CoreError, CoreResult};

/// Overrides every location with one directory (tests, scripts).
pub const HOME_ENV: &str = "JAFARI_TERMINAL_HOME";
/// Portable Mode marker: a file with this name next to the executable.
pub const PORTABLE_MARKER: &str = "jafari-terminal-portable";
/// Portable Mode data directory, next to the executable.
pub const PORTABLE_DIR: &str = "jafari-terminal-data";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Paths {
    /// Database and other persistent state.
    pub data_dir: PathBuf,
    /// Rotated application logs.
    pub log_dir: PathBuf,
    /// Portable Mode: everything lives next to the executable and secrets
    /// go only to the vault (threat model T23).
    pub portable: bool,
}

impl Paths {
    /// Everything under one root directory.
    pub fn under(root: &Path) -> Self {
        Self {
            data_dir: root.join("data"),
            log_dir: root.join("logs"),
            portable: false,
        }
    }

    /// Where the data lives, in this order: `JAFARI_TERMINAL_HOME`; Portable
    /// Mode (a `jafari-terminal-portable` file next to the executable → `jafari-terminal-data/`
    /// there); otherwise the OS conventions (via `directories`).
    pub fn detect() -> CoreResult<Self> {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|e| e.parent().map(Path::to_path_buf));
        Self::resolve(
            std::env::var_os(HOME_ENV)
                .filter(|v| !v.is_empty())
                .map(PathBuf::from),
            exe_dir.as_deref(),
        )
    }

    /// [`Paths::detect`] with its inputs explicit (testable).
    pub fn resolve(home: Option<PathBuf>, exe_dir: Option<&Path>) -> CoreResult<Self> {
        if let Some(root) = home {
            return Ok(Self::under(&root));
        }
        if let Some(dir) = exe_dir
            && dir.join(PORTABLE_MARKER).is_file()
        {
            return Ok(Self::portable(&dir.join(PORTABLE_DIR)));
        }
        let dirs = directories::ProjectDirs::from("dev", "Jafari", "Jafari Terminal")
            .ok_or_else(|| CoreError::Internal("cannot determine the home directory".into()))?;
        Ok(Self {
            data_dir: dirs.data_local_dir().to_path_buf(),
            // Logs are disposable: keep them out of roaming/synced profiles.
            log_dir: dirs.cache_dir().join("logs"),
            portable: false,
        })
    }

    /// Portable Mode layout under `root` (everything, WebView data included).
    pub fn portable(root: &Path) -> Self {
        Self {
            portable: true,
            ..Self::under(root)
        }
    }

    /// WebView storage for Portable Mode (the OS profile is not touched).
    pub fn webview_dir(&self) -> Option<PathBuf> {
        self.portable.then(|| {
            self.data_dir
                .parent()
                .unwrap_or(&self.data_dir)
                .join("webview")
        })
    }

    pub fn database(&self) -> PathBuf {
        self.data_dir.join("jafari-terminal.sqlite")
    }

    pub fn ensure(&self) -> CoreResult<()> {
        for dir in [&self.data_dir, &self.log_dir] {
            std::fs::create_dir_all(dir).map_err(|e| {
                CoreError::Internal(format!("cannot create {}: {e}", dir.display()))
            })?;
            restrict_dir(dir);
        }
        Ok(())
    }
}

/// Data may describe the user's infrastructure: keep it private to the user.
#[cfg(unix)]
fn restrict_dir(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Err(e) = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)) {
        tracing::warn!(dir = %dir.display(), error = %e, "cannot restrict directory permissions");
    }
}

#[cfg(not(unix))]
fn restrict_dir(_dir: &Path) {
    // Windows: the per-user profile directories already carry a user-only ACL.
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn under_root_layout() {
        let p = Paths::under(Path::new("/tmp/nx"));
        assert_eq!(
            p.database(),
            Path::new("/tmp/nx/data/jafari-terminal.sqlite")
        );
        assert_eq!(p.log_dir, Path::new("/tmp/nx/logs"));
    }

    #[test]
    fn resolution_order() {
        let tmp = tempfile::tempdir().unwrap();
        let exe = tmp.path().join("app");
        std::fs::create_dir(&exe).unwrap();
        // Plain install: OS directories.
        let p = Paths::resolve(None, Some(&exe)).unwrap();
        assert!(!p.portable);
        assert!(!p.data_dir.starts_with(&exe));
        assert_eq!(p.webview_dir(), None);
        // Marker next to the executable: portable, everything beside it.
        std::fs::write(exe.join(PORTABLE_MARKER), "").unwrap();
        let p = Paths::resolve(None, Some(&exe)).unwrap();
        assert!(p.portable);
        assert_eq!(p.data_dir, exe.join("jafari-terminal-data/data"));
        assert_eq!(p.log_dir, exe.join("jafari-terminal-data/logs"));
        assert_eq!(
            p.webview_dir(),
            Some(exe.join("jafari-terminal-data/webview"))
        );
        // A directory with the marker's name is not a marker.
        let other = tmp.path().join("other");
        std::fs::create_dir_all(other.join(PORTABLE_MARKER)).unwrap();
        assert!(!Paths::resolve(None, Some(&other)).unwrap().portable);
        // JAFARI_TERMINAL_HOME wins over everything.
        let home = tmp.path().join("h");
        let p = Paths::resolve(Some(home.clone()), Some(&exe)).unwrap();
        assert_eq!(p, Paths::under(&home));
    }

    #[cfg(unix)]
    #[test]
    fn ensure_creates_private_directories() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let p = Paths::under(tmp.path());
        p.ensure().unwrap();
        let mode = std::fs::metadata(&p.data_dir).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }
}
