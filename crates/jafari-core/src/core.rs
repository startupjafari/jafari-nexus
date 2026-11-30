//! The application core object: owns storage, the event bus and live streams.

use std::sync::Arc;

use jafari_storage::{ConnectionGroup, GroupInput, Settings, Storage};
use serde::Serialize;
use ts_rs::TS;

use crate::bench::{self, BenchReport, BenchRequest, FrameSink};
use crate::events::{CoreEvent, EventBus};
use crate::flow::StreamRegistry;
use crate::session::SessionManager;
use crate::{CoreError, CoreResult, Paths};

/// Static facts about this build and installation (shown in Diagnostics).
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub os: String,
    pub arch: String,
    pub debug_build: bool,
    pub data_dir: String,
    pub log_dir: String,
    pub database: String,
    pub schema_version: u32,
    pub sqlite_version: String,
}

#[derive(Debug)]
pub struct Core {
    paths: Paths,
    storage: Storage,
    events: EventBus,
    streams: StreamRegistry,
    sessions: SessionManager,
}

impl Core {
    /// Opens the database under `paths` (creating directories as needed).
    pub fn open(paths: Paths) -> CoreResult<Arc<Self>> {
        paths.ensure()?;
        let (storage, report) = Storage::open(&paths.database())?;
        tracing::info!(
            db = %paths.database().display(),
            schema = report.schema_version,
            "core opened"
        );
        Ok(Arc::new(Self::with_storage(paths, storage)))
    }

    /// Core over an existing storage handle (tests, in-memory diagnostics).
    pub fn with_storage(paths: Paths, storage: Storage) -> Self {
        let events = EventBus::new();
        let streams = StreamRegistry::default();
        Self {
            paths,
            storage,
            sessions: SessionManager::new(events.clone(), streams.clone()),
            events,
            streams,
        }
    }

    pub fn events(&self) -> &EventBus {
        &self.events
    }

    pub fn streams(&self) -> &StreamRegistry {
        &self.streams
    }

    pub fn sessions(&self) -> &SessionManager {
        &self.sessions
    }

    pub fn paths(&self) -> &Paths {
        &self.paths
    }

    /// Runs blocking storage work off the async workers (ADR-0005).
    async fn db<T, F>(&self, f: F) -> CoreResult<T>
    where
        T: Send + 'static,
        F: FnOnce(&Storage) -> jafari_storage::StorageResult<T> + Send + 'static,
    {
        let storage = self.storage.clone();
        Ok(tokio::task::spawn_blocking(move || f(&storage)).await??)
    }

    pub async fn app_info(&self) -> CoreResult<AppInfo> {
        let schema_version = self.db(|s| s.schema_version()).await?;
        Ok(AppInfo {
            name: "Jafari Nexus".into(),
            version: env!("CARGO_PKG_VERSION").into(),
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
            debug_build: cfg!(debug_assertions),
            data_dir: self.paths.data_dir.display().to_string(),
            log_dir: self.paths.log_dir.display().to_string(),
            database: self
                .storage
                .path()
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| ":memory:".into()),
            schema_version,
            sqlite_version: Storage::sqlite_version().into(),
        })
    }

    // ---- settings ----------------------------------------------------------

    pub async fn settings(&self) -> CoreResult<Settings> {
        self.db(|s| s.load_settings()).await
    }

    pub async fn save_settings(&self, settings: Settings) -> CoreResult<Settings> {
        let saved = self.db(move |s| s.save_settings(&settings)).await?;
        self.events.publish(CoreEvent::SettingsChanged);
        Ok(saved)
    }

    // ---- connection groups -------------------------------------------------

    pub async fn list_groups(&self) -> CoreResult<Vec<ConnectionGroup>> {
        self.db(|s| s.list_groups()).await
    }

    pub async fn create_group(&self, input: GroupInput) -> CoreResult<ConnectionGroup> {
        let g = self.db(move |s| s.create_group(input)).await?;
        self.events.publish(CoreEvent::GroupsChanged);
        Ok(g)
    }

    pub async fn update_group(&self, id: String, input: GroupInput) -> CoreResult<ConnectionGroup> {
        let g = self.db(move |s| s.update_group(&id, input)).await?;
        self.events.publish(CoreEvent::GroupsChanged);
        Ok(g)
    }

    pub async fn delete_group(&self, id: String) -> CoreResult<()> {
        self.db(move |s| s.delete_group(&id)).await?;
        self.events.publish(CoreEvent::GroupsChanged);
        Ok(())
    }

    pub async fn reorder_groups(&self, ids: Vec<String>) -> CoreResult<Vec<ConnectionGroup>> {
        let groups = self.db(move |s| s.reorder_groups(&ids)).await?;
        self.events.publish(CoreEvent::GroupsChanged);
        Ok(groups)
    }

    // ---- streams / diagnostics ---------------------------------------------

    /// Acknowledges `bytes` processed by the UI on stream `id`.
    pub fn ack(&self, id: &str, bytes: u64) -> bool {
        self.streams.ack(id, bytes)
    }

    pub async fn ipc_benchmark(
        &self,
        req: BenchRequest,
        stream_id: &str,
        sink: impl FrameSink,
    ) -> CoreResult<BenchReport> {
        if stream_id.is_empty() || stream_id.len() > 64 {
            return Err(CoreError::invalid("streamId", "must be 1..=64 characters"));
        }
        bench::run(req, stream_id, &self.streams, sink).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn core() -> (tempfile::TempDir, Arc<Core>) {
        let dir = tempfile::tempdir().unwrap();
        let core = Core::open(Paths::under(dir.path())).unwrap();
        (dir, core)
    }

    #[tokio::test]
    async fn app_info_reports_the_installation() {
        let (dir, core) = core();
        let info = core.app_info().await.unwrap();
        assert_eq!(info.name, "Jafari Nexus");
        assert!(info.schema_version >= 1);
        assert!(info.database.starts_with(&dir.path().display().to_string()));
        assert!(!info.sqlite_version.is_empty());
    }

    #[tokio::test]
    async fn group_mutations_publish_events() {
        let (_dir, core) = core();
        let mut rx = core.events().subscribe();
        let g = core
            .create_group(GroupInput {
                name: "Edge".into(),
                color: "#38bdf8".into(),
                icon: "globe".into(),
                description: String::new(),
            })
            .await
            .unwrap();
        assert_eq!(rx.recv().await.unwrap(), CoreEvent::GroupsChanged);
        core.delete_group(g.id.clone()).await.unwrap();
        assert_eq!(rx.recv().await.unwrap(), CoreEvent::GroupsChanged);
        let err = core.delete_group(g.id).await.unwrap_err();
        assert_eq!(err.code(), "not_found");
    }

    #[tokio::test]
    async fn failed_mutation_publishes_nothing() {
        let (_dir, core) = core();
        let mut rx = core.events().subscribe();
        let err = core
            .create_group(GroupInput {
                name: "Production".into(),
                color: "#38bdf8".into(),
                icon: "globe".into(),
                description: String::new(),
            })
            .await
            .unwrap_err();
        assert_eq!(err.code(), "conflict");
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn settings_round_trip_through_core() {
        let (_dir, core) = core();
        let mut s = core.settings().await.unwrap();
        s.theme = jafari_storage::Theme::Light;
        core.save_settings(s.clone()).await.unwrap();
        assert_eq!(core.settings().await.unwrap(), s);
    }
}
