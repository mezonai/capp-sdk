#include "mezon_capp.h"

enum {
    NODE_COL       = 1,
    NODE_TITLE     = 2,
    NODE_BTN_ROW   = 3,
    NODE_BTN_INC   = 4,
    NODE_BTN_RESET = 5,
    NODE_BTN_SHARE = 6
};

enum {
    H_INC   = 1,
    H_RESET = 2,
    H_SHARE = 3
};

static uint32_t g_commit_seq = 1;
static uint32_t g_ack_seq = 0;
static uint32_t g_req_seq = 1;
static uint32_t g_kv_get_req = 0;
static int32_t g_count = 0;
static char g_user[64] = "User";
static MzaCommit g_commit;

static void append_cstr(char *dst, uint32_t *pos, uint32_t cap, const char *src) {
    for (uint32_t i = 0; src[i] != '\0' && *pos + 1 < cap; ++i) {
        dst[(*pos)++] = src[i];
    }
    dst[*pos] = '\0';
}

static void render_count(void) {
    char label[64];
    uint32_t p = 0;
    append_cstr(label, &p, sizeof(label), "Count: ");
    p += mza_i32_to_str(g_count, label + p);

    mza_commit_init(&g_commit, g_commit_seq++, g_ack_seq);
    mza_set_text(&g_commit, NODE_TITLE, label, 0);
    mza_patch_begin(&g_commit, NODE_BTN_SHARE);
    mza_prop_bool(&g_commit, MZA_PROP_DISABLED, g_count == 0 ? 1 : 0);
    mza_patch_end(&g_commit);
    mza_commit_send(&g_commit);
}

static void save_count(void) {
    char num[16];
    mza_i32_to_str(g_count, num);
    char body[96];
    uint32_t p = 0;
    append_cstr(body, &p, sizeof(body), "{\"key\":\"count\",\"value\":\"");
    append_cstr(body, &p, sizeof(body), num);
    append_cstr(body, &p, sizeof(body), "\"}");
    mza_cap_call(g_req_seq++, MZA_CAP_KV, 2, 0, body);
}

__attribute__((export_name("capp_mount")))
void capp_mount(int32_t cfg_ptr, int32_t cfg_len) {
    if (cfg_ptr != 0 && cfg_len > 0) {
        mza_json_extract_string(
            (const char *)(uintptr_t)cfg_ptr, (uint32_t)cfg_len,
            "displayName", g_user, (uint32_t)sizeof(g_user));
    }

    mza_commit_init(&g_commit, g_commit_seq++, 0);
    mza_create_node(&g_commit, NODE_COL, MZA_NODE_COLUMN, 0, 0);
    mza_patch_begin(&g_commit, NODE_COL);
    mza_prop_token(&g_commit, MZA_PROP_GAP, MZA_TOKEN_SPACE_MD);
    mza_prop_token(&g_commit, MZA_PROP_PADDING, MZA_TOKEN_SPACE_MD);
    mza_prop_token(&g_commit, MZA_PROP_SURFACE, MZA_TOKEN_SURFACE_CARD);
    mza_prop_token(&g_commit, MZA_PROP_RADIUS, MZA_TOKEN_RADIUS_LG);
    mza_prop_size_fill(&g_commit, MZA_PROP_WIDTH);
    mza_patch_end(&g_commit);

    mza_create_node(&g_commit, NODE_TITLE, MZA_NODE_TEXT, NODE_COL, 0);
    mza_patch_begin(&g_commit, NODE_TITLE);
    mza_prop_token(&g_commit, MZA_PROP_VARIANT, MZA_TOKEN_TYPE_TITLE);
    mza_prop_token(&g_commit, MZA_PROP_TONE, MZA_TOKEN_TEXT_PRIMARY);
    mza_patch_end(&g_commit);
    mza_set_text(&g_commit, NODE_TITLE, "Count: 0", 0);

    mza_create_node(&g_commit, NODE_BTN_ROW, MZA_NODE_ROW, NODE_COL, 1);
    mza_patch_begin(&g_commit, NODE_BTN_ROW);
    mza_prop_token(&g_commit, MZA_PROP_GAP, MZA_TOKEN_SPACE_SM);
    mza_prop_size_fill(&g_commit, MZA_PROP_WIDTH);
    mza_patch_end(&g_commit);

    mza_create_node(&g_commit, NODE_BTN_INC, MZA_NODE_BUTTON, NODE_BTN_ROW, 0);
    mza_patch_begin(&g_commit, NODE_BTN_INC);
    mza_prop_str(&g_commit, MZA_PROP_LABEL, "+1 Increment");
    mza_prop_str(&g_commit, MZA_PROP_VARIANT, "secondary");
    mza_patch_end(&g_commit);
    mza_bind_handler(&g_commit, NODE_BTN_INC, MZA_EVENT_PRESS, H_INC);

    mza_create_node(&g_commit, NODE_BTN_RESET, MZA_NODE_BUTTON, NODE_BTN_ROW, 1);
    mza_patch_begin(&g_commit, NODE_BTN_RESET);
    mza_prop_str(&g_commit, MZA_PROP_LABEL, "Reset");
    mza_prop_str(&g_commit, MZA_PROP_VARIANT, "secondary");
    mza_patch_end(&g_commit);
    mza_bind_handler(&g_commit, NODE_BTN_RESET, MZA_EVENT_PRESS, H_RESET);

    mza_create_node(&g_commit, NODE_BTN_SHARE, MZA_NODE_BUTTON, NODE_COL, 2);
    mza_patch_begin(&g_commit, NODE_BTN_SHARE);
    mza_prop_str(&g_commit, MZA_PROP_LABEL, "Share Count");
    mza_prop_str(&g_commit, MZA_PROP_VARIANT, "primary");
    mza_prop_bool(&g_commit, MZA_PROP_DISABLED, 1);
    mza_patch_end(&g_commit);
    mza_bind_handler(&g_commit, NODE_BTN_SHARE, MZA_EVENT_PRESS, H_SHARE);

    mza_commit_send(&g_commit);

    g_kv_get_req = g_req_seq++;
    mza_cap_call(g_kv_get_req, MZA_CAP_KV, 1, 0, "{\"key\":\"count\"}");
}

__attribute__((export_name("capp_on_host_message")))
void capp_on_host_message(int32_t msg_ptr, int32_t msg_len) {
    MzaHostMsg msg;
    if (mza_parse_host_msg((const uint8_t *)(uintptr_t)msg_ptr, (uint32_t)msg_len, &msg) != 0) {
        return;
    }
    if (msg.type == MZA_MSG_UI_EVENT) {
        g_ack_seq = msg.event_seq;
        if (msg.handler_id == H_INC) {
            g_count += 1;
            render_count();
            save_count();
        } else if (msg.handler_id == H_RESET) {
            g_count = 0;
            render_count();
            save_count();
        } else if (msg.handler_id == H_SHARE && g_count > 0) {
            char num[16];
            mza_i32_to_str(g_count, num);
            char body[256];
            uint32_t p = 0;
            append_cstr(body, &p, sizeof(body), "{\"card\":{\"title\":\"Counter Update\",\"subtitle\":\"");
            append_cstr(body, &p, sizeof(body), g_user);
            append_cstr(body, &p, sizeof(body), ": ");
            append_cstr(body, &p, sizeof(body), num);
            append_cstr(body, &p, sizeof(body), "\"}}");
            mza_cap_call(g_req_seq++, MZA_CAP_CHAT, 2, msg.gesture_token, body);
        }
    } else if (msg.type == MZA_MSG_CAP_RESULT && msg.req_id == g_kv_get_req && msg.cap_status == MZA_CAP_OK) {
        if (msg.payload && msg.payload_len > 0 && msg.payload[0] == '"') {
            g_count = mza_parse_i32((const char *)msg.payload, msg.payload_len);
            render_count();
        }
    }
}
