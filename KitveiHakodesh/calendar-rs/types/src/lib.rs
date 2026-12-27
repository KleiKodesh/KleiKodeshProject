//! The calendar library's (kleikodesh_calendar.dll) data, as the UI and the service receive it
//! (JSON), and the civil-date arithmetic both sides use. No tables, no zmanim: those stay in the
//! library, the one copy every program shares.

use serde::{Deserialize, Serialize};

/// A civil date (year, month 1-12, day).
pub type Ymd = (i32, u32, u32);

/// Days since 0001-01-01 (proleptic Gregorian, day 1 = Monday 1 Jan 1), as luach's greg_to_abs.
pub fn days(d: Ymd) -> i64 {
    let (y, m, day) = (d.0 as i64, d.1 as i64, d.2 as i64);
    let y1 = y - 1;
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let before =
        [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334][(m - 1) as usize] + if leap && m > 2 { 1 } else { 0 };
    y1 * 365 + y1.div_euclid(4) - y1.div_euclid(100) + y1.div_euclid(400) + before + day
}

/// The civil date of `days` (the inverse of [`days`]).
pub fn from_days(n: i64) -> Ymd {
    // Howard Hinnant's civil_from_days, shifted to 0001-01-01 = day 1.
    let z = n - 1 - 719_162 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y as i32, m as u32, d as u32)
}

pub fn add_days(d: Ymd, n: i64) -> Ymd {
    from_days(days(d) + n)
}

/// 0 = Sunday … 6 = Shabbat.
pub fn day_of_week(d: Ymd) -> usize {
    days(d).rem_euclid(7) as usize
}

pub fn iso(d: Ymd) -> String {
    format!("{:04}-{:02}-{:02}", d.0, d.1, d.2)
}

pub const JERUSALEM: u32 = 1;

/// The calendar's settings (calendar-settings.json beside the exe); the library reads the
/// zmanim part (place, community, shown lines).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// The zmanim place; None = Jerusalem.
    pub place_id: Option<u32>,
    /// '' = the default custom (ashkenaz), 'none' = general, else a community id.
    pub community: String,
    /// The user's own lines (library names); None = the community's preset.
    pub shown: Option<Vec<String>>,
    pub show_reviews: bool,
    pub dark: bool,
    /// The zmanim and learning panel beside the month (shown unless turned off).
    pub hide_side_panel: bool,
    /// The user's zoom (Ctrl+wheel, Ctrl +/-/0) on top of the fit to the window; None = 1.
    pub zoom: Option<f32>,
    /// The week view instead of the month.
    pub weekly: bool,
    /// The window's last normal position in screen pixels (left, top, right, bottom) and whether it
    /// was maximized, restored at the next start; None = the default size, centred.
    pub window: Option<(i32, i32, i32, i32, bool)>,
}

impl Settings {
    pub fn place(&self) -> u32 {
        self.place_id.unwrap_or(JERUSALEM)
    }

    pub fn load(path: &std::path::Path) -> Settings {
        std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    pub fn save(&self, path: &std::path::Path) -> std::io::Result<()> {
        std::fs::write(path, serde_json::to_string_pretty(self).unwrap_or_default())
    }
}

/// A day of the month grid.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cell {
    pub date: Ymd,
    pub hebrew: String,
    pub holidays: Vec<String>,
    pub parasha: Option<String>,
    pub in_month: bool,
}

/// A special time shown in the day's own row of the week (candle lighting, end of Shabbat, a fast).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RowTime {
    pub label: String,
    pub time: String,
    /// The rounding sign ('+', '-' or '').
    pub sign: String,
}

/// A day of the week view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WeekRow {
    pub date: Ymd,
    pub day_name: String,
    pub hebrew: String,
    pub parasha: Option<String>,
    pub holidays: Vec<String>,
    pub chanukah: Option<String>,
    /// The main special times, in time order (every opinion is in the day's zmanim).
    pub times: Vec<RowTime>,
    /// Omer, Yom Kippur Katan, Shabbat Mevarchim, molad.
    pub extras: Vec<String>,
}

/// A line of the day's zmanim table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ZmanRow {
    /// The library's name (e.g. "sunrise"); empty for a special time.
    pub name: String,
    pub label: String,
    pub time: String,
    pub sign: String,
    pub missing: bool,
    pub next: bool,
    pub passed: bool,
    /// A special time of this day: candle lighting, end of Shabbat, a fast, erev Pesach, kiddush levana.
    pub special: bool,
}

/// The picked day's zmanim panel.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Day {
    /// "יום שני, כ״ז כסלו תשפ״ז · 7 בדצמבר 2026"
    pub title: String,
    /// "ישראל › ירושלים"
    pub place_path: String,
    pub zmanim: Vec<ZmanRow>,
    /// Today after its last zman: the table is tomorrow's.
    pub tomorrow: bool,
    /// The community's main line per group (library names).
    pub primary: Vec<String>,
}

/// A daily-learning line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Line {
    pub key: String,
    /// The cycle's label: the log's cycle column.
    pub label: String,
    /// 0 = the day's own portion; 1..4 = that review of an earlier portion.
    pub review: usize,
    pub location: String,
    /// The day the portion belongs to: marks go on that day's row, the link opens that day's portion.
    pub date: Ymd,
    /// kitveihakodeshapp://daily-learning/<cycle>?date=YYYY-MM-DD
    pub link: String,
}

/// A named key (a country code, a city or neighbourhood id, a community id).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Named<K> {
    pub key: K,
    pub name: String,
}

/// The settings' place pickers for a place, the country list open on `country`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlacePicker {
    /// The place's own country.
    pub place_country: String,
    pub countries: Vec<Named<String>>,
    pub cities: Vec<Named<u32>>,
    /// The place's city (its id).
    pub city: u32,
    /// The city's neighbourhoods (the city itself first, "כל העיר"), when `country` is the place's.
    pub places: Vec<Named<u32>>,
}

/// A zman line in the settings' list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Opinion {
    pub name: String,
    pub label: String,
    pub shown: bool,
}

/// An opinion group with its lines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpinionGroup {
    pub label: String,
    pub lines: Vec<Opinion>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn days_round_trip() {
        assert_eq!(days((1, 1, 1)), 1);
        assert_eq!(day_of_week((2026, 12, 7)), 1);
        for n in (1..900_000).step_by(37) {
            assert_eq!(days(from_days(n)), n);
        }
        assert_eq!(add_days((2024, 2, 28), 1), (2024, 2, 29));
        assert_eq!(add_days((2023, 12, 31), 1), (2024, 1, 1));
    }
}
