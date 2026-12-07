//! The Klei Kodesh calendar: a program of its own (no WebView), sharing Kitvei Hakodesh's daily-learning
//! log and Windows reminders. A click on a learning line opens it in Kitvei Hakodesh.

#![cfg_attr(windows, windows_subsystem = "windows")]

#[rustfmt::skip]
mod countries;
mod model;
mod system;
#[rustfmt::skip]
mod zman_labels;

use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;

use kleikodesh_zmanim::{Assets, Lang, Place, PlaceTree, ZmanName, opinion_group_list};
use learning_log::{Log, LogError, iso_day_key};
use model::{Line, Settings, Ymd};
use reminders::{LocalTime, Reminder, ReminderError};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

slint::include_modules!();

const SETTINGS_FILE: &str = "calendar-settings.json";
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

fn today() -> Ymd {
    let d = jiff::ZonedDateTime::now().date();
    (d.year() as i32, d.month() as u32, d.day() as u32)
}

fn now_ms() -> i64 {
    jiff::Timestamp::now().as_millisecond()
}

fn strings<S: Into<SharedString>>(items: impl IntoIterator<Item = S>) -> ModelRc<SharedString> {
    ModelRc::new(VecModel::from(items.into_iter().map(Into::into).collect::<Vec<SharedString>>()))
}

fn model<T: Clone + 'static>(items: Vec<T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(items))
}

struct State {
    settings: Settings,
    settings_path: PathBuf,
    assets: &'static Assets,
    tree: Option<PlaceTree>,
    place: Option<Place>,
    /// The month on screen (year, month).
    month: (i32, u32),
    selected: Ymd,
    today: Ymd,
    lines: Vec<Line>,
    log: Log,
    // The settings dialog's lists, behind their combo boxes.
    country_codes: Vec<String>,
    /// The country on screen in the dialog: the place's, until another is picked.
    country: String,
    city_ids: Vec<u32>,
    place_ids: Vec<u32>,
    search_ids: Vec<u32>,
    community_ids: Vec<String>,
    opinions: Vec<Option<ZmanName>>,
    reminders: Vec<Reminder>,
    /// The reminder being edited ("" = a new one).
    editing: String,
    sound_keys: Vec<&'static str>,
}

impl State {
    fn save_settings(&self) {
        let _ = self.settings.save(&self.settings_path);
    }

    fn load_place(&mut self) {
        let id = self.settings.place();
        self.place = self.assets.get_place(id).or_else(|_| self.assets.get_place(model::JERUSALEM)).ok();
    }
}

type Shared = Rc<RefCell<State>>;

fn show_month(ui: &AppWindow, st: &State) {
    let cal = ui.global::<Cal>();
    let (y, m) = st.month;
    cal.set_hebrew_label(model::hebrew_label(y, m).into());
    cal.set_greg_label(model::greg_label(y, m).into());
    let cells: Vec<CellData> = model::month_grid(y, m)
        .into_iter()
        .map(|c| CellData {
            greg: c.date.2 as i32,
            heb: c.hebrew.into(),
            parasha: c.parasha.unwrap_or_default().into(),
            holidays: strings(c.holidays),
            today: c.date == st.today,
            shabbat: model::day_of_week(c.date) == 6,
            outside: !c.in_month,
            selected: c.date == st.selected,
        })
        .collect();
    cal.set_cells(model(cells));
}

fn show_zmanim(ui: &AppWindow, st: &State) {
    let cal = ui.global::<Cal>();
    cal.set_day_title(model::day_title(st.selected).into());
    let Some(place) = &st.place else { return };
    cal.set_place_path(st.tree.as_ref().map(|t| model::place_path(t, place.id)).unwrap_or_default().into());
    let day = model::day_zmanim(st.assets, place, st.selected);
    let shown = model::shown_lines(st.assets, &st.settings, place.id);
    let now = (st.selected == st.today).then(now_ms);
    let rows: Vec<ZmanData> = model::zman_rows(&day, st.selected, &shown, now)
        .into_iter()
        .map(|r| ZmanData {
            label: r.label.into(),
            time: r.time.into(),
            sign: r.sign.into(),
            missing: r.missing,
            next: r.next,
            passed: r.passed,
        })
        .collect();
    cal.set_zmanim(model(rows));
}

fn log_error_text(e: &LogError) -> &'static str {
    match e {
        LogError::NoFolder => "",
        LogError::Locked => "קובץ הלימוד פתוח בתוכנה אחרת (אקסל או ליברה אופיס). סגור אותו ונסה שוב",
        LogError::Exists => "בתיקייה זו כבר יש קובץ לימוד",
        _ => "לא הצלחנו לשמור את קובץ הלימוד",
    }
}

/// The lines with their marks, read from the log (only the days on screen).
fn show_learning(ui: &AppWindow, st: &mut State, error: Option<&LogError>) {
    let cal = ui.global::<Cal>();
    st.lines = model::learning_lines(st.selected, st.settings.show_reviews);
    let mut days: Vec<Ymd> = st.lines.iter().map(|l| l.date).collect();
    days.sort();
    days.dedup();
    let keys: Vec<i32> = days.iter().map(|d| iso_day_key(&model::iso(*d)).unwrap_or(0)).collect();
    let results = st.log.days(&keys);
    let path = results.first().and_then(|r| r.path.clone()).or_else(|| st.log.current_path());
    let read_error = results.iter().find_map(|r| r.error.as_ref().filter(|e| **e != LogError::NoFolder));
    let lines: Vec<LineData> = st
        .lines
        .iter()
        .map(|l| {
            let marks = days.iter().position(|d| *d == l.date).and_then(|i| results.get(i)).map(|r| &r.marks);
            let mark = marks.and_then(|m| m.iter().find(|m| m.cycle == l.label));
            let times = mark
                .map_or(0, |m| if l.review == 0 { m.times } else { m.reviews.get(l.review - 1).copied().unwrap_or(0) });
            LineData {
                label: if l.review == 0 { l.label.into() } else { model::REVIEW_LABELS[l.review - 1].into() },
                location: l.location.clone().into(),
                review: l.review > 0,
                times,
            }
        })
        .collect();
    cal.set_lines(model(lines));
    cal.set_show_reviews(st.settings.show_reviews);
    cal.set_has_log(path.is_some());
    cal.set_log_path(path.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default().into());
    cal.set_log_error(error.or(read_error).map_or("", log_error_text).into());
}

fn show_day(ui: &AppWindow, st: &mut State) {
    show_zmanim(ui, st);
    show_learning(ui, st, None);
}

// ── Zmanim settings ───────────────────────────────────────────────────────

fn show_settings(ui: &AppWindow, st: &mut State) {
    let cal = ui.global::<Cal>();
    let Some(tree) = &st.tree else { return };
    let id = st.settings.place();
    let place_country = tree.country_of(id).to_string();
    if st.country.is_empty() {
        st.country = place_country.clone();
    }
    st.country_codes = tree.countries.iter().map(|c| c.key.clone()).collect();
    cal.set_countries(strings(tree.countries.iter().map(|c| c.name.clone())));
    cal.set_country_index(st.country_codes.iter().position(|c| *c == st.country).map_or(-1, |i| i as i32));
    let cities = tree.cities_of(&st.country);
    st.city_ids = cities.iter().map(|c| c.key).collect();
    cal.set_cities(strings(cities.iter().map(|c| c.name.clone())));
    let city = tree.city_of(id);
    let in_country = st.country == place_country;
    cal.set_city_index(if in_country {
        st.city_ids.iter().position(|c| *c == city).map_or(-1, |i| i as i32)
    } else {
        -1
    });
    let places = if in_country { tree.places_of(city) } else { Default::default() };
    st.place_ids = places.iter().map(|p| p.key).collect();
    cal.set_places(strings(places.iter().map(|p| if p.key == city { "כל העיר".to_string() } else { p.name.clone() })));
    cal.set_place_index(st.place_ids.iter().position(|p| *p == id).map_or(0, |i| i as i32));

    let communities = st.assets.list_communities(Lang::He).unwrap_or_default();
    st.community_ids = communities.iter().map(|(id, _)| id.clone()).collect();
    cal.set_communities(strings(communities.iter().map(|(_, n)| n.clone())));
    let chosen =
        if st.settings.community.is_empty() { kleikodesh_zmanim::DEFAULT_COMMUNITY } else { &st.settings.community };
    cal.set_community_index(st.community_ids.iter().position(|c| c == chosen).map_or(0, |i| i as i32));

    let shown = model::shown_lines(st.assets, &st.settings, id);
    st.opinions.clear();
    let mut rows = Vec::new();
    for (group, names) in opinion_group_list() {
        st.opinions.push(None);
        rows.push(OpinionData { header: true, text: model::group_label(group).into(), checked: false });
        for name in names {
            st.opinions.push(Some(name));
            rows.push(OpinionData {
                header: false,
                text: model::zman_full_label(name).into(),
                checked: shown.contains(&name),
            });
        }
    }
    cal.set_opinions(model(rows));
    cal.set_custom_opinions(st.settings.shown.is_some());
}

fn pick_place(ui: &AppWindow, shared: &Shared, id: u32) {
    let Ok(mut st) = shared.try_borrow_mut() else { return };
    st.settings.place_id = Some(id);
    st.save_settings();
    st.load_place();
    st.country.clear();
    show_settings(ui, &mut st);
    show_zmanim(ui, &st);
}

// ── Reminders ─────────────────────────────────────────────────────────────

fn show_reminders(ui: &AppWindow, st: &mut State) {
    let d = st.selected;
    st.reminders = reminders::list(d, d).unwrap_or_default();
    let rows = st
        .reminders
        .iter()
        .map(|r| ReminderData {
            title: r.title.clone().into(),
            note: r.note.clone().into(),
            time: format!("{:02}:{:02}", r.time.hour, r.time.minute).into(),
        })
        .collect();
    ui.global::<Cal>().set_reminders(model(rows));
}

/// The sounds the style allows (the repeating ones with the alarm style only); keeps the chosen one
/// when it is still offered, else Windows' default.
fn set_sounds(ui: &AppWindow, st: &mut State, style: usize, sound: &str) {
    let alarm = STYLES[style.min(2)].0 == "alarm";
    let offered: Vec<&(&str, &str)> = SOUNDS.iter().filter(|(k, _)| alarm || !REPEATING.contains(k)).collect();
    st.sound_keys = offered.iter().map(|(k, _)| *k).collect();
    let cal = ui.global::<Cal>();
    cal.set_sounds(strings(offered.iter().map(|(_, l)| *l)));
    let i =
        st.sound_keys.iter().position(|k| *k == sound).or_else(|| st.sound_keys.iter().position(|k| *k == "default"));
    cal.set_form_sound(i.unwrap_or(0) as i32);
}

fn open_form(ui: &AppWindow, st: &mut State, r: Option<Reminder>) {
    let cal = ui.global::<Cal>();
    let r = r.unwrap_or_else(|| Reminder {
        id: String::new(),
        title: String::new(),
        note: String::new(),
        time: LocalTime { hour: 20, minute: 0, ..Default::default() },
        sound: "default".into(),
        style: "reminder".into(),
        snooze: false,
    });
    st.editing = r.id.clone();
    cal.set_form_title(r.title.into());
    cal.set_form_note(r.note.into());
    cal.set_form_time(format!("{:02}:{:02}", r.time.hour, r.time.minute).into());
    let style = STYLES.iter().position(|(k, _)| *k == r.style).unwrap_or(1);
    cal.set_form_style(style as i32);
    set_sounds(ui, st, style, &r.sound);
    cal.set_form_snooze(r.snooze);
    cal.set_reminder_error("".into());
    cal.set_form_open(true);
}

fn parse_hhmm(s: &str) -> Option<(u32, u32)> {
    let (h, m) = s.trim().split_once(':')?;
    let (h, m) = (h.trim().parse().ok()?, m.trim().parse().ok()?);
    (h < 24 && m < 60).then_some((h, m))
}

fn save_reminder(ui: &AppWindow, st: &mut State) {
    let cal = ui.global::<Cal>();
    let title = cal.get_form_title().trim().to_string();
    if title.is_empty() {
        return;
    }
    let Some((hour, minute)) = parse_hhmm(&cal.get_form_time()) else {
        cal.set_reminder_error("לא הצלחנו לשמור את התזכורת".into());
        return;
    };
    let (year, month, day) = st.selected;
    let r = Reminder {
        id: st.editing.clone(),
        title,
        note: cal.get_form_note().trim().to_string(),
        time: LocalTime { year, month, day, hour, minute },
        sound: st.sound_keys.get(cal.get_form_sound() as usize).copied().unwrap_or("default").into(),
        style: STYLES[(cal.get_form_style() as usize).min(2)].0.into(),
        snooze: cal.get_form_snooze(),
    };
    match reminders::save(&r) {
        Ok(_) => {
            cal.set_form_open(false);
            show_reminders(ui, st);
        }
        Err(ReminderError::Past) => cal.set_reminder_error("השעה הזו כבר עברה".into()),
        Err(_) => cal.set_reminder_error("לא הצלחנו לשמור את התזכורת".into()),
    }
}

// ── Window ────────────────────────────────────────────────────────────────

#[cfg(windows)]
fn native_handle(ui: &AppWindow) -> Option<isize> {
    use slint::winit_030::WinitWindowAccessor;
    use slint::winit_030::winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
    ui.window()
        .with_winit_window(|w| match w.window_handle().ok()?.as_raw() {
            RawWindowHandle::Win32(h) => Some(h.hwnd.get()),
            _ => None,
        })
        .flatten()
}

#[cfg(not(windows))]
fn native_handle(_: &AppWindow) -> Option<isize> {
    None
}

fn set_title_bar(ui: &AppWindow, dark: bool) {
    use slint::winit_030::WinitWindowAccessor;
    use slint::winit_030::winit::window::Theme;
    ui.window().with_winit_window(|w| w.set_theme(Some(if dark { Theme::Dark } else { Theme::Light })));
}

fn choose_folder(ui: &AppWindow, st: &mut State) -> bool {
    let has_log = st.log.current_path().is_some();
    let title = if has_log {
        "העבר את הקובץ לתיקייה אחרת"
    } else {
        "בחר תיקייה לקובץ הלימוד"
    };
    let Some(folder) = system::pick_folder(native_handle(ui), title) else { return false };
    let error = if has_log {
        st.log.move_to(&folder).error
    } else {
        use learning_log::FolderSetting;
        st.log.setting.set(&folder).err().map(|e| LogError::Other(e.to_string()))
    };
    show_learning(ui, st, error.as_ref());
    error.is_none()
}

fn main() -> Result<(), slint::PlatformError> {
    let settings_path = system::exe_dir().join(SETTINGS_FILE);
    let settings = Settings::load(&settings_path);
    let dark = settings.dark;
    slint::BackendSelector::new()
        .with_winit_window_attributes_hook(move |attrs| {
            use slint::winit_030::winit::window::Theme;
            attrs.with_theme(Some(if dark { Theme::Dark } else { Theme::Light }))
        })
        .select()?;
    let ui = AppWindow::new()?;
    ui.invoke_set_dark(dark);
    let assets = Assets::bundled();
    let start = today();
    let mut st = State {
        settings,
        settings_path,
        assets,
        tree: model::place_tree(assets),
        place: None,
        month: (start.0, start.1),
        selected: start,
        today: start,
        lines: Vec::new(),
        log: Log::default(),
        country_codes: Vec::new(),
        country: String::new(),
        city_ids: Vec::new(),
        place_ids: Vec::new(),
        search_ids: Vec::new(),
        community_ids: Vec::new(),
        opinions: Vec::new(),
        reminders: Vec::new(),
        editing: String::new(),
        sound_keys: Vec::new(),
    };
    st.load_place();
    let cal = ui.global::<Cal>();
    cal.set_side_panel(!st.settings.hide_side_panel);
    cal.set_disclaimer(kleikodesh_zmanim::DISCLAIMER.1.into());
    cal.set_styles(strings(STYLES.iter().map(|(_, l)| *l)));
    show_month(&ui, &st);
    show_day(&ui, &mut st);
    let shared: Shared = Rc::new(RefCell::new(st));

    // Wires a callback to a closure over the window and the state.
    macro_rules! on {
        ($set:ident, |$ui:ident, $st:ident $(, $arg:ident : $ty:ty)*| $body:block) => {{
            let weak = ui.as_weak();
            let shared = shared.clone();
            cal.$set(move |$($arg: $ty),*| {
                let Some($ui) = weak.upgrade() else { return };
                // Busy (a Windows dialog of ours is open and its loop let another event through): skip it.
                #[allow(unused_mut)]
                let Ok(mut $st) = shared.try_borrow_mut() else { return };
                $body
            });
        }};
    }

    // Header
    on!(on_prev, |ui, st| {
        let (y, m) = st.month;
        st.month = if m == 1 { (y - 1, 12) } else { (y, m - 1) };
        show_month(&ui, &st);
    });
    on!(on_next, |ui, st| {
        let (y, m) = st.month;
        st.month = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
        show_month(&ui, &st);
    });
    on!(on_today, |ui, st| {
        st.today = today();
        st.month = (st.today.0, st.today.1);
        st.selected = st.today;
        show_month(&ui, &st);
        show_day(&ui, &mut st);
    });
    on!(on_select, |ui, st, i: i32| {
        let cells = model::month_grid(st.month.0, st.month.1);
        let Some(c) = cells.get(i as usize) else { return };
        st.selected = c.date;
        // A day of the next or previous month turns the page to it.
        st.month = (c.date.0, c.date.1);
        show_month(&ui, &st);
        show_day(&ui, &mut st);
    });
    on!(on_toggle_panel, |ui, st| {
        st.settings.hide_side_panel = !st.settings.hide_side_panel;
        st.save_settings();
        ui.global::<Cal>().set_side_panel(!st.settings.hide_side_panel);
    });
    on!(on_toggle_theme, |ui, st| {
        st.settings.dark = !st.settings.dark;
        st.save_settings();
        set_title_bar(&ui, st.settings.dark);
    });
    cal.on_open_app(|| {
        system::open_in_app("");
    });

    // Daily learning
    on!(on_toggle_reviews, |ui, st| {
        st.settings.show_reviews = !st.settings.show_reviews;
        st.save_settings();
        show_learning(&ui, &mut st, None);
    });
    on!(on_mark, |ui, st, i: i32| {
        let Some(l) = st.lines.get(i as usize).cloned() else { return };
        let key = iso_day_key(&model::iso(l.date)).unwrap_or(0);
        let mut r = st.log.mark(key, l.label, &l.location, l.review);
        // No folder yet: ask for one, then mark.
        if r.error == Some(LogError::NoFolder) {
            if !choose_folder(&ui, &mut st) {
                return;
            }
            r = st.log.mark(key, l.label, &l.location, l.review);
        }
        show_learning(&ui, &mut st, r.error.as_ref());
    });
    on!(on_unmark, |ui, st, i: i32| {
        let Some(l) = st.lines.get(i as usize).cloned() else { return };
        let r = st.log.unmark(iso_day_key(&model::iso(l.date)).unwrap_or(0), l.label, l.review);
        show_learning(&ui, &mut st, r.error.as_ref());
    });
    {
        let shared = shared.clone();
        cal.on_open_line(move |i| {
            let Ok(st) = shared.try_borrow() else { return };
            if let Some(l) = st.lines.get(i as usize) {
                system::open_in_app(&model::learning_link(l.key, l.date));
            }
        });
    }
    {
        let shared = shared.clone();
        cal.on_open_log(move || {
            if let Some(p) = shared.try_borrow().ok().and_then(|st| st.log.current_path()) {
                system::open_path(&p.to_string_lossy());
            }
        });
    }
    {
        let shared = shared.clone();
        cal.on_show_log(move || {
            if let Some(p) = shared.try_borrow().ok().and_then(|st| st.log.current_path()) {
                system::show_in_folder(&p);
            }
        });
    }
    on!(on_choose_folder, |ui, st| {
        choose_folder(&ui, &mut st);
    });

    // Zmanim settings
    on!(on_open_settings, |ui, st| {
        st.country.clear();
        show_settings(&ui, &mut st);
        ui.global::<Cal>().set_search_results(strings(Vec::<String>::new()));
        ui.global::<Cal>().set_settings_open(true);
    });
    on!(on_pick_country, |ui, st, i: i32| {
        let Some(code) = st.country_codes.get(i as usize).cloned() else { return };
        st.country = code;
        show_settings(&ui, &mut st);
    });
    {
        let weak = ui.as_weak();
        let shared = shared.clone();
        cal.on_pick_city(move |i| {
            let Some(ui) = weak.upgrade() else { return };
            let id = shared.try_borrow().ok().and_then(|st| st.city_ids.get(i as usize).copied());
            if let Some(id) = id {
                pick_place(&ui, &shared, id);
            }
        });
    }
    {
        let weak = ui.as_weak();
        let shared = shared.clone();
        cal.on_pick_place(move |i| {
            let Some(ui) = weak.upgrade() else { return };
            let id = shared.try_borrow().ok().and_then(|st| st.place_ids.get(i as usize).copied());
            if let Some(id) = id {
                pick_place(&ui, &shared, id);
            }
        });
    }
    {
        let weak = ui.as_weak();
        let shared = shared.clone();
        cal.on_pick_search(move |i| {
            let Some(ui) = weak.upgrade() else { return };
            let id = shared.try_borrow().ok().and_then(|st| st.search_ids.get(i as usize).copied());
            if let Some(id) = id {
                pick_place(&ui, &shared, id);
            }
            ui.global::<Cal>().set_search_results(strings(Vec::<String>::new()));
        });
    }
    on!(on_search, |ui, st, text: SharedString| {
        let found = if text.trim().is_empty() {
            Vec::new()
        } else {
            st.assets.search_places(text.trim(), Lang::He, 12).unwrap_or_default()
        };
        st.search_ids = found.iter().map(|(id, _)| *id).collect();
        let names: Vec<String> = match &st.tree {
            Some(tree) => st.search_ids.iter().map(|&id| model::place_path(tree, id)).collect(),
            None => found.into_iter().map(|(_, n)| n).collect(),
        };
        ui.global::<Cal>().set_search_results(strings(names));
    });
    on!(on_pick_community, |ui, st, i: i32| {
        let Some(id) = st.community_ids.get(i as usize).cloned() else { return };
        // Choosing a custom starts the shown lines over from its preset.
        st.settings.community = if id == kleikodesh_zmanim::DEFAULT_COMMUNITY { String::new() } else { id };
        st.settings.shown = None;
        st.save_settings();
        show_settings(&ui, &mut st);
        show_zmanim(&ui, &st);
    });
    on!(on_toggle_opinion, |ui, st, i: i32| {
        let Some(Some(name)) = st.opinions.get(i as usize).copied() else { return };
        let mut shown = model::shown_lines(st.assets, &st.settings, st.settings.place());
        if !shown.remove(&name) {
            shown.insert(name);
        }
        st.settings.shown =
            Some(ZmanName::ALL.iter().filter(|n| shown.contains(n)).map(|n| n.as_str().to_string()).collect());
        st.save_settings();
        show_settings(&ui, &mut st);
        show_zmanim(&ui, &st);
    });
    on!(on_reset_opinions, |ui, st| {
        st.settings.shown = None;
        st.save_settings();
        show_settings(&ui, &mut st);
        show_zmanim(&ui, &st);
    });

    // Reminders
    on!(on_open_reminders, |ui, st| {
        show_reminders(&ui, &mut st);
        let cal = ui.global::<Cal>();
        cal.set_form_open(false);
        // A day without reminders opens straight on the form.
        if st.reminders.is_empty() {
            open_form(&ui, &mut st, None);
        }
        cal.set_reminders_open(true);
    });
    on!(on_new_reminder, |ui, st| {
        open_form(&ui, &mut st, None);
    });
    on!(on_edit_reminder, |ui, st, i: i32| {
        let r = st.reminders.get(i as usize).cloned();
        if r.is_some() {
            open_form(&ui, &mut st, r);
        }
    });
    on!(on_delete_reminder, |ui, st, i: i32| {
        if let Some(r) = st.reminders.get(i as usize) {
            let _ = reminders::delete(&r.id);
        }
        show_reminders(&ui, &mut st);
    });
    on!(on_save_reminder, |ui, st| {
        save_reminder(&ui, &mut st);
    });
    on!(on_style_changed, |ui, st, style: i32| {
        let sound = st.sound_keys.get(ui.global::<Cal>().get_form_sound() as usize).copied().unwrap_or("default");
        set_sounds(&ui, &mut st, style.max(0) as usize, sound);
    });

    // Today's table marks the passed zmanim and the next one; at midnight "today" moves on.
    let timer = slint::Timer::default();
    {
        let weak = ui.as_weak();
        let shared = shared.clone();
        timer.start(slint::TimerMode::Repeated, std::time::Duration::from_secs(30), move || {
            let Some(ui) = weak.upgrade() else { return };
            let Ok(mut st) = shared.try_borrow_mut() else { return };
            let now = today();
            if now != st.today {
                st.today = now;
                show_month(&ui, &st);
            }
            if st.selected == st.today {
                show_zmanim(&ui, &st);
            }
        });
    }

    ui.show()?;
    set_title_bar(&ui, dark);
    slint::run_event_loop()
}
