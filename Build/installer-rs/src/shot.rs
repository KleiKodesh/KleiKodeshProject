//! `--shot <folder>`: screenshots of every screen (GitHub Actions, installer-ui.yml). The window
//! is copied from the screen (PrintWindow mirrors right-to-left windows) into a 32-bit BMP.

use std::path::{Path, PathBuf};

use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject, UpdateWindow, BITMAPINFO, BITMAPINFOHEADER,
    CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;

/// The folder after `--shot`, if given.
pub fn folder() -> Option<PathBuf> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == "--shot").and_then(|i| args.get(i + 1)).map(PathBuf::from)
}

/// The visible window (frame and title bar, without the invisible resize borders) as a BMP.
pub fn capture(hwnd: isize, path: &Path) {
    let hwnd = HWND(hwnd as *mut _);
    unsafe {
        let mut r = RECT::default();
        if DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut RECT as *mut _, std::mem::size_of::<RECT>() as u32).is_err() {
            let _ = GetWindowRect(hwnd, &mut r);
        }
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        if w <= 0 || h <= 0 {
            return;
        }
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(screen);
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        let Ok(bmp) = CreateDIBSection(mem, &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(mem);
            ReleaseDC(None, screen);
            return;
        };
        let old = SelectObject(mem, bmp);
        let _ = UpdateWindow(hwnd);
        let _ = BitBlt(mem, 0, 0, w, h, screen, r.left, r.top, SRCCOPY | CAPTUREBLT);
        let pixels = std::slice::from_raw_parts(bits as *const u8, (w * h * 4) as usize);
        let mut file = Vec::with_capacity(54 + pixels.len());
        file.extend_from_slice(b"BM");
        file.extend_from_slice(&(54 + pixels.len() as u32).to_le_bytes());
        file.extend_from_slice(&[0, 0, 0, 0]);
        file.extend_from_slice(&54u32.to_le_bytes());
        file.extend_from_slice(&40u32.to_le_bytes());
        file.extend_from_slice(&w.to_le_bytes());
        file.extend_from_slice(&(-h).to_le_bytes());
        file.extend_from_slice(&1u16.to_le_bytes());
        file.extend_from_slice(&32u16.to_le_bytes());
        file.extend_from_slice(&[0; 24]);
        file.extend_from_slice(pixels);
        let _ = std::fs::write(path, file);
        SelectObject(mem, old);
        let _ = DeleteObject(bmp);
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
    }
}

/// The screens shot, in order, each in Hebrew and English, light and dark.
pub const SCENES: [&str; 25] = [
    "welcome",
    "no-word",
    "progress",
    "progress-close",
    "progress-hidden-word",
    "progress-dotnet",
    "progress-vsto",
    "library",
    "library-found",
    "library-started",
    "library-offline",
    "options",
    "sites",
    "done",
    "done-webview2",
    "done-failed",
    "update-minor",
    "update-major",
    "whats-new",
    "clean-indexes",
    "manage",
    "parts",
    "remove",
    "remove-data",
    "remove-old-windows",
];

/// The look of shot `i`: (scene, english, dark).
pub fn variant(i: usize) -> Option<(&'static str, bool, bool)> {
    let per = SCENES.len();
    let v = i / per;
    (v < 4).then(|| (SCENES[i % per], v >= 2, v % 2 == 1))
}

/// The file of a shot: `<lang>-<theme>-<scene>.bmp`.
pub fn file(dir: &Path, scene: &str, english: bool, dark: bool) -> PathBuf {
    dir.join(format!("{}-{}-{scene}.bmp", if english { "en" } else { "he" }, if dark { "dark" } else { "light" }))
}
