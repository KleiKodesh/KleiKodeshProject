//! Finding and closing running programs (Word, the Kitvei Hakodesh app, the service).

use std::time::{Duration, Instant};

use windows::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, WPARAM};
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsHungAppWindow, IsWindowVisible, PostMessageW, WM_CLOSE};

/// Process ids whose exe name matches (case-insensitive), e.g. "WINWORD.EXE".
pub fn find(exe_name: &str) -> Vec<u32> {
    let mut pids = Vec::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return pids };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snapshot, &mut entry).is_ok();
        while ok {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
            if name.eq_ignore_ascii_case(exe_name) {
                pids.push(entry.th32ProcessID);
            }
            ok = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    pids
}

pub fn is_running(exe_name: &str) -> bool {
    !find(exe_name).is_empty()
}

/// Full exe path of a process, when we may query it.
pub fn image_path(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(handle);
        ok.then(|| String::from_utf16_lossy(&buf[..len as usize]))
    }
}

/// Asks every visible window of the process to close, like clicking X: the program
/// gets to ask about unsaved work. Waits up to `timeout` for all processes to exit.
pub fn close_gracefully(exe_name: &str, timeout: Duration) -> bool {
    for pid in find(exe_name) {
        post_close_to_windows_of(pid);
    }
    wait_until_gone(exe_name, timeout)
}

pub fn wait_until_gone(exe_name: &str, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while is_running(exe_name) {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    true
}

/// Ends a process outright: our own background processes, and a Word with no window when the user agreed.
pub fn kill(pid: u32) {
    unsafe {
        if let Ok(handle) = OpenProcess(PROCESS_TERMINATE, false, pid) {
            let _ = TerminateProcess(handle, 1);
            let _ = CloseHandle(handle);
        }
    }
}

/// Ends every copy of one of our programs, except a developer's build output (`\bin\`).
pub fn kill_all_except_build_output(exe_name: &str) {
    for pid in find(exe_name) {
        let in_build_output = image_path(pid).is_some_and(|p| p.to_lowercase().contains(r"\bin\"));
        if !in_build_output {
            kill(pid);
        }
    }
}

/// Waits until no copy of the program shows a window (the user closed or saved them).
/// False = a window is still up (e.g. a save prompt the user cancelled).
pub fn wait_until_no_visible_window(exe_name: &str, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while find(exe_name).into_iter().any(has_visible_window) {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    true
}

/// How a running program looks to the user of this session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presence {
    Window,
    /// Runs in the background: nothing on screen the user could close.
    Hidden,
    /// Another signed-in Windows user's (its windows cannot be seen from here).
    OtherSession,
}

pub fn presence(pid: u32) -> Presence {
    let session = |pid: u32| {
        let mut id = 0u32;
        unsafe { ProcessIdToSessionId(pid, &mut id) }.ok().map(|_| id)
    };
    let own = session(unsafe { GetCurrentProcessId() });
    if own.is_none() || session(pid) != own {
        Presence::OtherSession
    } else if has_visible_window(pid) || is_ghosted(pid) {
        Presence::Window
    } else {
        Presence::Hidden
    }
}

/// Ends those of `pids` that are still copies of the program with no window (looked at again right here).
pub fn end_hidden(exe_name: &str, pids: &[u32]) {
    for pid in find(exe_name) {
        if pids.contains(&pid) && presence(pid) == Presence::Hidden {
            kill(pid);
        }
    }
}

/// "Not responding": Windows shows its own "Ghost" window in place of the program's. Whether the program's own
/// window still counts as visible then was not checked, so a hung program is taken as one with a window while any
/// ghost is on screen.
fn is_ghosted(pid: u32) -> bool {
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let (pid, hung, ghost) = &mut *(lparam.0 as *mut (u32, bool, bool));
        let mut owner = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut owner));
        if owner == *pid {
            *hung |= IsHungAppWindow(hwnd).as_bool();
        } else if IsWindowVisible(hwnd).as_bool() {
            let mut class = [0u16; 16];
            let len = GetClassNameW(hwnd, &mut class) as usize;
            *ghost |= String::from_utf16_lossy(&class[..len]) == "Ghost";
        }
        BOOL(1)
    }
    let mut state = (pid, false, false);
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut state as *mut (u32, bool, bool) as isize));
    }
    state.1 && state.2
}

fn has_visible_window(pid: u32) -> bool {
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam.0 as *mut (u32, bool));
        let mut owner = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut owner));
        if owner == state.0 && IsWindowVisible(hwnd).as_bool() {
            state.1 = true;
            return BOOL(0);
        }
        BOOL(1)
    }
    let mut state = (pid, false);
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut state as *mut (u32, bool) as isize));
    }
    state.1
}

fn post_close_to_windows_of(pid: u32) {
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let mut owner = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut owner));
        if owner == lparam.0 as u32 && IsWindowVisible(hwnd).as_bool() {
            let _ = PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        BOOL(1)
    }
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(pid as isize));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::process::CommandExt;

    /// A background program (as a Word left without a window) is recognised, and ended when asked.
    #[test]
    fn a_program_without_a_window_is_hidden_and_can_be_ended() {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let name = format!("kks-hidden-{}.exe", std::process::id());
        let exe = std::env::temp_dir().join(&name);
        let ping = std::path::Path::new(&std::env::var("SystemRoot").unwrap()).join(r"System32\PING.EXE");
        std::fs::copy(ping, &exe).unwrap();
        let mut child = std::process::Command::new(&exe).args(["-n", "60", "127.0.0.1"]).creation_flags(CREATE_NO_WINDOW).spawn().unwrap();
        assert_eq!(presence(child.id()), Presence::Hidden);
        assert!(!close_gracefully(&name, Duration::from_millis(500)), "a close request does not reach it");
        end_hidden(&name, &[]);
        assert!(is_running(&name), "only the copies asked about");
        end_hidden(&name, &[child.id()]);
        let _ = child.wait();
        assert!(wait_until_gone(&name, Duration::from_secs(5)));
        let _ = std::fs::remove_file(&exe);
    }
}
