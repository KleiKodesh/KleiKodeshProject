//! Downloading a file with Windows' own URL Monikers (no HTTP library needed).

use std::path::Path;

use windows::core::HSTRING;
use windows::Win32::System::Com::Urlmon::{URLDownloadToFileW, URLOpenBlockingStreamW};

pub fn to_file(url: &str, destination: &Path) -> windows::core::Result<()> {
    if let Some(dir) = destination.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    unsafe { URLDownloadToFileW(None, &HSTRING::from(url), &HSTRING::from(destination.as_os_str()), 0, None) }
}

/// A small text file, kept in memory. None: not there, or no connection.
pub fn text(url: &str) -> Option<String> {
    const LIMIT: usize = 16 * 1024 * 1024;
    let stream = unsafe {
        let mut stream = None;
        URLOpenBlockingStreamW(None, &HSTRING::from(url), &mut stream, 0, None).ok()?;
        stream?
    };
    let mut bytes = Vec::new();
    let mut part = vec![0u8; 64 * 1024];
    loop {
        let mut read = 0u32;
        unsafe { stream.Read(part.as_mut_ptr() as *mut _, part.len() as u32, Some(&mut read)) }.ok().ok()?;
        if read == 0 {
            return String::from_utf8(bytes).ok();
        }
        bytes.extend_from_slice(&part[..read as usize]);
        if bytes.len() > LIMIT {
            return None;
        }
    }
}
