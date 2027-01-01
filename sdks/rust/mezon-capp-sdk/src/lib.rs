//! Guest Wasm SDK for Mezon Channel Apps (Capps) targeting `wasm32-unknown-unknown`.

pub mod abi;
pub mod app;
pub mod caps;
pub mod json;
pub mod wire;

pub use abi::{
    cancel_timer, log, log_error, log_info, log_warn, now_ms, random_bytes, schedule_timer,
    send_cap_call, send_commit, send_surface_frame, LogLevel,
};
pub use app::{Capp, MountConfig};
pub use caps::CapClient;
pub use json::{json_escape, parse_json, JsonVal};
pub use wire::{
    decode_host_message, encode_cap_call, encode_cap_cancel, CapId, CapStatus, CommitBuilder,
    ControlMsgType, EventFieldId, EventKind, HostMessage, HostUpdate, NodeKind, Opcode, PropId,
    PropList, PropVal, SizeMode, Surface2dBuilder, Surface2dOp, TokenId, TypeTag, UiEvent,
    VideoFit, VideoQuality, ViewportClass,
};

#[macro_export]
macro_rules! export_capp {
    ($app_ty:ty) => {
        static mut __MEZON_CAPP_STATE: Option<$app_ty> = None;

        #[no_mangle]
        pub extern "C" fn capp_mount(cfg_ptr: i32, cfg_len: i32) {
            let slice = if cfg_ptr != 0 && cfg_len > 0 {
                unsafe { core::slice::from_raw_parts(cfg_ptr as usize as *const u8, cfg_len as usize) }
            } else {
                &[]
            };
            let cfg_str = core::str::from_utf8(slice).unwrap_or("{}");
            let cfg = $crate::MountConfig::from_json(cfg_str);
            let mut app = <$app_ty as Default>::default();
            app.mount(&cfg);
            unsafe {
                __MEZON_CAPP_STATE = Some(app);
            }
        }

        #[no_mangle]
        pub extern "C" fn capp_on_host_message(msg_ptr: i32, msg_len: i32) {
            let slice = if msg_ptr != 0 && msg_len > 0 {
                unsafe { core::slice::from_raw_parts(msg_ptr as usize as *const u8, msg_len as usize) }
            } else {
                &[]
            };
            if let Some(msg) = $crate::decode_host_message(slice) {
                unsafe {
                    if let Some(app) = __MEZON_CAPP_STATE.as_mut() {
                        app.on_message(msg);
                    }
                }
            }
        }

        #[no_mangle]
        pub extern "C" fn capp_on_timer(timer_id: i32) {
            unsafe {
                if let Some(app) = __MEZON_CAPP_STATE.as_mut() {
                    app.on_timer(timer_id as u32);
                }
            }
        }

        #[no_mangle]
        pub extern "C" fn capp_unmount() {
            unsafe {
                if let Some(app) = __MEZON_CAPP_STATE.as_mut() {
                    app.unmount();
                }
                __MEZON_CAPP_STATE = None;
            }
        }
    };
}
