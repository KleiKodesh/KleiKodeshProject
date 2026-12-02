//! The window inside the preview pane: the pages one under the other, a vertical scroll bar.
//! A background thread renders the pages and posts each one to the window as it is done,
//! so the first page shows at once.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use windows::core::{w, Result, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HMODULE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CreateCompatibleDC, CreateSolidBrush, DeleteDC, DeleteObject, DrawTextW, EndPaint, FillRect,
    InvalidateRect, SelectObject, SetBkMode, SetStretchBltMode, StretchBlt, DT_CENTER, DT_VCENTER, DT_WORDBREAK,
    HALFTONE, HBITMAP, HGDIOBJ, PAINTSTRUCT, SRCCOPY, TRANSPARENT,
};
use windows::Win32::UI::Controls::SetScrollInfo;
use windows::Win32::System::LibraryLoader::{
    GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, GetClientRect, GetScrollInfo, GetWindowLongPtrW, LoadCursorW, PostMessageW,
    RegisterClassW, SetWindowLongPtrW, SB_VERT, CS_HREDRAW, CS_VREDRAW, GWLP_USERDATA, IDC_ARROW, SB_BOTTOM, SB_LINEDOWN,
    SB_LINEUP, SB_PAGEDOWN, SB_PAGEUP, SB_THUMBPOSITION, SB_THUMBTRACK, SB_TOP, SCROLLINFO, SIF_PAGE, SIF_POS,
    SIF_RANGE, SIF_TRACKPOS, WINDOW_EX_STYLE, WM_APP, WM_DESTROY, WM_ERASEBKGND, WM_LBUTTONDOWN, WM_MOUSEWHEEL,
    WM_PAINT, WM_SIZE, WM_VSCROLL, WNDCLASSW, WS_CHILD, WS_VISIBLE, WS_VSCROLL,
};

use crate::factory::LiveCount;
use crate::pages::{self, Bitmap};
use crate::thumbnail::to_hbitmap;
use crate::worker;

/// A rendered page arrives: `lparam` is a `Box<Bitmap>`.
const WM_PAGE: u32 = WM_APP + 1;
/// The PDF could not be opened (or a password is needed).
const WM_FAILED: u32 = WM_APP + 2;
/// A preview is a glance, not the reader: only the first pages are drawn (each is a bitmap in memory).
const MAX_PAGES: u32 = 20;
const MARGIN: i32 = 12;
const LINE: i32 = 40;
const CLASS: PCWSTR = w!("KitveiPdfPreview");

struct Shown {
    bitmap: HBITMAP,
    width: i32,
    height: i32,
}

#[derive(Default)]
struct View {
    pages: Vec<Shown>,
    failed: bool,
    scroll: i32,
}

pub fn create(parent: HWND, rect: &RECT) -> Result<HWND> {
    let module = this_module();
    unsafe {
        // Registered again for every preview; "already exists" after the first is fine.
        RegisterClassW(&WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(window_proc),
            hInstance: module.into(),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            lpszClassName: CLASS,
            ..Default::default()
        });
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CLASS,
            PCWSTR::null(),
            WS_CHILD | WS_VISIBLE | WS_VSCROLL,
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
            parent,
            None,
            module,
            None,
        )?;
        SetWindowLongPtrW(window, GWLP_USERDATA, Box::into_raw(Box::new(View::default())) as isize);
        update_scroll_bar(window);
        Ok(window)
    }
}

/// The DLL's own module, so Windows drops the window class together with the DLL.
fn this_module() -> HMODULE {
    let mut module = HMODULE::default();
    let _ = unsafe {
        GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            PCWSTR(window_proc as *const u16),
            &mut module,
        )
    };
    module
}

/// Renders the pages on a thread of its own, newest page first in line, until `stop`.
pub fn start_rendering(window: HWND, bytes: Vec<u8>, width: u32, stop: Arc<AtomicBool>) {
    let target = window.0 as isize;
    // Kept until the thread is done: the DLL must not unload while this code still runs.
    let live = LiveCount::new();
    std::thread::spawn(move || {
        let _live = live;
        worker::start_winrt();
        let window = HWND(target as *mut c_void);
        let result = render_pages(window, &bytes, width, &stop);
        if result.is_err() && !stop.load(Ordering::SeqCst) {
            let _ = unsafe { PostMessageW(window, WM_FAILED, WPARAM(0), LPARAM(0)) };
        }
    });
}

fn render_pages(window: HWND, bytes: &[u8], width: u32, stop: &AtomicBool) -> Result<()> {
    let document = pages::open(bytes)?;
    for index in 0..document.PageCount()?.min(MAX_PAGES) {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        let bitmap = pages::render_wide(&document.GetPage(index)?, width)?;
        let raw = Box::into_raw(Box::new(bitmap));
        if unsafe { PostMessageW(window, WM_PAGE, WPARAM(0), LPARAM(raw as isize)) }.is_err() {
            // The window is gone: nobody will take the page.
            drop(unsafe { Box::from_raw(raw) });
            return Ok(());
        }
    }
    Ok(())
}

fn view_of(window: HWND) -> Option<&'static mut View> {
    let raw = unsafe { GetWindowLongPtrW(window, GWLP_USERDATA) } as *mut View;
    unsafe { raw.as_mut() }
}

fn client_size(window: HWND) -> (i32, i32) {
    let mut rect = RECT::default();
    let _ = unsafe { GetClientRect(window, &mut rect) };
    (rect.right, rect.bottom)
}

/// A page as drawn: as wide as the window allows, in its own proportions.
fn drawn_height(page: &Shown, client_width: i32) -> i32 {
    let width = (client_width - 2 * MARGIN).max(50);
    (page.height as i64 * width as i64 / page.width.max(1) as i64) as i32
}

fn content_height(view: &View, client_width: i32) -> i32 {
    MARGIN + view.pages.iter().map(|page| drawn_height(page, client_width) + MARGIN).sum::<i32>()
}

fn update_scroll_bar(window: HWND) {
    let Some(view) = view_of(window) else { return };
    let (width, height) = client_size(window);
    let total = content_height(view, width);
    view.scroll = view.scroll.clamp(0, (total - height).max(0));
    let info = SCROLLINFO {
        cbSize: std::mem::size_of::<SCROLLINFO>() as u32,
        fMask: SIF_RANGE | SIF_PAGE | SIF_POS,
        nMin: 0,
        nMax: total.max(1) - 1,
        nPage: height.max(0) as u32,
        nPos: view.scroll,
        nTrackPos: 0,
    };
    unsafe { SetScrollInfo(window, SB_VERT, &info, true) };
}

fn scroll_to(window: HWND, position: i32) {
    if let Some(view) = view_of(window) {
        view.scroll = position;
        update_scroll_bar(window);
        let _ = unsafe { InvalidateRect(window, None, false) };
    }
}

fn paint(window: HWND, view: &View) {
    let (width, height) = client_size(window);
    let mut paint = PAINTSTRUCT::default();
    unsafe {
        let hdc = BeginPaint(window, &mut paint);
        let background = CreateSolidBrush(COLORREF(0x00E6E6E6));
        FillRect(hdc, &paint.rcPaint, background);
        let _ = DeleteObject(background);

        if view.pages.is_empty() {
            let mut text: Vec<u16> = if view.failed {
                "Cannot preview this PDF.\r\nלא ניתן להציג תצוגה מקדימה לקובץ זה."
            } else {
                "…"
            }
            .encode_utf16()
            .collect();
            SetBkMode(hdc, TRANSPARENT);
            let mut area = RECT { left: MARGIN, top: 0, right: width - MARGIN, bottom: height };
            DrawTextW(hdc, &mut text, &mut area, DT_CENTER | DT_VCENTER | DT_WORDBREAK);
        } else {
            let memory = CreateCompatibleDC(hdc);
            SetStretchBltMode(hdc, HALFTONE);
            let drawn_width = (width - 2 * MARGIN).max(50);
            let mut top = MARGIN - view.scroll;
            for page in &view.pages {
                let drawn = drawn_height(page, width);
                if top + drawn >= paint.rcPaint.top && top <= paint.rcPaint.bottom {
                    let before = SelectObject(memory, HGDIOBJ(page.bitmap.0));
                    let _ = StretchBlt(hdc, MARGIN, top, drawn_width, drawn, memory, 0, 0, page.width, page.height, SRCCOPY);
                    SelectObject(memory, before);
                }
                top += drawn + MARGIN;
            }
            let _ = DeleteDC(memory);
        }
        let _ = EndPaint(window, &paint);
    }
}

unsafe extern "system" fn window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_PAINT => {
            if let Some(view) = view_of(window) {
                paint(window, view);
                return LRESULT(0);
            }
        }
        WM_ERASEBKGND => return LRESULT(1),
        WM_SIZE => {
            update_scroll_bar(window);
            let _ = InvalidateRect(window, None, false);
            return LRESULT(0);
        }
        WM_PAGE => {
            let bitmap = *Box::from_raw(lparam.0 as *mut Bitmap);
            if let (Some(view), Ok(handle)) = (view_of(window), to_hbitmap(&bitmap)) {
                view.pages.push(Shown { bitmap: handle, width: bitmap.width as i32, height: bitmap.height as i32 });
                update_scroll_bar(window);
                let _ = InvalidateRect(window, None, false);
            }
            return LRESULT(0);
        }
        WM_FAILED => {
            if let Some(view) = view_of(window) {
                view.failed = true;
                let _ = InvalidateRect(window, None, false);
            }
            return LRESULT(0);
        }
        WM_MOUSEWHEEL => {
            let notches = ((wparam.0 >> 16) as u16 as i16) as i32;
            if let Some(view) = view_of(window) {
                scroll_to(window, view.scroll - notches * LINE / 120 * 3);
            }
            return LRESULT(0);
        }
        WM_VSCROLL => {
            if let Some(view) = view_of(window) {
                let (_, height) = client_size(window);
                let target = match (wparam.0 & 0xffff) as i32 {
                    code if code == SB_LINEUP.0 => view.scroll - LINE,
                    code if code == SB_LINEDOWN.0 => view.scroll + LINE,
                    code if code == SB_PAGEUP.0 => view.scroll - height,
                    code if code == SB_PAGEDOWN.0 => view.scroll + height,
                    code if code == SB_TOP.0 => 0,
                    code if code == SB_BOTTOM.0 => i32::MAX / 2,
                    code if code == SB_THUMBTRACK.0 || code == SB_THUMBPOSITION.0 => {
                        let mut info = SCROLLINFO {
                            cbSize: std::mem::size_of::<SCROLLINFO>() as u32,
                            fMask: SIF_TRACKPOS,
                            ..Default::default()
                        };
                        let _ = GetScrollInfo(window, SB_VERT, &mut info);
                        info.nTrackPos
                    }
                    _ => view.scroll,
                };
                scroll_to(window, target);
            }
            return LRESULT(0);
        }
        WM_LBUTTONDOWN => {
            let _ = windows::Win32::UI::Input::KeyboardAndMouse::SetFocus(window);
        }
        WM_DESTROY => {
            let raw = GetWindowLongPtrW(window, GWLP_USERDATA) as *mut View;
            SetWindowLongPtrW(window, GWLP_USERDATA, 0);
            if !raw.is_null() {
                for page in Box::from_raw(raw).pages {
                    let _ = DeleteObject(HGDIOBJ(page.bitmap.0));
                }
            }
        }
        _ => {}
    }
    DefWindowProcW(window, message, wparam, lparam)
}
