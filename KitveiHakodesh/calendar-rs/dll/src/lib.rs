//! kleikodesh_calendar.dll: the calendar library and the calendar window in one file. The
//! calendar's exe (calendar-rs/launcher) and the Kitvei Hakodesh service load it, so the zmanim
//! data and the Rust runtime ship once.
//!
//! C API (MessagePack in and out, maps with named fields; see `kleikodesh_calendar::api`):
//! - `uint8_t* kk_calendar_call(const char* method, const uint8_t* args, size_t args_len,
//!   size_t* answer_len)`: the answer, `{"error": "..."}` on a failure; never null.
//! - `void kk_calendar_free(uint8_t* answer, size_t answer_len)`: frees an answer.
//! - `const char* kk_calendar_version()`: the library's version (static, not freed).
//! - `void kk_calendar_run()`: opens the calendar window; returns when it closes (Windows only).

use std::ffi::{CStr, c_char};

/// # Safety
/// `method` is a NUL-terminated UTF-8 string; `args` points at `args_len` bytes (may be null when
/// 0); `answer_len` is writable. The answer goes back to [`kk_calendar_free`] with its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kk_calendar_call(
    method: *const c_char,
    args: *const u8,
    args_len: usize,
    answer_len: *mut usize,
) -> *mut u8 {
    let method =
        if method.is_null() { String::new() } else { unsafe { CStr::from_ptr(method) }.to_string_lossy().into_owned() };
    let args =
        if args.is_null() || args_len == 0 { &[][..] } else { unsafe { std::slice::from_raw_parts(args, args_len) } };
    let answer = std::panic::catch_unwind(|| kleikodesh_calendar::api::call(&method, args))
        .unwrap_or_else(|_| kleikodesh_calendar::api::error("the library failed"));
    let boxed = answer.into_boxed_slice();
    if !answer_len.is_null() {
        unsafe { *answer_len = boxed.len() };
    }
    Box::into_raw(boxed) as *mut u8
}

/// # Safety
/// `answer` and `answer_len` came from one [`kk_calendar_call`], freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kk_calendar_free(answer: *mut u8, answer_len: usize) {
    if !answer.is_null() {
        drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(answer, answer_len)) });
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn kk_calendar_version() -> *const c_char {
    concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr() as *const c_char
}

#[cfg(windows)]
#[unsafe(no_mangle)]
pub extern "C" fn kk_calendar_run() {
    kleikodesh_calendar_app::run();
}
