//! IPC commands: validate the shape, call the core, map errors to payloads.
//! Business rules live in `jafari-core`, never here.

use std::sync::Arc;

use jafari_core::bench::{BenchReport, BenchRequest, FrameSink};
use jafari_core::storage::{ConnectionGroup, GroupInput, Settings};
use jafari_core::{AppInfo, Core, CoreError, ErrorPayload};
use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

pub type CmdResult<T> = Result<T, ErrorPayload>;

fn err(e: CoreError) -> ErrorPayload {
    e.payload()
}

type CoreState<'a> = State<'a, Arc<Core>>;

#[tauri::command]
pub async fn app_info(core: CoreState<'_>) -> CmdResult<AppInfo> {
    core.app_info().await.map_err(err)
}

#[tauri::command]
pub async fn settings_get(core: CoreState<'_>) -> CmdResult<Settings> {
    core.settings().await.map_err(err)
}

#[tauri::command]
pub async fn settings_save(core: CoreState<'_>, settings: Settings) -> CmdResult<Settings> {
    core.save_settings(settings).await.map_err(err)
}

#[tauri::command]
pub async fn groups_list(core: CoreState<'_>) -> CmdResult<Vec<ConnectionGroup>> {
    core.list_groups().await.map_err(err)
}

#[tauri::command]
pub async fn group_create(core: CoreState<'_>, input: GroupInput) -> CmdResult<ConnectionGroup> {
    core.create_group(input).await.map_err(err)
}

#[tauri::command]
pub async fn group_update(
    core: CoreState<'_>,
    id: String,
    input: GroupInput,
) -> CmdResult<ConnectionGroup> {
    core.update_group(id, input).await.map_err(err)
}

#[tauri::command]
pub async fn group_delete(core: CoreState<'_>, id: String) -> CmdResult<()> {
    core.delete_group(id).await.map_err(err)
}

#[tauri::command]
pub async fn groups_reorder(
    core: CoreState<'_>,
    ids: Vec<String>,
) -> CmdResult<Vec<ConnectionGroup>> {
    core.reorder_groups(ids).await.map_err(err)
}

/// Cheapest possible round trip, for measuring IPC latency.
#[tauri::command]
pub fn ipc_ping(seq: u32) -> u32 {
    seq
}

/// Binary frames over a Channel: they reach JS as `ArrayBuffer`, not JSON arrays.
struct ChannelSink(Channel<InvokeResponseBody>);

impl FrameSink for ChannelSink {
    fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
        self.0
            .send(InvokeResponseBody::Raw(frame))
            .map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn ipc_benchmark(
    core: CoreState<'_>,
    request: BenchRequest,
    stream_id: String,
    on_frame: Channel<InvokeResponseBody>,
) -> CmdResult<BenchReport> {
    core.ipc_benchmark(request, &stream_id, ChannelSink(on_frame))
        .await
        .map_err(err)
}

/// The UI processed `bytes` of stream `stream_id`. Returns whether the stream
/// was still live (late acks after the stream ended are harmless).
#[tauri::command]
pub fn stream_ack(core: CoreState<'_>, stream_id: String, bytes: u64) -> bool {
    core.ack(&stream_id, bytes)
}
