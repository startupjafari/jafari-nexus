// Single list of IPC commands. Included by build.rs (Tauri permissions are
// generated for exactly these) and checked against the handler in lib.rs.
pub const COMMANDS: &[&str] = &[
    "app_info",
    "settings_get",
    "settings_save",
    "groups_list",
    "group_create",
    "group_update",
    "group_delete",
    "groups_reorder",
    "ipc_ping",
    "ipc_benchmark",
    "stream_ack",
];
