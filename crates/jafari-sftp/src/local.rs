//! The local side of the file manager.

use std::path::{Path, PathBuf};

use crate::paths::safe_local_name;
use crate::{EntryKind, FileEntry, MAX_LIST, SftpError, SftpResult};

#[derive(Clone, Copy, Debug, Default)]
pub struct LocalFs;

fn s(p: &Path) -> String {
    p.display().to_string()
}

fn entry(path: &Path, meta: &std::fs::Metadata) -> FileEntry {
    let ft = meta.file_type();
    let kind = if ft.is_symlink() {
        EntryKind::Symlink
    } else if ft.is_dir() {
        EntryKind::Dir
    } else if ft.is_file() {
        EntryKind::File
    } else {
        EntryKind::Other
    };
    #[cfg(unix)]
    let permissions = {
        use std::os::unix::fs::PermissionsExt;
        Some(meta.permissions().mode() & 0o7777)
    };
    #[cfg(not(unix))]
    let permissions = None;
    FileEntry {
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| s(path)),
        path: s(path),
        kind,
        size: if kind == EntryKind::File {
            meta.len()
        } else {
            0
        },
        modified: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64),
        permissions,
        link_target: if kind == EntryKind::Symlink {
            std::fs::read_link(path).ok().map(|p| s(&p))
        } else {
            None
        },
    }
}

pub fn check_absolute(path: &str) -> SftpResult<PathBuf> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || path.contains('\0') {
        return Err(SftpError::InvalidPath(format!(
            "{path:?}: expected an absolute path"
        )));
    }
    Ok(p)
}

impl LocalFs {
    pub fn home() -> String {
        std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
            .map(|h| PathBuf::from(h).display().to_string())
            .unwrap_or_else(|| "/".into())
    }

    pub async fn list(&self, dir: &str) -> SftpResult<Vec<FileEntry>> {
        let dir = check_absolute(dir)?;
        let mut rd = tokio::fs::read_dir(&dir)
            .await
            .map_err(|e| SftpError::from_io(&s(&dir), e))?;
        let mut out = Vec::new();
        while let Some(e) = rd
            .next_entry()
            .await
            .map_err(|e| SftpError::from_io(&s(&dir), e))?
        {
            if out.len() >= MAX_LIST {
                break;
            }
            // symlink_metadata: never follow links in listings.
            if let Ok(meta) = tokio::fs::symlink_metadata(e.path()).await {
                out.push(entry(&e.path(), &meta));
            }
        }
        sort(&mut out);
        Ok(out)
    }

    pub async fn stat(&self, path: &str) -> SftpResult<FileEntry> {
        let p = check_absolute(path)?;
        let meta = tokio::fs::symlink_metadata(&p)
            .await
            .map_err(|e| SftpError::from_io(path, e))?;
        Ok(entry(&p, &meta))
    }

    pub async fn mkdir(&self, dir: &str, name: &str) -> SftpResult<String> {
        let p = check_absolute(dir)?.join(safe_local_name(name)?);
        tokio::fs::create_dir(&p)
            .await
            .map_err(|e| SftpError::from_io(&s(&p), e))?;
        Ok(s(&p))
    }

    pub async fn rename(&self, path: &str, new_name: &str) -> SftpResult<String> {
        let from = check_absolute(path)?;
        let to = from.with_file_name(safe_local_name(new_name)?);
        if tokio::fs::symlink_metadata(&to).await.is_ok() {
            return Err(SftpError::Exists(s(&to)));
        }
        tokio::fs::rename(&from, &to)
            .await
            .map_err(|e| SftpError::from_io(path, e))?;
        Ok(s(&to))
    }

    /// Deletes a file, a link (not its target) or a directory tree.
    pub async fn remove(&self, path: &str) -> SftpResult<()> {
        let p = check_absolute(path)?;
        if p.parent().is_none() {
            return Err(SftpError::InvalidPath(
                "refusing to delete a root directory".into(),
            ));
        }
        let meta = tokio::fs::symlink_metadata(&p)
            .await
            .map_err(|e| SftpError::from_io(path, e))?;
        let r = if meta.is_dir() {
            // remove_dir_all does not follow symlinks inside the tree.
            tokio::fs::remove_dir_all(&p).await
        } else {
            tokio::fs::remove_file(&p).await
        };
        r.map_err(|e| SftpError::from_io(path, e))
    }

    pub async fn chmod(&self, path: &str, mode: u32) -> SftpResult<()> {
        let p = check_absolute(path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            tokio::fs::set_permissions(&p, std::fs::Permissions::from_mode(mode & 0o7777))
                .await
                .map_err(|e| SftpError::from_io(path, e))
        }
        #[cfg(not(unix))]
        {
            let _ = (p, mode);
            Err(SftpError::Other(
                "permissions are not supported on this OS".into(),
            ))
        }
    }
}

pub(crate) fn sort(entries: &mut [FileEntry]) {
    entries.sort_by(|a, b| {
        let dir = |e: &FileEntry| e.kind != EntryKind::Dir;
        dir(a)
            .cmp(&dir(b))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn list_mkdir_rename_remove_and_symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().display().to_string();
        let fs = LocalFs;
        let d = fs.mkdir(&root, "папка").await.unwrap();
        tokio::fs::write(tmp.path().join("b.txt"), b"hello")
            .await
            .unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc", tmp.path().join("link")).unwrap();
        let list = fs.list(&root).await.unwrap();
        assert_eq!(list[0].name, "папка", "directories first");
        let file = list.iter().find(|e| e.name == "b.txt").unwrap();
        assert_eq!((file.kind, file.size), (EntryKind::File, 5));
        #[cfg(unix)]
        {
            let link = list.iter().find(|e| e.name == "link").unwrap();
            assert_eq!(link.kind, EntryKind::Symlink);
            assert_eq!(link.link_target.as_deref(), Some("/etc"));
            // Deleting a link removes the link, never the target.
            fs.remove(&link.path).await.unwrap();
            assert!(std::path::Path::new("/etc").exists());
        }
        assert!(matches!(
            fs.mkdir(&root, "../escape").await,
            Err(SftpError::InvalidPath(_))
        ));
        assert!(matches!(
            fs.rename(&file.path, "папка").await,
            Err(SftpError::Exists(_))
        ));
        let renamed = fs.rename(&file.path, "c.txt").await.unwrap();
        assert!(renamed.ends_with("c.txt"));
        tokio::fs::write(tmp.path().join("папка/inner"), b"x")
            .await
            .unwrap();
        fs.remove(&d).await.unwrap();
        assert!(matches!(fs.list(&d).await, Err(SftpError::NotFound(_))));
        assert!(matches!(
            fs.list("relative").await,
            Err(SftpError::InvalidPath(_))
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn chmod_and_permission_errors() {
        if rustix_is_root() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("f");
        tokio::fs::write(&p, b"x").await.unwrap();
        LocalFs
            .chmod(&p.display().to_string(), 0o600)
            .await
            .unwrap();
        assert_eq!(
            LocalFs
                .stat(&p.display().to_string())
                .await
                .unwrap()
                .permissions,
            Some(0o600)
        );
        let locked = tmp.path().join("locked");
        std::fs::create_dir(&locked).unwrap();
        LocalFs
            .chmod(&locked.display().to_string(), 0o000)
            .await
            .unwrap();
        let r = LocalFs.list(&locked.display().to_string()).await;
        LocalFs
            .chmod(&locked.display().to_string(), 0o700)
            .await
            .unwrap();
        assert!(matches!(r, Err(SftpError::PermissionDenied(_))), "{r:?}");
    }

    #[cfg(unix)]
    fn rustix_is_root() -> bool {
        std::env::var("USER").map(|u| u == "root").unwrap_or(false)
    }
}
