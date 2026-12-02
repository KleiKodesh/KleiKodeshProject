//! Taskbar button: install progress and "look at me" flash. Pure decoration, so every call
//! swallows failure (old Windows without the interface, no taskbar button yet, ...) and
//! nothing here can stop the install. UI thread only.

use std::cell::RefCell;

use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::{ITaskbarList3, TaskbarList, TBPF_ERROR, TBPF_INDETERMINATE, TBPF_NOPROGRESS, TBPF_NORMAL};
use windows::Win32::UI::WindowsAndMessaging::{
    FlashWindowEx, GetForegroundWindow, FLASHWINFO, FLASHW_STOP, FLASHW_TIMERNOFG, FLASHW_TRAY,
};

thread_local! {
    static LIST: RefCell<Option<Option<ITaskbarList3>>> = const { RefCell::new(None) };
}

fn with_list(f: impl FnOnce(&ITaskbarList3)) {
    LIST.with(|cell| {
        let mut slot = cell.borrow_mut();
        let list = slot.get_or_insert_with(|| unsafe {
            // Already initialised by the UI toolkit is fine: the result is ignored.
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let list: Option<ITaskbarList3> = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER).ok();
            if let Some(l) = &list {
                if l.HrInit().is_err() {
                    return None;
                }
            }
            list
        });
        if let Some(l) = list {
            f(l);
        }
    });
}

/// Moving green/purple bar with no known end yet.
pub fn indeterminate(hwnd: isize) {
    with_list(|l| unsafe {
        let _ = l.SetProgressState(HWND(hwnd as _), TBPF_INDETERMINATE);
    });
}

/// `fraction` 0..1.
pub fn progress(hwnd: isize, fraction: f32) {
    let done = (fraction.clamp(0.0, 1.0) * 1000.0) as u64;
    with_list(|l| unsafe {
        let h = HWND(hwnd as _);
        let _ = l.SetProgressState(h, TBPF_NORMAL);
        let _ = l.SetProgressValue(h, done, 1000);
    });
}

/// Clears the bar; a failed run leaves it full and red.
pub fn finish(hwnd: isize, failed: bool) {
    with_list(|l| unsafe {
        let h = HWND(hwnd as _);
        if failed {
            let _ = l.SetProgressState(h, TBPF_ERROR);
            let _ = l.SetProgressValue(h, 1000, 1000);
        } else {
            let _ = l.SetProgressState(h, TBPF_NOPROGRESS);
        }
    });
}

/// Flashes the taskbar button until the window is brought forward (no-op if it already is).
pub fn flash_until_seen(hwnd: isize) {
    unsafe {
        let h = HWND(hwnd as _);
        if GetForegroundWindow() == h {
            return;
        }
        let info = FLASHWINFO {
            cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
            hwnd: h,
            dwFlags: FLASHW_TRAY | FLASHW_TIMERNOFG,
            uCount: u32::MAX,
            dwTimeout: 0,
        };
        let _ = FlashWindowEx(&info);
    }
}

#[allow(dead_code)]
pub fn stop_flash(hwnd: isize) {
    unsafe {
        let info = FLASHWINFO { cbSize: std::mem::size_of::<FLASHWINFO>() as u32, hwnd: HWND(hwnd as _), dwFlags: FLASHW_STOP, uCount: 0, dwTimeout: 0 };
        let _ = FlashWindowEx(&info);
    }
}
