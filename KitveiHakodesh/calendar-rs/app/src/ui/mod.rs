//! The calendar window: plain Win32 (GDI drawing, Windows' own controls in the dialogs), so the
//! program stays small. The state lives in one `App` per thread; every window procedure borrows
//! it, and a message that arrives while it is borrowed (a nested message) gets Windows' default.

mod dialogs;
mod gfx;
#[rustfmt::skip]
mod icons;
mod view;

use std::cell::{Cell, RefCell};
use std::path::PathBuf;

use learning_log::{Log, LogError, iso_day_key};
use windows::Win32::Foundation::{BOOL, COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DWMWINDOWATTRIBUTE, DwmSetWindowAttribute};
use windows::Win32::Graphics::Gdi::{
    BITMAPINFO, BITMAPINFOHEADER, BeginPaint, BitBlt, CAPTUREBLT, ClientToScreen, CreateCompatibleBitmap,
    CreateCompatibleDC, CreateDIBSection, CreateSolidBrush, DC_LAYOUT, DIB_RGB_COLORS, DeleteDC, DeleteObject,
    EndPaint, GetDC, HBRUSH, InvalidateRect, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, MonitorFromRect,
    MonitorFromWindow, PAINTSTRUCT, RDW_INVALIDATE, RDW_UPDATENOW, RedrawWindow, ReleaseDC, SRCCOPY, ScreenToClient,
    SelectObject, SetLayout, UpdateWindow,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    EnableWindow, GetKeyState, ReleaseCapture, SetCapture, TME_LEAVE, TRACKMOUSEEVENT, TrackMouseEvent, VK_CONTROL,
    VK_DOWN, VK_HOME, VK_LEFT, VK_NEXT, VK_PRIOR, VK_RIGHT, VK_UP,
};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{PCWSTR, w};

use crate::model::{self, Line, Settings, Special, Ymd, ZmanRow};
use crate::system;
use gfx::{Canvas, Fonts, Theme};

const SETTINGS_FILE: &str = "calendar-settings.json";
/// Narrower than this (logical pixels) the window shows the week with the zmanim below it.
const COMPACT_WIDTH: f32 = 560.0;
/// The default client size (logical pixels).
const DEFAULT_SIZE: (i32, i32) = (1000, 680);
const TIMER_NOW: usize = 1;
const TIMER_SHOT: usize = 2;
const TIMER_TIP: usize = 3;
const WM_MOUSELEAVE: u32 = 0x2A3;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Action {
    Prev,
    Next,
    Today,
    TogglePanel,
    ToggleTheme,
    OpenApp,
    Reminders,
    Select(usize),
    /// A day of the week view.
    Pick(Ymd),
    Monthly,
    Weekly,
    Menu(Menu),
    /// The side panel's tab: 0 = זמני היום (the default), 1 = לימוד יומי.
    Tab(usize),
    /// A narrow window's day pill (זמני היום = 0 / לימוד יומי = 1): open or close it under that day.
    Expand(Ymd, usize),
    Settings,
    ToggleReviews,
    OpenLog,
    ShowLog,
    ChooseFolder,
    Mark(usize),
    Unmark(usize),
    OpenLine(usize),
}

/// The header's pickers: a menu of months or years.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Menu {
    HebMonth,
    HebYear,
    GregMonth,
    GregYear,
}

pub struct App {
    hwnd: HWND,
    hinstance: HINSTANCE,
    s: f32,
    theme: Theme,
    brush: HBRUSH,
    fonts: Fonts,
    settings: Settings,
    settings_path: PathBuf,
    /// The community's main zmanim (bold in the opened day).
    primary: Vec<String>,
    /// The last paint's time (the resize bench).
    paint_ms: f64,
    month: (i32, u32),
    selected: Ymd,
    today: Ymd,
    cells: Vec<model::Cell>,
    /// The selected day's week (the week view; the side panel's candle lighting and fasts).
    week: Vec<model::WeekRow>,
    /// The selected day's special lines (erev Pesach, a fast, kiddush levana).
    specials: Vec<Special>,
    zmanim: Vec<ZmanRow>,
    /// The week must be computed again (place or community changed).
    week_stale: bool,
    place_path: String,
    day_title: String,
    lines: Vec<Line>,
    marks: Vec<i32>,
    has_log: bool,
    log_error: String,
    log: Log,
    hits: Vec<(RECT, Action)>,
    /// Hover texts of what is not a button (rounding marks, a missing time, the place).
    tips: Vec<(RECT, String)>,
    /// The tooltip under the mouse (waiting for its delay) and the one shown, at the mouse.
    tip_key: Option<String>,
    tip: Option<(String, (i32, i32))>,
    /// All of today's zmanim passed: the side panel shows tomorrow's.
    tomorrow: bool,
    side_tab: usize,
    /// Kitvei Hakodesh is installed (the "open" button shows only then).
    has_kitvei: bool,
    mouse: (i32, i32),
    side_scroll: i32,
    /// A narrow window: what the selected day's row shows opened (0 = זמני היום, 1 = לימוד יומי).
    open: Option<usize>,
    /// Scroll the opened day into view at the next paint.
    reveal: bool,
    side_content: i32,
    /// The week view, when its seven rows are taller than the window: how far it is scrolled, its
    /// whole height, the rows' visible area and the scrollbar's thumb (None = everything fits).
    week_scroll: i32,
    week_content: i32,
    week_view: RECT,
    week_thumb: Option<RECT>,
    /// Dragging the week's scrollbar thumb: where the drag started (mouse y, scroll).
    week_drag: Option<(i32, i32)>,
    /// The scale the side panel was last drawn at (DPI and zoom, shrunk a little to fit the height).
    side_scale: f32,
    settings_dlg: Option<dialogs::SettingsDialog>,
    reminders_dlg: Option<dialogs::RemindersDialog>,
    /// `--shot <folder>`: screenshots of each screen, then exit (GitHub Actions).
    shot: Option<PathBuf>,
    shot_step: u32,
}

thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
    /// The open dialog (0 = none), outside the RefCell: the message loop needs it.
    static DIALOG: Cell<isize> = const { Cell::new(0) };
}

/// Runs `f` on the state, unless it is borrowed already (a nested message).
fn with_app<R>(f: impl FnOnce(&mut App) -> R) -> Option<R> {
    APP.with(|a| a.try_borrow_mut().ok().and_then(|mut a| a.as_mut().map(f)))
}

fn today() -> Ymd {
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    (t.wYear as i32, t.wMonth as u32, t.wDay as u32)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

fn log_error_text(e: &LogError) -> &'static str {
    match e {
        LogError::NoFolder => "",
        LogError::Locked => "קובץ הלימוד פתוח בתוכנה אחרת (אקסל או ליברה אופיס). סגור אותו ונסה שוב",
        LogError::Exists => "בתיקייה זו כבר יש קובץ לימוד",
        _ => "לא הצלחנו לשמור את קובץ הלימוד",
    }
}

fn loword(v: usize) -> i32 {
    (v & 0xffff) as i16 as i32
}

fn hiword(v: usize) -> i32 {
    ((v >> 16) & 0xffff) as i16 as i32
}

/// The title bar in the program's theme (Windows 10 2004 and later).
fn dark_title(hwnd: HWND, dark: bool) {
    let on = BOOL::from(dark);
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWINDOWATTRIBUTE(20),
            &on as *const BOOL as *const _,
            std::mem::size_of::<BOOL>() as u32,
        );
    }
}

impl App {
    fn invalidate(&self) {
        unsafe {
            let _ = InvalidateRect(self.hwnd, None, false);
        }
    }

    fn save_settings(&self) {
        if self.shot.is_none() {
            let _ = self.settings.save(&self.settings_path);
        }
    }

    fn set_theme(&mut self, dark: bool) {
        self.theme = gfx::theme(dark);
        unsafe {
            let _ = DeleteObject(self.brush);
            self.brush = CreateSolidBrush(COLORREF(self.theme.bg));
        }
        dark_title(self.hwnd, dark);
    }

    fn refresh_month(&mut self) {
        self.cells = model::month_grid(self.month.0, self.month.1, self.settings.place());
    }

    fn refresh_zmanim(&mut self) {
        let now = (self.selected == self.today).then(now_ms);
        let day = model::day(&self.settings, self.selected, now);
        self.day_title = day.title;
        self.place_path = day.place_path;
        self.zmanim = day.zmanim;
        self.tomorrow = day.tomorrow;
        self.primary = day.primary;
        self.specials = day.specials;
        let start = model::add_days(self.selected, -(model::day_of_week(self.selected) as i64));
        if self.week.first().map(|r| r.date) != Some(start) || self.week_stale {
            self.week = model::week_rows(&self.settings, start);
            self.week_scroll = 0;
            self.week_stale = false;
        }
    }

    /// The header's label: the month's, or in the week view the week's.
    fn labels(&self) -> (String, String) {
        if self.weekly() {
            let start = model::add_days(self.selected, -(model::day_of_week(self.selected) as i64));
            let end = model::add_days(start, 6);
            model::range_labels(start, end)
        } else {
            model::month_labels(self.month.0, self.month.1)
        }
    }

    /// Selects a day, turning the month to it.
    fn go_to(&mut self, d: Ymd) {
        self.selected = d;
        if (d.0, d.1) != self.month {
            self.month = (d.0, d.1);
            self.refresh_month();
        }
        self.refresh_day();
    }

    /// The menu's items (label, the day it goes to) and the current one.
    fn menu_items(&self, m: Menu) -> (Vec<(String, Ymd)>, usize) {
        let d = self.selected;
        let (hd, hm, hy) = model::hebrew_parts(d);
        let dim = |y: i32, m: u32| model::add_days(if m == 12 { (y + 1, 1, 1) } else { (y, m + 1, 1) }, -1).2;
        match m {
            Menu::HebMonth => {
                let months = model::hebrew_months(hy);
                let cur = months.iter().position(|(n, _)| *n == hm).unwrap_or(0);
                (months.into_iter().map(|(n, name)| (name, model::from_hebrew(hd, n, hy))).collect(), cur)
            }
            Menu::HebYear => {
                let items = (hy - 100..hy + 100)
                    .map(|y| {
                        // Adar II only in a leap year (7 of every 19).
                        let month = if hm == 13 && (7 * y + 1).rem_euclid(19) >= 7 { 12 } else { hm };
                        (model::year_label(y), model::from_hebrew(hd, month, y))
                    })
                    .collect();
                (items, 100)
            }
            Menu::GregMonth => {
                let items = (1..=12u32)
                    .map(|m| (model::GREG_MONTHS[m as usize - 1].to_string(), (d.0, m, d.2.min(dim(d.0, m)))))
                    .collect();
                (items, d.1 as usize - 1)
            }
            Menu::GregYear => {
                let items = (d.0 - 100..d.0 + 100).map(|y| (y.to_string(), (y, d.1, d.2.min(dim(y, d.1))))).collect();
                (items, 100)
            }
        }
    }

    /// The lines with their marks, read from the log (only the days on screen).
    fn refresh_learning(&mut self, error: Option<&LogError>) {
        self.lines = model::learning_lines(self.selected, self.settings.show_reviews);
        let mut days: Vec<Ymd> = self.lines.iter().map(|l| l.date).collect();
        days.sort();
        days.dedup();
        let keys: Vec<i32> = days.iter().map(|d| iso_day_key(&model::iso(*d)).unwrap_or(0)).collect();
        let results = self.log.days(&keys);
        let path = results.first().and_then(|r| r.path.clone()).or_else(|| self.log.current_path());
        let read_error = results.iter().find_map(|r| r.error.as_ref().filter(|e| **e != LogError::NoFolder));
        self.marks =
            self.lines
                .iter()
                .map(|l| {
                    let marks = days.iter().position(|d| *d == l.date).and_then(|i| results.get(i)).map(|r| &r.marks);
                    let mark = marks.and_then(|m| m.iter().find(|m| m.cycle == l.label));
                    mark.map_or(0, |m| {
                        if l.review == 0 { m.times } else { m.reviews.get(l.review - 1).copied().unwrap_or(0) }
                    })
                })
                .collect();
        self.has_log = path.is_some();
        self.log_error = error.or(read_error).map_or("", log_error_text).to_string();
    }

    fn refresh_day(&mut self) {
        self.refresh_zmanim();
        self.refresh_learning(None);
        self.invalidate();
    }

    /// Logical to device pixels: the screen's DPI, times the fit to the window's size (content
    /// grows and shrinks with the window, in 5% steps), times the user's zoom.
    fn scale(&self) -> f32 {
        let (w, h) = self.logical_size();
        let fit = if self.compact() {
            (w / COMPACT_WIDTH).min(h / 460.0).clamp(0.8, 1.0)
        } else {
            (w / 1180.0).min(h / 760.0).clamp(0.55, 1.6)
        };
        let fit = (fit * 20.0).round() / 20.0;
        self.s * fit * self.settings.zoom.unwrap_or(1.0)
    }

    /// The dialogs' scale: the screen's DPI times the user's zoom (Ctrl+wheel).
    pub(crate) fn dialog_scale(&self) -> f32 {
        self.s * self.settings.zoom.unwrap_or(1.0)
    }

    /// The client area in DPI-independent pixels.
    fn logical_size(&self) -> (f32, f32) {
        let mut rc = RECT::default();
        unsafe {
            let _ = GetClientRect(self.hwnd, &mut rc);
        }
        (rc.right as f32 / self.s, rc.bottom as f32 / self.s)
    }

    /// A very narrow window: the week with the zmanim and the
    /// learning below it instead of beside it.
    fn compact(&self) -> bool {
        self.logical_size().0 < COMPACT_WIDTH
    }

    /// The week view: chosen, or a narrow window.
    fn weekly(&self) -> bool {
        self.settings.weekly || self.compact()
    }

    fn zoom(&mut self, by: Option<f32>) {
        let z = by.map_or(1.0, |f| (self.settings.zoom.unwrap_or(1.0) * f).clamp(0.6, 2.5));
        self.settings.zoom = ((z - 1.0).abs() > 0.01).then_some(z);
        self.save_settings();
        self.invalidate();
    }

    fn paint(&mut self, hdc: windows::Win32::Graphics::Gdi::HDC) {
        let started = std::time::Instant::now();
        let mut rc = RECT::default();
        unsafe {
            let _ = GetClientRect(self.hwnd, &mut rc);
            let (w, h) = (rc.right, rc.bottom);
            let mem = CreateCompatibleDC(hdc);
            let bmp = CreateCompatibleBitmap(hdc, w.max(1), h.max(1));
            let old = SelectObject(mem, bmp);
            let mut fonts = std::mem::take(&mut self.fonts);
            {
                let mut c = Canvas { dc: mem, s: self.scale(), fonts: &mut fonts };
                view::paint(self, &mut c, w, h);
            }
            self.fonts = fonts;
            let _ = BitBlt(hdc, 0, 0, w, h, mem, 0, 0, SRCCOPY);
            SelectObject(mem, old);
            let _ = DeleteObject(bmp);
            let _ = DeleteDC(mem);
        }
        self.paint_ms = started.elapsed().as_secs_f64() * 1000.0;
    }

    /// The hover text at a point: a tip region, else the button's.
    fn tip_text(&self, x: i32, y: i32) -> Option<String> {
        if let Some((_, t)) = self.tips.iter().rev().find(|(r, _)| gfx::contains(r, x, y)) {
            return Some(t.clone());
        }
        let text = match self.hit(x, y)? {
            Action::Prev => "הקודם",
            Action::Next => "הבא",
            Action::Today => "היום",
            Action::Reminders => "תזכורות Windows ליום שנבחר",
            Action::TogglePanel if self.settings.hide_side_panel => "הצג זמני היום ולימוד יומי לצד לוח השנה",
            Action::TogglePanel => "הסתר את חלונית זמני היום והלימוד היומי",
            Action::ToggleTheme if self.settings.dark => "מצב בהיר",
            Action::ToggleTheme => "מצב כהה",
            Action::OpenApp => "פתח את כתבי הקודש",
            Action::Monthly => "חודשי",
            Action::Weekly => "שבועי",
            Action::Settings => "הגדרות זמני היום",
            Action::ToggleReviews if self.settings.show_reviews => "הסתר חזרות",
            Action::ToggleReviews => "הצג חזרות (שיטת חבורת ש״ס: שוב אחרי יום, שבוע, חודש ושלושה חודשים)",
            Action::OpenLog => "פתח בתוכנת הגיליונות (אקסל, ליברה אופיס)",
            Action::ShowLog => "הצג את הקובץ בתיקייה",
            Action::ChooseFolder if self.has_log => "העבר את הקובץ לתיקייה אחרת",
            Action::ChooseFolder => "בחר תיקייה לקובץ הלימוד",
            Action::Mark(_) => "סמן כנלמד (לחיצה נוספת – פעם נוספת)",
            Action::Unmark(_) => "הסר סימון אחד",
            _ => return None,
        };
        Some(text.to_string())
    }

    fn hide_tip(&mut self) {
        self.tip_key = None;
        if self.tip.take().is_some() {
            self.invalidate();
        }
    }

    fn hit(&self, x: i32, y: i32) -> Option<Action> {
        self.hits.iter().rev().find(|(r, _)| gfx::contains(r, x, y)).map(|(_, a)| *a)
    }

    /// Everything but what opens a Windows dialog of its own (see `act`).
    fn act(&mut self, a: Action) {
        match a {
            Action::Prev | Action::Next if self.weekly() => {
                let by = if a == Action::Prev { -7 } else { 7 };
                self.go_to(model::add_days(self.selected, by));
            }
            Action::Prev => {
                let (y, m) = self.month;
                self.month = if m == 1 { (y - 1, 12) } else { (y, m - 1) };
                self.refresh_month();
            }
            Action::Next => {
                let (y, m) = self.month;
                self.month = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
                self.refresh_month();
            }
            Action::Pick(d) => self.go_to(d),
            Action::Expand(d, i) => {
                if self.selected == d && self.open == Some(i) {
                    self.open = None;
                } else {
                    self.open = Some(i);
                    self.reveal = true;
                    if self.selected != d {
                        self.go_to(d);
                    }
                }
            }
            Action::Tab(i) => {
                self.side_tab = i;
                self.side_scroll = 0;
            }
            Action::Monthly | Action::Weekly => {
                self.settings.weekly = a == Action::Weekly;
                self.save_settings();
                // The month view shows the selected day's month.
                self.go_to(self.selected);
            }
            Action::Today => {
                self.today = today();
                self.month = (self.today.0, self.today.1);
                self.selected = self.today;
                self.refresh_month();
                self.refresh_day();
            }
            Action::Select(i) => {
                let Some(c) = self.cells.get(i) else { return };
                self.selected = c.date;
                // A day of the next or previous month turns the page to it.
                if (c.date.0, c.date.1) != self.month {
                    self.month = (c.date.0, c.date.1);
                    self.refresh_month();
                }
                self.refresh_day();
            }
            Action::TogglePanel => {
                self.settings.hide_side_panel = !self.settings.hide_side_panel;
                self.save_settings();
            }
            Action::ToggleTheme => {
                self.settings.dark = !self.settings.dark;
                self.save_settings();
                self.set_theme(self.settings.dark);
            }
            Action::ToggleReviews => {
                self.settings.show_reviews = !self.settings.show_reviews;
                self.save_settings();
                self.refresh_learning(None);
            }
            Action::Unmark(i) => {
                let Some(l) = self.lines.get(i).cloned() else { return };
                let r = self.log.unmark(iso_day_key(&model::iso(l.date)).unwrap_or(0), &l.label, l.review);
                self.refresh_learning(r.error.as_ref());
            }
            Action::Settings => dialogs::open_settings(self),
            Action::Reminders => dialogs::open_reminders(self),
            Action::OpenApp => {
                system::open_in_app("");
            }
            Action::OpenLine(i) => {
                if let Some(l) = self.lines.get(i) {
                    system::open_in_app(&l.link);
                }
            }
            Action::OpenLog => {
                if let Some(p) = self.log.current_path() {
                    system::open_path(&p.to_string_lossy());
                }
            }
            Action::ShowLog => {
                if let Some(p) = self.log.current_path() {
                    system::show_in_folder(&p);
                }
            }
            Action::Mark(_) | Action::ChooseFolder | Action::Menu(_) => {}
        }
        self.invalidate();
    }

    /// Marks a line; false when the log has no folder yet.
    fn mark(&mut self, i: usize) -> bool {
        let Some(l) = self.lines.get(i).cloned() else { return true };
        let r = self.log.mark(iso_day_key(&model::iso(l.date)).unwrap_or(0), &l.label, &l.location, l.review);
        if r.error == Some(LogError::NoFolder) {
            return false;
        }
        self.refresh_learning(r.error.as_ref());
        self.invalidate();
        true
    }

    fn tick(&mut self) {
        let now = today();
        if now != self.today {
            self.today = now;
            self.refresh_month();
        }
        if self.selected == self.today {
            self.refresh_zmanim();
        }
        self.invalidate();
    }
}

/// The folder dialog runs its own message loop, so the state is not borrowed while it is open.
fn choose_folder() -> bool {
    let Some((owner, has_log)) = with_app(|app| (app.hwnd.0 as isize, app.log.current_path().is_some())) else {
        return false;
    };
    let title = if has_log {
        "העבר את הקובץ לתיקייה אחרת"
    } else {
        "בחר תיקייה לקובץ הלימוד"
    };
    let Some(folder) = system::pick_folder(Some(owner), title) else { return false };
    with_app(|app| {
        let error = if has_log {
            app.log.move_to(&folder).error
        } else {
            use learning_log::FolderSetting;
            app.log.setting.set(&folder).err().map(|e| LogError::Other(e.to_string()))
        };
        app.refresh_learning(error.as_ref());
        app.invalidate();
        error.is_none()
    })
    .unwrap_or(false)
}

/// A month or year picker under its label (a popup menu runs its own message loop).
fn menu(m: Menu) {
    let Some((hwnd, items, current, at)) = with_app(|app| {
        let at = app.hits.iter().find(|(_, a)| *a == Action::Menu(m)).map(|(r, _)| *r).unwrap_or_default();
        let (items, current) = app.menu_items(m);
        (app.hwnd, items, current, at)
    }) else {
        return;
    };
    let chosen = unsafe {
        let Ok(h) = CreatePopupMenu() else { return };
        let item = |h: HMENU, i: usize, label: &str| {
            let flags = if i == current { MF_STRING | MF_CHECKED } else { MF_STRING };
            let _ = AppendMenuW(h, flags, i + 1, &windows::core::HSTRING::from(label));
        };
        if items.len() > 30 {
            // 200 years: a submenu per ten years, the current one first-level checked.
            for (k, chunk) in items.chunks(10).enumerate() {
                let Ok(sub) = CreatePopupMenu() else { continue };
                for (j, (label, _)) in chunk.iter().enumerate() {
                    item(sub, k * 10 + j, label);
                }
                let name = format!("{} – {}", chunk[0].0, chunk[chunk.len() - 1].0);
                let here = current / 10 == k;
                let flags = MF_POPUP | if here { MF_CHECKED } else { MF_STRING };
                let _ = AppendMenuW(h, flags, sub.0 as usize, &windows::core::HSTRING::from(name.as_str()));
            }
        } else {
            for (i, (label, _)) in items.iter().enumerate() {
                item(h, i, label);
            }
        }
        let mut p = POINT { x: unmirror(hwnd, at.right), y: at.bottom };
        let _ = ClientToScreen(hwnd, &mut p);
        let flags = TPM_RETURNCMD | TPM_RIGHTALIGN | TPM_LAYOUTRTL | TPM_TOPALIGN;
        let cmd = TrackPopupMenuEx(h, flags.0, p.x, p.y, hwnd, None);
        let _ = DestroyMenu(h);
        cmd.0 as usize
    };
    if let Some((_, d)) = chosen.checked_sub(1).and_then(|i| items.get(i)) {
        let d = *d;
        with_app(|app| {
            app.go_to(d);
            app.invalidate();
        });
    }
}

fn act(a: Action) {
    match a {
        Action::ChooseFolder => {
            choose_folder();
        }
        Action::Menu(m) => menu(m),
        Action::Mark(i) => {
            // No folder yet: ask for one, then mark.
            if with_app(|app| app.mark(i)) == Some(false) && choose_folder() {
                with_app(|app| app.mark(i));
            }
        }
        a => {
            with_app(|app| app.act(a));
        }
    }
}

/// The window (or dialog) as a 32-bit BMP, copied from the screen (PrintWindow mirrors
/// right-to-left windows).
fn capture(hwnd: HWND, path: &std::path::Path) {
    unsafe {
        let mut r = RECT::default();
        let _ = GetWindowRect(hwnd, &mut r);
        let (w, h) = (r.right - r.left, r.bottom - r.top);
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
        let Ok(bmp) = CreateDIBSection(mem, &info, DIB_RGB_COLORS, &mut bits, None, 0) else { return };
        let old = SelectObject(mem, bmp);
        let _ = UpdateWindow(hwnd);
        let _ = BitBlt(mem, 0, 0, w, h, screen, r.left, r.top, SRCCOPY | CAPTUREBLT);
        let pixels = std::slice::from_raw_parts(bits as *const u8, (w * h * 4) as usize);
        let mut file = Vec::with_capacity(54 + pixels.len());
        let size = 54 + pixels.len() as u32;
        file.extend_from_slice(b"BM");
        file.extend_from_slice(&size.to_le_bytes());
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

/// `--shot`: main window, the settings, the reminders; then the same dark; then exit.
fn shot_step() {
    let Some((dir, step, main)) = with_app(|app| {
        app.shot_step += 1;
        (app.shot.clone().unwrap_or_default(), app.shot_step, app.hwnd)
    }) else {
        return;
    };
    let dialog = HWND(DIALOG.get() as *mut _);
    let suffix = if step > 3 { "-dark" } else { "" };
    match step {
        1 | 4 => {
            capture(main, &dir.join(format!("main{suffix}.bmp")));
            act(Action::Settings);
        }
        2 | 5 => {
            capture(dialog, &dir.join(format!("settings{suffix}.bmp")));
            dialogs::close();
            act(Action::Reminders);
        }
        3 | 6 => {
            capture(dialog, &dir.join(format!("reminders{suffix}.bmp")));
            dialogs::close();
            if step == 3 {
                act(Action::ToggleTheme);
                act(Action::ToggleReviews);
                // The dark main window is wide (month and side panel) and shows the learning tab;
                // the light one is the default size.
                act(Action::Tab(1));
                unsafe {
                    let s = dpi_of(main).max(96) as f32 / 96.0;
                    let _ = SetWindowPos(
                        main,
                        None,
                        0,
                        0,
                        (1180.0 * s) as i32,
                        (760.0 * s) as i32,
                        SWP_NOZORDER | SWP_NOMOVE,
                    );
                }
            } else {
                act(Action::Weekly);
            }
        }
        7 => {
            capture(main, &dir.join("week-dark.bmp"));
            // A very narrow window: the week with the opened day.
            unsafe {
                let s = dpi_of(main).max(96) as f32 / 96.0;
                let _ =
                    SetWindowPos(main, None, 0, 0, (480.0 * s) as i32, (720.0 * s) as i32, SWP_NOZORDER | SWP_NOMOVE);
            }
        }
        8 => {
            capture(main, &dir.join("small-dark.bmp"));
            resize_bench(main, &dir.join("perf.txt"));
            unsafe { PostQuitMessage(0) };
        }
        _ => {}
    }
}

/// Resizes the window through narrow, wide and back in both views, painting each size at once,
/// and writes the times (the CI shots' perf.txt).
fn resize_bench(main: HWND, file: &std::path::Path) {
    use std::fmt::Write;
    let mut out = String::new();
    let s = unsafe { dpi_of(main).max(96) as f32 / 96.0 };
    for weekly in [false, true] {
        with_app(|app| app.settings.weekly = weekly);
        let mut times = Vec::new();
        let mut paints = Vec::new();
        for i in 0..120 {
            // 400..1400 and back, 6 heights.
            let k = if i < 60 { i } else { 119 - i };
            let (w, h) = (400.0 + k as f32 * 1000.0 / 59.0, 500.0 + (i % 6) as f32 * 60.0);
            let t = std::time::Instant::now();
            unsafe {
                let _ = SetWindowPos(main, None, 0, 0, (w * s) as i32, (h * s) as i32, SWP_NOZORDER | SWP_NOMOVE);
                let _ = RedrawWindow(main, None, None, RDW_INVALIDATE | RDW_UPDATENOW);
            }
            times.push(t.elapsed().as_secs_f64() * 1000.0);
            paints.push(with_app(|app| app.paint_ms).unwrap_or(0.0));
        }
        paints.sort_by(f64::total_cmp);
        let first = times[0];
        times.sort_by(f64::total_cmp);
        let avg = times.iter().sum::<f64>() / times.len() as f64;
        let _ = writeln!(
            out,
            "{}: {} resizes, first {first:.1} ms, avg {avg:.2} ms, median {:.2} ms, p95 {:.2} ms, max {:.2} ms; paint alone median {:.2} ms, max {:.2} ms",
            if weekly { "week" } else { "month" },
            times.len(),
            times[times.len() / 2],
            times[times.len() * 95 / 100],
            times[times.len() - 1],
            paints[paints.len() / 2],
            paints[paints.len() - 1],
        );
    }
    // The look at several sizes, both views (size-<view>-<w>x<h>).
    for weekly in [false, true] {
        with_app(|app| app.settings.weekly = weekly);
        for (w, h) in [(420, 640), (560, 700), (760, 560), (1000, 700)] {
            unsafe {
                let _ = SetWindowPos(
                    main,
                    None,
                    0,
                    0,
                    (w as f32 * s) as i32,
                    (h as f32 * s) as i32,
                    SWP_NOZORDER | SWP_NOMOVE,
                );
                let _ = RedrawWindow(main, None, None, RDW_INVALIDATE | RDW_UPDATENOW);
            }
            // The screen copy needs the composed frame.
            std::thread::sleep(std::time::Duration::from_millis(400));
            let view = if weekly { "week" } else { "month" };
            capture(main, &file.with_file_name(format!("size-{view}-{w}x{h}.bmp")));
        }
    }
    let fonts = with_app(|app| app.fonts.len()).unwrap_or(0);
    let _ = writeln!(out, "fonts cached: {fonts}");
    let _ = std::fs::write(file, out);
}

extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                // The window is mirrored only for its RTL title bar; the page lays itself out.
                SetLayout(hdc, DC_LAYOUT(0));
                with_app(|app| app.paint(hdc));
                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            }
            WM_ERASEBKGND => LRESULT(1),
            WM_SIZE => {
                with_app(|app| app.invalidate());
                LRESULT(0)
            }
            WM_MOUSEMOVE => {
                let (x, y) = (unmirror(hwnd, loword(lp.0 as usize)), hiword(lp.0 as usize));
                with_app(|app| {
                    if let Some((y0, s0)) = app.week_drag {
                        let view = app.week_view.bottom - app.week_view.top;
                        let max = (app.week_content - view).max(0);
                        // Scroll per pixel of thumb travel (the thumb is at least 24px tall).
                        let len = (view as i64 * view as i64 / app.week_content.max(1) as i64) as i32;
                        let len = len.max((24.0 * app.scale()) as i32);
                        let per = max as f32 / (view - len).max(1) as f32;
                        app.week_scroll = (s0 + ((y - y0) as f32 * per) as i32).clamp(0, max);
                        app.invalidate();
                        return;
                    }
                    let before = app.hit(app.mouse.0, app.mouse.1);
                    app.mouse = (x, y);
                    if app.hit(x, y) != before {
                        app.invalidate();
                    }
                    // A tooltip after a short rest on its target.
                    let key = app.tip_text(x, y);
                    if key != app.tip_key {
                        app.hide_tip();
                        if key.is_some() {
                            SetTimer(hwnd, TIMER_TIP, 600, None);
                        }
                        app.tip_key = key;
                    }
                });
                let mut t = TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE,
                    hwndTrack: hwnd,
                    dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut t);
                LRESULT(0)
            }
            WM_MOUSELEAVE => {
                with_app(|app| {
                    app.mouse = (-1, -1);
                    app.hide_tip();
                    app.invalidate();
                });
                LRESULT(0)
            }
            // Capture lost mid-drag (Alt+Tab, a dialog): the drag ends.
            WM_CAPTURECHANGED => {
                with_app(|app| app.week_drag = None);
                LRESULT(0)
            }
            WM_LBUTTONDOWN => {
                let (x, y) = (unmirror(hwnd, loword(lp.0 as usize)), hiword(lp.0 as usize));
                with_app(|app| {
                    if (app.weekly() || app.compact()) && app.week_thumb.is_some_and(|th| gfx::contains(&th, x, y)) {
                        app.week_drag = Some((y, app.week_scroll));
                        SetCapture(hwnd);
                    }
                });
                LRESULT(0)
            }
            WM_LBUTTONUP => {
                let (x, y) = (unmirror(hwnd, loword(lp.0 as usize)), hiword(lp.0 as usize));
                if with_app(|app| app.week_drag.take().is_some()) == Some(true) {
                    let _ = ReleaseCapture();
                    return LRESULT(0);
                }
                if let Some(Some(a)) = with_app(|app| {
                    app.hide_tip();
                    app.hit(x, y)
                }) {
                    act(a);
                }
                LRESULT(0)
            }
            // Middle click on a learning line opens it too (the app opens it in a new tab).
            WM_MBUTTONUP => {
                let (x, y) = (unmirror(hwnd, loword(lp.0 as usize)), hiword(lp.0 as usize));
                if let Some(Some(a @ Action::OpenLine(_))) = with_app(|app| app.hit(x, y)) {
                    act(a);
                }
                LRESULT(0)
            }
            WM_MOUSEWHEEL => {
                let delta = hiword(wp.0);
                let mut p = POINT { x: loword(lp.0 as usize), y: hiword(lp.0 as usize) };
                let _ = ScreenToClient(hwnd, &mut p);
                p.x = unmirror(hwnd, p.x);
                let ctrl = (wp.0 & 0x8) != 0;
                let month = with_app(|app| {
                    app.hide_tip();
                    if ctrl {
                        app.zoom(Some(if delta > 0 { 1.1 } else { 1.0 / 1.1 }));
                        return None;
                    }
                    let s = app.scale();
                    let compact = app.compact();
                    let mut rc = RECT::default();
                    let _ = GetClientRect(hwnd, &mut rc);
                    let fixed = app.side_scale;
                    let side = if app.settings.hide_side_panel { 0 } else { view::side_width(rc.right, fixed) };
                    if compact {
                        let view = app.week_view.bottom - app.week_view.top;
                        let max = (app.week_content - view).max(0);
                        app.week_scroll = (app.week_scroll - delta * (48.0 * s) as i32 / 120).clamp(0, max);
                        app.invalidate();
                        None
                    } else if p.x < side {
                        // The side panel is drawn at the fixed scale; the header and compact view at the fit.
                        let chrome = view::HEADER * s + view::TABS * fixed;
                        let ps = fixed;
                        let visible = rc.bottom - chrome as i32;
                        let max = (app.side_content - visible).max(0);
                        app.side_scroll = (app.side_scroll - delta * (48.0 * ps) as i32 / 120).clamp(0, max);
                        app.invalidate();
                        None
                    } else if app.weekly() && app.week_thumb.is_some() {
                        // A week taller than the window scrolls first.
                        let view = app.week_view.bottom - app.week_view.top;
                        let max = (app.week_content - view).max(0);
                        app.week_scroll = (app.week_scroll - delta * (48.0 * s) as i32 / 120).clamp(0, max);
                        app.invalidate();
                        None
                    } else {
                        Some(if delta > 0 { Action::Prev } else { Action::Next })
                    }
                });
                if let Some(Some(a)) = month {
                    act(a);
                }
                LRESULT(0)
            }
            WM_KEYDOWN => {
                // Ctrl with + / - / 0 (main row or keypad): zoom in, out, back to the fit.
                if GetKeyState(VK_CONTROL.0 as i32) < 0 {
                    let by = match wp.0 as u16 {
                        0xBB | 0x6B => Some(Some(1.1)),
                        0xBD | 0x6D => Some(Some(1.0 / 1.1)),
                        0x30 | 0x60 => Some(None),
                        _ => None,
                    };
                    if let Some(by) = by {
                        with_app(|app| app.zoom(by));
                        return LRESULT(0);
                    }
                    // Ctrl+L: dark or light.
                    if wp.0 == 0x4C {
                        act(Action::ToggleTheme);
                        return LRESULT(0);
                    }
                }
                // Arrows pick a day: left = the next day (right to left), up/down a week; in the
                // week view up/down is a day and left/right a week.
                let weekly = with_app(|app| app.weekly()).unwrap_or(false);
                let by = match (wp.0 as u16, weekly) {
                    (k, false) if k == VK_LEFT.0 => Some(1),
                    (k, false) if k == VK_RIGHT.0 => Some(-1),
                    (k, false) if k == VK_UP.0 => Some(-7),
                    (k, false) if k == VK_DOWN.0 => Some(7),
                    (k, true) if k == VK_LEFT.0 => Some(7),
                    (k, true) if k == VK_RIGHT.0 => Some(-7),
                    (k, true) if k == VK_UP.0 => Some(-1),
                    (k, true) if k == VK_DOWN.0 => Some(1),
                    _ => None,
                };
                let a = match wp.0 as u16 {
                    k if k == VK_PRIOR.0 => Some(Action::Prev),
                    k if k == VK_NEXT.0 => Some(Action::Next),
                    k if k == VK_HOME.0 => Some(Action::Today),
                    _ => by.and_then(|n| with_app(|app| Action::Pick(model::add_days(app.selected, n)))),
                };
                if let Some(a) = a {
                    act(a);
                }
                LRESULT(0)
            }
            WM_TIMER => {
                match wp.0 {
                    TIMER_NOW => {
                        with_app(|app| app.tick());
                    }
                    TIMER_SHOT => shot_step(),
                    TIMER_TIP => {
                        let _ = KillTimer(hwnd, TIMER_TIP);
                        with_app(|app| {
                            app.tip = app.tip_key.clone().map(|t| (t, app.mouse));
                            app.invalidate();
                        });
                    }
                    _ => {}
                }
                LRESULT(0)
            }
            WM_DPICHANGED => {
                let dpi = loword(wp.0);
                with_app(|app| {
                    app.s = dpi as f32 / 96.0;
                });
                let r = &*(lp.0 as *const RECT);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    r.left,
                    r.top,
                    r.right - r.left,
                    r.bottom - r.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                LRESULT(0)
            }
            WM_GETMINMAXINFO => {
                let s = dpi_of(hwnd).max(96) as f32 / 96.0;
                let info = &mut *(lp.0 as *mut MINMAXINFO);
                info.ptMinTrackSize = POINT { x: (380.0 * s) as i32, y: (400.0 * s) as i32 };
                LRESULT(0)
            }
            WM_DESTROY => {
                // Remember the window's size and place for the next start.
                let mut wp =
                    WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
                if GetWindowPlacement(hwnd, &mut wp).is_ok() {
                    let r = wp.rcNormalPosition;
                    with_app(|app| {
                        app.settings.window =
                            Some((r.left, r.top, r.right, r.bottom, wp.showCmd == SW_SHOWMAXIMIZED.0 as u32));
                        app.save_settings();
                    });
                }
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wp, lp),
        }
    }
}

/// The DPI of the monitor a window is on. Calls that exist on every Windows 10 (8.1 and later):
/// GetDpiForWindow / the *ForDpi calls need Windows 10 1607+, and an exe importing them does not
/// start on older builds. Per-monitor scaling itself comes from app.manifest (PerMonitorV2).
/// A client x of the mirrored main window (WS_EX_LAYOUTRTL) as the page's own left-to-right x,
/// and back (the flip is its own inverse).
fn unmirror(hwnd: HWND, x: i32) -> i32 {
    let mut rc = RECT::default();
    let _ = unsafe { GetClientRect(hwnd, &mut rc) };
    rc.right - x
}

pub(crate) unsafe fn dpi_of(hwnd: HWND) -> u32 {
    let (mut x, mut y) = (96u32, 96u32);
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    let _ = unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut x, &mut y) };
    x
}

pub fn run() {
    unsafe {
        let hinstance: HINSTANCE = GetModuleHandleW(None).unwrap_or_default().into();
        let class = w!("KleiKodeshCalendar");
        let wc = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(wndproc),
            hInstance: hinstance,
            hIcon: LoadIconW(hinstance, PCWSTR(1 as _)).unwrap_or_default(),
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            lpszClassName: class,
            ..Default::default()
        };
        RegisterClassW(&wc);
        dialogs::register(hinstance);

        let args: Vec<String> = std::env::args().collect();
        let shot = args.iter().position(|a| a == "--shot").and_then(|i| args.get(i + 1)).map(PathBuf::from);
        let settings_path = system::exe_dir().join(SETTINGS_FILE);
        let settings = if shot.is_some() { Settings::default() } else { Settings::load(&settings_path) };
        let start = today();
        let mut app = App {
            hwnd: HWND::default(),
            hinstance,
            s: 1.0,
            theme: gfx::theme(settings.dark),
            brush: CreateSolidBrush(COLORREF(gfx::theme(settings.dark).bg)),
            fonts: Fonts::default(),
            settings,
            settings_path,
            primary: Vec::new(),
            paint_ms: 0.0,
            month: (start.0, start.1),
            selected: start,
            today: start,
            cells: Vec::new(),
            week: Vec::new(),
            week_stale: false,
            specials: Vec::new(),
            zmanim: Vec::new(),
            place_path: String::new(),
            day_title: String::new(),
            lines: Vec::new(),
            marks: Vec::new(),
            has_log: false,
            log_error: String::new(),
            log: Log::default(),
            hits: Vec::new(),
            tips: Vec::new(),
            tip_key: None,
            tip: None,
            tomorrow: false,
            side_tab: 0,
            has_kitvei: system::kitvei_exe().is_some(),
            mouse: (-1, -1),
            side_scroll: 0,
            // The screenshots show a day opened.
            open: shot.is_some().then_some(0),
            reveal: false,
            side_content: 0,
            week_scroll: 0,
            week_content: 0,
            week_view: RECT::default(),
            week_thumb: None,
            week_drag: None,
            side_scale: 1.0,
            settings_dlg: None,
            reminders_dlg: None,
            shot,
            shot_step: 0,
        };
        if !model::loaded() {
            let text = format!("{} חסר ליד התוכנה. התקן את לוח השנה מחדש.", model::DLL);
            MessageBoxW(
                None,
                &windows::core::HSTRING::from(text),
                w!("לוח שנה"),
                MB_ICONERROR | MB_RTLREADING | MB_RIGHT,
            );
            return;
        }
        app.refresh_month();
        let dark = app.settings.dark;
        let shooting = app.shot.is_some();
        let saved_window = app.settings.window.filter(|_| !shooting);
        APP.with(|a| *a.borrow_mut() = Some(app));

        // Mirrored: the title bar reads right to left (icon and title on the right).
        let Ok(hwnd) = CreateWindowExW(
            WS_EX_LAYOUTRTL,
            class,
            w!("לוח שנה כתבי הקודש"),
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            DEFAULT_SIZE.0,
            DEFAULT_SIZE.1,
            None,
            None,
            hinstance,
            None,
        ) else {
            return;
        };
        let s = dpi_of(hwnd).max(96) as f32 / 96.0;
        // The default size in this screen's pixels (client area plus frame), centred on the work area.
        let mut frame = RECT {
            left: 0,
            top: 0,
            right: (DEFAULT_SIZE.0 as f32 * s) as i32,
            bottom: (DEFAULT_SIZE.1 as f32 * s) as i32,
        };
        let _ = AdjustWindowRectEx(&mut frame, WS_OVERLAPPEDWINDOW, false, WS_EX_LAYOUTRTL);
        let (w, h) = (frame.right - frame.left, frame.bottom - frame.top);
        let mut work = RECT::default();
        let _ = SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut work as *mut RECT as *mut _),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        );
        let (w, h) = (w.min(work.right - work.left), h.min(work.bottom - work.top));
        let x = work.left + (work.right - work.left - w) / 2;
        let y = work.top + (work.bottom - work.top - h) / 2;
        let _ = SetWindowPos(hwnd, None, x, y, w, h, SWP_NOZORDER);
        // The last size and place, when it is still on a screen.
        let mut show = SW_SHOW;
        if let Some((l, t, r, b, max)) = saved_window
            && r > l
            && b > t
            && !MonitorFromRect(&RECT { left: l, top: t, right: r, bottom: b }, MONITOR_DEFAULTTONULL).is_invalid()
        {
            let wp = WINDOWPLACEMENT {
                length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
                showCmd: SW_HIDE.0 as u32,
                rcNormalPosition: RECT { left: l, top: t, right: r, bottom: b },
                ..Default::default()
            };
            let _ = SetWindowPlacement(hwnd, &wp);
            if max {
                show = SW_SHOWMAXIMIZED;
            }
        }
        with_app(|app| {
            app.hwnd = hwnd;
            app.s = s;
            app.refresh_day();
        });
        dark_title(hwnd, dark);
        let _ = ShowWindow(hwnd, show);
        SetTimer(hwnd, TIMER_NOW, 30_000, None);
        if shooting {
            SetTimer(hwnd, TIMER_SHOT, 1500, None);
        }

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let dialog = HWND(DIALOG.get() as *mut _);
            // Tab between the dialog's controls, Enter = save, Escape = close.
            if !dialog.0.is_null() && IsDialogMessageW(dialog, &msg).as_bool() {
                continue;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        let _ = EnableWindow(hwnd, true);
    }
}
