//! The settings and reminders windows: Windows' own controls in a right-to-left popup over the
//! calendar (which is disabled while one is open). Tab moves between controls, Enter saves, Escape
//! closes (IsDialogMessageW in the message loop).

use std::cell::Cell;

use kleikodesh_zmanim::{Lang, ZmanName, opinion_group_list};
use reminders::{LocalTime, Reminder, ReminderError};
use windows::Win32::Foundation::SYSTEMTIME;
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateSolidBrush, DT_END_ELLIPSIS, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, DeleteObject, DrawTextW, FillRect,
    HBITMAP, HBRUSH, HDC, SetBkColor, SetBkMode, SetTextColor, TRANSPARENT,
};
use windows::Win32::UI::Controls::{DRAWITEMSTRUCT, MEASUREITEMSTRUCT, ODS_SELECTED};
use windows::Win32::UI::Controls::{ICC_DATE_CLASSES, INITCOMMONCONTROLSEX, InitCommonControlsEx, SetWindowTheme};
use windows::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, GetFocus, SetFocus};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, PCWSTR, w};

use super::{App, DIALOG, dark_title, hiword, icons, loword};
use crate::model;

const CLASS: PCWSTR = w!("KleiKodeshCalendarDialog");
const W: i32 = 420;
const M: i32 = 16;

// Control messages (winuser.h).
const LB_ADDSTRING: u32 = 0x180;
const LB_SETCURSEL: u32 = 0x186;
const LB_GETCURSEL: u32 = 0x188;
const LB_RESETCONTENT: u32 = 0x184;
const LB_GETTEXT: u32 = 0x189;
const LB_SETITEMDATA: u32 = 0x19A;
const LB_GETITEMDATA: u32 = 0x199;
const BM_SETIMAGE: u32 = 0xF7;
const LB_GETTOPINDEX: u32 = 0x18E;
const LB_SETTOPINDEX: u32 = 0x197;
const CB_ADDSTRING: u32 = 0x143;
const CB_GETCURSEL: u32 = 0x147;
const CB_RESETCONTENT: u32 = 0x14B;
const CB_SETCURSEL: u32 = 0x14E;
const BM_GETCHECK: u32 = 0xF0;
const BM_SETCHECK: u32 = 0xF1;
const EM_SETCUEBANNER: u32 = 0x1501;
const CB_SETCUEBANNER: u32 = 0x1703;
const DTM_GETSYSTEMTIME: u32 = 0x1001;
const DTM_SETSYSTEMTIME: u32 = 0x1002;
const DTM_SETFORMATW: u32 = 0x1032;
const DTS_TIMEFORMAT: u32 = 0x9;
const EN_CHANGE: i32 = 0x300;
const SEL_CHANGE: i32 = 1;
const LBN_DBLCLK: i32 = 2;

// Settings.
const SEARCH: i32 = 100;
const RESULTS: i32 = 101;
const COUNTRY: i32 = 102;
const CITY: i32 = 103;
const PLACE: i32 = 104;
const COMMUNITY: i32 = 105;
const OPINIONS: i32 = 106;
const RESET: i32 = 107;
// Reminders.
const LIST: i32 = 201;
const NEW: i32 = 202;
const EDIT: i32 = 203;
const DELETE: i32 = 204;
const TITLE: i32 = 205;
const NOTE: i32 = 206;
const TIME: i32 = 207;
const STYLE: i32 = 208;
const SOUND: i32 = 209;
const SNOOZE: i32 = 210;
const ERROR: i32 = 211;
const FORM_CANCEL: i32 = 212;
/// The form's labels (hidden with it).
const FORM_LABELS: [i32; 4] = [220, 221, 222, 223];
const LEGEND: i32 = 224;
const OK: i32 = 1;
const CANCEL: i32 = 2;

const STYLES: [(&str, &str); 3] = [
    ("brief", "קצרה - נעלמת מעצמה"),
    ("reminder", "תזכורת - נשארת עד שסוגרים"),
    ("alarm", "התראה - נשארת והצליל חוזר"),
];
const SOUNDS: [(&str, &str); 9] = [
    ("none", "ללא צליל"),
    ("default", "ברירת מחדל של Windows"),
    ("reminder", "תזכורת"),
    ("sms", "הודעה"),
    ("mail", "דואר"),
    ("im", "הודעה מיידית"),
    ("alarm", "התראה 1 (חוזרת)"),
    ("alarm2", "התראה 2 (חוזרת)"),
    ("call", "שיחת טלפון (חוזרת)"),
];
const REPEATING: [&str; 3] = ["alarm", "alarm2", "call"];

thread_local! {
    /// The open dialog's colours (background, text, error text) and background brush.
    static COLORS: Cell<(u32, u32, u32, isize)> = const { Cell::new((0xffffff, 0, 0x1c2bc4, 0)) };
    /// The open dialog's scale (DPI) and the button images it owns (deleted with it).
    static SCALE: Cell<f32> = const { Cell::new(1.0) };
    static BITMAPS: std::cell::RefCell<Vec<isize>> = const { std::cell::RefCell::new(Vec::new()) };
}

pub struct SettingsDialog {
    hwnd: HWND,
    /// The country whose cities are listed (may differ from the place's while choosing).
    country: String,
    country_codes: Vec<String>,
    city_ids: Vec<u32>,
    place_ids: Vec<u32>,
    search_ids: Vec<u32>,
    community_ids: Vec<String>,
    /// The opinions list's rows: None = a group's header.
    opinions: Vec<Option<ZmanName>>,
}

pub struct RemindersDialog {
    hwnd: HWND,
    list: Vec<Reminder>,
    /// The reminder in the form ("" = a new one).
    editing: String,
    sound_keys: Vec<&'static str>,
}

fn wz(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

fn send(h: HWND, msg: u32, wp: usize, lp: isize) -> isize {
    unsafe { SendMessageW(h, msg, WPARAM(wp), LPARAM(lp)).0 }
}

fn item(dlg: HWND, id: i32) -> HWND {
    unsafe { GetDlgItem(dlg, id).unwrap_or_default() }
}

fn add(h: HWND, msg: u32, text: &str) {
    let t = wz(text);
    send(h, msg, 0, t.as_ptr() as isize);
}

fn text_of(h: HWND) -> String {
    let mut buf = [0u16; 512];
    let n = unsafe { GetWindowTextW(h, &mut buf) } as usize;
    String::from_utf16_lossy(&buf[..n])
}

fn set_text(h: HWND, s: &str) {
    unsafe {
        let _ = SetWindowTextW(h, &HSTRING::from(s));
    }
}

fn selected(h: HWND, msg: u32) -> Option<usize> {
    usize::try_from(send(h, msg, 0, 0)).ok()
}

pub fn register(hinstance: HINSTANCE) {
    // The time picker (comctl32 v6, from the manifest).
    let icc =
        INITCOMMONCONTROLSEX { dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32, dwICC: ICC_DATE_CLASSES };
    unsafe {
        let _ = InitCommonControlsEx(&icc);
    }
    let wc = WNDCLASSW {
        lpfnWndProc: Some(dlgproc),
        hInstance: hinstance,
        hCursor: unsafe { LoadCursorW(None, IDC_ARROW).unwrap_or_default() },
        lpszClassName: CLASS,
        ..Default::default()
    };
    unsafe { RegisterClassW(&wc) };
}

/// Builds controls in logical pixels on a right-to-left dialog (x counts from the right edge).
struct Builder<'a> {
    app: &'a mut App,
    dlg: HWND,
}

impl Builder<'_> {
    #[allow(clippy::too_many_arguments)]
    fn add(&mut self, class: PCWSTR, text: &str, style: u32, ex: u32, x: i32, y: i32, w: i32, h: i32, id: i32) -> HWND {
        let s = self.app.dialog_scale();
        let px = |v: i32| (v as f32 * s).round() as i32;
        unsafe {
            let h = CreateWindowExW(
                WINDOW_EX_STYLE(ex),
                class,
                &HSTRING::from(text),
                WINDOW_STYLE(WS_CHILD.0 | WS_VISIBLE.0 | style),
                px(x),
                px(y),
                px(w),
                px(h),
                self.dlg,
                HMENU(id as isize as *mut _),
                self.app.hinstance,
                None,
            )
            .unwrap_or_default();
            let font = self.app.fonts.get(super::gfx::NORMAL, s);
            send(h, WM_SETFONT, font.0 as usize, 1);
            if self.app.theme.dark {
                let combo = class == w!("COMBOBOX") || class == w!("EDIT");
                let _ = SetWindowTheme(h, if combo { w!("DarkMode_CFD") } else { w!("DarkMode_Explorer") }, None);
            }
            h
        }
    }

    fn label(&mut self, text: &str, x: i32, y: i32, w: i32) {
        self.add(w!("STATIC"), text, 0, 0, x, y, w, 18, -1);
    }

    fn label_id(&mut self, text: &str, x: i32, y: i32, w: i32, id: i32) {
        self.add(w!("STATIC"), text, 0, 0, x, y, w, 18, id);
    }

    fn edit(&mut self, x: i32, y: i32, w: i32, id: i32) -> HWND {
        let ex = WS_EX_CLIENTEDGE.0;
        self.add(w!("EDIT"), "", WS_TABSTOP.0 | ES_AUTOHSCROLL as u32, ex, x, y, w, 26, id)
    }

    fn combo(&mut self, x: i32, y: i32, w: i32, id: i32) {
        self.add(w!("COMBOBOX"), "", WS_TABSTOP.0 | WS_VSCROLL.0 | CBS_DROPDOWNLIST as u32, 0, x, y, w, 320, id);
    }

    fn list(&mut self, x: i32, y: i32, w: i32, h: i32, id: i32) {
        let style = WS_TABSTOP.0 | WS_VSCROLL.0 | (LBS_NOTIFY | LBS_NOINTEGRALHEIGHT) as u32;
        self.add(w!("LISTBOX"), "", style, WS_EX_CLIENTEDGE.0, x, y, w, h, id);
    }

    /// The widget's icon on a button, beside its text.
    fn icon(&mut self, id: i32, icon: &'static super::gfx::Icon) {
        let n = (16.0 * self.app.dialog_scale()).round() as usize;
        let bmp = super::gfx::icon_bitmap(icon, n, self.app.theme.text);
        BITMAPS.with(|b| b.borrow_mut().push(bmp.0 as isize));
        send(item(self.dlg, id), BM_SETIMAGE, IMAGE_BITMAP.0 as usize, bmp.0 as isize);
    }

    fn button(&mut self, text: &str, x: i32, y: i32, w: i32, id: i32, default: bool) {
        let style = WS_TABSTOP.0 | if default { BS_DEFPUSHBUTTON } else { BS_PUSHBUTTON } as u32;
        self.add(w!("BUTTON"), text, style, 0, x, y, w, 28, id);
    }
}

/// A right-to-left popup of `height` logical pixels, centred over the calendar.
fn create(app: &mut App, title: &str, height: i32) -> Option<HWND> {
    if DIALOG.get() != 0 {
        return None;
    }
    let t = app.theme;
    COLORS.set((t.bg, t.text, t.danger, app.brush.0 as isize));
    SCALE.set(app.dialog_scale());
    let px = |v: i32| (v as f32 * app.dialog_scale()).round() as i32;
    let style = WS_POPUP | WS_CAPTION | WS_SYSMENU;
    let ex = WS_EX_LAYOUTRTL | WS_EX_DLGMODALFRAME | WS_EX_CONTROLPARENT;
    let mut r = RECT { left: 0, top: 0, right: px(W), bottom: px(height) };
    unsafe {
        let _ = AdjustWindowRectEx(&mut r, style, false, ex);
        let mut main = RECT::default();
        let _ = GetWindowRect(app.hwnd, &mut main);
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        let x = main.left + (main.right - main.left - w) / 2;
        let y = main.top + (main.bottom - main.top - h) / 2;
        let hwnd =
            CreateWindowExW(ex, CLASS, &HSTRING::from(title), style, x, y, w, h, app.hwnd, None, app.hinstance, None)
                .ok()?;
        dark_title(hwnd, t.dark);
        DIALOG.set(hwnd.0 as isize);
        Some(hwnd)
    }
}

fn show(hwnd: HWND, owner: HWND, focus: HWND) {
    unsafe {
        let _ = EnableWindow(owner, false);
        let _ = ShowWindow(hwnd, SW_SHOW);
        let _ = SetFocus(focus);
    }
}

/// Closes the open dialog (the calendar is enabled first, so it gets the focus back).
pub fn close() {
    let hwnd = HWND(DIALOG.get() as *mut _);
    if hwnd.0.is_null() {
        return;
    }
    unsafe {
        if let Ok(owner) = GetWindow(hwnd, GW_OWNER) {
            let _ = EnableWindow(owner, true);
        }
        let _ = DestroyWindow(hwnd);
    }
}

// ── Settings ──────────────────────────────────────────────────────────────

pub fn open_settings(app: &mut App) {
    let Some(hwnd) = create(app, "הגדרות זמני היום", 616) else { return };
    let third = (W - 2 * M - 16) / 3;
    let mut b = Builder { app, dlg: hwnd };
    b.label("חיפוש מקום", M, 14, W - 2 * M);
    let search = b.edit(M, 34, W - 2 * M, SEARCH);
    b.list(M, 64, W - 2 * M, 90, RESULTS);
    b.label("עיר לזמני היום", M, 164, W - 2 * M);
    b.combo(M, 184, third, COUNTRY);
    b.combo(M + third + 8, 184, third, CITY);
    b.combo(M + 2 * (third + 8), 184, third, PLACE);
    b.label("מנהג הקהילה", M, 222, W - 2 * M);
    b.combo(M, 242, W - 2 * M, COMMUNITY);
    b.label("בחירת שיטות (לחיצה מוסיפה או מסירה)", M, 280, W - 2 * M);
    b.list(M, 300, W - 2 * M, 240, OPINIONS);
    // The rounding marks' legend.
    b.label_id("18:05+ בעיגול כלפי מטה          18:05- בעיגול כלפי מעלה", M, 548, W - 2 * M, LEGEND);
    b.button("חזרה לרשימה הרגילה", M, 574, 170, RESET, false);
    b.button("סגור", W - M - 100, 574, 100, CANCEL, true);
    b.icon(CANCEL, &icons::DISMISS_20_REGULAR);
    let app = b.app;
    add(item(hwnd, CITY), CB_SETCUEBANNER, "בחר עיר");
    app.settings_dlg = Some(SettingsDialog {
        hwnd,
        country: String::new(),
        country_codes: Vec::new(),
        city_ids: Vec::new(),
        place_ids: Vec::new(),
        search_ids: Vec::new(),
        community_ids: Vec::new(),
        opinions: Vec::new(),
    });
    fill_settings(app);
    show(hwnd, app.hwnd, search);
}

/// The place, community and opinion controls from the settings.
fn fill_settings(app: &mut App) {
    let (Some(d), Some(tree)) = (app.settings_dlg.as_mut(), app.tree.as_ref()) else { return };
    let h = d.hwnd;
    let id = app.settings.place();
    let place_country = tree.country_of(id).to_string();
    if d.country.is_empty() {
        d.country = place_country.clone();
    }
    let country = item(h, COUNTRY);
    send(country, CB_RESETCONTENT, 0, 0);
    d.country_codes = tree.countries.iter().map(|c| c.key.clone()).collect();
    for c in &tree.countries {
        add(country, CB_ADDSTRING, &c.name);
    }
    let ci = d.country_codes.iter().position(|c| *c == d.country).map_or(-1, |i| i as isize);
    send(country, CB_SETCURSEL, ci as usize, 0);

    let city = item(h, CITY);
    send(city, CB_RESETCONTENT, 0, 0);
    let cities = tree.cities_of(&d.country);
    d.city_ids = cities.iter().map(|c| c.key).collect();
    for c in cities.iter() {
        add(city, CB_ADDSTRING, &c.name);
    }
    let this_city = tree.city_of(id);
    let in_country = d.country == place_country;
    let ci = if in_country { d.city_ids.iter().position(|c| *c == this_city).map_or(-1, |i| i as isize) } else { -1 };
    send(city, CB_SETCURSEL, ci as usize, 0);

    let place = item(h, PLACE);
    send(place, CB_RESETCONTENT, 0, 0);
    let places = if in_country { tree.places_of(this_city) } else { Default::default() };
    d.place_ids = places.iter().map(|p| p.key).collect();
    for p in places.iter() {
        add(place, CB_ADDSTRING, if p.key == this_city { "כל העיר" } else { &p.name });
    }
    let pi = d.place_ids.iter().position(|p| *p == id).map_or(-1, |i| i as isize);
    send(place, CB_SETCURSEL, pi as usize, 0);
    // The neighbourhood only where the city has more than one.
    unsafe {
        let _ = ShowWindow(place, if d.place_ids.len() > 1 { SW_SHOW } else { SW_HIDE });
    }

    let community = item(h, COMMUNITY);
    send(community, CB_RESETCONTENT, 0, 0);
    let communities = app.assets.list_communities(Lang::He).unwrap_or_default();
    d.community_ids = communities.iter().map(|(id, _)| id.clone()).collect();
    for (_, name) in &communities {
        add(community, CB_ADDSTRING, name);
    }
    let chosen =
        if app.settings.community.is_empty() { kleikodesh_zmanim::DEFAULT_COMMUNITY } else { &app.settings.community };
    let ci = d.community_ids.iter().position(|c| c == chosen).unwrap_or(0);
    send(community, CB_SETCURSEL, ci, 0);

    // ☑/☐ before each opinion; the list keeps its scroll position.
    let shown = model::shown_lines(app.assets, &app.settings, id);
    let list = item(h, OPINIONS);
    let top = send(list, LB_GETTOPINDEX, 0, 0);
    send(list, LB_RESETCONTENT, 0, 0);
    d.opinions.clear();
    for (group, names) in opinion_group_list() {
        d.opinions.push(None);
        add(list, LB_ADDSTRING, &format!("── {} ──", model::group_label(group)));
        for name in names {
            d.opinions.push(Some(name));
            let mark = if shown.contains(&name) { "☑" } else { "☐" };
            add(list, LB_ADDSTRING, &format!("{mark}  {}", model::zman_full_label(name)));
        }
    }
    send(list, LB_SETTOPINDEX, top.max(0) as usize, 0);
    unsafe {
        // "Back to the usual list" only when the list is the user's own.
        let _ = ShowWindow(item(h, RESET), if app.settings.shown.is_some() { SW_SHOW } else { SW_HIDE });
    }
}

fn pick_place(app: &mut App, id: u32) {
    app.settings.place_id = Some(id);
    app.save_settings();
    app.load_place();
    if let Some(d) = app.settings_dlg.as_mut() {
        d.country.clear();
    }
    fill_settings(app);
    app.week_stale = true;
    app.refresh_month();
    app.refresh_zmanim();
    app.invalidate();
}

fn settings_command(app: &mut App, id: i32, code: i32) {
    let Some(d) = app.settings_dlg.as_mut() else { return };
    let h = d.hwnd;
    match (id, code) {
        (SEARCH, EN_CHANGE) => {
            let text = text_of(item(h, SEARCH));
            let found = if text.trim().is_empty() {
                Vec::new()
            } else {
                app.assets.search_places(text.trim(), Lang::He, 12).unwrap_or_default()
            };
            d.search_ids = found.iter().map(|(id, _)| *id).collect();
            let list = item(h, RESULTS);
            send(list, LB_RESETCONTENT, 0, 0);
            for (pid, name) in &found {
                let path = app.tree.as_ref().map(|t| model::place_path(t, *pid));
                add(list, LB_ADDSTRING, path.as_deref().unwrap_or(name));
            }
        }
        (RESULTS, SEL_CHANGE) => {
            let i = selected(item(h, RESULTS), LB_GETCURSEL);
            if let Some(&pid) = i.and_then(|i| d.search_ids.get(i)) {
                pick_place(app, pid);
            }
        }
        (COUNTRY, SEL_CHANGE) => {
            let i = selected(item(h, COUNTRY), CB_GETCURSEL);
            if let Some(c) = i.and_then(|i| d.country_codes.get(i)) {
                d.country = c.clone();
                fill_settings(app);
            }
        }
        (CITY, SEL_CHANGE) => {
            let i = selected(item(h, CITY), CB_GETCURSEL);
            if let Some(&pid) = i.and_then(|i| d.city_ids.get(i)) {
                pick_place(app, pid);
            }
        }
        (PLACE, SEL_CHANGE) => {
            let i = selected(item(h, PLACE), CB_GETCURSEL);
            if let Some(&pid) = i.and_then(|i| d.place_ids.get(i)) {
                pick_place(app, pid);
            }
        }
        (COMMUNITY, SEL_CHANGE) => {
            let i = selected(item(h, COMMUNITY), CB_GETCURSEL);
            let Some(c) = i.and_then(|i| d.community_ids.get(i)).cloned() else { return };
            // A new community starts the shown lines over from its preset.
            app.settings.community = if c == kleikodesh_zmanim::DEFAULT_COMMUNITY { String::new() } else { c };
            app.settings.shown = None;
            app.save_settings();
            fill_settings(app);
            app.week_stale = true;
            app.refresh_zmanim();
            app.invalidate();
        }
        (OPINIONS, SEL_CHANGE) => {
            let list = item(h, OPINIONS);
            let i = selected(list, LB_GETCURSEL);
            send(list, LB_SETCURSEL, usize::MAX, 0);
            let Some(Some(name)) = i.and_then(|i| d.opinions.get(i)).copied() else { return };
            let mut shown = model::shown_lines(app.assets, &app.settings, app.settings.place());
            if !shown.remove(&name) {
                shown.insert(name);
            }
            app.settings.shown =
                Some(ZmanName::ALL.iter().filter(|n| shown.contains(n)).map(|n| n.as_str().to_string()).collect());
            app.save_settings();
            fill_settings(app);
            app.week_stale = true;
            app.refresh_zmanim();
            app.invalidate();
        }
        (RESET, _) => {
            app.settings.shown = None;
            app.save_settings();
            fill_settings(app);
            app.week_stale = true;
            app.refresh_zmanim();
            app.invalidate();
        }
        _ => {}
    }
}

// ── Reminders ─────────────────────────────────────────────────────────────

pub fn open_reminders(app: &mut App) {
    let title = format!("תזכורות Windows · {}", app.day_title);
    let Some(hwnd) = create(app, &title, 520) else { return };
    let full = W - 2 * M;
    let mut b = Builder { app, dlg: hwnd };
    b.add(
        w!("STATIC"),
        "נשמרות ב-Windows ולא בכתבי הקודש: Windows מציג כל תזכורת בזמנה, גם כשהתוכנה סגורה.",
        0,
        0,
        M,
        12,
        full,
        36,
        -1,
    );
    // Drawn by us: the muted-speaker icon on a silent reminder.
    let style =
        WS_TABSTOP.0 | WS_VSCROLL.0 | (LBS_NOTIFY | LBS_NOINTEGRALHEIGHT | LBS_OWNERDRAWFIXED | LBS_HASSTRINGS) as u32;
    b.add(w!("LISTBOX"), "", style, WS_EX_CLIENTEDGE.0, M, 52, full, 104, LIST);
    b.button("הוסף תזכורת Windows", M, 164, 170, NEW, false);
    b.button("עריכה", M + 178, 164, 90, EDIT, false);
    b.button("מחיקה", M + 276, 164, 90, DELETE, false);
    b.label_id("מה להזכיר", M, 206, full, FORM_LABELS[0]);
    let title = b.edit(M, 226, full, TITLE);
    let note = b.edit(M, 258, full, NOTE);
    add(note, EM_SETCUEBANNER, "שורה נוספת (לא חובה)");
    b.label_id("שעה", M, 294, 80, FORM_LABELS[1]);
    b.label_id("סגנון", M + 96, 294, full - 96, FORM_LABELS[2]);
    let time = b.add(w!("SysDateTimePick32"), "", WS_TABSTOP.0 | DTS_TIMEFORMAT, 0, M, 314, 80, 26, TIME);
    add(time, DTM_SETFORMATW, "HH:mm");
    b.combo(M + 96, 314, full - 96, STYLE);
    b.label_id("צליל", M, 350, full, FORM_LABELS[3]);
    b.combo(M, 370, full, SOUND);
    b.add(
        w!("BUTTON"),
        "כפתור נודניק (מ-5 דקות עד שעה)",
        WS_TABSTOP.0 | BS_AUTOCHECKBOX as u32,
        0,
        M,
        406,
        full,
        24,
        SNOOZE,
    );
    b.add(w!("STATIC"), "", 0, 0, M, 440, full, 34, ERROR);
    b.button("שמור", M, 480, 100, OK, true);
    b.button("ביטול", M + 108, 480, 100, FORM_CANCEL, false);
    b.button("סגור", W - M - 100, 480, 100, CANCEL, false);
    b.icon(NEW, &icons::ADD_20_REGULAR);
    b.icon(DELETE, &icons::DELETE_20_REGULAR);
    b.icon(CANCEL, &icons::DISMISS_20_REGULAR);
    let app = b.app;
    let style = item(hwnd, STYLE);
    for (_, label) in STYLES {
        add(style, CB_ADDSTRING, label);
    }
    app.reminders_dlg =
        Some(RemindersDialog { hwnd, list: Vec::new(), editing: String::new(), sound_keys: Vec::new() });
    fill_reminders(app);
    open_form(app, None);
    // The form opens at once only on a day without reminders.
    let empty = app.reminders_dlg.as_ref().is_some_and(|d| d.list.is_empty());
    show_form(hwnd, empty);
    show(hwnd, app.hwnd, if empty { title } else { item(hwnd, LIST) });
}

const FORM: [i32; 9] = [TITLE, NOTE, TIME, STYLE, SOUND, SNOOZE, ERROR, OK, FORM_CANCEL];

fn form_shown(h: HWND) -> bool {
    unsafe { IsWindowVisible(item(h, TITLE)).as_bool() }
}

/// The form below the list, or the "add" button in its place.
fn show_form(h: HWND, on: bool) {
    unsafe {
        for id in FORM.iter().chain(FORM_LABELS.iter()) {
            let _ = ShowWindow(item(h, *id), if on { SW_SHOW } else { SW_HIDE });
        }
        let _ = EnableWindow(item(h, NEW), !on);
        if on {
            let _ = SetFocus(item(h, TITLE));
        }
    }
}

fn fill_reminders(app: &mut App) {
    let Some(d) = app.reminders_dlg.as_mut() else { return };
    d.list = reminders::list(app.selected, app.selected).unwrap_or_default();
    let list = item(d.hwnd, LIST);
    send(list, LB_RESETCONTENT, 0, 0);
    if d.list.is_empty() {
        add(list, LB_ADDSTRING, "אין תזכורות Windows ביום זה");
    }
    for (i, r) in d.list.iter().enumerate() {
        add(list, LB_ADDSTRING, &format!("{:02}:{:02}  {}", r.time.hour, r.time.minute, r.title));
        send(list, LB_SETITEMDATA, i, (r.sound == "none") as isize);
    }
}

/// The sounds the style allows (the repeating ones with the alarm style only); keeps `sound` when
/// it is still offered, else Windows' default.
fn set_sounds(d: &mut RemindersDialog, style: usize, sound: &str) {
    let alarm = STYLES[style.min(2)].0 == "alarm";
    let offered: Vec<&(&str, &str)> = SOUNDS.iter().filter(|(k, _)| alarm || !REPEATING.contains(k)).collect();
    d.sound_keys = offered.iter().map(|(k, _)| *k).collect();
    let combo = item(d.hwnd, SOUND);
    send(combo, CB_RESETCONTENT, 0, 0);
    for (_, label) in &offered {
        add(combo, CB_ADDSTRING, label);
    }
    let i = d.sound_keys.iter().position(|k| *k == sound).or_else(|| d.sound_keys.iter().position(|k| *k == "default"));
    send(combo, CB_SETCURSEL, i.unwrap_or(0), 0);
}

fn open_form(app: &mut App, r: Option<Reminder>) {
    let Some(d) = app.reminders_dlg.as_mut() else { return };
    let r = r.unwrap_or_else(|| Reminder {
        id: String::new(),
        title: String::new(),
        note: String::new(),
        time: LocalTime { hour: 20, minute: 0, ..Default::default() },
        sound: "default".into(),
        style: "reminder".into(),
        snooze: false,
    });
    let h = d.hwnd;
    d.editing = r.id.clone();
    set_text(item(h, TITLE), &r.title);
    set_text(item(h, NOTE), &r.note);
    let st = SYSTEMTIME {
        wYear: 2000,
        wMonth: 1,
        wDay: 1,
        wHour: r.time.hour as u16,
        wMinute: r.time.minute as u16,
        ..Default::default()
    };
    send(item(h, TIME), DTM_SETSYSTEMTIME, 0, &st as *const SYSTEMTIME as isize);
    let style = STYLES.iter().position(|(k, _)| *k == r.style).unwrap_or(1);
    send(item(h, STYLE), CB_SETCURSEL, style, 0);
    set_sounds(d, style, &r.sound);
    send(item(h, SNOOZE), BM_SETCHECK, r.snooze as usize, 0);
    set_text(item(h, ERROR), "");
}

fn save_reminder(app: &mut App) {
    let Some(d) = app.reminders_dlg.as_mut() else { return };
    let h = d.hwnd;
    let title = text_of(item(h, TITLE)).trim().to_string();
    if title.is_empty() {
        unsafe {
            let _ = SetFocus(item(h, TITLE));
        }
        return;
    }
    let mut st = SYSTEMTIME::default();
    send(item(h, TIME), DTM_GETSYSTEMTIME, 0, &mut st as *mut SYSTEMTIME as isize);
    let (hour, minute) = (st.wHour as u32, st.wMinute as u32);
    let (year, month, day) = app.selected;
    let sound = selected(item(h, SOUND), CB_GETCURSEL).and_then(|i| d.sound_keys.get(i)).copied();
    let style = selected(item(h, STYLE), CB_GETCURSEL).unwrap_or(1).min(2);
    let r = Reminder {
        id: d.editing.clone(),
        title,
        note: text_of(item(h, NOTE)).trim().to_string(),
        time: LocalTime { year, month, day, hour, minute },
        sound: sound.unwrap_or("default").into(),
        style: STYLES[style].0.into(),
        snooze: send(item(h, SNOOZE), BM_GETCHECK, 0, 0) == 1,
    };
    match reminders::save(&r) {
        Ok(_) => {
            fill_reminders(app);
            open_form(app, None);
            show_form(h, false);
        }
        Err(ReminderError::Past) => set_text(item(h, ERROR), "השעה הזו כבר עברה"),
        Err(_) => set_text(item(h, ERROR), "לא הצלחנו לשמור את התזכורת"),
    }
}

fn reminders_command(app: &mut App, id: i32, code: i32) {
    let Some(d) = app.reminders_dlg.as_mut() else { return };
    let h = d.hwnd;
    let chosen = selected(item(h, LIST), LB_GETCURSEL).and_then(|i| d.list.get(i)).cloned();
    match (id, code) {
        (NEW, _) => {
            open_form(app, None);
            show_form(h, true);
        }
        (EDIT, _) | (LIST, LBN_DBLCLK) => {
            if chosen.is_some() {
                open_form(app, chosen);
                show_form(h, true);
            }
        }
        (DELETE, _) => {
            if let Some(r) = chosen {
                let failed = reminders::delete(&r.id).is_err();
                fill_reminders(app);
                set_text(item(h, ERROR), if failed { "לא הצלחנו לשמור את התזכורת" } else { "" });
                if failed {
                    let _ = unsafe { ShowWindow(item(h, ERROR), SW_SHOW) };
                }
            }
        }
        (FORM_CANCEL, _) => {
            cancel_form(app);
        }
        (OK, _) if !form_shown(h) => {}
        (STYLE, SEL_CHANGE) => {
            let style = selected(item(h, STYLE), CB_GETCURSEL).unwrap_or(1);
            let sound = selected(item(h, SOUND), CB_GETCURSEL).and_then(|i| d.sound_keys.get(i)).copied();
            set_sounds(d, style, sound.unwrap_or("default"));
        }
        (OK, _) => save_reminder(app),
        _ => {}
    }
}

/// Cancel / Escape: the form closes first (when there are reminders to go back to), then the dialog.
fn cancel_form(app: &mut App) -> bool {
    let Some(d) = app.reminders_dlg.as_ref() else { return false };
    if form_shown(d.hwnd) && !d.list.is_empty() {
        show_form(d.hwnd, false);
        unsafe {
            let _ = SetFocus(item(d.hwnd, LIST));
        }
        return true;
    }
    false
}

/// A reminders row: its text right to left, the muted-speaker icon when it is silent.
fn draw_reminder(d: &DRAWITEMSTRUCT) {
    if d.itemID == u32::MAX {
        return;
    }
    let (bg, text, _, _) = COLORS.get();
    let selected = d.itemState.0 & ODS_SELECTED.0 != 0;
    let fill = if selected { super::gfx::mix(bg, text, 0.12) } else { bg };
    let mut buf = [0u16; 512];
    let n = send(d.hwndItem, LB_GETTEXT, d.itemID as usize, buf.as_mut_ptr() as isize).max(0) as usize;
    let mute = send(d.hwndItem, LB_GETITEMDATA, d.itemID as usize, 0) == 1;
    let s = SCALE.get();
    unsafe {
        let brush = CreateSolidBrush(COLORREF(fill));
        FillRect(d.hDC, &d.rcItem, brush);
        let _ = DeleteObject(brush);
        SetBkMode(d.hDC, TRANSPARENT);
        SetTextColor(d.hDC, COLORREF(text));
        let pad = (8.0 * s) as i32;
        let mut r = RECT { left: d.rcItem.left + pad, right: d.rcItem.right - pad, ..d.rcItem };
        // The dialog is mirrored (right to left already): "left" is its right edge, where Hebrew
        // starts; DT_RTLREADING on a mirrored DC would turn the order back.
        let flags = DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX;
        DrawTextW(d.hDC, &mut buf[..n], &mut r, flags);
        if mute {
            let mut fonts = super::gfx::Fonts::default();
            let c = super::gfx::Canvas { dc: d.hDC, s, fonts: &mut fonts };
            let size = (20.0 * s) as i32;
            let icon_r = RECT { left: d.rcItem.right - pad - size, right: d.rcItem.right - pad, ..d.rcItem };
            c.icon(icon_r, &icons::SPEAKER_MUTE_20_REGULAR, text, 16.0);
        }
    }
}

extern "system" fn dlgproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_COMMAND => {
                let (id, code) = (loword(wp.0), hiword(wp.0));
                if id == CANCEL {
                    // Escape in the reminders closes the form before the dialog.
                    let handled = code == 0
                        && super::with_app(|app| {
                            app.reminders_dlg.as_ref().is_some_and(|d| d.hwnd == hwnd)
                                && GetFocus() != item(hwnd, CANCEL)
                                && cancel_form(app)
                        })
                        .unwrap_or(false);
                    if !handled {
                        close();
                    }
                } else {
                    super::with_app(|app| {
                        if app.settings_dlg.as_ref().is_some_and(|d| d.hwnd == hwnd) {
                            settings_command(app, id, code);
                        } else if app.reminders_dlg.as_ref().is_some_and(|d| d.hwnd == hwnd) {
                            reminders_command(app, id, code);
                        }
                    });
                }
                LRESULT(0)
            }
            WM_CLOSE => {
                close();
                LRESULT(0)
            }
            WM_ERASEBKGND => {
                let mut r = RECT::default();
                let _ = GetClientRect(hwnd, &mut r);
                FillRect(HDC(wp.0 as *mut _), &r, HBRUSH(COLORS.get().3 as *mut _));
                LRESULT(1)
            }
            WM_CTLCOLORSTATIC | WM_CTLCOLOREDIT | WM_CTLCOLORLISTBOX | WM_CTLCOLORBTN => {
                let (bg, text, danger, brush) = COLORS.get();
                let hdc = HDC(wp.0 as *mut _);
                let error = GetDlgCtrlID(HWND(lp.0 as *mut _)) == ERROR;
                SetTextColor(hdc, COLORREF(if error { danger } else { text }));
                SetBkColor(hdc, COLORREF(bg));
                LRESULT(brush)
            }
            WM_MEASUREITEM => {
                let m = &mut *(lp.0 as *mut MEASUREITEMSTRUCT);
                m.itemHeight = (24.0 * SCALE.get()).round() as u32;
                LRESULT(1)
            }
            WM_DRAWITEM => {
                draw_reminder(&*(lp.0 as *const DRAWITEMSTRUCT));
                LRESULT(1)
            }
            WM_DESTROY => {
                if DIALOG.get() == hwnd.0 as isize {
                    DIALOG.set(0);
                }
                for b in BITMAPS.with(|b| std::mem::take(&mut *b.borrow_mut())) {
                    let _ = DeleteObject(HBITMAP(b as *mut _));
                }
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wp, lp),
        }
    }
}
