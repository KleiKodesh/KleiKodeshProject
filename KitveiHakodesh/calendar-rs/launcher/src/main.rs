//! kleikodesh-calendar.exe: carries the icon, version and manifest, and runs the calendar window
//! from kleikodesh_calendar.dll - in the install root (the folder above Calendar\, shared with the
//! service) or beside the exe. No crates: plain kernel32/user32 calls keep it small.

#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
fn main() {
    use std::os::windows::ffi::OsStrExt;
    type Run = unsafe extern "C" fn();
    unsafe extern "system" {
        fn LoadLibraryW(name: *const u16) -> *mut core::ffi::c_void;
        fn GetProcAddress(lib: *mut core::ffi::c_void, name: *const u8) -> Option<Run>;
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(hwnd: *mut core::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    const DLL: &str = "kleikodesh_calendar.dll";
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
    let exe = std::env::current_exe().unwrap_or_default();
    let dir = exe.parent().map(|d| d.to_path_buf()).unwrap_or_default();
    let run = [dir.parent().map(|p| p.join(DLL)), Some(dir.join(DLL))]
        .into_iter()
        .flatten()
        .filter(|p| p.is_file())
        .find_map(|p| unsafe {
            let h = LoadLibraryW(wide(p.as_os_str()).as_ptr());
            if h.is_null() { None } else { GetProcAddress(h, c"kk_calendar_run".as_ptr().cast()) }
        });
    match run {
        Some(run) => unsafe { run() },
        None => {
            let text = wide(format!("{DLL} חסר ליד התוכנה. התקן את לוח השנה מחדש.").as_ref());
            let caption = wide("לוח שנה".as_ref());
            // MB_ICONERROR | MB_RIGHT | MB_RTLREADING
            unsafe { MessageBoxW(core::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), 0x10 | 0x80000 | 0x100000) };
        }
    }
}

/// The window is Windows-only.
#[cfg(not(windows))]
fn main() {
    eprintln!("The calendar runs on Windows.");
}
