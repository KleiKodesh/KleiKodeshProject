//! The Win32 window: painting, mouse and keyboard, light and dark, and the message loop.

use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{BOOL, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CAPTION_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, EndPaint, ScreenToClient, SelectObject, SetLayout, DC_LAYOUT, HDC,
    PAINTSTRUCT, SRCCOPY,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::*;

use super::actions::act;
use super::engine::{Job, WM_ENGINE};
use super::gfx::{self, Canvas, Fonts, R};
use super::layout::Frame;
use super::{pages, scenes, with_app, Act, App, Choices, Context, Download, DownloadSize, Outcome, Page, Row, APP, SIZE};
use crate::i18n::Text;
use crate::install::addin_settings::AddinSettings;
use crate::install::{self, Action, Options};
use crate::products::{Product, ALL};
use crate::system::registry;

const TIMER_ANIM: usize = 2;
pub const TIMER_COPIED: usize = 3;
const TIMER_SHOT: usize = 4;
const WM_MOUSELEAVE: u32 = 0x2A3;

fn loword(v: usize) -> i32 {
    (v & 0xffff) as i16 as i32
}

fn hiword(v: usize) -> i32 {
    ((v >> 16) & 0xffff) as i16 as i32
}

/// Windows's own setting for programs: dark, or light (also where the setting does not exist).
fn windows_is_dark() -> bool {
    registry::hkcu_real_dword(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme") == Some(0)
}

impl Act {
    /// Ticked with Space; everything else takes Enter too.
    fn ticks(self) -> bool {
        use Act::*;
        matches!(self, Product(_) | DeleteKitveiFiles | CleanInstall | CleanIndex(_) | External(_) | DesktopShortcut | OpenWith | Macros | Site(_) | AllSites)
    }
}

impl App {
    pub(super) fn set_title(&self) {
        let t = format!("{}{}", Text::new("התקנת פרוייקט כלי קודש ", "Klei Kodesh Project Setup ").get(self.en), install::VERSION);
        unsafe {
            let _ = SetWindowTextW(self.hwnd, &HSTRING::from(t));
            // The title bar follows the language: mirrored (right to left) in Hebrew.
            let ex = GetWindowLongPtrW(self.hwnd, GWL_EXSTYLE);
            let rtl = WS_EX_LAYOUTRTL.0 as isize;
            let want = if self.en { ex & !rtl } else { ex | rtl };
            if want != ex {
                SetWindowLongPtrW(self.hwnd, GWL_EXSTYLE, want);
                let flags = SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
                let _ = SetWindowPos(self.hwnd, None, 0, 0, 0, 0, flags);
                self.invalidate();
            }
        }
    }

    pub(super) fn set_dark(&mut self, dark: bool) {
        self.theme = gfx::theme(dark);
        let on = BOOL::from(dark);
        unsafe {
            // Dark: Windows 10 2004 and later. The title bar in the cards' colour: Windows 11.
            let _ = DwmSetWindowAttribute(self.hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &on as *const BOOL as *const _, 4);
            let _ = DwmSetWindowAttribute(self.hwnd, DWMWA_CAPTION_COLOR, &self.theme.card as *const u32 as *const _, 4);
        }
        self.invalidate();
    }

    /// A client x of the window as the page's own left-to-right x: the window is mirrored in
    /// Hebrew only for its title bar (the flip is its own inverse).
    fn unmirror(&self, x: i32) -> i32 {
        if self.en {
            return x;
        }
        let mut rc = RECT::default();
        let _ = unsafe { GetClientRect(self.hwnd, &mut rc) };
        rc.right - x
    }

    /// Logical client coordinates of a mouse message.
    fn point(&self, lp: LPARAM) -> (f32, f32) {
        (self.unmirror(loword(lp.0 as usize)) as f32 / self.s, hiword(lp.0 as usize) as f32 / self.s)
    }

    fn hit(&self, x: f32, y: f32) -> Option<Act> {
        self.frame.hits.iter().rev().find(|(r, _)| r.contains(x, y)).map(|(_, a)| *a)
    }

    /// What Tab goes through: the page from its start (also what is scrolled out of sight), then the bottom row's buttons.
    fn tab_order(&self) -> Vec<Act> {
        let bar = |a: &Act| matches!(a, Act::ToggleLang | Act::ToggleTheme);
        let mut order: Vec<Act> = Vec::new();
        for (_, a, _) in &self.frame.stops {
            if *a != Act::CopyEmail && !order.contains(a) {
                order.push(*a);
            }
        }
        order.sort_by_key(bar);
        order
    }

    /// Scrolls until the whole of what has the focus is seen.
    fn show_focus(&mut self) {
        let Some(&(r, _, Some(id))) = self.frame.stops.iter().find(|(_, a, _)| Some(*a) == self.focus) else { return };
        let Some(sc) = self.frame.scrolls.get(id).copied() else { return };
        const ROOM: f32 = 8.0;
        let (above, below) = (sc.view.y + ROOM - r.y, r.bottom() + ROOM - sc.view.bottom());
        if above > 0.0 {
            self.scroll_to(id, sc.offset - above);
        } else if below > 0.0 {
            self.scroll_to(id, sc.offset + below);
        }
    }

    fn scroll_to(&mut self, id: usize, offset: f32) {
        let Some(sc) = self.frame.scrolls.get(id) else { return };
        if self.scroll.len() <= id {
            self.scroll.resize(id + 1, 0.0);
        }
        self.scroll[id] = offset.clamp(0.0, sc.maximum);
        self.invalidate();
    }

    /// The arrows, Page Up and Page Down, Home and End move the page's list.
    fn scroll_key(&mut self, key: usize) {
        let Some(sc) = self.frame.scrolls.first().copied() else { return };
        let to = match key {
            0x26 => sc.offset - 40.0,
            0x28 => sc.offset + 40.0,
            0x21 => sc.offset - sc.view.h,
            0x22 => sc.offset + sc.view.h,
            0x24 => 0.0,
            _ => sc.maximum,
        };
        self.scroll_to(0, to);
    }

    /// What Space or Enter does now: the control with the focus, or for Enter the page's default button.
    fn key_act(&self, enter: bool) -> Option<Act> {
        let focused = self.focus.filter(|f| self.frame.stops.iter().any(|(_, a, _)| a == f));
        if enter {
            focused.filter(|a| !a.ticks()).or(self.frame.default)
        } else {
            focused
        }
    }

    /// Escape: no to the engine's question, or back to the page before.
    fn escape(&self) -> Option<Act> {
        if self.page == Page::Progress {
            return self.question.is_some().then_some(Act::Answer(false));
        }
        (!self.trail.is_empty()).then_some(Act::Back)
    }

    /// While the engine changes the installation the window cannot be closed (its X is greyed, as in Inno Setup).
    pub(super) fn may_close(&self) -> bool {
        !self.running || self.action == Action::SaveOptions
    }

    pub(super) fn show_may_close(&self) {
        let grey = if self.may_close() { MF_ENABLED } else { MF_GRAYED };
        unsafe {
            let _ = EnableMenuItem(GetSystemMenu(self.hwnd, false), SC_CLOSE, MF_BYCOMMAND | grey);
        }
    }

    fn paint(&mut self, hdc: HDC) {
        let first = self.frame.hits.is_empty();
        self.hot = self.hit(self.mouse.0, self.mouse.1);
        let mut rc = RECT::default();
        unsafe {
            let _ = GetClientRect(self.hwnd, &mut rc);
            let (w, h) = (rc.right.max(1), rc.bottom.max(1));
            let mem = CreateCompatibleDC(hdc);
            let bmp = CreateCompatibleBitmap(hdc, w, h);
            let old = SelectObject(mem, bmp);
            let mut fonts = std::mem::take(&mut self.fonts);
            let mut frame = Frame::default();
            {
                let mut c = Canvas { dc: mem, s: self.s, fonts: &mut fonts, clip: R::new(0.0, 0.0, w as f32 / self.s, h as f32 / self.s) };
                pages::paint(self, &mut c, &mut frame);
            }
            self.fonts = fonts;
            self.frame = frame;
            let _ = BitBlt(hdc, 0, 0, w, h, mem, 0, 0, SRCCOPY);
            SelectObject(mem, old);
            let _ = DeleteObject(bmp);
            let _ = DeleteDC(mem);
        }
        // Another page came under the mouse, or its list moved.
        if self.hot != self.hit(self.mouse.0, self.mouse.1) {
            self.invalidate();
        }
        // --shot notes how long the window took to show its first screen (perf.txt).
        if first {
            if let (Some(shots), Some(start)) = (&self.shot, STARTED.get()) {
                let _ =
                    std::fs::write(shots.dir.join("perf.txt"), format!("first screen painted {} ms after the window started\n", start.elapsed().as_millis()));
            }
        }
    }

    /// Steps the progress bar; false when it is still.
    fn animating(&mut self) -> bool {
        if (self.bar - self.progress).abs() <= 0.001 {
            return false;
        }
        let step = (self.progress - self.bar) * 0.35;
        self.bar = if step.abs() < 0.002 { self.progress } else { self.bar + step };
        true
    }

    pub(super) fn start_anim(&self) {
        unsafe {
            SetTimer(self.hwnd, TIMER_ANIM, 16, None);
        }
    }
}

extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                // Mirrored only for the RTL title bar; the page lays itself out.
                SetLayout(hdc, DC_LAYOUT(0));
                with_app(|app| app.paint(hdc));
                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            }
            WM_ERASEBKGND => LRESULT(1),
            // Windows turned light or dark: followed, until the user chooses here.
            WM_SETTINGCHANGE => {
                with_app(|app| {
                    let dark = windows_is_dark();
                    if !app.theme_chosen && app.shot.is_none() && app.theme.dark != dark {
                        app.set_dark(dark);
                    }
                });
                DefWindowProcW(hwnd, msg, wp, lp)
            }
            WM_MOUSEMOVE => {
                with_app(|app| {
                    let p = app.point(lp);
                    if let Some((id, y0, off0)) = app.drag {
                        if let Some(sc) = app.frame.scrolls.get(id).copied() {
                            let track = sc.view.h - 32.0;
                            let thumb = (16f32.min(sc.view.h)).max(track * sc.view.h / (sc.maximum + sc.view.h));
                            let per = if track - thumb > 0.0 { sc.maximum / (track - thumb) } else { 0.0 };
                            if app.scroll.len() <= id {
                                app.scroll.resize(id + 1, 0.0);
                            }
                            app.scroll[id] = (off0 + (p.1 - y0) * per).clamp(0.0, sc.maximum);
                        }
                    }
                    app.mouse = p;
                    app.invalidate();
                });
                let mut t = TRACKMOUSEEVENT { cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0 };
                let _ = TrackMouseEvent(&mut t);
                LRESULT(0)
            }
            WM_MOUSELEAVE => {
                with_app(|app| {
                    if app.drag.is_none() {
                        app.mouse = (-1.0, -1.0);
                        app.invalidate();
                    }
                });
                LRESULT(0)
            }
            WM_LBUTTONDOWN => {
                with_app(|app| {
                    let p = app.point(lp);
                    app.mouse = p;
                    app.pressed = app.hit(p.0, p.1);
                    if let Some(Act::ScrollBar(id)) = app.pressed {
                        if let Some(sc) = app.frame.scrolls.get(id).copied() {
                            // The arrows step 10 px; elsewhere the bar drags the thumb.
                            let step = if p.1 < sc.view.y + 16.0 {
                                Some(-10.0)
                            } else if p.1 > sc.view.bottom() - 16.0 {
                                Some(10.0)
                            } else {
                                None
                            };
                            if app.scroll.len() <= id {
                                app.scroll.resize(id + 1, 0.0);
                            }
                            match step {
                                Some(d) => app.scroll[id] = (app.scroll[id] + d).clamp(0.0, sc.maximum),
                                None => app.drag = Some((id, p.1, app.scroll[id])),
                            }
                        }
                    }
                    app.invalidate();
                });
                SetCapture(hwnd);
                LRESULT(0)
            }
            WM_LBUTTONUP => {
                let _ = ReleaseCapture();
                let clicked = with_app(|app| {
                    let p = app.point(lp);
                    let pressed = app.pressed.take();
                    app.drag = None;
                    app.invalidate();
                    pressed.filter(|a| app.hit(p.0, p.1) == Some(*a) && !matches!(a, Act::ScrollBar(_)))
                })
                .flatten();
                if let Some(a) = clicked {
                    act(a);
                }
                LRESULT(0)
            }
            WM_MOUSEWHEEL => {
                let delta = hiword(wp.0) as f32 / 120.0;
                let mut p = POINT { x: loword(lp.0 as usize), y: hiword(lp.0 as usize) };
                let _ = ScreenToClient(hwnd, &mut p);
                with_app(|app| {
                    let (x, y) = (app.unmirror(p.x) as f32 / app.s, p.y as f32 / app.s);
                    // The innermost view under the mouse (listed outer first).
                    let found = app.frame.scrolls.iter().enumerate().rev().find(|(_, s)| s.maximum > 0.0 && s.view.contains(x, y)).map(|(i, s)| (i, *s));
                    if let Some((id, sc)) = found {
                        if app.scroll.len() <= id {
                            app.scroll.resize(id + 1, 0.0);
                        }
                        // A wheel notch is 60 px.
                        app.scroll[id] = (app.scroll[id] - delta * 60.0).clamp(0.0, sc.maximum);
                        app.invalidate();
                    }
                });
                LRESULT(0)
            }
            WM_KEYDOWN => {
                const VK_TAB: usize = 0x09;
                const VK_SPACE: usize = 0x20;
                const VK_RETURN: usize = 0x0D;
                const VK_ESCAPE: usize = 0x1B;
                // A key held down does not press again on the page that opens.
                let held = lp.0 & (1 << 30) != 0;
                match wp.0 {
                    VK_TAB => {
                        with_app(|app| {
                            let order = app.tab_order();
                            if order.is_empty() {
                                return;
                            }
                            let back = GetKeyState(VK_SHIFT.0 as i32) < 0;
                            let at = app.focus.and_then(|f| order.iter().position(|a| *a == f));
                            let next = match (at, back) {
                                (None, false) => 0,
                                (None, true) => order.len() - 1,
                                (Some(i), false) => (i + 1) % order.len(),
                                (Some(i), true) => (i + order.len() - 1) % order.len(),
                            };
                            app.focus = Some(order[next]);
                            app.show_focus();
                            app.invalidate();
                        });
                    }
                    VK_SPACE | VK_RETURN | VK_ESCAPE if !held => {
                        let chosen = with_app(|app| if wp.0 == VK_ESCAPE { app.escape() } else { app.key_act(wp.0 == VK_RETURN) });
                        if let Some(Some(a)) = chosen {
                            act(a);
                        }
                    }
                    // Page Up, Page Down, End, Home; the arrows up and down.
                    0x21..=0x24 | 0x26 | 0x28 => {
                        with_app(|app| app.scroll_key(wp.0));
                    }
                    _ => {}
                }
                LRESULT(0)
            }
            WM_TIMER => {
                match wp.0 {
                    TIMER_ANIM => {
                        let busy = with_app(|app| {
                            let busy = app.animating();
                            app.invalidate();
                            busy
                        });
                        if busy != Some(true) {
                            let _ = KillTimer(hwnd, TIMER_ANIM);
                        }
                    }
                    TIMER_COPIED => {
                        let _ = KillTimer(hwnd, TIMER_COPIED);
                        with_app(|app| {
                            app.copied = false;
                            app.invalidate();
                        });
                    }
                    TIMER_SHOT => super::scenes::step(hwnd),
                    _ => {}
                }
                LRESULT(0)
            }
            WM_ENGINE => {
                let job = Box::from_raw(lp.0 as *mut Job);
                with_app(move |app| (*job)(app));
                LRESULT(0)
            }
            WM_DPICHANGED => {
                with_app(|app| app.s = loword(wp.0) as f32 / 96.0);
                let r = &*(lp.0 as *const RECT);
                let _ = SetWindowPos(hwnd, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
                LRESULT(0)
            }
            WM_CLOSE if with_app(|app| app.may_close()) == Some(false) => LRESULT(0),
            WM_DESTROY => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wp, lp),
        }
    }
}

/// The DPI of the monitor the window is on: calls every Windows 10 has (8.1 and later);
/// GetDpiForWindow and the *ForDpi calls need 1607+, and an exe importing them does not start
/// on older builds. Per-monitor scaling itself comes from app.manifest (PerMonitorV2).
fn dpi_of(hwnd: HWND) -> u32 {
    use windows::Win32::Graphics::Gdi::{MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    let (mut x, mut y) = (96u32, 96u32);
    unsafe {
        let _ = GetDpiForMonitor(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), MDT_EFFECTIVE_DPI, &mut x, &mut y);
    }
    x.max(96)
}

const STYLE: WINDOW_STYLE = WINDOW_STYLE(WS_OVERLAPPED.0 | WS_CAPTION.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0);

static STARTED: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

/// The state the window opens with, from what is on this computer.
fn opening_state(mut ctx: Context, english: bool) -> App {
    // Previews (dev builds, or --sandbox only): KK_FAKE_INSTALLED=1 acts as if every product
    // were installed (the Manage page); KK_FAKE_UPDATE=patch|minor|major shows the update page.
    let previews = cfg!(debug_assertions) || ctx.layout.sandboxed;
    let fake = std::env::var("KK_FAKE_UPDATE").ok().filter(|_| previews);
    if previews && (std::env::var_os("KK_FAKE_INSTALLED").is_some() || fake.is_some()) {
        ctx.installed = ALL.into_iter().collect();
    }
    let word_installed = registry::hklm_exists(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Winword.exe");
    let fresh = ctx.installed.is_empty();
    let first = fresh && !ctx.uninstall_only;
    // A first install offers everything ticked. An update and Manage tick what is installed:
    // a product the user left out (Kitvei Hakodesh, say) never comes back by itself.
    let row = |product: Product| {
        let available = product != Product::WordAddin || word_installed;
        let installed = ctx.installed.contains(&product);
        Row { product, selected: available && (first || installed), installed, available }
    };
    let products = ALL.into_iter().map(row).collect();
    let updating = !ctx.uninstall_only && ((!fresh && ctx.payload.is_some()) || fake.is_some());
    let update_kind = match fake.as_deref() {
        Some("major") => 2,
        Some("minor") => 1,
        None if updating => install::state::installed_version(&ctx.layout).map_or(0, |old| install::state::update_kind(&old, install::VERSION)),
        _ => 0,
    };
    let page = if ctx.uninstall_only {
        Page::Remove
    } else if first {
        Page::Welcome
    } else if fake.is_some() || !(ctx.start_in_manage || ctx.payload.is_none()) {
        Page::Update
    } else {
        Page::Manage
    };
    let current = Options::current(&ctx.layout, english);
    // Asked for earlier (here or in the app), and on its way.
    let downloading = ctx.installed.contains(&Product::KitveiApp) && install::library_download::is_pending(&ctx.layout);
    let choices = Choices {
        desktop_shortcut: current.desktop_shortcut,
        open_with: current.open_with,
        addin: AddinSettings::load(&ctx.layout),
        // A first install marks none of the libraries as chosen.
        seforim_db: if first { String::new() } else { current.seforim_db },
    };
    App {
        hwnd: HWND::default(),
        s: 1.0,
        fonts: Fonts::default(),
        theme: gfx::theme(false),
        theme_chosen: false,
        en: english,
        page,
        trail: Vec::new(),
        first,
        updating,
        update_kind,
        products,
        delete_kitvei_files: true,
        clean_install: update_kind == 2,
        clean_indexes: Vec::new(),
        external: Vec::new(),
        saved: choices.clone(),
        pdf_preview: current.pdf_preview,
        choices,
        libraries: Vec::new(),
        library_read: None,
        download: if downloading { Download::Started } else { Download::No },
        stop_download: false,
        download_size: DownloadSize::NotAsked,
        running: false,
        action: Action::Apply,
        from_manage: false,
        outcome: Outcome::Well,
        progress: 0.0,
        bar: 0.0,
        step: Text::new("", ""),
        question: None,
        webview2_old: false,
        only_remove: ctx.uninstall_only,
        notes: Vec::new(),
        copied: false,
        mouse: (-1.0, -1.0),
        hot: None,
        pressed: None,
        focus: None,
        scroll: Vec::new(),
        frame: Frame::default(),
        drag: None,
        ctx: std::rc::Rc::new(ctx),
        answer: None,
        shot: crate::shot::folder().map(scenes::Shots::new),
    }
}

pub fn run(ctx: Context, english: bool) -> Result<(), String> {
    STARTED.get_or_init(std::time::Instant::now);
    unsafe {
        // DPI awareness (per monitor) comes from the manifest (assets/app.manifest).
        let hinstance: HINSTANCE = GetModuleHandleW(None).unwrap_or_default().into();
        let class = w!("KleiKodeshSetup");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(wndproc),
            hInstance: hinstance,
            hIcon: LoadIconW(hinstance, PCWSTR(1 as _)).unwrap_or_default(),
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            lpszClassName: class,
            ..Default::default()
        };
        RegisterClassW(&wc);

        let mut app = opening_state(ctx, english);
        app.show_notes();
        if app.only_remove {
            app.find_external_data();
        }
        if let Some(shots) = &app.shot {
            let _ = std::fs::create_dir_all(&shots.dir);
        }
        let shooting = app.shot.is_some();
        APP.with(|a| *a.borrow_mut() = Some(app));

        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class,
            w!("Klei Kodesh Setup"),
            STYLE,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            SIZE.0 as i32,
            SIZE.1 as i32,
            None,
            None,
            hinstance,
            None,
        )
        .map_err(|e| e.to_string())?;
        let dpi = dpi_of(hwnd);
        let s = dpi as f32 / 96.0;
        // The client area at this screen's scale, centred on the work area.
        let mut frame = RECT { left: 0, top: 0, right: (SIZE.0 * s).round() as i32, bottom: (SIZE.1 * s).round() as i32 };
        // The frame at the system DPI: a few pixels off on a monitor scaled otherwise; the client area is exact.
        let _ = AdjustWindowRectEx(&mut frame, STYLE, false, WINDOW_EX_STYLE::default());
        let (w, h) = (frame.right - frame.left, frame.bottom - frame.top);
        let mut work = RECT::default();
        let _ = SystemParametersInfoW(SPI_GETWORKAREA, 0, Some(&mut work as *mut RECT as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
        let x = work.left + (work.right - work.left - w) / 2;
        let y = work.top + (work.bottom - work.top - h) / 2;
        let _ = SetWindowPos(hwnd, None, x, y, w, h, SWP_NOZORDER);
        with_app(|app| {
            app.hwnd = hwnd;
            app.s = s;
            app.set_title();
            app.set_dark(windows_is_dark());
        });
        let _ = ShowWindow(hwnd, SW_SHOW);
        if shooting {
            // Each shot waits for the screen to show the scene before it is copied.
            SetTimer(hwnd, TIMER_SHOT, 200, None);
            let _ = SetForegroundWindow(hwnd);
        }

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        APP.with(|a| a.borrow_mut().take());
        Ok(())
    }
}
