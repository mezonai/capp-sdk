#ifndef MEZON_MINIAPP_FFI_H
#define MEZON_MINIAPP_FFI_H

#include <stdint.h>
#include <stddef.h>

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

int32_t mza_host_dispatch_press(MzaHostHandle *handle, uint32_t node_id);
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
const char *mza_host_last_error(const MzaHostHandle *handle);
void mza_host_string_free(char *ptr);

#ifdef __cplusplus
}
#endif

#endif
