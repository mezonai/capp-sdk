#pragma once
/**
 * mezon_capp.h — Single-header freestanding C11/C++17 guest SDK for Mezon Channel Apps (Capps).
 * Target: wasm32-unknown-unknown (clang --target=wasm32 -nostdlib -O2).
 * Implements the `mezon_capp_v1` host import ABI ("mezon") and Wire v1 (MZUI / MZMS / MZ2D).
 */

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* -------------------------------------------------------------------------
 * Freestanding libc shims (disable with -DMEZON_CAPP_NO_LIBC_SHIMS)
 * ------------------------------------------------------------------------- */
#if !defined(MEZON_CAPP_NO_LIBC_SHIMS) && defined(__wasm__)
__attribute__((used))
void *memcpy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    for (size_t i = 0; i < n; ++i) d[i] = s[i];
    return dst;
}

__attribute__((used))
void *memmove(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    if (d < s) {
        for (size_t i = 0; i < n; ++i) d[i] = s[i];
    } else if (d > s) {
        for (size_t i = n; i > 0; --i) d[i - 1] = s[i - 1];
    }
    return dst;
}

__attribute__((used))
void *memset(void *dst, int c, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    uint8_t v = (uint8_t)c;
    for (size_t i = 0; i < n; ++i) d[i] = v;
    return dst;
}

__attribute__((used))
size_t strlen(const char *s) {
    size_t n = 0;
    while (s && s[n] != '\0') ++n;
    return n;
}
#endif

/* -------------------------------------------------------------------------
 * Static first-fit free-list allocator exporting capp_alloc / capp_dealloc
 * ------------------------------------------------------------------------- */
#ifndef MEZON_CAPP_HEAP_BYTES
#define MEZON_CAPP_HEAP_BYTES (512 * 1024)
#endif

#if !defined(MEZON_CAPP_CUSTOM_ALLOC)
typedef struct MzaBlockHdr {
    uint32_t size;
    uint32_t used;
    struct MzaBlockHdr *next;
} MzaBlockHdr;

static uint8_t g_mza_heap[MEZON_CAPP_HEAP_BYTES] __attribute__((aligned(8)));
static MzaBlockHdr *g_mza_free_head = (MzaBlockHdr *)0;

static void mza_heap_init(void) {
    if (!g_mza_free_head) {
        g_mza_free_head = (MzaBlockHdr *)g_mza_heap;
        g_mza_free_head->size = (uint32_t)(MEZON_CAPP_HEAP_BYTES - sizeof(MzaBlockHdr));
        g_mza_free_head->used = 0;
        g_mza_free_head->next = (MzaBlockHdr *)0;
    }
}

__attribute__((export_name("capp_alloc")))
int32_t capp_alloc(int32_t req_len) {
    if (req_len <= 0) return 0;
    mza_heap_init();
    uint32_t need = ((uint32_t)req_len + 7u) & ~7u;
    MzaBlockHdr *cur = g_mza_free_head;
    while (cur) {
        if (!cur->used && cur->size >= need) {
            if (cur->size >= need + (uint32_t)sizeof(MzaBlockHdr) + 16u) {
                MzaBlockHdr *split = (MzaBlockHdr *)((uint8_t *)(cur + 1) + need);
                split->size = cur->size - need - (uint32_t)sizeof(MzaBlockHdr);
                split->used = 0;
                split->next = cur->next;
                cur->size = need;
                cur->next = split;
            }
            cur->used = 1;
            return (int32_t)(uintptr_t)(cur + 1);
        }
        cur = cur->next;
    }
    return 0;
}

__attribute__((export_name("capp_dealloc")))
void capp_dealloc(int32_t ptr, int32_t len) {
    (void)len;
    if (ptr == 0) return;
    mza_heap_init();
    MzaBlockHdr *blk = ((MzaBlockHdr *)(uintptr_t)ptr) - 1;
    blk->used = 0;
    /* Coalesce adjacent free blocks */
    MzaBlockHdr *cur = g_mza_free_head;
    while (cur && cur->next) {
        if (!cur->used && !cur->next->used) {
            cur->size += (uint32_t)sizeof(MzaBlockHdr) + cur->next->size;
            cur->next = cur->next->next;
        } else {
            cur = cur->next;
        }
    }
}
#endif

/* -------------------------------------------------------------------------
 * "mezon" host imports (mezon_capp_v1 ABI)
 * ------------------------------------------------------------------------- */
#ifdef __wasm__
__attribute__((import_module("mezon"), import_name("send_commit")))
extern int32_t mezon_send_commit(const uint8_t *ptr, int32_t len);
__attribute__((import_module("mezon"), import_name("send_cap_call")))
extern int32_t mezon_send_cap_call(const uint8_t *ptr, int32_t len);
__attribute__((import_module("mezon"), import_name("send_surface_frame")))
extern int32_t mezon_send_surface_frame(const uint8_t *ptr, int32_t len);
__attribute__((import_module("mezon"), import_name("log")))
extern void mezon_log(int32_t level, const uint8_t *ptr, int32_t len);
__attribute__((import_module("mezon"), import_name("schedule_timer")))
extern int32_t mezon_schedule_timer(int32_t timer_id, int32_t delay_ms, int32_t repeat);
__attribute__((import_module("mezon"), import_name("cancel_timer")))
extern void mezon_cancel_timer(int32_t timer_id);
__attribute__((import_module("mezon"), import_name("random_bytes")))
extern int32_t mezon_random_bytes(uint8_t *ptr, int32_t len);
__attribute__((import_module("mezon"), import_name("now_ms")))
extern int64_t mezon_now_ms(void);
#else
static inline int32_t mezon_send_commit(const uint8_t *p, int32_t l) { (void)p; (void)l; return 0; }
static inline int32_t mezon_send_cap_call(const uint8_t *p, int32_t l) { (void)p; (void)l; return 0; }
static inline int32_t mezon_send_surface_frame(const uint8_t *p, int32_t l) { (void)p; (void)l; return 0; }
static inline void mezon_log(int32_t lv, const uint8_t *p, int32_t l) { (void)lv; (void)p; (void)l; }
static inline int32_t mezon_schedule_timer(int32_t id, int32_t d, int32_t r) { (void)id; (void)d; (void)r; return 1; }
static inline void mezon_cancel_timer(int32_t id) { (void)id; }
static inline int32_t mezon_random_bytes(uint8_t *p, int32_t l) { (void)p; return l; }
static inline int64_t mezon_now_ms(void) { return 0; }
#endif

/* -------------------------------------------------------------------------
 * Wire v1 constants
 * ------------------------------------------------------------------------- */
#define MZA_COMMIT_MAGIC     0x4D5A5549u /* "MZUI" */
#define MZA_CONTROL_MAGIC    0x4D5A4D53u /* "MZMS" */
#define MZA_SURFACE2D_MAGIC  0x4D5A3244u /* "MZ2D" */
#define MZA_PROTOCOL_VERSION 1u
#define MZA_FLAG_STRING_TBL  0x0001u

enum {
    MZA_OP_CREATE_NODE      = 0x01,
    MZA_OP_PATCH_PROPS      = 0x02,
    MZA_OP_SET_TEXT         = 0x03,
    MZA_OP_REORDER_CHILDREN = 0x04,
    MZA_OP_MOVE_NODE        = 0x05,
    MZA_OP_DESTROY_SUBTREE  = 0x06,
    MZA_OP_BIND_HANDLER     = 0x07,
    MZA_OP_UNBIND_HANDLER   = 0x08
};

enum {
    MZA_MSG_UI_EVENT           = 0x10,
    MZA_MSG_HOST_UPDATE        = 0x11,
    MZA_MSG_ACK_COMMIT         = 0x12,
    MZA_MSG_SURFACE_FRAME_TICK = 0x13,
    MZA_MSG_CAP_CALL           = 0x20,
    MZA_MSG_CAP_RESULT         = 0x21,
    MZA_MSG_CAP_STREAM_CHUNK   = 0x22,
    MZA_MSG_CAP_CANCEL         = 0x23
};

enum {
    MZA_NODE_ROOT        = 0,
    MZA_NODE_COLUMN      = 1,
    MZA_NODE_ROW         = 2,
    MZA_NODE_STACK       = 3,
    MZA_NODE_SPACER      = 4,
    MZA_NODE_DIVIDER     = 5,
    MZA_NODE_SCROLL_LIST = 6,
    MZA_NODE_TEXT        = 7,
    MZA_NODE_RICH_TEXT   = 8,
    MZA_NODE_IMAGE       = 9,
    MZA_NODE_ICON        = 10,
    MZA_NODE_BUTTON      = 11,
    MZA_NODE_INPUT       = 12,
    MZA_NODE_SWITCH      = 13,
    MZA_NODE_MODAL       = 14,
    MZA_NODE_POPOVER     = 15,
    MZA_NODE_SURFACE_2D  = 16,
    MZA_NODE_VIDEO_TILE  = 17
};

enum {
    MZA_PROP_WIDTH               = 1,
    MZA_PROP_HEIGHT              = 2,
    MZA_PROP_WEIGHT              = 3,
    MZA_PROP_GAP                 = 4,
    MZA_PROP_PADDING             = 5,
    MZA_PROP_PADDING_X           = 6,
    MZA_PROP_PADDING_Y           = 7,
    MZA_PROP_PADDING_START       = 8,
    MZA_PROP_PADDING_END         = 9,
    MZA_PROP_PADDING_TOP         = 10,
    MZA_PROP_PADDING_BOTTOM      = 11,
    MZA_PROP_ALIGN               = 12,
    MZA_PROP_JUSTIFY             = 13,
    MZA_PROP_OVERFLOW            = 14,
    MZA_PROP_SURFACE             = 20,
    MZA_PROP_TONE                = 21,
    MZA_PROP_BORDER              = 22,
    MZA_PROP_RADIUS              = 23,
    MZA_PROP_VARIANT             = 24,
    MZA_PROP_LABEL               = 30,
    MZA_PROP_PLACEHOLDER         = 31,
    MZA_PROP_DISABLED            = 32,
    MZA_PROP_CHECKED             = 33,
    MZA_PROP_MAX_LENGTH          = 34,
    MZA_PROP_SRC                 = 35,
    MZA_PROP_ICON_NAME           = 36,
    MZA_PROP_OPEN                = 37,
    MZA_PROP_ITEM_COUNT          = 38,
    MZA_PROP_ESTIMATED_ITEM_SIZE = 39,
    MZA_PROP_TRACK_ID            = 42,
    MZA_PROP_VIDEO_FIT           = 43,
    MZA_PROP_MIRROR              = 44,
    MZA_PROP_VIDEO_QUALITY       = 45,
    MZA_PROP_ACCESSIBILITY_LABEL = 51
};

enum {
    MZA_TOKEN_SURFACE_CANVAS   = 1,
    MZA_TOKEN_SURFACE_CARD     = 2,
    MZA_TOKEN_SURFACE_ELEVATED = 3,
    MZA_TOKEN_SURFACE_SUBTLE   = 4,
    MZA_TOKEN_TEXT_PRIMARY     = 10,
    MZA_TOKEN_TEXT_SECONDARY   = 11,
    MZA_TOKEN_TEXT_MUTED       = 12,
    MZA_TOKEN_TEXT_ON_ACCENT   = 13,
    MZA_TOKEN_TEXT_DANGER      = 14,
    MZA_TOKEN_SPACE_XS         = 50,
    MZA_TOKEN_SPACE_SM         = 51,
    MZA_TOKEN_SPACE_MD         = 52,
    MZA_TOKEN_SPACE_LG         = 53,
    MZA_TOKEN_SPACE_XL         = 54,
    MZA_TOKEN_RADIUS_XS        = 60,
    MZA_TOKEN_RADIUS_SM        = 61,
    MZA_TOKEN_RADIUS_MD        = 62,
    MZA_TOKEN_RADIUS_LG        = 63,
    MZA_TOKEN_RADIUS_XL        = 64,
    MZA_TOKEN_TYPE_TITLE       = 70,
    MZA_TOKEN_TYPE_SUBTITLE    = 71,
    MZA_TOKEN_TYPE_BODY        = 72,
    MZA_TOKEN_TYPE_CAPTION     = 73,
    MZA_TOKEN_TYPE_MONO        = 74
};

enum {
    MZA_TAG_UNSET       = 0x00,
    MZA_TAG_BOOL        = 0x01,
    MZA_TAG_I32         = 0x02,
    MZA_TAG_F32         = 0x03,
    MZA_TAG_STRING_REF  = 0x04,
    MZA_TAG_TOKEN_ID    = 0x05,
    MZA_TAG_SIZE_SPEC   = 0x06,
    MZA_TAG_TLV_STRUCT  = 0x07,
    MZA_TAG_INLINE_UTF8 = 0x08,
    MZA_TAG_U32         = 0x09
};

enum { MZA_SIZE_HUG = 0, MZA_SIZE_FILL = 1, MZA_SIZE_DP = 2 };
enum { MZA_VIDEO_FIT_COVER = 0, MZA_VIDEO_FIT_CONTAIN = 1 };
enum { MZA_VIDEO_QUALITY_AUTO = 0, MZA_VIDEO_QUALITY_LOW = 1, MZA_VIDEO_QUALITY_MEDIUM = 2, MZA_VIDEO_QUALITY_HIGH = 3 };

enum {
    MZA_EVENT_PRESS                = 1,
    MZA_EVENT_CHANGE               = 2,
    MZA_EVENT_SUBMIT               = 3,
    MZA_EVENT_VISIBLE_RANGE_CHANGE = 4,
    MZA_EVENT_FOCUS                = 5,
    MZA_EVENT_BLUR                 = 6,
    MZA_EVENT_KEY                  = 7,
    MZA_EVENT_DISMISS              = 8
};

enum {
    MZA_FIELD_VALUE       = 1,
    MZA_FIELD_REVISION    = 2,
    MZA_FIELD_CHECKED     = 3,
    MZA_FIELD_START_INDEX = 4,
    MZA_FIELD_END_INDEX   = 5,
    MZA_FIELD_ANCHOR_KEY  = 6,
    MZA_FIELD_KEY         = 7
};

enum {
    MZA_CAP_KV       = 1,
    MZA_CAP_AUTH     = 2,
    MZA_CAP_NET      = 3,
    MZA_CAP_CHAT     = 4,
    MZA_CAP_MEDIA    = 5,
    MZA_CAP_PAYMENTS = 6,
    MZA_CAP_LOG         = 7,
    MZA_CAP_COMPUTE     = 8,
    MZA_CAP_PERMISSIONS = 9,
    MZA_CAP_WALLET      = 10
};

enum {
    MZA_CAP_OK                = 0,
    MZA_CAP_PERMISSION_DENIED = 1,
    MZA_CAP_GESTURE_REQUIRED  = 2,
    MZA_CAP_QUOTA_EXCEEDED    = 3,
    MZA_CAP_RATE_LIMITED      = 4,
    MZA_CAP_SSRF_BLOCKED      = 5,
    MZA_CAP_INVALID_ARGS      = 6,
    MZA_CAP_HOST_ERROR        = 7
};

enum {
    MZA_LOG_DEBUG = 0,
    MZA_LOG_INFO  = 1,
    MZA_LOG_WARN  = 2,
    MZA_LOG_ERROR = 3
};

/* -------------------------------------------------------------------------
 * Little-endian byte helpers
 * ------------------------------------------------------------------------- */
static inline void mza_put_u8(uint8_t *p, uint32_t *pos, uint8_t v) { p[(*pos)++] = v; }
static inline void mza_put_u16_at(uint8_t *p, uint32_t off, uint16_t v) {
    p[off] = (uint8_t)(v & 0xFFu);
    p[off + 1] = (uint8_t)((v >> 8) & 0xFFu);
}
static inline void mza_put_u32_at(uint8_t *p, uint32_t off, uint32_t v) {
    p[off] = (uint8_t)(v & 0xFFu);
    p[off + 1] = (uint8_t)((v >> 8) & 0xFFu);
    p[off + 2] = (uint8_t)((v >> 16) & 0xFFu);
    p[off + 3] = (uint8_t)((v >> 24) & 0xFFu);
}
static inline void mza_put_u64_at(uint8_t *p, uint32_t off, uint64_t v) {
    mza_put_u32_at(p, off, (uint32_t)(v & 0xFFFFFFFFu));
    mza_put_u32_at(p, off + 4, (uint32_t)(v >> 32));
}
static inline void mza_put_u16(uint8_t *p, uint32_t *pos, uint16_t v) { mza_put_u16_at(p, *pos, v); *pos += 2; }
static inline void mza_put_u32(uint8_t *p, uint32_t *pos, uint32_t v) { mza_put_u32_at(p, *pos, v); *pos += 4; }
static inline void mza_put_i32(uint8_t *p, uint32_t *pos, int32_t v) { mza_put_u32(p, pos, (uint32_t)v); }
static inline void mza_put_f32(uint8_t *p, uint32_t *pos, float f) {
    uint32_t u = 0;
    uint8_t *fp = (uint8_t *)&f;
    u = ((uint32_t)fp[0]) | ((uint32_t)fp[1] << 8) | ((uint32_t)fp[2] << 16) | ((uint32_t)fp[3] << 24);
    mza_put_u32(p, pos, u);
}
static inline void mza_put_bytes(uint8_t *p, uint32_t *pos, const uint8_t *src, uint32_t len) {
    for (uint32_t i = 0; i < len; ++i) p[(*pos)++] = src[i];
}
static inline uint16_t mza_get_u16(const uint8_t *p, uint32_t off) {
    return (uint16_t)((uint16_t)p[off] | ((uint16_t)p[off + 1] << 8));
}
static inline uint32_t mza_get_u32(const uint8_t *p, uint32_t off) {
    return ((uint32_t)p[off]) | ((uint32_t)p[off + 1] << 8) |
           ((uint32_t)p[off + 2] << 16) | ((uint32_t)p[off + 3] << 24);
}
static inline uint64_t mza_get_u64(const uint8_t *p, uint32_t off) {
    return ((uint64_t)mza_get_u32(p, off)) | ((uint64_t)mza_get_u32(p, off + 4) << 32);
}

static inline uint32_t mza_cstr_len(const char *s) {
    uint32_t n = 0;
    while (s && s[n] != '\0') ++n;
    return n;
}

static inline uint32_t mza_i32_to_str(int32_t val, char *out) {
    char tmp[16];
    uint32_t i = 0, neg = 0;
    uint32_t u = (uint32_t)val;
    if (val < 0) {
        neg = 1;
        u = (uint32_t)(0u - u);
    }
    if (u == 0) {
        tmp[i++] = '0';
    } else {
        while (u > 0) {
            tmp[i++] = (char)('0' + (u % 10u));
            u /= 10u;
        }
    }
    uint32_t pos = 0;
    if (neg) out[pos++] = '-';
    while (i > 0) out[pos++] = tmp[--i];
    out[pos] = '\0';
    return pos;
}

static inline int32_t mza_parse_i32(const char *s, uint32_t len) {
    uint32_t i = 0;
    int32_t sign = 1;
    int32_t val = 0;
    while (i < len && (s[i] == ' ' || s[i] == '"' || s[i] == '\t' || s[i] == '\n')) ++i;
    if (i < len && s[i] == '-') { sign = -1; ++i; }
    while (i < len && s[i] >= '0' && s[i] <= '9') {
        val = val * 10 + (s[i] - '0');
        ++i;
    }
    return val * sign;
}

/* Extracts a JSON string value for key (e.g. "displayName") into out (returns length, or -1 if absent). */
static inline int32_t mza_json_extract_string(
    const char *json, uint32_t json_len, const char *key, char *out, uint32_t out_cap) {
    uint32_t klen = mza_cstr_len(key);
    for (uint32_t i = 0; i + klen + 3 <= json_len; ++i) {
        if (json[i] != '"') continue;
        uint32_t match = 1;
        for (uint32_t j = 0; j < klen; ++j) {
            if (json[i + 1 + j] != key[j]) { match = 0; break; }
        }
        if (!match || json[i + 1 + klen] != '"') continue;
        uint32_t p = i + 2 + klen;
        while (p < json_len && (json[p] == ' ' || json[p] == '\t')) ++p;
        if (p >= json_len || json[p] != ':') continue;
        ++p;
        while (p < json_len && (json[p] == ' ' || json[p] == '\t')) ++p;
        if (p >= json_len || json[p] != '"') return -1;
        ++p;
        uint32_t w = 0;
        while (p < json_len && json[p] != '"') {
            if (json[p] == '\\' && p + 1 < json_len) {
                ++p;
            }
            if (w + 1 < out_cap) out[w++] = json[p];
            ++p;
        }
        if (out_cap > 0) out[w] = '\0';
        return (int32_t)w;
    }
    return -1;
}

/* -------------------------------------------------------------------------
 * MZUI Commit Builder
 * ------------------------------------------------------------------------- */
#ifndef MZA_COMMIT_BUF_MAX
#define MZA_COMMIT_BUF_MAX 16384
#endif
#ifndef MZA_STR_POOL_MAX
#define MZA_STR_POOL_MAX 4096
#endif
#ifndef MZA_MAX_STRINGS
#define MZA_MAX_STRINGS 128
#endif

typedef struct MzaCommit {
    uint8_t buf[MZA_COMMIT_BUF_MAX];
    uint32_t pos;
    uint32_t op_count;
    uint32_t commit_seq;
    uint32_t ack_event_seq;
    uint32_t patch_len_off;
    uint32_t patch_cnt_off;
    uint16_t patch_prop_cnt;
    uint8_t str_pool[MZA_STR_POOL_MAX];
    uint32_t str_pool_pos;
    uint32_t str_off[MZA_MAX_STRINGS];
    uint32_t str_len[MZA_MAX_STRINGS];
    uint32_t str_count;
} MzaCommit;

static inline void mza_commit_init(MzaCommit *c, uint32_t commit_seq, uint32_t ack_event_seq) {
    c->pos = 0;
    c->op_count = 0;
    c->commit_seq = commit_seq;
    c->ack_event_seq = ack_event_seq;
    c->patch_len_off = 0;
    c->patch_cnt_off = 0;
    c->patch_prop_cnt = 0;
    c->str_pool_pos = 0;
    c->str_count = 0;
    mza_put_u32(c->buf, &c->pos, MZA_COMMIT_MAGIC);
    mza_put_u16(c->buf, &c->pos, MZA_PROTOCOL_VERSION);
    mza_put_u16(c->buf, &c->pos, 0);
    mza_put_u32(c->buf, &c->pos, commit_seq);
    mza_put_u32(c->buf, &c->pos, ack_event_seq);
    mza_put_u32(c->buf, &c->pos, 0);
    mza_put_u32(c->buf, &c->pos, 0);
}

static inline uint32_t mza_commit_intern(MzaCommit *c, const char *s, uint32_t len) {
    for (uint32_t i = 0; i < c->str_count; ++i) {
        if (c->str_len[i] != len) continue;
        uint32_t eq = 1;
        for (uint32_t j = 0; j < len; ++j) {
            if (c->str_pool[c->str_off[i] + j] != (uint8_t)s[j]) { eq = 0; break; }
        }
        if (eq) return i;
    }
    if (c->str_count >= MZA_MAX_STRINGS || c->str_pool_pos + len > MZA_STR_POOL_MAX) return 0;
    uint32_t idx = c->str_count++;
    c->str_off[idx] = c->str_pool_pos;
    c->str_len[idx] = len;
    for (uint32_t j = 0; j < len; ++j) c->str_pool[c->str_pool_pos++] = (uint8_t)s[j];
    return idx;
}

static inline void mza_create_node(MzaCommit *c, uint32_t node_id, uint16_t kind, uint32_t parent_id, uint32_t index) {
    mza_put_u8(c->buf, &c->pos, MZA_OP_CREATE_NODE);
    mza_put_u16(c->buf, &c->pos, 14);
    mza_put_u32(c->buf, &c->pos, node_id);
    mza_put_u16(c->buf, &c->pos, kind);
    mza_put_u32(c->buf, &c->pos, parent_id);
    mza_put_u32(c->buf, &c->pos, index);
    c->op_count++;
}

static inline void mza_patch_begin(MzaCommit *c, uint32_t node_id) {
    mza_put_u8(c->buf, &c->pos, MZA_OP_PATCH_PROPS);
    c->patch_len_off = c->pos;
    mza_put_u16(c->buf, &c->pos, 0);
    mza_put_u32(c->buf, &c->pos, node_id);
    c->patch_cnt_off = c->pos;
    mza_put_u16(c->buf, &c->pos, 0);
    c->patch_prop_cnt = 0;
}

static inline void mza_prop_bool(MzaCommit *c, uint16_t pid, uint8_t v) {
    mza_put_u16(c->buf, &c->pos, pid);
    mza_put_u8(c->buf, &c->pos, MZA_TAG_BOOL);
    mza_put_u16(c->buf, &c->pos, 1);
    mza_put_u8(c->buf, &c->pos, v ? 1 : 0);
    c->patch_prop_cnt++;
}

static inline void mza_prop_i32(MzaCommit *c, uint16_t pid, int32_t v) {
    mza_put_u16(c->buf, &c->pos, pid);
    mza_put_u8(c->buf, &c->pos, MZA_TAG_I32);
    mza_put_u16(c->buf, &c->pos, 4);
    mza_put_i32(c->buf, &c->pos, v);
    c->patch_prop_cnt++;
}

static inline void mza_prop_f32(MzaCommit *c, uint16_t pid, float v) {
    mza_put_u16(c->buf, &c->pos, pid);
    mza_put_u8(c->buf, &c->pos, MZA_TAG_F32);
    mza_put_u16(c->buf, &c->pos, 4);
    mza_put_f32(c->buf, &c->pos, v);
    c->patch_prop_cnt++;
}

static inline void mza_prop_token(MzaCommit *c, uint16_t pid, uint16_t token_id) {
    mza_put_u16(c->buf, &c->pos, pid);
    mza_put_u8(c->buf, &c->pos, MZA_TAG_TOKEN_ID);
    mza_put_u16(c->buf, &c->pos, 2);
    mza_put_u16(c->buf, &c->pos, token_id);
    c->patch_prop_cnt++;
}

static inline void mza_prop_str_len(MzaCommit *c, uint16_t pid, const char *s, uint32_t len) {
    uint32_t idx = mza_commit_intern(c, s, len);
    mza_put_u16(c->buf, &c->pos, pid);
    mza_put_u8(c->buf, &c->pos, MZA_TAG_STRING_REF);
    mza_put_u16(c->buf, &c->pos, 4);
    mza_put_u32(c->buf, &c->pos, idx);
    c->patch_prop_cnt++;
}

static inline void mza_prop_str(MzaCommit *c, uint16_t pid, const char *s) {
    mza_prop_str_len(c, pid, s, mza_cstr_len(s));
}

static inline void mza_prop_size_fill(MzaCommit *c, uint16_t pid) {
    mza_put_u16(c->buf, &c->pos, pid);
    mza_put_u8(c->buf, &c->pos, MZA_TAG_SIZE_SPEC);
    mza_put_u16(c->buf, &c->pos, 1);
    mza_put_u8(c->buf, &c->pos, MZA_SIZE_FILL);
    c->patch_prop_cnt++;
}

static inline void mza_prop_size_dp(MzaCommit *c, uint16_t pid, float dp) {
    mza_put_u16(c->buf, &c->pos, pid);
    mza_put_u8(c->buf, &c->pos, MZA_TAG_SIZE_SPEC);
    mza_put_u16(c->buf, &c->pos, 5);
    mza_put_u8(c->buf, &c->pos, MZA_SIZE_DP);
    mza_put_f32(c->buf, &c->pos, dp);
    c->patch_prop_cnt++;
}

static inline void mza_patch_end(MzaCommit *c) {
    uint16_t payload_len = (uint16_t)(c->pos - (c->patch_len_off + 2));
    mza_put_u16_at(c->buf, c->patch_len_off, payload_len);
    mza_put_u16_at(c->buf, c->patch_cnt_off, c->patch_prop_cnt);
    c->op_count++;
}

static inline void mza_set_text_len(MzaCommit *c, uint32_t node_id, const char *s, uint32_t len, uint32_t expected_rev) {
    uint32_t idx = mza_commit_intern(c, s, len);
    mza_put_u8(c->buf, &c->pos, MZA_OP_SET_TEXT);
    mza_put_u16(c->buf, &c->pos, 12);
    mza_put_u32(c->buf, &c->pos, node_id);
    mza_put_u32(c->buf, &c->pos, idx);
    mza_put_u32(c->buf, &c->pos, expected_rev);
    c->op_count++;
}

static inline void mza_set_text(MzaCommit *c, uint32_t node_id, const char *s, uint32_t expected_rev) {
    mza_set_text_len(c, node_id, s, mza_cstr_len(s), expected_rev);
}

static inline void mza_reorder_children(MzaCommit *c, uint32_t parent_id, const uint32_t *ids, uint32_t count) {
    mza_put_u8(c->buf, &c->pos, MZA_OP_REORDER_CHILDREN);
    mza_put_u16(c->buf, &c->pos, (uint16_t)(8u + count * 4u));
    mza_put_u32(c->buf, &c->pos, parent_id);
    mza_put_u32(c->buf, &c->pos, count);
    for (uint32_t i = 0; i < count; ++i) mza_put_u32(c->buf, &c->pos, ids[i]);
    c->op_count++;
}

static inline void mza_destroy_subtree(MzaCommit *c, uint32_t node_id) {
    mza_put_u8(c->buf, &c->pos, MZA_OP_DESTROY_SUBTREE);
    mza_put_u16(c->buf, &c->pos, 4);
    mza_put_u32(c->buf, &c->pos, node_id);
    c->op_count++;
}

static inline void mza_bind_handler(MzaCommit *c, uint32_t node_id, uint16_t event_kind, uint32_t handler_id) {
    mza_put_u8(c->buf, &c->pos, MZA_OP_BIND_HANDLER);
    mza_put_u16(c->buf, &c->pos, 10);
    mza_put_u32(c->buf, &c->pos, node_id);
    mza_put_u16(c->buf, &c->pos, event_kind);
    mza_put_u32(c->buf, &c->pos, handler_id);
    c->op_count++;
}

static inline int32_t mza_commit_send(MzaCommit *c) {
    if (c->op_count == 0) return 0;
    uint32_t str_tbl_off = c->pos;
    if (c->str_count > 0) {
        mza_put_u16_at(c->buf, 6, MZA_FLAG_STRING_TBL);
        mza_put_u32_at(c->buf, 16, str_tbl_off);
        mza_put_u32(c->buf, &c->pos, c->str_count);
        for (uint32_t i = 0; i < c->str_count; ++i) {
            uint32_t sl = c->str_len[i];
            mza_put_u32(c->buf, &c->pos, sl);
            mza_put_bytes(c->buf, &c->pos, c->str_pool + c->str_off[i], sl);
        }
    } else {
        mza_put_u32_at(c->buf, 16, str_tbl_off);
    }
    mza_put_u32_at(c->buf, 20, c->op_count);
    return mezon_send_commit(c->buf, (int32_t)c->pos);
}

/* -------------------------------------------------------------------------
 * MZMS Capability RPC & Host Message Parser
 * ------------------------------------------------------------------------- */
static inline int32_t mza_cap_call(
    uint32_t req_id, uint16_t cap_id, uint16_t method_id,
    uint64_t gesture_token, const char *payload_json) {
    static uint8_t cap_buf[8192];
    uint32_t plen = mza_cstr_len(payload_json);
    if (25u + plen > (uint32_t)sizeof(cap_buf)) return -1;
    uint32_t pos = 0;
    mza_put_u32(cap_buf, &pos, MZA_CONTROL_MAGIC);
    mza_put_u8(cap_buf, &pos, MZA_MSG_CAP_CALL);
    mza_put_u32(cap_buf, &pos, req_id);
    mza_put_u16(cap_buf, &pos, cap_id);
    mza_put_u16(cap_buf, &pos, method_id);
    mza_put_u64_at(cap_buf, pos, gesture_token);
    pos += 8;
    mza_put_u32(cap_buf, &pos, plen);
    mza_put_bytes(cap_buf, &pos, (const uint8_t *)payload_json, plen);
    return mezon_send_cap_call(cap_buf, (int32_t)pos);
}

static inline int32_t mza_cap_cancel(uint32_t req_id) {
    uint8_t buf[9];
    uint32_t pos = 0;
    mza_put_u32(buf, &pos, MZA_CONTROL_MAGIC);
    mza_put_u8(buf, &pos, MZA_MSG_CAP_CANCEL);
    mza_put_u32(buf, &pos, req_id);
    return mezon_send_cap_call(buf, 9);
}

typedef struct MzaHostMsg {
    uint8_t type;
    uint32_t handler_id;
    uint32_t node_id;
    uint16_t event_kind;
    uint32_t event_seq;
    uint64_t gesture_token;
    uint32_t req_id;
    uint16_t cap_status;
    uint32_t stream_seq;
    uint8_t is_final;
    const uint8_t *payload;
    uint32_t payload_len;
} MzaHostMsg;

static inline int32_t mza_parse_host_msg(const uint8_t *buf, uint32_t len, MzaHostMsg *out) {
    if (!buf || len < 5 || mza_get_u32(buf, 0) != MZA_CONTROL_MAGIC) return -1;
    uint8_t t = buf[4];
    out->type = t;
    out->handler_id = 0;
    out->node_id = 0;
    out->event_kind = 0;
    out->event_seq = 0;
    out->gesture_token = 0;
    out->req_id = 0;
    out->cap_status = 0;
    out->stream_seq = 0;
    out->is_final = 0;
    out->payload = (const uint8_t *)0;
    out->payload_len = 0;

    if (t == MZA_MSG_UI_EVENT && len >= 29) {
        out->handler_id = mza_get_u32(buf, 5);
        out->node_id = mza_get_u32(buf, 9);
        out->event_kind = mza_get_u16(buf, 13);
        out->event_seq = mza_get_u32(buf, 15);
        out->gesture_token = mza_get_u64(buf, 19);
        return 0;
    }
    if (t == MZA_MSG_CAP_RESULT && len >= 15) {
        out->req_id = mza_get_u32(buf, 5);
        out->cap_status = mza_get_u16(buf, 9);
        uint32_t plen = mza_get_u32(buf, 11);
        if (15u + plen > len) return -1;
        out->payload = buf + 15;
        out->payload_len = plen;
        return 0;
    }
    if (t == MZA_MSG_CAP_STREAM_CHUNK && len >= 18) {
        out->req_id = mza_get_u32(buf, 5);
        out->stream_seq = mza_get_u32(buf, 9);
        out->is_final = buf[13];
        uint32_t plen = mza_get_u32(buf, 14);
        if (18u + plen > len) return -1;
        out->payload = buf + 18;
        out->payload_len = plen;
        return 0;
    }
    if (t == MZA_MSG_HOST_UPDATE || t == MZA_MSG_ACK_COMMIT ||
        t == MZA_MSG_SURFACE_FRAME_TICK || t == MZA_MSG_CAP_CANCEL) {
        return 0;
    }
    return -1;
}

static inline void mza_log_cstr(int32_t level, const char *s) {
    mezon_log(level, (const uint8_t *)s, (int32_t)mza_cstr_len(s));
}

/* -------------------------------------------------------------------------
 * MZ2D Surface2D Command Builder
 * ------------------------------------------------------------------------- */
enum {
    MZA_S2D_CLEAR      = 1,
    MZA_S2D_SAVE       = 2,
    MZA_S2D_RESTORE    = 3,
    MZA_S2D_TRANSFORM  = 4,
    MZA_S2D_CLIP_RECT  = 5,
    MZA_S2D_FILL_RECT  = 6,
    MZA_S2D_STROKE_PATH = 7,
    MZA_S2D_DRAW_TEXT  = 8,
    MZA_S2D_BLIT_ASSET = 9
};

#ifndef MZA_S2D_BUF_MAX
#define MZA_S2D_BUF_MAX 16384
#endif

typedef struct MzaSurface2d {
    uint8_t buf[MZA_S2D_BUF_MAX];
    uint32_t pos;
    uint32_t cmd_count;
    uint8_t str_pool[4096];
    uint32_t str_pool_pos;
    uint32_t str_off[64];
    uint32_t str_len[64];
    uint32_t str_count;
} MzaSurface2d;

static inline void mza_s2d_init(MzaSurface2d *s, uint32_t node_id, uint32_t frame_seq) {
    s->pos = 0;
    s->cmd_count = 0;
    s->str_pool_pos = 0;
    s->str_count = 0;
    mza_put_u32(s->buf, &s->pos, MZA_SURFACE2D_MAGIC);
    mza_put_u16(s->buf, &s->pos, MZA_PROTOCOL_VERSION);
    mza_put_u16(s->buf, &s->pos, 0);
    mza_put_u32(s->buf, &s->pos, node_id);
    mza_put_u32(s->buf, &s->pos, frame_seq);
    mza_put_u32(s->buf, &s->pos, 0);
    mza_put_u32(s->buf, &s->pos, 0);
}

static inline void mza_s2d_clear(MzaSurface2d *s, uint32_t color_rgba) {
    mza_put_u8(s->buf, &s->pos, MZA_S2D_CLEAR);
    mza_put_u32(s->buf, &s->pos, color_rgba);
    s->cmd_count++;
}

static inline void mza_s2d_fill_rect(
    MzaSurface2d *s, float x, float y, float w, float h, float radius, uint32_t color_rgba) {
    mza_put_u8(s->buf, &s->pos, MZA_S2D_FILL_RECT);
    mza_put_f32(s->buf, &s->pos, x);
    mza_put_f32(s->buf, &s->pos, y);
    mza_put_f32(s->buf, &s->pos, w);
    mza_put_f32(s->buf, &s->pos, h);
    mza_put_f32(s->buf, &s->pos, radius);
    mza_put_u32(s->buf, &s->pos, color_rgba);
    s->cmd_count++;
}

static inline void mza_s2d_draw_text(
    MzaSurface2d *s, float x, float y, float size_dp, uint32_t color_rgba, const char *text) {
    uint32_t len = mza_cstr_len(text);
    uint32_t idx = s->str_count;
    if (idx < 64 && s->str_pool_pos + len <= 4096) {
        s->str_off[idx] = s->str_pool_pos;
        s->str_len[idx] = len;
        for (uint32_t i = 0; i < len; ++i) s->str_pool[s->str_pool_pos++] = (uint8_t)text[i];
        s->str_count++;
    } else {
        idx = 0;
    }
    mza_put_u8(s->buf, &s->pos, MZA_S2D_DRAW_TEXT);
    mza_put_f32(s->buf, &s->pos, x);
    mza_put_f32(s->buf, &s->pos, y);
    mza_put_f32(s->buf, &s->pos, size_dp);
    mza_put_u32(s->buf, &s->pos, color_rgba);
    mza_put_u32(s->buf, &s->pos, idx);
    s->cmd_count++;
}

static inline int32_t mza_s2d_send(MzaSurface2d *s) {
    uint32_t str_off = s->pos;
    if (s->str_count > 0) {
        mza_put_u16_at(s->buf, 6, MZA_FLAG_STRING_TBL);
        mza_put_u32(s->buf, &s->pos, s->str_count);
        for (uint32_t i = 0; i < s->str_count; ++i) {
            uint32_t sl = s->str_len[i];
            mza_put_u32(s->buf, &s->pos, sl);
            mza_put_bytes(s->buf, &s->pos, s->str_pool + s->str_off[i], sl);
        }
    }
    mza_put_u32_at(s->buf, 16, s->cmd_count);
    mza_put_u32_at(s->buf, 20, str_off);
    return mezon_send_surface_frame(s->buf, (int32_t)s->pos);
}

#ifdef __cplusplus
}
#endif
