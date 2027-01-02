#ifndef MEZON_CAPP_FFI_H
#define MEZON_CAPP_FFI_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct MzaHostHandle MzaHostHandle;

MzaHostHandle *mza_host_create(void);
void mza_host_destroy(MzaHostHandle *handle);

int32_t mza_host_load_bundle(
    MzaHostHandle *handle,
    const uint8_t *mza_ptr,
    size_t mza_len,
    const char *instance_id,
    const char *user_id,
    const char *display_name,
    const char *channel_id,
    float viewport_width,
    float viewport_height,
    uint8_t require_signatures,
    const char *trusted_keys_json
);

/* Optional persistent encrypted-KV entrypoint when linked against KV-enabled builds. */
int32_t mza_host_load_bundle_with_kv(
    MzaHostHandle *handle,
    const uint8_t *mza_ptr,
    size_t mza_len,
    const char *instance_id,
    const char *user_id,
    const char *display_name,
    const char *channel_id,
    float viewport_width,
    float viewport_height,
    uint8_t require_signatures,
    const char *trusted_keys_json,
    const char *kv_db_path,
    const uint8_t *kv_dek_ptr,
    size_t kv_dek_len
);

int32_t mza_host_dispatch_press(MzaHostHandle *handle, uint32_t node_id);
int32_t mza_host_dispatch_switch(MzaHostHandle *handle, uint32_t node_id, uint8_t checked);
int32_t mza_host_dispatch_submit(MzaHostHandle *handle, uint32_t node_id);
int32_t mza_host_dispatch_visible_range(
    MzaHostHandle *handle,
    uint32_t node_id,
    int32_t start_index,
    int32_t end_index
);
int32_t mza_host_dispatch_dismiss(MzaHostHandle *handle, uint32_t node_id);
int32_t mza_host_commit_input(
    MzaHostHandle *handle,
    uint32_t node_id,
    const char *text_utf8,
    uint8_t ime_composing
);

int32_t mza_host_update_env(
    MzaHostHandle *handle,
    float viewport_width,
    float viewport_height,
    uint8_t is_rtl,
    uint8_t theme_token_set,
    const char *locale_utf8
);

char *mza_host_compute_layout_json(MzaHostHandle *handle);
char *mza_host_tree_snapshot_json(MzaHostHandle *handle);
char *mza_host_take_posted_cards_json(MzaHostHandle *handle);
int32_t mza_host_set_remote_video_tracks_json(MzaHostHandle *handle, const char *snapshot_json);
char *mza_host_video_tile_bindings_json(MzaHostHandle *handle);
int32_t mza_host_submit_surface2d(MzaHostHandle *handle, const uint8_t *packet_ptr, size_t packet_len);
char *mza_host_take_surface2d_json(MzaHostHandle *handle);
char *mza_host_take_pending_net_requests_json(MzaHostHandle *handle);
int32_t mza_host_resolve_net_response(
    MzaHostHandle *handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char *response_json
);
/* Sets or clears cached Mezon web_app_data; may be called before or after mza_host_load_bundle(_with_kv). */
int32_t mza_host_set_host_session_data(
    MzaHostHandle *handle,
    const char *web_app_data_utf8
);
char *mza_host_take_pending_auth_requests_json(MzaHostHandle *handle);
int32_t mza_host_resolve_auth_response(
    MzaHostHandle *handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char *response_utf8
);
char *mza_host_take_pending_media_commands_json(MzaHostHandle *handle);
int32_t mza_host_resolve_media_response(
    MzaHostHandle *handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char *snapshot_json
);
int32_t mza_host_set_voice_session_json(
    MzaHostHandle *handle,
    const char *snapshot_json
);
int32_t mza_host_tick_timers(MzaHostHandle *handle, uint64_t elapsed_ms);
int64_t mza_host_next_timer_delay_ms(const MzaHostHandle *handle);
uint64_t mza_host_state_version(const MzaHostHandle *handle);
uint8_t *mza_host_invoke_wasm(
    MzaHostHandle *handle,
    const char *fn_name,
    const uint8_t *input_ptr,
    size_t input_len,
    size_t *out_len
);
/* Optional host environment / policy configuration & sync helpers. */
int32_t mza_host_set_platform(MzaHostHandle *handle, uint8_t platform_kind);
int32_t mza_host_set_signature_policy(
    MzaHostHandle *handle,
    uint8_t require_developer_sig,
    uint8_t require_registry_sig
);
int32_t mza_host_sync_clock(MzaHostHandle *handle, uint64_t elapsed_ms);
int32_t mza_host_dispatch_surface_frame_tick(
    MzaHostHandle *handle,
    uint32_t node_id,
    uint32_t frame_seq,
    double timestamp_ms,
    float width_dp,
    float height_dp
);
char *mza_host_take_pending_payment_requests_json(MzaHostHandle *handle);
int32_t mza_host_resolve_payment_response(
    MzaHostHandle *handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char *response_json
);
int32_t mza_host_set_permission_grants_json(MzaHostHandle *handle, const char *grants_json);
char *mza_host_take_pending_permission_requests_json(MzaHostHandle *handle);
int32_t mza_host_resolve_permission_response(
    MzaHostHandle *handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char *response_json
);
char *mza_host_take_pending_wallet_requests_json(MzaHostHandle *handle);
int32_t mza_host_resolve_wallet_response(
    MzaHostHandle *handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char *response_json
);

uint8_t *mza_host_read_asset(MzaHostHandle *handle, const char *asset_path, size_t *out_len);
void mza_host_bytes_free(uint8_t *ptr, size_t len);
const char *mza_host_wasm_engine_mode(void);
const char *mza_host_last_error(const MzaHostHandle *handle);
void mza_host_string_free(char *ptr);

#ifdef __cplusplus
}
#endif

#endif
