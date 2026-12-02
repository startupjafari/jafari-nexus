//! Jafari Terminal Transfer in the core: SFTP browsers bound to SSH sessions, the
//! local side, and the shared transfer queue.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use jafari_sftp::{
    ConflictPolicy, FileEntry, LocalFs, RemoteFs, SftpError, TransferInfo, TransferQueue,
};
use serde::Serialize;
use ts_rs::TS;

use crate::events::{CoreEvent, EventBus};
use crate::session::SessionManager;
use crate::{CoreError, CoreResult};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SftpBrowser {
    pub id: String,
    pub session_id: String,
    pub home: String,
}

pub(crate) fn sftp_err(e: SftpError) -> CoreError {
    CoreError::domain(e.code(), e.to_string())
}

#[derive(Debug)]
pub struct Files {
    browsers: Mutex<HashMap<String, (String, RemoteFs)>>,
    queue: TransferQueue,
}

impl Files {
    pub(crate) fn new(events: EventBus) -> Self {
        let queue = TransferQueue::new(
            jafari_sftp::queue::DEFAULT_CONCURRENCY,
            move |t: &TransferInfo| {
                events.publish(CoreEvent::TransferChanged {
                    transfer: Box::new(t.clone()),
                });
            },
        );
        Self {
            browsers: Mutex::new(HashMap::new()),
            queue,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, (String, RemoteFs)>> {
        self.browsers.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn remote(&self, browser: &str) -> CoreResult<RemoteFs> {
        self.lock()
            .get(browser)
            .map(|(_, r)| r.clone())
            .ok_or_else(|| CoreError::NotFound(format!("SFTP browser not found: {browser}")))
    }

    pub async fn open(
        &self,
        sessions: &SessionManager,
        session_id: &str,
    ) -> CoreResult<SftpBrowser> {
        let remote = sessions.open_sftp(session_id).await?;
        let id = uuid::Uuid::new_v4().to_string();
        let home = remote.home().to_owned();
        self.lock()
            .insert(id.clone(), (session_id.to_owned(), remote));
        Ok(SftpBrowser {
            id,
            session_id: session_id.to_owned(),
            home,
        })
    }

    /// New SFTP channel for an existing browser (after the SSH session reconnected).
    pub async fn reopen(
        &self,
        sessions: &SessionManager,
        browser: &str,
    ) -> CoreResult<SftpBrowser> {
        let session_id = self
            .lock()
            .get(browser)
            .map(|(s, _)| s.clone())
            .ok_or_else(|| CoreError::NotFound(format!("SFTP browser not found: {browser}")))?;
        let remote = sessions.open_sftp(&session_id).await?;
        let home = remote.home().to_owned();
        self.lock()
            .insert(browser.to_owned(), (session_id.clone(), remote));
        Ok(SftpBrowser {
            id: browser.to_owned(),
            session_id,
            home,
        })
    }

    pub fn close(&self, browser: &str) {
        self.queue.cancel_all(Some(browser));
        self.lock().remove(browser);
    }

    pub async fn list(&self, browser: &str, path: &str) -> CoreResult<Vec<FileEntry>> {
        self.remote(browser)?.list(path).await.map_err(sftp_err)
    }
    pub async fn mkdir(&self, browser: &str, dir: &str, name: &str) -> CoreResult<String> {
        self.remote(browser)?
            .mkdir(dir, name)
            .await
            .map_err(sftp_err)
    }
    pub async fn rename(&self, browser: &str, path: &str, name: &str) -> CoreResult<String> {
        self.remote(browser)?
            .rename(path, name)
            .await
            .map_err(sftp_err)
    }
    pub async fn remove(&self, browser: &str, path: &str) -> CoreResult<()> {
        self.remote(browser)?.remove(path).await.map_err(sftp_err)
    }
    pub async fn chmod(&self, browser: &str, path: &str, mode: u32) -> CoreResult<()> {
        self.remote(browser)?
            .chmod(path, mode)
            .await
            .map_err(sftp_err)
    }

    pub fn local_home(&self) -> String {
        LocalFs::home()
    }
    pub async fn local_list(&self, path: &str) -> CoreResult<Vec<FileEntry>> {
        LocalFs.list(path).await.map_err(sftp_err)
    }
    pub async fn local_mkdir(&self, dir: &str, name: &str) -> CoreResult<String> {
        LocalFs.mkdir(dir, name).await.map_err(sftp_err)
    }
    pub async fn local_rename(&self, path: &str, name: &str) -> CoreResult<String> {
        LocalFs.rename(path, name).await.map_err(sftp_err)
    }
    pub async fn local_remove(&self, path: &str) -> CoreResult<()> {
        LocalFs.remove(path).await.map_err(sftp_err)
    }
    pub async fn local_chmod(&self, path: &str, mode: u32) -> CoreResult<()> {
        LocalFs.chmod(path, mode).await.map_err(sftp_err)
    }

    pub async fn upload(
        &self,
        browser: &str,
        local: &[String],
        remote_dir: &str,
        policy: ConflictPolicy,
    ) -> CoreResult<Vec<TransferInfo>> {
        check_batch(local)?;
        let remote = self.remote(browser)?;
        let mut all = Vec::new();
        for p in local {
            all.extend(
                self.queue
                    .upload(browser, &remote, p, remote_dir, policy)
                    .await
                    .map_err(sftp_err)?,
            );
        }
        Ok(all)
    }

    pub async fn download(
        &self,
        browser: &str,
        remote_paths: &[String],
        local_dir: &str,
        policy: ConflictPolicy,
    ) -> CoreResult<Vec<TransferInfo>> {
        check_batch(remote_paths)?;
        let remote = self.remote(browser)?;
        let mut all = Vec::new();
        for p in remote_paths {
            all.extend(
                self.queue
                    .download(browser, &remote, p, local_dir, policy)
                    .await
                    .map_err(sftp_err)?,
            );
        }
        Ok(all)
    }

    pub fn transfers(&self) -> Vec<TransferInfo> {
        self.queue.list()
    }
    pub fn cancel(&self, id: &str) -> bool {
        self.queue.cancel(id)
    }
    pub fn resolve(&self, id: &str, policy: ConflictPolicy) -> bool {
        self.queue.resolve(id, policy)
    }
    /// Retries on the browser's current SFTP session (it may have been reopened).
    pub fn retry(&self, id: &str) -> CoreResult<TransferInfo> {
        let t = self
            .queue
            .get(id)
            .ok_or_else(|| CoreError::NotFound(format!("transfer not found: {id}")))?;
        let remote = self.remote(&t.browser_id).ok();
        self.queue.retry(id, remote).map_err(sftp_err)
    }
    pub fn clear_finished(&self) {
        self.queue.clear_finished();
    }
    pub fn shutdown(&self) {
        self.queue.cancel_all(None);
    }
}

/// Max number of paths in one upload/download request.
pub const MAX_BATCH: usize = 1000;

pub(crate) fn check_batch(paths: &[String]) -> CoreResult<()> {
    if paths.is_empty() || paths.len() > MAX_BATCH {
        return Err(CoreError::invalid(
            "paths",
            format!("1..={MAX_BATCH} paths"),
        ));
    }
    Ok(())
}

pub(crate) type SharedFiles = Arc<Files>;
