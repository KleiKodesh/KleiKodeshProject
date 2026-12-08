//! The calendar library (kleikodesh_calendar.dll, calendar-rs/core) as the UI calls it: each
//! function is one of its methods (MessagePack across the C API). The library holds the Hebrew
//! calendar, the zmanim and their data; the Kitvei Hakodesh service loads the same DLL.

// Off Windows only the tests use these.
#![cfg_attr(not(windows), allow(unused_imports))]

use serde::Serialize;
use serde::de::DeserializeOwned;

pub use kleikodesh_calendar_types::{
    Cell, Day, Line, Named, OpinionGroup, PlacePicker, Settings, Special, WeekRow, Ymd, ZmanRow, add_days, day_of_week,
    iso,
};

pub const GREG_MONTHS: [&str; 12] =
    ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
pub const REVIEW_LABELS: [&str; 4] =
    ["חזרה ראשונה (אתמול)", "חזרה שנייה (לפני שבוע)", "חזרה שלישית (לפני חודש)", "חזרה רביעית (לפני ארבעה חודשים)"];

/// The library's file: in the install root (the folder above Calendar\, shared with the service),
/// or beside the exe (a copy run from its own folder).
pub const DLL: &str = "kleikodesh_calendar.dll";

#[cfg(all(windows, not(test)))]
mod lib {
    use std::sync::OnceLock;

    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::core::{HSTRING, s};

    type Call = unsafe extern "C" fn(*const u8, *const u8, usize, *mut usize) -> *mut u8;
    type Free = unsafe extern "C" fn(*mut u8, usize);

    fn entry() -> Option<&'static (Call, Free)> {
        static LIB: OnceLock<Option<(Call, Free)>> = OnceLock::new();
        LIB.get_or_init(|| unsafe {
            let dir = crate::system::exe_dir();
            let h: HMODULE = [dir.parent().map(|p| p.join(super::DLL)), Some(dir.join(super::DLL))]
                .into_iter()
                .flatten()
                .filter(|p| p.is_file())
                .find_map(|p| LoadLibraryW(&HSTRING::from(p.as_os_str())).ok())?;
            let call = GetProcAddress(h, s!("kk_calendar_call"))?;
            let free = GetProcAddress(h, s!("kk_calendar_free"))?;
            type Proc = unsafe extern "system" fn() -> isize;
            Some((std::mem::transmute::<Proc, Call>(call), std::mem::transmute::<Proc, Free>(free)))
        })
        .as_ref()
    }

    pub fn loaded() -> bool {
        entry().is_some()
    }

    pub fn call(method: &str, args: &[u8]) -> Option<Vec<u8>> {
        let (call, free) = entry()?;
        let name = format!("{method}\0");
        let mut len = 0usize;
        unsafe {
            let p = call(name.as_ptr(), args.as_ptr(), args.len(), &mut len);
            if p.is_null() {
                return None;
            }
            let out = std::slice::from_raw_parts(p, len).to_vec();
            free(p, len);
            Some(out)
        }
    }
}

/// Off Windows and in the tests the library is linked in.
#[cfg(any(not(windows), test))]
mod lib {
    pub fn loaded() -> bool {
        true
    }

    pub fn call(method: &str, args: &[u8]) -> Option<Vec<u8>> {
        Some(kleikodesh_calendar::api::call(method, args))
    }
}

pub use lib::loaded;

/// A method's answer; the default when the library is missing or answers an error.
fn call<T: DeserializeOwned + Default>(method: &str, args: impl Serialize) -> T {
    let Ok(args) = rmp_serde::to_vec_named(&args) else { return T::default() };
    lib::call(method, &args).and_then(|b| rmp_serde::from_slice(&b).ok()).unwrap_or_default()
}

#[derive(Serialize)]
struct NoArgs {}

pub fn month_grid(year: i32, month: u32, place: u32) -> Vec<Cell> {
    #[derive(Serialize)]
    struct A {
        year: i32,
        month: u32,
        place: u32,
    }
    call("month", A { year, month, place })
}

pub fn week_rows(settings: &Settings, start: Ymd) -> Vec<WeekRow> {
    #[derive(Serialize)]
    struct A<'a> {
        start: Ymd,
        settings: &'a Settings,
    }
    call("week", A { start, settings })
}

/// The day's panel; `now` (ms) only for today (the passed and next lines).
pub fn day(settings: &Settings, date: Ymd, now: Option<i64>) -> Day {
    #[derive(Serialize)]
    struct A<'a> {
        date: Ymd,
        settings: &'a Settings,
        now: Option<i64>,
    }
    call("day", A { date, settings, now })
}

pub fn learning_lines(date: Ymd, reviews: bool) -> Vec<Line> {
    #[derive(Serialize)]
    struct A {
        date: Ymd,
        reviews: bool,
    }
    call("learning", A { date, reviews })
}

#[derive(serde::Deserialize, Default)]
struct Labels {
    hebrew: String,
    greg: String,
}

/// The month's header labels (Hebrew, Gregorian).
pub fn month_labels(year: i32, month: u32) -> (String, String) {
    #[derive(Serialize)]
    struct A {
        year: i32,
        month: u32,
    }
    let l: Labels = call("labels", A { year, month });
    (l.hebrew, l.greg)
}

/// A span's header labels (Hebrew, Gregorian).
pub fn range_labels(from: Ymd, to: Ymd) -> (String, String) {
    #[derive(Serialize)]
    struct A {
        from: Ymd,
        to: Ymd,
    }
    let l: Labels = call("labels", A { from, to });
    (l.hebrew, l.greg)
}

/// (day, month, year); months 1 = Nisan.
pub fn hebrew_parts(date: Ymd) -> (i32, i32, i32) {
    #[derive(Serialize)]
    struct A {
        date: Ymd,
    }
    call("hebrew_parts", A { date })
}

pub fn from_hebrew(day: i32, month: i32, year: i32) -> Ymd {
    #[derive(Serialize)]
    struct A {
        day: i32,
        month: i32,
        year: i32,
    }
    call("from_hebrew", A { day, month, year })
}

pub fn hebrew_months(year: i32) -> Vec<(i32, String)> {
    #[derive(Serialize)]
    struct A {
        year: i32,
    }
    call("hebrew_months", A { year })
}

pub fn year_label(year: i32) -> String {
    #[derive(Serialize)]
    struct A {
        year: i32,
    }
    call("year_label", A { year })
}

pub fn place_picker(place: u32, country: &str) -> PlacePicker {
    #[derive(Serialize)]
    struct A<'a> {
        place: u32,
        country: &'a str,
    }
    call("place_picker", A { place, country })
}

/// Places by name: (id, "country › city › place").
pub fn search_places(text: &str) -> Vec<Named<u32>> {
    #[derive(Serialize)]
    struct A<'a> {
        text: &'a str,
        limit: usize,
    }
    call("search_places", A { text, limit: 12 })
}

#[derive(serde::Deserialize, Default)]
pub struct Communities {
    pub default: String,
    pub list: Vec<Named<String>>,
}

pub fn communities() -> Communities {
    call("communities", NoArgs {})
}

pub fn opinions(settings: &Settings) -> Vec<OpinionGroup> {
    #[derive(Serialize)]
    struct A<'a> {
        settings: &'a Settings,
    }
    call("opinions", A { settings })
}

/// The shown lines after turning `name` on or off.
pub fn toggle_opinion(settings: &Settings, name: &str) -> Vec<String> {
    #[derive(Serialize)]
    struct A<'a> {
        settings: &'a Settings,
        name: &'a str,
    }
    call("toggle_opinion", A { settings, name })
}

pub fn disclaimer() -> &'static str {
    static TEXT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    TEXT.get_or_init(|| call("disclaimer", NoArgs {}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use kleikodesh_calendar_types::JERUSALEM;

    #[test]
    fn through_the_library() {
        assert_eq!(month_grid(2026, 12, JERUSALEM).len(), 42);
        assert_eq!(week_rows(&Settings::default(), (2026, 12, 6)).len(), 7);
        let d = day(&Settings::default(), (2026, 12, 4), None);
        assert_eq!(d.place_path, "ישראל › ירושלים");
        assert_eq!(month_labels(2026, 12).0, "כסלו – טבת תשפ״ז");
        assert_eq!(hebrew_parts((2026, 12, 7)), (27, 9, 5787));
        assert_eq!(from_hebrew(27, 9, 5787), (2026, 12, 7));
        assert_eq!(hebrew_months(5787)[0].1, "תשרי");
        assert!(!disclaimer().is_empty());
        assert!(!communities().list.is_empty());
    }
}
