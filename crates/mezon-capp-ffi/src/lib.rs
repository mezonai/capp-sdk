use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use mezon_capp_layout::LayoutDir;
use mezon_capp_runtime::{CappHost, HostLaunchConfig, RemoteVideoTracksSnapshot};
use serde_json::json;

pub struct MzaHostHandle {
    host: Option<CappHost>,
    last_error: Option<CString>,
}

impl MzaHostHandle {
    fn set_error(&mut self, msg: String) {
        self.last_error = CString::new(msg).ok();
    }
}

unsafe fn cstr_to_str<'a>(ptr: *const c_char) -> Result<&'a str, String> {
    if ptr.is_null() {
        return Err("Null C string pointer".into());
    }
    CStr::from_ptr(ptr)
        .to_str()
        .map_err(|_| "Invalid UTF-8 C string".to_owned())
}

#[no_mangle]
pub extern "C" fn mza_host_create() -> *mut MzaHostHandle {
    Box::into_raw(Box::new(MzaHostHandle {
        host: None,
        last_error: None,
    }))
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_destroy(handle: *mut MzaHostHandle) {
    if !handle.is_null() {
        drop(Box::from_raw(handle));
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_load_bundle(
    handle: *mut MzaHostHandle,
    mza_ptr: *const u8,
    mza_len: usize,
    instance_id: *const c_char,
    user_id: *const c_char,
    display_name: *const c_char,
    channel_id: *const c_char,
    viewport_width: f32,
    viewport_height: f32,
    require_signatures: u8,
    trusted_keys_json: *const c_char,
) -> i32 {
    if handle.is_null() || mza_ptr.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let bytes = std::slice::from_raw_parts(mza_ptr, mza_len);
    let Ok(inst) = cstr_to_str(instance_id) else { h.set_error("Invalid instance_id".into()); return -1; };
    let Ok(uid) = cstr_to_str(user_id) else { h.set_error("Invalid user_id".into()); return -1; };
    let Ok(uname) = cstr_to_str(display_name) else { h.set_error("Invalid display_name".into()); return -1; };
    let Ok(cid) = cstr_to_str(channel_id) else { h.set_error("Invalid channel_id".into()); return -1; };

    let mut dev_keys = HashMap::new();
    let mut reg_keys = HashMap::new();
    if !trusted_keys_json.is_null() {
        if let Ok(raw_json) = cstr_to_str(trusted_keys_json) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw_json) {
                if let Some(obj) = val.get("developer").and_then(|v| v.as_object()) {
                    for (k, v) in obj {
                        if let Some(s) = v.as_str() {
                            dev_keys.insert(k.clone(), s.to_owned());
                        }
                    }
                }
                if let Some(obj) = val.get("registry").and_then(|v| v.as_object()) {
                    for (k, v) in obj {
                        if let Some(s) = v.as_str() {
                            reg_keys.insert(k.clone(), s.to_owned());
                        }
                    }
                }
            }
        }
    }

    let req_sig = require_signatures != 0;
    let cfg = HostLaunchConfig {
        instance_id: inst,
        user_id: uid,
        display_name: uname,
        channel_id: cid,
        viewport_width,
        viewport_height,
        require_developer_sig: req_sig,
        require_registry_sig: req_sig,
        trusted_developer_keys: if req_sig { Some(&dev_keys) } else { None },
        trusted_registry_keys: if req_sig { Some(&reg_keys) } else { None },
        revocations: None,
        auth_private_key_hex: None,
        auth_public_key_hex: None,
    };

    match CappHost::from_mza_bytes(bytes, cfg, None, None) {
        Ok(host) => {
            h.host = Some(host);
            h.last_error = None;
            0
        }
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_dispatch_press(handle: *mut MzaHostHandle, node_id: u32) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    match host.press_button(node_id) {
        Ok(()) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_dispatch_switch(
    handle: *mut MzaHostHandle,
    node_id: u32,
    checked: u8,
) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    match host.dispatch_switch_change(node_id, checked != 0) {
        Ok(()) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_dispatch_submit(handle: *mut MzaHostHandle, node_id: u32) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    match host.dispatch_submit(node_id) {
        Ok(()) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_dispatch_visible_range(
    handle: *mut MzaHostHandle,
    node_id: u32,
    start_index: i32,
    end_index: i32,
) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    match host.dispatch_visible_range(node_id, start_index, end_index) {
        Ok(()) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_dispatch_dismiss(handle: *mut MzaHostHandle, node_id: u32) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    match host.dispatch_dismiss(node_id) {
        Ok(()) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_take_posted_cards_json(handle: *mut MzaHostHandle) -> *mut c_char {
    if handle.is_null() {
        return std::ptr::null_mut();
    }
    let h = &mut *handle;
    let Some(host) = &mut h.host else {
        return std::ptr::null_mut();
    };
    let cards = host.take_posted_cards();
    let json_str = serde_json::to_string(&cards).unwrap_or_else(|_| "[]".into());
    CString::new(json_str).map_or(std::ptr::null_mut(), |c| c.into_raw())
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_read_asset(
    handle: *mut MzaHostHandle,
    asset_path: *const c_char,
    out_len: *mut usize,
) -> *mut u8 {
    if handle.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    *out_len = 0;
    let h = &mut *handle;
    let Ok(path_str) = cstr_to_str(asset_path) else {
        h.set_error("Invalid asset path".into());
        return std::ptr::null_mut();
    };
    let Some(host) = &h.host else {
        h.set_error("Host not initialized".into());
        return std::ptr::null_mut();
    };
    match host.read_asset(path_str) {
        Ok(bytes) => {
            *out_len = bytes.len();
            let mut boxed = bytes.into_boxed_slice();
            let ptr = boxed.as_mut_ptr();
            std::mem::forget(boxed);
            ptr
        }
        Err(e) => {
            h.set_error(e.to_string());
            std::ptr::null_mut()
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_bytes_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_submit_surface2d(
    handle: *mut MzaHostHandle,
    packet_ptr: *const u8,
    packet_len: usize,
) -> i32 {
    if handle.is_null() || packet_ptr.is_null() || packet_len == 0 {
        return -1;
    }
    let h = &mut *handle;
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    let slice = std::slice::from_raw_parts(packet_ptr, packet_len);
    match host.submit_surface2d_packet(slice) {
        Ok(_) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_take_surface2d_json(handle: *mut MzaHostHandle) -> *mut c_char {
    if handle.is_null() {
        return std::ptr::null_mut();
    }
    let h = &mut *handle;
    let Some(host) = &mut h.host else {
        return std::ptr::null_mut();
    };
    let frames = host.take_surface2d_frames();
    let json_str = serde_json::to_string(&frames).unwrap_or_else(|_| "[]".into());
    CString::new(json_str).map_or(std::ptr::null_mut(), |c| c.into_raw())
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_invoke_wasm(
    handle: *mut MzaHostHandle,
    fn_name: *const c_char,
    input_ptr: *const u8,
    input_len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if handle.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    *out_len = 0;
    let h = &mut *handle;
    let Ok(name) = cstr_to_str(fn_name) else {
        h.set_error("Invalid wasm fn_name".into());
        return std::ptr::null_mut();
    };
    let Some(host) = &h.host else {
        h.set_error("Host not initialized".into());
        return std::ptr::null_mut();
    };
    let input = if input_ptr.is_null() || input_len == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(input_ptr, input_len)
    };
    match host.invoke_wasm_compute(name, input) {
        Ok(bytes) => {
            *out_len = bytes.len();
            let mut boxed = bytes.into_boxed_slice();
            let ptr = boxed.as_mut_ptr();
            std::mem::forget(boxed);
            ptr
        }
        Err(e) => {
            h.set_error(e.to_string());
            std::ptr::null_mut()
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_commit_input(
    handle: *mut MzaHostHandle,
    node_id: u32,
    text_utf8: *const c_char,
    ime_composing: u8,
) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let Ok(txt) = cstr_to_str(text_utf8) else {
        h.set_error("Invalid input UTF-8".into());
        return -1;
    };
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    match host.commit_input_text(node_id, txt, ime_composing != 0) {
        Ok(_) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_update_env(
    handle: *mut MzaHostHandle,
    viewport_width: f32,
    viewport_height: f32,
    is_rtl: u8,
    theme_token_set: u8,
    locale_utf8: *const c_char,
) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let locale = cstr_to_str(locale_utf8).unwrap_or("en-US");
    let dir = if is_rtl != 0 { LayoutDir::Rtl } else { LayoutDir::Ltr };
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    match host.update_env(viewport_width, viewport_height, dir, theme_token_set, locale) {
        Ok(()) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_compute_layout_json(handle: *mut MzaHostHandle) -> *mut c_char {
    if handle.is_null() {
        return std::ptr::null_mut();
    }
    let h = &*handle;
    let Some(host) = &h.host else {
        return std::ptr::null_mut();
    };
    let json_str = serde_json::to_string(&host.view_model.descriptors()).unwrap_or_else(|_| "[]".into());
    CString::new(json_str).map_or(std::ptr::null_mut(), |c| c.into_raw())
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_tree_snapshot_json(handle: *mut MzaHostHandle) -> *mut c_char {
    if handle.is_null() {
        return std::ptr::null_mut();
    }
    let h = &*handle;
    let Some(host) = &h.host else {
        return std::ptr::null_mut();
    };
    let snap = json!({
        "app_id": host.manifest.id,
        "commit_seq": host.view_model.tree.commit_seq(),
        "node_count": host.view_model.tree.node_count(),
        "nodes": host.view_model.descriptors(),
    });
    CString::new(snap.to_string()).map_or(std::ptr::null_mut(), |c| c.into_raw())
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_set_remote_video_tracks_json(
    handle: *mut MzaHostHandle,
    snapshot_json: *const c_char,
) -> i32 {
    if handle.is_null() {
        return -1;
    }
    let h = &mut *handle;
    let Ok(raw) = cstr_to_str(snapshot_json) else {
        h.set_error("Invalid snapshot_json UTF-8".into());
        return -1;
    };
    let snapshot: RemoteVideoTracksSnapshot = match serde_json::from_str(raw) {
        Ok(s) => s,
        Err(e) => {
            h.set_error(format!("Invalid RemoteVideoTracksSnapshot JSON: {e}"));
            return -1;
        }
    };
    let Some(host) = &mut h.host else {
        h.set_error("Host not initialized".into());
        return -1;
    };
    match host.set_remote_video_tracks(snapshot) {
        Ok(()) => 0,
        Err(e) => {
            h.set_error(e.to_string());
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_video_tile_bindings_json(
    handle: *mut MzaHostHandle,
) -> *mut c_char {
    if handle.is_null() {
        return std::ptr::null_mut();
    }
    let h = &*handle;
    let Some(host) = &h.host else {
        return std::ptr::null_mut();
    };
    let bindings = host.active_video_tile_bindings();
    let json_str = serde_json::to_string(&bindings).unwrap_or_else(|_| "[]".into());
    CString::new(json_str).map_or(std::ptr::null_mut(), |c| c.into_raw())
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_last_error(handle: *const MzaHostHandle) -> *const c_char {
    if handle.is_null() {
        return std::ptr::null();
    }
    let h = &*handle;
    h.last_error.as_ref().map_or(std::ptr::null(), |c| c.as_ptr())
}

#[no_mangle]
pub unsafe extern "C" fn mza_host_string_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        drop(CString::from_raw(ptr));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;

    #[test]
    fn ffi_create_destroy_and_error_reporting() {
        unsafe {
            let h = mza_host_create();
            assert!(!h.is_null());
            let bad_mza = [0u8; 8];
            let c_str = CString::new("id").unwrap();
            let rc = mza_host_load_bundle(
                h,
                bad_mza.as_ptr(),
                bad_mza.len(),
                c_str.as_ptr(),
                c_str.as_ptr(),
                c_str.as_ptr(),
                c_str.as_ptr(),
                390.0,
                844.0,
                0,
                std::ptr::null(),
            );
            assert_eq!(rc, -1);
            assert!(!mza_host_last_error(h).is_null());
            mza_host_destroy(h);
        }
    }

    #[test]
    fn ffi_remote_video_tracks_and_bindings() {
        use mezon_capp_bundle::{
            pack_mza, BundleInputFile, CappManifest, ManifestCapabilities, ResourceTier, UiMode,
        };
        use mezon_capp_wire::{
            encode_commit, node_kind, prop_id, type_tag, DecodedTlv, PatchOp, TlvValue,
        };

        let commit = encode_commit(
            1,
            0,
            &[
                PatchOp::CreateNode {
                    node_id: 1,
                    kind: node_kind::VIDEO_TILE,
                    parent_id: 0,
                    index: 0,
                },
                PatchOp::PatchProps {
                    node_id: 1,
                    props: vec![DecodedTlv {
                        prop_id: prop_id::TRACK_ID,
                        type_tag: type_tag::STRING_REF,
                        raw_bytes: vec![],
                        value: TlvValue::StringRef {
                            index: 0,
                            text: "ffi-cam-1".into(),
                        },
                    }],
                },
            ],
        );
        let js = format!(
            r#"
globalThis.__MEZON_MOUNT__ = (cfg) => ({{
  runtime: {{
    triggerMount() {{ cfg.bridge.sendCommit(new Uint8Array({commit:?})); }},
    flushNow() {{}},
    receiveHostMessage() {{}},
  }},
  dispose() {{}},
}});
"#
        );
        let manifest = CappManifest {
            id: "ai.mezon.ffi-video".into(),
            version: "1.0.0".into(),
            version_code: 1,
            sdk_api_version: 1,
            min_host_version: "2.4.0".into(),
            ui_mode: UiMode::Retained,
            entry: "dist/logic.bundle.js".into(),
            requested_tier: ResourceTier::Standard,
            capabilities: ManifestCapabilities {
                kv_local_quota_mb: 1.0,
                auth_audiences: vec![],
                network_allowlist: vec![],
                image_proxy_allowlist: vec![],
                chat_card_post: false,
                sfu_audio_meter: false,
                sfu_remote_video: true,
                payments: false,
            },
            assets: None,
            integrity: None,
            webview: None,
        };
        let mza = pack_mza(
            &manifest,
            &[BundleInputFile {
                path: "dist/logic.bundle.js",
                data: js.as_bytes(),
                compress: false,
            }],
            None,
        )
        .unwrap();

        unsafe {
            let h = mza_host_create();
            let inst = CString::new("ffi-inst").unwrap();
            let uid = CString::new("u1").unwrap();
            let uname = CString::new("User").unwrap();
            let cid = CString::new("c1").unwrap();
            let rc = mza_host_load_bundle(
                h,
                mza.as_ptr(),
                mza.len(),
                inst.as_ptr(),
                uid.as_ptr(),
                uname.as_ptr(),
                cid.as_ptr(),
                400.0,
                600.0,
                0,
                std::ptr::null(),
            );
            assert_eq!(rc, 0);

            let snap_on = CString::new(
                r#"{"callActive":true,"tracks":[{"trackId":"ffi-cam-1","participantScopedId":"p1","displayName":"Peer","source":"camera","enabled":true,"muted":false}]}"#,
            )
            .unwrap();
            assert_eq!(mza_host_set_remote_video_tracks_json(h, snap_on.as_ptr()), 0);

            let bind_ptr = mza_host_video_tile_bindings_json(h);
            assert!(!bind_ptr.is_null());
            let bind_str = CStr::from_ptr(bind_ptr).to_str().unwrap().to_owned();
            mza_host_string_free(bind_ptr);
            let parsed: serde_json::Value = serde_json::from_str(&bind_str).unwrap();
            assert_eq!(parsed[0]["trackId"], "ffi-cam-1");
            assert_eq!(parsed[0]["authorized"], true);

            let snap_muted = CString::new(
                r#"{"callActive":true,"tracks":[{"trackId":"ffi-cam-1","participantScopedId":"p1","displayName":"Peer","source":"camera","enabled":true,"muted":true}]}"#,
            )
            .unwrap();
            assert_eq!(mza_host_set_remote_video_tracks_json(h, snap_muted.as_ptr()), 0);
            let bind_ptr2 = mza_host_video_tile_bindings_json(h);
            let bind_str2 = CStr::from_ptr(bind_ptr2).to_str().unwrap().to_owned();
            mza_host_string_free(bind_ptr2);
            let parsed2: serde_json::Value = serde_json::from_str(&bind_str2).unwrap();
            assert_eq!(parsed2[0]["authorized"], false);

            mza_host_destroy(h);
        }
    }
}
