//! Where Nexus keeps its data on each OS.

use std::path::{Path, PathBuf};

use crate::{CoreError, CoreResult};

/// Overrides every location with one directory (tests, and the base for
/// Portable Mode in Phase 10).
pub const HOME_ENV: &str = "JAFARI_NEXUS_HOME";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Paths {
    /// Database and other persistent state.
    pub data_dir: PathBuf,
    /// Rotated application logs.
    pub log_dir: PathBuf,
}

impl Paths {
    /// Everything under one root directory.
    pub fn under(root: &Path) -> Self {
        Self {
            data_dir: root.join("data"),
            log_dir: root.join("logs"),
        }
    }

    /// OS conventions (via `directories`), unless `JAFARI_NEXUS_HOME` is set.
    pub fn detect() -> CoreResult<Self> {
        if let Some(root) = std::env::var_os(HOME_ENV).filter(|v| !v.is_empty()) {
            return Ok(Self::under(Path::new(&root)));
        }
        let dirs = directories::ProjectDirs::from("dev", "Jafari", "Jafari Nexus")
            .ok_or_else(|| CoreError::Internal("cannot determine the home directory".into()))?;
        Ok(Self {
            data_dir: dirs.data_local_dir().to_path_buf(),
            // Logs are disposable: keep them out of roaming/synced profiles.
            log_dir: dirs.cache_dir().join("logs"),
        })
    }

    pub fn database(&self) -> PathBuf {
        self.data_dir.join("nexus.sqlite")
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
        assert_eq!(p.database(), Path::new("/tmp/nx/data/nexus.sqlite"));
        assert_eq!(p.log_dir, Path::new("/tmp/nx/logs"));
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
