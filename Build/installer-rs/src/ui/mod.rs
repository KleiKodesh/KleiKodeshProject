//! The window: plain Win32 with GDI drawing (no UI toolkit), so the setup exe stays small and
//! opens fast. It fills the screens from the engine's view of the machine and turns clicks into
//! engine requests. The engine runs on a worker thread and talks back through `UiReporter`,
//! which posts each change to the window's thread.
//!
//! The screens are laid out with Slint's layout rules (`layout.rs`): the window looks as the
//! Slint version did, measurement for measurement.

mod art;
mod gfx;
mod layout;
mod pages;

use std::cell::RefCell;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::Arc;

use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{BOOL, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWINDOWATTRIBUTE};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, EndPaint, InvalidateRect, ScreenToClient, SelectObject, SetLayout,
    DC_LAYOUT, PAINTSTRUCT, SRCCOPY,
};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_SHIFT};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::i18n::Text;
use crate::install::addin_settings::{AddinSettings, TOOLS};
use crate::install::{self, apps::RunningApp, Action, Options, Request};
use crate::layout::{Layout, KITVEI_EXE};
use crate::payload::Payload;
use crate::products::{Product, ALL};
use crate::release_notes::LineKind;
use crate::system::{registry, taskbar};
use gfx::{Canvas, Fonts, Theme, R};
use layout::Frame;

const MACROS_TITLE: Text = Text::new("התקן פקודות מאקרו (VBA)", "Install VBA macros");
/// The window's client size in logical pixels.
const SIZE: (f32, f32) = (640.0, 460.0);
const EMAIL: &str = "kleikodeshproject@gmail.com";

const TIMER_GALLERY: usize = 1;
const TIMER_ANIM: usize = 2;
const TIMER_COPIED: usize = 3;
const TIMER_SHOT: usize = 4;
const WM_ENGINE: u32 = WM_APP + 1;
const WM_MOUSELEAVE: u32 = 0x2A3;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Page {
    Welcome,
    Options,
    AddinOptions,
    WhatsNew,
    Progress,
    Done,
    Manage,
    /// Before a clean install: which folder indexes to delete too.
    CleanIndexes,
}

/// Everything clickable.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Act {
    ToggleTheme,
    ToggleLang,
    CopyEmail,
    Product(usize),
    Calendar,
    DeleteKitveiFiles,
    /// Uninstall: delete this data folder outside the install folder (index in `external`).
    External(usize),
    CleanInstall,
    /// Clean install: delete this kind of folder index too (index in `clean_indexes`).
    CleanIndex(usize),
    CleanContinue,
    CleanCancel,
    Install,
    /// Opens the install options; returns to the given page.
    Options(Page),
    AddinOptions(Page),
    WhatsNew(Page),
    OptionsOk,
    OptionsCancel,
    DesktopShortcut,
    FileAssociations,
    PdfPreview,
    PickDb,
    Tool(usize),
    Site(usize),
    Macros,
    AddinOk,
    AddinCancel,
    WhatsNewBack,
    CloseApps(bool),
    Launch(usize),
    Quit,
    BackToManage,
    Change,
    Repair,
    Remove,
    /// Failure screen: runs the last request again.
    Retry,
    /// Failure screen: opens the setup log.
    OpenLog,
    /// Last screen, WebView2 missing or too old: downloads Microsoft's setup (true: the full one, for a computer without internet).
    WebView2(bool),
    /// A scroll bar (by scroll view id): dragging its thumb.
    ScrollBar(usize),
}

impl Act {
    /// Buttons and checkboxes: reachable with Tab, and they show a focus ring.
    fn focusable(self) -> bool {
        !matches!(self, Act::CopyEmail | Act::ScrollBar(_) | Act::Launch(_) | Act::ToggleTheme | Act::ToggleLang)
    }
}

/// One product line (the products list, and the tiles on the last screen).
#[derive(Clone, Default)]
pub struct Row {
    pub id: &'static str,
    pub title: String,
    pub description: String,
    pub size: String,
    pub note: String,
    pub selected: bool,
    pub installed: bool,
    pub available: bool,
}

/// One on/off line (ribbon tools, websites).
#[derive(Clone)]
pub struct Choice {
    pub title: String,
    pub on: bool,
}

pub struct Context {
    pub layout: Layout,
    pub payload: Option<Arc<Payload>>,
    pub installed: HashSet<Product>,
    pub start_in_manage: bool,
    /// Windows older than 10: open on the Manage screen, whose Uninstall is the only action that works there.
    pub uninstall_only: bool,
}

/// The window's state: what the Slint version kept in its `Installer` global, plus the mouse,
/// focus, animations and scroll positions.
pub struct App {
    hwnd: HWND,
    s: f32,
    fonts: Fonts,
    pub theme: Theme,
    pub en: bool,
    pub page: Page,
    pub version: String,
    pub updating: bool,
    pub update_kind: i32,
    pub products: Vec<Row>,
    pub launchables: Vec<Row>,
    pub summary: String,
    pub any_selected: bool,
    pub kitvei_selected: bool,
    pub kitvei_installed: bool,
    pub delete_kitvei_files: bool,
    pub calendar_selected: bool,
    pub calendar_installed: bool,
    pub apps_selected: bool,
    pub addin_selected: bool,
    pub has_changes: bool,
    pub desktop_shortcut: bool,
    pub file_associations: bool,
    pub pdf_preview: bool,
    pub installed_desktop_shortcut: bool,
    pub installed_file_associations: bool,
    pub installed_pdf_preview: bool,
    pub seforim_db: String,
    pub installed_seforim_db: String,
    pub options_back: Page,
    /// The options as they were when the options screen opened (Cancel puts them back).
    opened: (bool, bool, bool, String),
    pub clean_install: bool,
    addin_saved: AddinSettings,
    pub tools: Vec<Choice>,
    pub websites: Vec<Choice>,
    pub macros: Choice,
    pub websites_tool_on: bool,
    pub addin_options_back: Page,
    /// The engine's progress (0..1), and the bar as drawn (it follows in 150 ms).
    pub progress: f32,
    pub bar: f32,
    pub progress_title: String,
    pub step_text: String,
    pub apps_to_close: String,
    /// The engine asks whether to end a Word that has no window.
    pub hidden_word: bool,
    pub notes: Vec<(LineKind, String)>,
    pub has_notes: bool,
    pub whats_new_back: Page,
    pub failed: bool,
    /// The last run (its action, and whether it started from the Manage screen), for Try again.
    pub last_run: Option<(Action, bool)>,
    pub back_to_manage: bool,
    pub done_title: String,
    pub done_text: String,
    /// The install is done, but WebView2 is missing or too old and could not be updated (no internet).
    pub webview2_old: bool,
    /// Windows older than 10 (`Context::uninstall_only`; a screenshot scene sets it too): the Manage screen
    /// lists what is installed and offers only Remove.
    pub only_remove: bool,
    pub confirm_uninstall: bool,
    /// Data outside the install folder, and whether uninstall deletes it (asked on confirm).
    pub external: Vec<(install::state::ExternalData, bool)>,
    /// The folder indexes found when a clean install starts, and whether it deletes them.
    pub clean_indexes: Vec<(install::state::FolderIndexes, bool)>,
    pub clean_indexes_back: Page,
    /// Gallery position per card (add-in, Kitvei Hakodesh, tutor) and when it last moved.
    pub gallery: [usize; 3],
    pub gallery_moved: std::time::Instant,
    pub animate: bool,
    pub copied: bool,
    pub mouse: (f32, f32),
    pub pressed: Option<Act>,
    pub focus: Option<Act>,
    scroll: Vec<f32>,
    frame: Frame,
    /// Dragging a scroll thumb: (view id, mouse y, offset) at the press.
    drag: Option<(usize, f32, f32)>,
    ctx: std::rc::Rc<Context>,
    answer: Option<mpsc::Sender<bool>>,
    shot: Option<(PathBuf, usize, Option<PathBuf>)>,
}

thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
}

/// Runs `f` on the window's state; `None` while it is borrowed (a nested message).
fn with_app<R>(f: impl FnOnce(&mut App) -> R) -> Option<R> {
    APP.with(|a| a.try_borrow_mut().ok().and_then(|mut a| a.as_mut().map(f)))
}

fn loword(v: usize) -> i32 {
    (v & 0xffff) as i16 as i32
}

fn hiword(v: usize) -> i32 {
    ((v >> 16) & 0xffff) as i16 as i32
}

/// The title bar in the installer's theme (Windows 10 2004 and later).
fn dark_title(hwnd: HWND, dark: bool) {
    let on = BOOL::from(dark);
    unsafe {
        let _ = DwmSetWindowAttribute(hwnd, DWMWINDOWATTRIBUTE(20), &on as *const BOOL as *const _, std::mem::size_of::<BOOL>() as u32);
    }
}

impl App {
    fn invalidate(&self) {
        unsafe {
            let _ = InvalidateRect(self.hwnd, None, false);
        }
    }

    fn set_title(&self) {
        let t = format!("{}{}", Text::new("התקנת כלי קודש ", "Klei Kodesh Setup ").get(self.en), self.version);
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
                let _ = InvalidateRect(self.hwnd, None, false);
            }
        }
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

    fn set_dark(&mut self, dark: bool) {
        self.theme = gfx::theme(dark);
        dark_title(self.hwnd, dark);
        self.invalidate();
    }

    fn set_page(&mut self, page: Page) {
        if page == Page::Options && self.page != Page::Options {
            self.opened = (self.desktop_shortcut, self.file_associations, self.pdf_preview, self.seforim_db.clone());
        }
        if page != self.page {
            // The screens are made anew each time: galleries start over, lists at the top.
            if page == Page::Welcome {
                self.gallery = [0; 3];
                self.gallery_moved = std::time::Instant::now();
            }
            self.scroll.clear();
            self.pressed = None;
            self.focus = None;
        }
        self.page = page;
        self.invalidate();
    }

    fn handle(&self) -> isize {
        self.hwnd.0 as isize
    }

    /// The saved add-in options back on screen.
    fn show_saved_addin(&mut self) {
        let saved = &self.addin_saved;
        self.tools = TOOLS.iter().zip(&saved.tools_visible).map(|((_, name), on)| Choice { title: name.get(self.en).into(), on: *on }).collect();
        self.macros = Choice { title: MACROS_TITLE.get(self.en).into(), on: saved.macros };
        self.websites = saved.sites.iter().map(|s| Choice { title: s.name.clone(), on: s.visible }).collect();
        self.show_websites_if_tool_on();
    }

    fn retitle_addin(&mut self) {
        self.macros.title = MACROS_TITLE.get(self.en).into();
        for (row, (_, name)) in self.tools.iter_mut().zip(TOOLS.iter()) {
            row.title = name.get(self.en).into();
        }
    }

    /// The add-in options as on screen.
    fn edited_addin(&self) -> AddinSettings {
        let mut settings = self.addin_saved.clone();
        settings.tools_visible = self.tools.iter().map(|c| c.on).collect();
        settings.macros = self.macros.on;
        for (site, choice) in settings.sites.iter_mut().zip(self.websites.iter()) {
            site.visible = choice.on;
        }
        settings
    }

    /// The site list is only offered while the Websites tool is on the ribbon.
    fn show_websites_if_tool_on(&mut self) {
        let index = TOOLS.iter().position(|(id, _)| *id == "WebSites").unwrap_or(usize::MAX);
        self.websites_tool_on = self.tools.get(index).is_some_and(|row| row.on);
    }

    fn show_notes(&mut self) {
        self.notes = crate::release_notes::lines(self.en).into_iter().map(|l| (l.kind, l.text)).collect();
    }

    /// Refill every language-dependent text, keeping the selection.
    fn retranslate(&mut self) {
        let en = self.en;
        for row in self.products.iter_mut() {
            if let Some(p) = Product::from_id(row.id) {
                row.title = p.title().get(en).into();
                row.description = p.description().get(en).into();
                row.size = p.size().get(en).into();
                row.note = p.unavailable_note().get(en).into();
            }
        }
        for row in self.launchables.iter_mut() {
            if let Some(p) = Product::from_id(row.id) {
                row.title = p.title().get(en).into();
            }
        }
        self.refresh();
    }

    /// Recompute everything derived from the selection.
    fn refresh(&mut self) {
        let en = self.en;
        let chosen: Vec<&Row> = self.products.iter().filter(|p| p.selected).collect();
        self.summary = if chosen.is_empty() {
            Text::new("לא נבחר דבר להתקנה", "Nothing selected").get(en).to_string()
        } else {
            let names: Vec<&str> = chosen.iter().map(|p| p.title.as_str()).collect();
            format!("{}{}", Text::new("יותקנו: ", "Will install: ").get(en), names.join(" · "))
        };
        self.any_selected = !chosen.is_empty();
        self.kitvei_selected = chosen.iter().any(|p| p.id == Product::KitveiApp.id());
        self.apps_selected = chosen.iter().any(|p| p.id != Product::WordAddin.id());
        self.addin_selected = chosen.iter().any(|p| p.id == Product::WordAddin.id());
        self.kitvei_installed = self.products.iter().any(|p| p.id == Product::KitveiApp.id() && p.installed);
        self.has_changes = self.products.iter().any(|p| p.selected != p.installed) || self.calendar_selected != self.calendar_installed;
        self.invalidate();
    }

    /// Products or install options differ from what is installed (Modify's "Change").
    pub fn can_change(&self) -> bool {
        self.has_changes
            || self.desktop_shortcut != self.installed_desktop_shortcut
            || self.file_associations != self.installed_file_associations
            || self.pdf_preview != self.installed_pdf_preview
            || self.seforim_db != self.installed_seforim_db
    }

    /// Logical client coordinates of a mouse message.
    fn point(&self, lp: LPARAM) -> (f32, f32) {
        (self.unmirror(loword(lp.0 as usize)) as f32 / self.s, hiword(lp.0 as usize) as f32 / self.s)
    }

    fn hit(&self, x: f32, y: f32) -> Option<Act> {
        self.frame.hits.iter().rev().find(|(r, _)| r.contains(x, y)).map(|(_, a)| *a)
    }

    fn paint(&mut self, hdc: windows::Win32::Graphics::Gdi::HDC) {
        let first = self.frame.hits.is_empty() && self.frame.scrolls.is_empty();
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
        // --shot notes how long the window took to show its first screen (perf.txt).
        if first {
            if let (Some((dir, ..)), Some(start)) = (&self.shot, STARTED.get()) {
                let _ = std::fs::write(dir.join("perf.txt"), format!("first screen painted {} ms after the window started\n", start.elapsed().as_millis()));
            }
        }
    }

    /// Steps the animations (progress bar, gallery dots); false when all are still.
    fn animating(&mut self) -> bool {
        let mut busy = false;
        if (self.bar - self.progress).abs() > 0.001 {
            // Slint's `animate width { duration: 150ms; }`: a 16 ms frame moves about a tenth.
            let step = (self.progress - self.bar) * 0.35;
            self.bar = if step.abs() < 0.002 { self.progress } else { self.bar + step };
            busy = true;
        }
        if self.page == Page::Welcome && self.gallery_moved.elapsed().as_millis() < 170 {
            busy = true;
        }
        busy
    }

    fn start_anim(&self) {
        unsafe {
            SetTimer(self.hwnd, TIMER_ANIM, 16, None);
        }
    }
}

/// Opens a program or page through the shell, as Explorer would (never as our own child: an
/// antivirus once quarantined a program the calendar started directly).
/// Runs on its own thread: an antivirus scanning the program can hold ShellExecute for
/// minutes, and on the window's thread that froze the installer so it could not even close.
fn shell_open(file: &str, args: &str) {
    let (file, args) = (HSTRING::from(file), HSTRING::from(args));
    let launch = std::thread::spawn(move || unsafe {
        let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_APARTMENTTHREADED);
        ShellExecuteW(None, w!("open"), &file, &args, PCWSTR::null(), SW_SHOWNORMAL);
    });
    PENDING_LAUNCHES.lock().unwrap().push(launch);
}

/// Launches still in progress: the process must not exit under them (Open, then Close at once).
static PENDING_LAUNCHES: std::sync::Mutex<Vec<std::thread::JoinHandle<()>>> = std::sync::Mutex::new(Vec::new());

/// Waits for launches the user started; the window is already gone by then.
pub fn wait_for_launches() {
    let pending = std::mem::take(&mut *PENDING_LAUNCHES.lock().unwrap());
    for launch in pending {
        let _ = launch.join();
    }
}

fn launch_product(layout: &Layout, id: &str) {
    match Product::from_id(id) {
        Some(Product::WordAddin) => shell_open("winword.exe", ""),
        Some(Product::KitveiApp) => shell_open(&layout.file(KITVEI_EXE).to_string_lossy(), ""),
        Some(Product::TypingTutor) => {
            if let Some(edge) = install::edge_app::edge_exe() {
                let page = install::tutor::page(layout);
                shell_open(&edge.to_string_lossy(), &format!("--app={}", install::edge_app::page_url(&page)));
            }
        }
        Some(Product::CalendarApp) => shell_open(&layout.file(KITVEI_EXE).to_string_lossy(), "--calendar"),
        None => {}
    }
}

fn copy_to_clipboard(hwnd: HWND, text: &str) {
    let data: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        if OpenClipboard(hwnd).is_err() {
            return;
        }
        let _ = EmptyClipboard();
        if let Ok(mem) = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2) {
            let p = GlobalLock(mem) as *mut u16;
            if !p.is_null() {
                std::ptr::copy_nonoverlapping(data.as_ptr(), p, data.len());
                let _ = GlobalUnlock(mem);
                const CF_UNICODETEXT: u32 = 13;
                let _ = SetClipboardData(CF_UNICODETEXT, windows::Win32::Foundation::HANDLE(mem.0));
            }
        }
        let _ = CloseClipboard();
    }
}

/// A click (or Space / Enter on the focused control).
fn act(a: Act) {
    // The file dialog runs its own message loop: the state must not be borrowed meanwhile.
    if a == Act::PickDb {
        let Some((hwnd, en)) = with_app(|app| (app.handle(), app.en)) else { return };
        let title = Text::new("בחר מאגר ספרים (seforim.db)", "Choose the seforim library (seforim.db)");
        if let Some(path) = crate::system::file_picker::pick_file(Some(hwnd), title.get(en), ("seforim.db", "*.db")) {
            with_app(|app| {
                app.seforim_db = path;
                app.invalidate();
            });
        }
        return;
    }
    with_app(|app| app_act(app, a));
}

fn app_act(app: &mut App, a: Act) {
    match a {
        Act::ToggleTheme => {
            let dark = !app.theme.dark;
            app.set_dark(dark);
        }
        Act::ToggleLang => {
            app.en = !app.en;
            app.retranslate();
            app.retitle_addin();
            app.show_notes();
            app.set_title();
        }
        Act::CopyEmail => {
            copy_to_clipboard(app.hwnd, EMAIL);
            app.copied = true;
            unsafe {
                SetTimer(app.hwnd, TIMER_COPIED, 1500, None);
            }
        }
        Act::Product(i) => {
            if let Some(row) = app.products.get_mut(i) {
                if row.available {
                    row.selected = !row.selected;
                }
            }
            app.refresh();
        }
        Act::Calendar => {
            app.calendar_selected = !app.calendar_selected;
            app.refresh();
        }
        Act::DeleteKitveiFiles => app.delete_kitvei_files = !app.delete_kitvei_files,
        Act::External(i) => {
            if let Some(item) = app.external.get_mut(i) {
                item.1 = !item.1;
            }
        }
        Act::CleanInstall => app.clean_install = !app.clean_install,
        Act::CleanIndex(i) => {
            if let Some(item) = app.clean_indexes.get_mut(i) {
                item.1 = !item.1;
            }
        }
        Act::Install | Act::Change => {
            // A clean install asks first about indexes that take long to build again.
            app.clean_indexes = if app.clean_install && app.kitvei_selected {
                install::state::folder_indexes(&app.ctx.layout).into_iter().map(|k| (k, false)).collect()
            } else {
                Vec::new()
            };
            if app.clean_indexes.is_empty() {
                start_engine(app, Action::Apply);
            } else {
                app.clean_indexes_back = app.page;
                app.set_page(Page::CleanIndexes);
            }
        }
        Act::CleanContinue => start_engine(app, Action::Apply),
        Act::CleanCancel => app.set_page(app.clean_indexes_back),
        Act::Repair => start_engine(app, Action::Repair),
        Act::Remove => {
            // First click asks, second click removes.
            if app.confirm_uninstall {
                start_engine(app, Action::Uninstall);
            } else {
                app.external = install::state::external_data(&app.ctx.layout)
                    .into_iter()
                    .map(|d| {
                        let on = d.delete_by_default;
                        (d, on)
                    })
                    .collect();
                app.confirm_uninstall = true;
            }
        }
        Act::Options(back) => {
            app.options_back = back;
            app.set_page(Page::Options);
        }
        Act::AddinOptions(back) => {
            app.addin_options_back = back;
            app.set_page(Page::AddinOptions);
        }
        Act::WhatsNew(back) => {
            app.whats_new_back = back;
            app.set_page(Page::WhatsNew);
        }
        Act::OptionsOk => app.set_page(app.options_back),
        Act::OptionsCancel => {
            (app.desktop_shortcut, app.file_associations, app.pdf_preview, app.seforim_db) = app.opened.clone();
            app.set_page(app.options_back);
        }
        Act::DesktopShortcut => app.desktop_shortcut = !app.desktop_shortcut,
        Act::FileAssociations => app.file_associations = !app.file_associations,
        Act::PdfPreview => app.pdf_preview = !app.pdf_preview,
        Act::PickDb => {}
        Act::Tool(i) => {
            if let Some(t) = app.tools.get_mut(i) {
                t.on = !t.on;
            }
            app.show_websites_if_tool_on();
        }
        Act::Site(i) => {
            if let Some(t) = app.websites.get_mut(i) {
                t.on = !t.on;
            }
        }
        Act::Macros => app.macros.on = !app.macros.on,
        Act::AddinOk => app.set_page(app.addin_options_back),
        Act::AddinCancel => {
            app.show_saved_addin();
            app.set_page(app.addin_options_back);
        }
        Act::WhatsNewBack => app.set_page(app.whats_new_back),
        Act::CloseApps(ok) => {
            if let Some(tx) = app.answer.take() {
                let _ = tx.send(ok);
            }
        }
        Act::Launch(i) => {
            if let Some(row) = app.launchables.get(i) {
                launch_product(&app.ctx.layout, row.id);
            }
        }
        Act::Quit => unsafe {
            let _ = DestroyWindow(app.hwnd);
        },
        Act::BackToManage => app.set_page(Page::Manage),
        Act::Retry => {
            // The selections are still in the state: the same request is built again.
            if let Some((action, _)) = app.last_run {
                start_engine(app, action);
            }
        }
        Act::OpenLog => {
            let log = app.ctx.layout.install_dir.join(crate::layout::LOG_FILE);
            shell_open(&log.to_string_lossy(), "");
        }
        Act::WebView2(offline) => {
            use install::prereqs::{WEBVIEW2_BOOTSTRAPPER, WEBVIEW2_OFFLINE};
            let address = if offline { format!("https://{WEBVIEW2_OFFLINE}") } else { WEBVIEW2_BOOTSTRAPPER.into() };
            shell_open(&address, "");
        }
        Act::ScrollBar(_) => {}
    }
    app.invalidate();
}

fn start_engine(app: &mut App, action: Action) {
    let english = app.en;
    let ctx = app.ctx.clone();
    let mut wanted: HashSet<Product> = app.products.iter().filter(|p| p.selected).filter_map(|p| Product::from_id(p.id)).collect();
    if app.calendar_selected {
        wanted.insert(Product::CalendarApp);
    }
    // Repair restores what is installed, as it is: unsaved ticks and options on the Manage
    // screen must not add, remove or delete anything.
    let request = if action == Action::Repair {
        Request {
            action,
            products: ctx.installed.iter().copied().collect(),
            options: Options::current(&ctx.layout, english),
            clean: false,
            clean_deletes: Vec::new(),
            addin_settings: None,
            delete_kitvei_files: false,
            delete_outside: None,
        }
    } else {
        Request {
            action,
            products: wanted,
            options: Options {
                desktop_shortcut: app.desktop_shortcut,
                open_with: app.file_associations,
                pdf_preview: app.pdf_preview,
                seforim_db: app.seforim_db.clone(),
                english,
            },
            clean: action == Action::Apply && app.clean_install,
            clean_deletes: app.clean_indexes.iter().filter(|(_, on)| *on).map(|(k, _)| k.section).collect(),
            addin_settings: Some(app.edited_addin()),
            // Only the tick the user saw (its row shows while an installed Kitvei Hakodesh is unticked).
            delete_kitvei_files: app.delete_kitvei_files && app.kitvei_installed && !app.kitvei_selected,
            delete_outside: Some(app.external.iter().filter(|(_, on)| *on).flat_map(|(d, _)| d.delete.clone()).collect()),
        }
    };
    let files_restored = ctx.payload.is_some();
    // Try again keeps where the first run started from.
    let from_manage = match (app.page, app.last_run) {
        (Page::Done, Some((_, from_manage))) => from_manage,
        (Page::CleanIndexes, _) => app.clean_indexes_back == Page::Manage,
        (page, _) => page == Page::Manage,
    };
    app.last_run = Some((action, from_manage));
    app.confirm_uninstall = false;
    app.apps_to_close.clear();
    app.hidden_word = false;
    app.progress = 0.0;
    app.bar = 0.0;
    app.step_text.clear();
    app.progress_title = progress_title(action, app.updating).get(english).into();
    app.set_page(Page::Progress);
    taskbar::indeterminate(app.handle());

    let reporter = UiReporter { hwnd: app.handle(), english };
    let (layout, payload) = (ctx.layout.clone(), ctx.payload.clone());
    std::thread::spawn(move || {
        let result = install::run(&layout, payload.as_deref(), &request, &reporter);
        reporter.post(move |app| finish(app, &request, result, english, from_manage, files_restored));
    });
}

fn progress_title(action: Action, updating: bool) -> Text {
    match action {
        Action::Apply if updating => Text::new("מעדכן את כלי קודש", "Updating Klei Kodesh"),
        Action::Apply => Text::new("מתקין את כלי קודש", "Installing Klei Kodesh"),
        Action::Repair => Text::new("מתקן את ההתקנה", "Repairing"),
        Action::Uninstall => Text::new("מסיר את כלי קודש", "Removing Klei Kodesh"),
    }
}

fn calendar_row(english: bool) -> Row {
    let p = Product::CalendarApp;
    Row {
        id: p.id(),
        title: p.title().get(english).into(),
        description: p.description().get(english).into(),
        size: p.size().get(english).into(),
        selected: true,
        installed: true,
        available: true,
        ..Default::default()
    }
}

fn finish(app: &mut App, request: &Request, result: Result<(), install::Failure>, english: bool, from_manage: bool, files_restored: bool) {
    // The Modify screen must show the new state when the user goes back to it.
    if result.is_ok() && request.action != Action::Uninstall {
        for row in app.products.iter_mut() {
            row.installed = Product::from_id(row.id).is_some_and(|p| request.products.contains(&p));
        }
        app.calendar_installed = request.products.contains(&Product::CalendarApp);
        app.installed_desktop_shortcut = request.options.desktop_shortcut;
        app.installed_file_associations = request.options.open_with;
        app.installed_pdf_preview = request.options.pdf_preview;
        app.installed_seforim_db = request.options.seforim_db.clone();
        app.refresh();
        app.has_changes = false;
    }
    app.back_to_manage = from_manage && request.action != Action::Uninstall;
    app.launchables = match (&result, request.action) {
        (Ok(()), Action::Apply | Action::Repair) => {
            let mut rows: Vec<Row> =
                app.products.iter().filter(|p| Product::from_id(p.id).is_some_and(|prod| request.products.contains(&prod))).cloned().collect();
            // Not in the products list (a Kitvei Hakodesh option), but launchable like the others.
            if request.products.contains(&Product::CalendarApp) {
                rows.push(calendar_row(english));
            }
            rows
        }
        _ => vec![],
    };
    let (title, text) = match (&result, request.action) {
        (Err(failure), _) => (Text::new("ההתקנה לא הושלמה", "Setup did not finish"), failure.text),
        (Ok(()), Action::Uninstall) => {
            (Text::new("כלי קודש הוסר", "Klei Kodesh was removed"), Text::new("תודה שהשתמשתם בכלי קודש.", "Thank you for using Klei Kodesh."))
        }
        (Ok(()), Action::Repair) if files_restored => (
            Text::new("התיקון הושלם", "Repair complete"),
            Text::new("כל הקבצים הועתקו מחדש והרכיבים נרשמו מחדש.", "All files were copied again and everything was registered again."),
        ),
        (Ok(()), Action::Repair) => (
            Text::new("התיקון הושלם", "Repair complete"),
            Text::new(
                "הרכיבים נרשמו מחדש. כדי לשחזר גם קבצים הריצו את קובץ ההתקנה המלא של כלי קודש.",
                "Everything was registered again. To restore files too, run the full Klei Kodesh setup file.",
            ),
        ),
        // Only Kitvei Hakodesh gets a Start-menu entry worth pointing at.
        (Ok(()), Action::Apply) => (
            Text::new("הכל מוכן", "You're all set"),
            if request.products.contains(&Product::KitveiApp) {
                Text::new("כתבי הקודש מופיע גם בתפריט ההתחלה.", "Kitvei Hakodesh is also in the Start menu.")
            } else {
                Text::new("", "")
            },
        ),
    };
    app.webview2_old = result.is_ok()
        && request.action != Action::Uninstall
        && request.products.iter().any(|p| p.needs_core_files())
        && !install::prereqs::webview2_ready(request.products.contains(&Product::KitveiApp));
    taskbar::finish(app.handle(), result.is_err());
    taskbar::flash_until_seen(app.handle());
    app.failed = result.is_err();
    app.done_title = title.get(english).into();
    app.done_text = text.get(english).into();
    app.set_page(Page::Done);
}

type Job = Box<dyn FnOnce(&mut App) + Send>;

struct UiReporter {
    hwnd: isize,
    english: bool,
}

impl UiReporter {
    /// Shows a question on the progress page (`show` sets or clears it) and waits for the answer.
    fn ask(&self, show: impl Fn(&mut App, bool) + Clone + Send + 'static) -> bool {
        let (tx, rx) = mpsc::channel();
        let hide = show.clone();
        self.post(move |app| {
            // No button has the focus: an Enter meant for an earlier question must not answer this one.
            app.focus = None;
            show(app, true);
            app.answer = Some(tx);
            taskbar::flash_until_seen(app.handle());
            app.invalidate();
        });
        let ok = rx.recv().unwrap_or(false);
        self.post(move |app| {
            hide(app, false);
            app.focus = None;
            app.invalidate();
        });
        ok
    }

    /// Runs `f` on the window's thread.
    fn post(&self, f: impl FnOnce(&mut App) + Send + 'static) {
        let job: Box<Job> = Box::new(Box::new(f));
        let p = Box::into_raw(job);
        unsafe {
            if PostMessageW(HWND(self.hwnd as *mut _), WM_ENGINE, WPARAM(0), LPARAM(p as isize)).is_err() {
                drop(Box::from_raw(p));
            }
        }
    }
}

impl install::Reporter for UiReporter {
    fn step(&self, text: Text) {
        crate::log::line(text.en);
        let text = text.get(self.english).to_string();
        self.post(move |app| {
            app.step_text = text;
            app.invalidate();
        });
    }

    fn progress(&self, fraction: f32) {
        self.post(move |app| {
            app.progress = fraction;
            app.start_anim();
            taskbar::progress(app.handle(), fraction);
            app.invalidate();
        });
    }

    fn confirm_close(&self, apps: &[RunningApp]) -> bool {
        let names = apps.iter().map(|a| a.name().get(self.english)).collect::<Vec<_>>().join(", ");
        self.ask(move |app, on| app.apps_to_close = if on { names.clone() } else { String::new() })
    }

    fn confirm_end_hidden_word(&self) -> bool {
        let ok = self.ask(|app, on| app.hidden_word = on);
        crate::log::line(if ok { "the user agreed to end the hidden Word" } else { "the user did not agree to end the hidden Word" });
        ok
    }
}

// ── --shot: every screen in each look ──────────────────────────────────────────────────────

/// Puts the window in one screenshot's state: every product offered, nothing run.
fn shot_scene(app: &mut App, scene: &str, english: bool, dark: bool) {
    app.en = english;
    app.set_title();
    if app.theme.dark != dark {
        app.set_dark(dark);
    }
    app.show_saved_addin();
    app.retitle_addin();
    app.show_notes();
    let installed = scene.starts_with("welcome-") || scene.starts_with("manage") || scene == "whats-new";
    for row in app.products.iter_mut() {
        row.available = true;
        row.selected = !(scene == "manage-remove" && row.id == Product::KitveiApp.id());
        row.installed = installed;
    }
    app.calendar_installed = installed;
    app.calendar_selected = true;
    app.updating = scene.starts_with("welcome-") || scene == "whats-new";
    app.update_kind = match scene {
        "welcome-update" => 1,
        "welcome-major" => 2,
        _ => 0,
    };
    app.clean_install = scene == "welcome-major";
    app.confirm_uninstall = scene == "manage-remove";
    app.clean_indexes = if scene == "clean-indexes" { install::state::sample_folder_indexes() } else { Vec::new() };
    // Windows older than 10: what is installed, greyed; Change, Repair and the options off; Remove on.
    app.only_remove = scene == "manage-old-windows";
    app.delete_kitvei_files = true;
    (app.desktop_shortcut, app.file_associations, app.pdf_preview, app.seforim_db) = (false, true, true, String::new());
    (app.installed_desktop_shortcut, app.installed_file_associations, app.installed_pdf_preview, app.installed_seforim_db) =
        (false, true, false, String::new());
    app.retranslate();
    app.progress = 0.42;
    app.bar = 0.42;
    app.progress_title = progress_title(Action::Apply, false).get(english).into();
    app.step_text = Text::new("מעתיק קבצים", "Copying files").get(english).into();
    app.apps_to_close = if scene == "progress-close" { RunningApp::Word.name().get(english).into() } else { String::new() };
    app.hidden_word = scene == "progress-hidden-word";
    let failed = scene == "done-failed";
    app.failed = failed;
    app.webview2_old = scene == "done-webview2";
    app.back_to_manage = false;
    app.last_run = failed.then_some((Action::Apply, false));
    app.launchables = if failed { vec![] } else { app.products.iter().cloned().chain(std::iter::once(calendar_row(english))).collect() };
    let (title, text) = if failed {
        (Text::new("ההתקנה לא הושלמה", "Setup did not finish"), Text::new("העתקת הקבצים נכשלה.", "Copying the files failed."))
    } else {
        (Text::new("הכל מוכן", "You're all set"), Text::new("כתבי הקודש מופיע גם בתפריט ההתחלה.", "Kitvei Hakodesh is also in the Start menu."))
    };
    app.done_title = title.get(english).into();
    app.done_text = text.get(english).into();
    app.options_back = Page::Welcome;
    app.addin_options_back = Page::Welcome;
    app.whats_new_back = Page::Welcome;
    let page = match scene {
        "clean-indexes" => Page::CleanIndexes,
        "options" => Page::Options,
        "addin-options" => Page::AddinOptions,
        "whats-new" => Page::WhatsNew,
        "progress" | "progress-close" | "progress-hidden-word" => Page::Progress,
        "done" | "done-failed" | "done-webview2" => Page::Done,
        "manage" | "manage-remove" | "manage-old-windows" => Page::Manage,
        _ => Page::Welcome,
    };
    // Each scene starts fresh (as the Slint screens were made anew).
    app.page = Page::Welcome;
    app.set_page(if page == Page::Welcome { Page::Manage } else { page });
    app.set_page(page);
    app.mouse = (-1.0, -1.0);
}

fn shot_step(hwnd: HWND) {
    // First the scene set last time (painted since), then the next one.
    let Some(file) = with_app(|app| app.shot.as_mut().and_then(|s| s.2.take())) else { return };
    if let Some(file) = file {
        crate::shot::capture(hwnd.0 as isize, &file);
    }
    let done = with_app(|app| {
        let Some((dir, step, _)) = app.shot.as_mut() else { return true };
        let (dir, i) = (dir.clone(), *step);
        *step += 1;
        let Some((scene, english, dark)) = crate::shot::variant(i) else { return true };
        shot_scene(app, scene, english, dark);
        if let Some(s) = app.shot.as_mut() {
            s.2 = Some(crate::shot::file(&dir, scene, english, dark));
        }
        false
    });
    unsafe {
        if done != Some(false) {
            let _ = DestroyWindow(hwnd);
        } else {
            let _ = InvalidateRect(hwnd, None, false);
        }
    }
}

// ── The window procedure ──────────────────────────────────────────────────────────────────

fn set_cursor(hand: bool) {
    unsafe {
        let _ = SetCursor(LoadCursorW(None, if hand { IDC_HAND } else { IDC_ARROW }).unwrap_or_default());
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
            WM_SETCURSOR if loword(lp.0 as usize) == HTCLIENT as i32 => {
                let hand = with_app(|app| app.hit(app.mouse.0, app.mouse.1).is_some()).unwrap_or(false);
                set_cursor(hand);
                LRESULT(1)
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
                        // A wheel notch is 60 px (Slint's winit backend).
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
                match wp.0 {
                    VK_TAB => {
                        with_app(|app| {
                            let order: Vec<Act> = app.frame.hits.iter().map(|h| h.1).filter(|a| a.focusable()).fold(Vec::new(), |mut v, a| {
                                if !v.contains(&a) {
                                    v.push(a);
                                }
                                v
                            });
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
                            app.invalidate();
                        });
                    }
                    VK_SPACE | VK_RETURN => {
                        if let Some(Some(a)) = with_app(|app| app.focus) {
                            // Checkboxes take Space only.
                            let checkbox = !matches!(
                                a,
                                Act::Install
                                    | Act::Options(_)
                                    | Act::AddinOptions(_)
                                    | Act::OptionsOk
                                    | Act::OptionsCancel
                                    | Act::PickDb
                                    | Act::AddinOk
                                    | Act::AddinCancel
                                    | Act::CleanContinue
                                    | Act::CleanCancel
                                    | Act::WhatsNewBack
                                    | Act::CloseApps(_)
                                    | Act::Quit
                                    | Act::BackToManage
                                    | Act::Change
                                    | Act::Repair
                                    | Act::Remove
                                    | Act::WhatsNew(_)
                                    | Act::Retry
                                    | Act::OpenLog
                                    | Act::WebView2(_)
                            );
                            if wp.0 == VK_SPACE || !checkbox {
                                act(a);
                            }
                        }
                    }
                    _ => {}
                }
                LRESULT(0)
            }
            WM_TIMER => {
                match wp.0 {
                    TIMER_GALLERY => {
                        with_app(|app| {
                            if app.page == Page::Welcome && app.animate {
                                app.gallery[0] = (app.gallery[0] + 1) % art::ADDIN_SLIDES.len();
                                app.gallery[1] = (app.gallery[1] + 1) % art::KITVEI_SLIDES.len();
                                app.gallery_moved = std::time::Instant::now();
                                app.start_anim();
                                app.invalidate();
                            }
                        });
                    }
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
                    TIMER_SHOT => shot_step(hwnd),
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

pub fn run(mut ctx: Context, english: bool) -> Result<(), String> {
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

        // Previews (dev builds, or --sandbox only): KK_FAKE_INSTALLED=1 acts as if every product
        // were installed (the Modify screen); KK_FAKE_UPDATE=patch|minor|major shows the update screen.
        let previews = cfg!(debug_assertions) || ctx.layout.sandboxed;
        let fake = std::env::var("KK_FAKE_UPDATE").ok().filter(|_| previews);
        if previews && (std::env::var_os("KK_FAKE_INSTALLED").is_some() || fake.is_some()) {
            ctx.installed = ALL.into_iter().collect();
        }
        let word_installed = registry::hklm_exists(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Winword.exe");
        let fresh = ctx.installed.is_empty();
        // A fresh install offers every program ticked. An update and Modify tick what is installed:
        // a product the user left out (Kitvei Hakodesh, say) never comes back by itself.
        let landing = !ctx.uninstall_only && (fake.is_some() || !(!fresh && (ctx.start_in_manage || ctx.payload.is_none())));
        let products: Vec<Row> = ALL
            .iter()
            .filter(|p| p.in_main_list())
            .map(|&p| {
                let available = p != Product::WordAddin || word_installed;
                Row {
                    id: p.id(),
                    // Uninstall only (Windows < 10): nothing is offered, only what is installed is listed.
                    selected: available && ((fresh && !ctx.uninstall_only) || ctx.installed.contains(&p)),
                    installed: ctx.installed.contains(&p),
                    available,
                    ..Default::default()
                }
            })
            .collect();
        let calendar_installed = ctx.installed.contains(&Product::CalendarApp);
        let updating = !ctx.uninstall_only && ((!fresh && ctx.payload.is_some()) || fake.is_some());
        let fake_kind = fake.as_deref().map(|f| match f {
            "major" => 2,
            "minor" => 1,
            _ => 0,
        });
        let kind = if let Some(k) = fake_kind {
            k
        } else if updating {
            install::state::installed_version(&ctx.layout).map_or(0, |old| install::state::update_kind(&old, install::VERSION))
        } else {
            0
        };
        let current = Options::current(&ctx.layout, english);
        let addin_saved = AddinSettings::load(&ctx.layout);
        let shot = crate::shot::folder();
        if let Some(dir) = &shot {
            let _ = std::fs::create_dir_all(dir);
        }
        let mut app = App {
            hwnd: HWND::default(),
            s: 1.0,
            fonts: Fonts::default(),
            theme: gfx::theme(false),
            en: english,
            page: if landing { Page::Welcome } else { Page::Manage },
            version: install::VERSION.into(),
            updating,
            update_kind: kind,
            products,
            launchables: Vec::new(),
            summary: String::new(),
            any_selected: false,
            kitvei_selected: false,
            kitvei_installed: false,
            delete_kitvei_files: true,
            // Opt-in: the standalone calendar comes only when the user ticks it.
            calendar_selected: calendar_installed,
            calendar_installed,
            apps_selected: false,
            addin_selected: false,
            has_changes: false,
            desktop_shortcut: current.desktop_shortcut,
            file_associations: current.open_with,
            pdf_preview: current.pdf_preview,
            installed_desktop_shortcut: current.desktop_shortcut,
            installed_file_associations: current.open_with,
            installed_pdf_preview: current.pdf_preview,
            seforim_db: current.seforim_db.clone(),
            installed_seforim_db: current.seforim_db.clone(),
            options_back: Page::Welcome,
            opened: (false, false, false, String::new()),
            clean_install: kind == 2,
            addin_saved,
            tools: Vec::new(),
            websites: Vec::new(),
            macros: Choice { title: String::new(), on: false },
            websites_tool_on: false,
            addin_options_back: Page::Options,
            progress: 0.0,
            bar: 0.0,
            progress_title: String::new(),
            step_text: String::new(),
            apps_to_close: String::new(),
            hidden_word: false,
            notes: Vec::new(),
            has_notes: crate::release_notes::any(),
            whats_new_back: Page::Welcome,
            failed: false,
            last_run: None,
            back_to_manage: false,
            done_title: String::new(),
            done_text: String::new(),
            webview2_old: false,
            only_remove: ctx.uninstall_only,
            confirm_uninstall: false,
            external: Vec::new(),
            clean_indexes: Vec::new(),
            clean_indexes_back: Page::Welcome,
            gallery: [0; 3],
            gallery_moved: std::time::Instant::now(),
            animate: shot.is_none(),
            copied: false,
            mouse: (-1.0, -1.0),
            pressed: None,
            focus: None,
            scroll: Vec::new(),
            frame: Frame::default(),
            drag: None,
            ctx: std::rc::Rc::new(ctx),
            answer: None,
            shot: shot.map(|d| (d, 0, None)),
        };
        app.show_saved_addin();
        app.retranslate();
        app.show_notes();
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
        });
        dark_title(hwnd, false);
        let _ = ShowWindow(hwnd, SW_SHOW);
        SetTimer(hwnd, TIMER_GALLERY, 2600, None);
        if shooting {
            // Each shot waits for the screen to show the scene before it is copied.
            SetTimer(hwnd, TIMER_SHOT, 500, None);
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
