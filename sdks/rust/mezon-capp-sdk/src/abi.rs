//! Host import ABI ("mezon") and guest allocator exports for `mezon_capp_v1`.

use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "mezon")]
extern "C" {
    #[link_name = "send_commit"]
    fn host_send_commit(ptr: *const u8, len: i32) -> i32;
    #[link_name = "send_cap_call"]
    fn host_send_cap_call(ptr: *const u8, len: i32) -> i32;
    #[link_name = "send_surface_frame"]
    fn host_send_surface_frame(ptr: *const u8, len: i32) -> i32;
    #[link_name = "log"]
    fn host_log(level: i32, ptr: *const u8, len: i32);
    #[link_name = "schedule_timer"]
    fn host_schedule_timer(timer_id: i32, delay_ms: i32, repeat: i32) -> i32;
    #[link_name = "cancel_timer"]
    fn host_cancel_timer(timer_id: i32);
    #[link_name = "random_bytes"]
    fn host_random_bytes(ptr: *mut u8, len: i32) -> i32;
    #[link_name = "now_ms"]
    fn host_now_ms() -> i64;
}

#[cfg(not(target_arch = "wasm32"))]
unsafe fn host_send_commit(_ptr: *const u8, _len: i32) -> i32 { 0 }
#[cfg(not(target_arch = "wasm32"))]
unsafe fn host_send_cap_call(_ptr: *const u8, _len: i32) -> i32 { 0 }
#[cfg(not(target_arch = "wasm32"))]
unsafe fn host_send_surface_frame(_ptr: *const u8, _len: i32) -> i32 { 0 }
#[cfg(not(target_arch = "wasm32"))]
unsafe fn host_log(_level: i32, _ptr: *const u8, _len: i32) {}
#[cfg(not(target_arch = "wasm32"))]
unsafe fn host_schedule_timer(_timer_id: i32, _delay_ms: i32, _repeat: i32) -> i32 { 1 }
#[cfg(not(target_arch = "wasm32"))]
unsafe fn host_cancel_timer(_timer_id: i32) {}
#[cfg(not(target_arch = "wasm32"))]
unsafe fn host_random_bytes(_ptr: *mut u8, len: i32) -> i32 { len }
#[cfg(not(target_arch = "wasm32"))]
unsafe fn host_now_ms() -> i64 { 0 }

#[no_mangle]
pub extern "C" fn capp_alloc(len: i32) -> i32 {
    if len <= 0 {
        return 0;
    }
    let Ok(layout) = Layout::from_size_align(len as usize, 8) else {
        return 0;
    };
    let ptr = unsafe { std_alloc(layout) };
    ptr as i32
}

#[no_mangle]
pub extern "C" fn capp_dealloc(ptr: i32, len: i32) {
    if ptr == 0 || len <= 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len as usize, 8) {
        unsafe { std_dealloc(ptr as usize as *mut u8, layout) };
    }
}

#[repr(i32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LogLevel {
    Debug = 0,
    Info = 1,
    Warn = 2,
    Error = 3,
}

pub fn send_commit(bytes: &[u8]) -> bool {
    unsafe { host_send_commit(bytes.as_ptr(), bytes.len() as i32) == 0 }
}

pub fn send_cap_call(bytes: &[u8]) -> bool {
    unsafe { host_send_cap_call(bytes.as_ptr(), bytes.len() as i32) == 0 }
}

pub fn send_surface_frame(bytes: &[u8]) -> bool {
    unsafe { host_send_surface_frame(bytes.as_ptr(), bytes.len() as i32) == 0 }
}

pub fn log(level: LogLevel, msg: &str) {
    unsafe { host_log(level as i32, msg.as_ptr(), msg.len() as i32) };
}

pub fn log_info(msg: &str) {
    log(LogLevel::Info, msg);
}

pub fn log_warn(msg: &str) {
    log(LogLevel::Warn, msg);
}

pub fn log_error(msg: &str) {
    log(LogLevel::Error, msg);
}

pub fn schedule_timer(timer_id: u32, delay_ms: u32, repeat: bool) -> bool {
    unsafe {
        host_schedule_timer(
            timer_id as i32,
            delay_ms.min(i32::MAX as u32) as i32,
            if repeat { 1 } else { 0 },
        ) != 0
    }
}

pub fn cancel_timer(timer_id: u32) {
    unsafe { host_cancel_timer(timer_id as i32) };
}

pub fn random_bytes(buf: &mut [u8]) -> bool {
    let rc = unsafe { host_random_bytes(buf.as_mut_ptr(), buf.len() as i32) };
    rc == buf.len() as i32
}

pub fn now_ms() -> i64 {
    unsafe { host_now_ms() }
}
