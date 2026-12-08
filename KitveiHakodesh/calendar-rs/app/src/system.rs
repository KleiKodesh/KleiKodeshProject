//! What the calendar asks of Windows: open a reading in Kitvei Hakodesh, open or show a file, pick
//! a folder.

use std::path::{Path, PathBuf};

/// Kitvei Hakodesh's exe (the installer's KITVEI_EXE).
const KITVEI_EXE: &str = "כתבי הקודש.exe";
/// Program.cs: the running app's single-instance mutex and its open-request pipe.
#[cfg_attr(not(windows), allow(dead_code))]
const MUTEX: &str = "KitveiHakodesh-SingleInstance-{4A7B2C9E-1F3D-4E8A-B6C0-D2F5A3E7B9C4}";
#[cfg_attr(not(windows), allow(dead_code))]
const PIPE: &str = r"\\.\pipe\KitveiHakodesh-OpenFile-{4A7B2C9E-1F3D-4E8A-B6C0-D2F5A3E7B9C4}";

/// The folder of this exe (where its settings file lives).
pub fn exe_dir() -> PathBuf {
    std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default()
}

/// Kitvei Hakodesh beside the calendar, or one folder up (the installed calendar is in Calendar\).
pub fn kitvei_exe() -> Option<PathBuf> {
    let dir = exe_dir();
    [dir.join(KITVEI_EXE), dir.parent().map(|p| p.join(KITVEI_EXE)).unwrap_or_default()]
        .into_iter()
        .find(|p| p.is_file())
}

/// Hands a link (or "" for a plain start) to Kitvei Hakodesh: over its pipe when it is running,
/// else through the link's registered handler, else by starting the exe with the link. Every
/// start goes through the shell (as a double-click), never a direct child process: antivirus
/// programs flagged the app when the calendar started it as its child.
pub fn open_in_app(link: &str) -> bool {
    #[cfg(windows)]
    {
        if !link.is_empty() && win::app_running() && win::send_to_pipe(link) {
            return true;
        }
        if !link.is_empty() && win::shell_open(link) {
            return true;
        }
        kitvei_exe().is_some_and(|exe| win::shell_start(&exe, link))
    }
    #[cfg(not(windows))]
    match kitvei_exe() {
        Some(exe) => {
            let mut cmd = std::process::Command::new(&exe);
            if !link.is_empty() {
                cmd.arg(link);
            }
            cmd.current_dir(exe.parent().unwrap_or(Path::new("."))).spawn().is_ok()
        }
        None => !link.is_empty() && open_path(link),
    }
}

/// Opens a file (or link) with its default program.
pub fn open_path(target: &str) -> bool {
    #[cfg(windows)]
    {
        win::shell_open(target)
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open").arg(target).spawn().is_ok()
    }
}

/// Explorer with the file selected.
pub fn show_in_folder(file: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", file.display())).spawn().is_ok()
    }
    #[cfg(not(windows))]
    {
        file.parent().is_some_and(|d| open_path(&d.to_string_lossy()))
    }
}

/// The Windows folder dialog over `owner`; None when cancelled (and off Windows).
pub fn pick_folder(owner: Option<isize>, title: &str) -> Option<String> {
    #[cfg(windows)]
    {
        win::pick_folder(owner, title)
    }
    #[cfg(not(windows))]
    {
        let _ = (owner, title);
        None
    }
}

#[cfg(windows)]
mod win {
    use std::io::Write;
    use std::time::Duration;

    use windows::Win32::Foundation::{CloseHandle, HWND};
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
    };
    use windows::Win32::System::Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE};
    use windows::Win32::UI::Shell::{
        FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, SIGDN_FILESYSPATH, ShellExecuteW,
    };
    use windows::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow, SW_SHOWNORMAL};
    use windows::core::{HSTRING, w};

    pub fn app_running() -> bool {
        match unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, &HSTRING::from(super::MUTEX)) } {
            Ok(h) => {
                let _ = unsafe { CloseHandle(h) };
                true
            }
            Err(_) => false,
        }
    }

    /// The request as Program.cs's SendOpenRequestToPipe writes it: the text, then close (the app
    /// reads to the end). Our foreground rights go to the app first, so its window may come up.
    pub fn send_to_pipe(request: &str) -> bool {
        let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
        // One listener at a time: busy while it handles another request.
        for _ in 0..40 {
            if let Ok(mut pipe) = std::fs::OpenOptions::new().write(true).open(super::PIPE) {
                return pipe.write_all(request.as_bytes()).is_ok();
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    /// Starts an exe through the shell, in its own folder, with one argument (none when empty).
    pub fn shell_start(exe: &std::path::Path, arg: &str) -> bool {
        let dir = exe.parent().map(|d| HSTRING::from(d.as_os_str())).unwrap_or_default();
        let args = (!arg.is_empty()).then(|| HSTRING::from(format!("\"{arg}\"")));
        let r = unsafe {
            ShellExecuteW(
                HWND::default(),
                w!("open"),
                &HSTRING::from(exe.as_os_str()),
                args.as_ref().map_or(windows::core::PCWSTR::null(), |a| windows::core::PCWSTR(a.as_ptr())),
                windows::core::PCWSTR(dir.as_ptr()),
                SW_SHOWNORMAL,
            )
        };
        r.0 as isize > 32
    }

    pub fn shell_open(target: &str) -> bool {
        let r =
            unsafe { ShellExecuteW(HWND::default(), w!("open"), &HSTRING::from(target), None, None, SW_SHOWNORMAL) };
        r.0 as isize > 32
    }

    pub fn pick_folder(owner: Option<isize>, title: &str) -> Option<String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
            let options = dialog.GetOptions().ok()?;
            dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM).ok()?;
            let _ = dialog.SetTitle(&HSTRING::from(title));
            dialog.Show(HWND(owner.unwrap_or(0) as *mut _)).ok()?;
            let raw = dialog.GetResult().ok()?.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
            let path = raw.to_string().ok();
            CoTaskMemFree(Some(raw.0 as *const _));
            path
        }
    }
}
