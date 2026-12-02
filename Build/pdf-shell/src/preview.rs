//! The Explorer preview pane (prevhost.exe asks for these interfaces).

use std::cell::RefCell;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use windows::core::{implement, Error, IUnknown, Interface, Result, GUID};
use windows::Win32::Foundation::{BOOL, E_FAIL, E_INVALIDARG, E_UNEXPECTED, HWND, RECT, S_FALSE};
use windows::Win32::System::Com::IStream;
use windows::Win32::System::Ole::{IObjectWithSite, IObjectWithSite_Impl, IOleWindow, IOleWindow_Impl};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetFocus, SetFocus};
use windows::Win32::UI::Shell::PropertiesSystem::{IInitializeWithStream, IInitializeWithStream_Impl};
use windows::Win32::UI::Shell::{IPreviewHandler, IPreviewHandler_Impl};
use windows::Win32::UI::WindowsAndMessaging::{DestroyWindow, MoveWindow, SetParent, MSG};

use crate::factory::LiveCount;
use crate::preview_window;
use crate::thumbnail::read_all;

#[derive(Default)]
struct State {
    parent: HWND,
    rect: RECT,
    bytes: Vec<u8>,
    window: HWND,
    stop_rendering: Option<Arc<AtomicBool>>,
    site: Option<IUnknown>,
}

#[implement(IPreviewHandler, IObjectWithSite, IOleWindow, IInitializeWithStream)]
pub struct PreviewHandler {
    state: RefCell<State>,
    _live: LiveCount,
}

impl PreviewHandler {
    pub fn new() -> Self {
        Self { state: RefCell::new(State::default()), _live: LiveCount::new() }
    }
}

fn size_of(rect: &RECT) -> (i32, i32) {
    (rect.right - rect.left, rect.bottom - rect.top)
}

fn place(window: HWND, rect: &RECT) {
    if window.0.is_null() {
        return;
    }
    let (width, height) = size_of(rect);
    let _ = unsafe { MoveWindow(window, rect.left, rect.top, width, height, true) };
}

impl IInitializeWithStream_Impl for PreviewHandler_Impl {
    fn Initialize(&self, stream: Option<&IStream>, _mode: u32) -> Result<()> {
        let stream = stream.ok_or_else(|| Error::from(E_INVALIDARG))?;
        self.state.borrow_mut().bytes = read_all(stream)?;
        Ok(())
    }
}

impl IPreviewHandler_Impl for PreviewHandler_Impl {
    fn SetWindow(&self, parent: HWND, rect: *const RECT) -> Result<()> {
        let (window, rect) = {
            let mut state = self.state.borrow_mut();
            state.parent = parent;
            state.rect = unsafe { *rect };
            (state.window, state.rect)
        };
        if !window.0.is_null() {
            let _ = unsafe { SetParent(window, parent) };
            place(window, &rect);
        }
        Ok(())
    }

    fn SetRect(&self, rect: *const RECT) -> Result<()> {
        let (window, rect) = {
            let mut state = self.state.borrow_mut();
            state.rect = unsafe { *rect };
            (state.window, state.rect)
        };
        place(window, &rect);
        Ok(())
    }

    fn DoPreview(&self) -> Result<()> {
        let (parent, rect, bytes) = {
            let mut state = self.state.borrow_mut();
            if state.bytes.is_empty() || state.parent.0.is_null() {
                return Err(E_UNEXPECTED.into());
            }
            (state.parent, state.rect, std::mem::take(&mut state.bytes))
        };
        let window = preview_window::create(parent, &rect)?;
        let stop = Arc::new(AtomicBool::new(false));
        let (width, _) = size_of(&rect);
        preview_window::start_rendering(window, bytes, width.clamp(300, 900) as u32, stop.clone());
        let mut state = self.state.borrow_mut();
        state.window = window;
        state.stop_rendering = Some(stop);
        Ok(())
    }

    fn Unload(&self) -> Result<()> {
        let (window, stop) = {
            let mut state = self.state.borrow_mut();
            state.bytes = Vec::new();
            (std::mem::take(&mut state.window), state.stop_rendering.take())
        };
        if let Some(stop) = stop {
            stop.store(true, Ordering::SeqCst);
        }
        if !window.0.is_null() {
            let _ = unsafe { DestroyWindow(window) };
        }
        Ok(())
    }

    fn SetFocus(&self) -> Result<()> {
        let window = self.state.borrow().window;
        if !window.0.is_null() {
            let _ = unsafe { SetFocus(window) };
        }
        Ok(())
    }

    fn QueryFocus(&self) -> Result<HWND> {
        Ok(unsafe { GetFocus() })
    }

    fn TranslateAccelerator(&self, _message: *const MSG) -> Result<()> {
        // S_FALSE: the key was not used here; the host handles it.
        Err(Error::from(S_FALSE))
    }
}

impl IObjectWithSite_Impl for PreviewHandler_Impl {
    fn SetSite(&self, site: Option<&IUnknown>) -> Result<()> {
        self.state.borrow_mut().site = site.cloned();
        Ok(())
    }

    fn GetSite(&self, interface: *const GUID, site: *mut *mut c_void) -> Result<()> {
        let held = self.state.borrow().site.clone();
        match held {
            Some(held) => unsafe { held.query(interface, site).ok() },
            None => Err(E_FAIL.into()),
        }
    }
}

impl IOleWindow_Impl for PreviewHandler_Impl {
    fn GetWindow(&self) -> Result<HWND> {
        Ok(self.state.borrow().window)
    }

    fn ContextSensitiveHelp(&self, _enter_help_mode: BOOL) -> Result<()> {
        Ok(())
    }
}
