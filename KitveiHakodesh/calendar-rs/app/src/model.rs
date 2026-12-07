//! What the calendar shows, without the UI: the month grid, the picked day's zmanim and its daily
//! learning. Ports of the app's widget logic (vue-frontend MonthlyView.vue, useNextZman.ts,
//! zmanimShown.ts, zmanimCommunity.ts, DailyLearningWidget.vue).

use std::collections::{BTreeMap, BTreeSet};

use kleikodesh_zmanim::{
    Assets, CivilDate, CommunityChoice, DEFAULT_COMMUNITY, DEFAULT_SHOWN, Lang, Place, PlaceTree, Rounding,
    SpecialKind, SpecialZmanName, ZmanGroup, ZmanName, format_time, is_candle_line, special_zman_instants,
    zman_instants,
};
use luach::FastEdge;
use luach::HDate;
use luach::day::{day_letters, month_label, year_letters};
use luach::hdate::{abs_to_greg, greg_to_abs};

use crate::countries::COUNTRIES;
use crate::zman_labels::{GROUPS, ZMANIM};

/// A civil date (year, month 1-12, day).
pub type Ymd = (i32, u32, u32);

pub const GREG_MONTHS: [&str; 12] =
    ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
pub const DAY_NAMES: [&str; 7] = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

pub fn add_days(d: Ymd, n: i64) -> Ymd {
    abs_to_greg(greg_to_abs(d.0, d.1, d.2) + n)
}

pub fn iso(d: Ymd) -> String {
    format!("{:04}-{:02}-{:02}", d.0, d.1, d.2)
}

pub fn day_of_week(d: Ymd) -> usize {
    greg_to_abs(d.0, d.1, d.2).rem_euclid(7) as usize
}

fn hdate(d: Ymd) -> HDate {
    HDate::from_greg(d.0, d.1, d.2)
}

// ── The month grid ────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cell {
    pub date: Ymd,
    pub hebrew: String,
    pub holidays: Vec<String>,
    pub parasha: Option<String>,
    pub in_month: bool,
}

/// Six weeks from the Sunday on or before the 1st (the grid keeps one shape every month).
/// `il`: the place is in Israel (its holidays and parasha).
pub fn month_grid(year: i32, month: u32, il: bool) -> Vec<Cell> {
    let first = (year, month, 1);
    let start = add_days(first, -(day_of_week(first) as i64));
    (0..42)
        .map(|i| {
            let date = add_days(start, i);
            let c = luach::month_cell_of(hdate(date), il, luach::Shown::Torah);
            Cell {
                date,
                hebrew: day_letters(hdate(date)),
                holidays: c.holidays,
                parasha: c.parasha,
                in_month: date.1 == month,
            }
        })
        .collect()
}

/// The Hebrew months the Gregorian month spans: "כסלו – טבת תשפ״ז" ("אלול תשפ״ו – תשרי תשפ״ז" across a year).
pub fn hebrew_label(year: i32, month: u32) -> String {
    let last = add_days(if month == 12 { (year + 1, 1, 1) } else { (year, month + 1, 1) }, -1);
    hebrew_range_label((year, month, 1), last)
}

/// The Hebrew months from `from` to `to`: "כסלו – טבת תשפ״ז".
pub fn hebrew_range_label(from: Ymd, to: Ymd) -> String {
    let (first, last) = (hdate(from), hdate(to));
    let (a, b) = (month_label(first.month), month_label(last.month));
    if first.year != last.year {
        format!("{a} {} – {b} {}", year_letters(first.year), year_letters(last.year))
    } else if a != b {
        format!("{a} – {b} {}", year_letters(last.year))
    } else {
        format!("{a} {}", year_letters(last.year))
    }
}

pub fn greg_label(year: i32, month: u32) -> String {
    format!("{} {year}", GREG_MONTHS[month as usize - 1])
}

/// The Gregorian months from `from` to `to`: "דצמבר 2026", "נובמבר – דצמבר 2026".
pub fn greg_range_label(from: Ymd, to: Ymd) -> String {
    let m = |d: Ymd| GREG_MONTHS[d.1 as usize - 1];
    if from.0 != to.0 {
        format!("{} {} – {} {}", m(from), from.0, m(to), to.0)
    } else if from.1 != to.1 {
        format!("{} – {} {}", m(from), m(to), to.0)
    } else {
        greg_label(to.0, to.1)
    }
}

/// The Hebrew date's parts: (day, month, year) as the calendar names them; months 1 = Nisan.
pub fn hebrew_parts(d: Ymd) -> (i32, i32, i32) {
    let h = hdate(d);
    (h.day, h.month, h.year)
}

/// The civil date of a Hebrew date (the day clamped to the month's length).
pub fn from_hebrew(day: i32, month: i32, year: i32) -> Ymd {
    let day = day.min(luach::hdate::days_in_month(month, year)).max(1);
    HDate::new(day, month, year).greg()
}

/// The Hebrew months of `year` in the year's order (Tishrei first), with their names.
pub fn hebrew_months(year: i32) -> Vec<(i32, &'static str)> {
    let leap = luach::hdate::is_leap_year(year);
    let n = luach::hdate::months_in_year(year);
    (7..=n).chain(1..=6).map(|m| (m, if leap && m == 12 { "אדר א׳" } else { month_label(m) })).collect()
}

pub fn year_label(year: i32) -> String {
    year_letters(year)
}

/// "יום שני, כ״ו כסלו תשפ״ז · 7 בדצמבר 2026"
pub fn day_title(d: Ymd) -> String {
    let hd = hdate(d);
    format!(
        "יום {}, {} {} {} · {} ב{} {}",
        DAY_NAMES[day_of_week(d)],
        luach::text::gematriya(hd.day as u32),
        month_label(hd.month),
        year_letters(hd.year),
        d.2,
        GREG_MONTHS[d.1 as usize - 1],
        d.0
    )
}

// ── Zmanim ────────────────────────────────────────────────────────────────

/// The label without its bracketed method ("the opinion only"), as the app's zmanim list shows it.
pub fn zman_label(name: ZmanName) -> String {
    let full = zman_full_label(name);
    match full.rfind(" (").filter(|_| full.ends_with(')')) {
        Some(i) => full[..i].trim_end().to_string(),
        None => full.to_string(),
    }
}

/// The label with its method (the opinions list in the settings).
pub fn zman_full_label(name: ZmanName) -> &'static str {
    ZMANIM.iter().find(|(k, _)| *k == name.as_str()).map_or(name.as_str(), |(_, v)| v)
}

pub fn group_label(group: &str) -> &'static str {
    GROUPS.iter().find(|(k, _)| *k == group).map_or("", |(_, v)| v)
}

pub fn country_name(code: &str) -> String {
    COUNTRIES.iter().find(|(k, _)| *k == code).map_or(code.to_string(), |(_, v)| v.to_string())
}

const OPTIONAL: [ZmanName; 4] =
    [ZmanName::SunriseElevated, ZmanName::SunsetElevated, ZmanName::SunriseTerrain, ZmanName::SunsetTerrain];
const ELEVATED: [ZmanName; 2] = [ZmanName::SunriseElevated, ZmanName::SunsetElevated];

/// '+' = rounded down (the real time is a little after it), '-' = rounded up; '' for nearest or exact.
pub fn round_sign(ms: i64, rounding: Rounding) -> &'static str {
    if rounding == Rounding::Nearest || ms % 60_000 == 0 {
        ""
    } else if rounding == Rounding::Down {
        "+"
    } else {
        "-"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Zman {
    pub ms: i64,
    pub printed: String,
    pub sign: &'static str,
}

/// The day's zmanim with their instants (None where the sun never gets there, or on error).
pub fn day_zmanim(assets: &Assets, place: &Place, date: Ymd) -> BTreeMap<ZmanName, Option<Zman>> {
    let mut c = place.coordinates.clone();
    if c.terrain_horizon.is_none() {
        c.terrain_horizon = assets.get_terrain_horizon(place.id);
    }
    if c.atmospheres.is_none() {
        c.atmospheres = assets.get_atmospheres().ok();
    }
    let instants = zman_instants(&c, CivilDate::new(date.0, date.1, date.2), ZmanName::ALL).unwrap_or_default();
    ZmanName::ALL
        .iter()
        .map(|&name| {
            let z = instants
                .get(&name)
                .copied()
                .flatten()
                .filter(|_| !(place.elevation <= 0.0 && ELEVATED.contains(&name)));
            let z = z.and_then(|ms| {
                let printed = format_time(ms as f64, name.rounding(), &place.tzid).ok()?;
                Some(Zman { ms, printed, sign: round_sign(ms, name.rounding()) })
            });
            (name, z)
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZmanRow {
    pub name: ZmanName,
    pub label: String,
    pub time: String,
    pub sign: &'static str,
    pub missing: bool,
    pub next: bool,
    pub passed: bool,
}

/// The shown lines in the library's order: the optional lines only where they have a time, candle
/// lighting only on Fridays. `now`: today's table, with the passed lines and the next one marked.
pub fn zman_rows(
    day: &BTreeMap<ZmanName, Option<Zman>>,
    date: Ymd,
    shown: &BTreeSet<ZmanName>,
    now: Option<i64>,
) -> Vec<ZmanRow> {
    let friday = day_of_week(date) == 5;
    let visible = |name: ZmanName| {
        let z = day.get(&name).and_then(Option::as_ref);
        shown.contains(&name) && !(OPTIONAL.contains(&name) && z.is_none()) && !(is_candle_line(name) && !friday)
    };
    let next = now.and_then(|now| {
        day.iter()
            .filter(|(n, _)| visible(**n))
            .filter_map(|(_, z)| z.as_ref().map(|z| z.ms))
            .filter(|&ms| ms > now)
            .min()
    });
    ZmanName::ALL
        .iter()
        .filter(|&&n| visible(n))
        .map(|&name| {
            let z = day.get(&name).and_then(Option::as_ref);
            ZmanRow {
                name,
                label: zman_label(name),
                time: z.map_or("—".into(), |z| z.printed.clone()),
                sign: z.map_or("", |z| z.sign),
                missing: z.is_none(),
                next: z.is_some_and(|z| Some(z.ms) == next),
                passed: z.is_some_and(|z| now.is_some_and(|now| z.ms <= now)),
            }
        })
        .collect()
}

/// The community choice as the app stores it: '' = the default (ashkenaz), 'none' = general.
pub fn community_choice(community: &str) -> CommunityChoice<'_> {
    match community {
        "" => CommunityChoice::Default,
        "none" => CommunityChoice::General,
        id => CommunityChoice::Id(id),
    }
}

/// The lines shown: the user's own list, else the community's preset.
pub fn shown_lines(assets: &Assets, settings: &Settings, place_id: u32) -> BTreeSet<ZmanName> {
    if let Some(custom) = &settings.shown {
        return custom.iter().filter_map(|s| s.parse().ok()).collect();
    }
    let lines = assets.default_shown_zmanim(community_choice(&settings.community), Some(place_id));
    lines.unwrap_or_else(|_| DEFAULT_SHOWN.to_vec()).into_iter().collect()
}

/// The place tree with countries named in Hebrew.
pub fn place_tree(assets: &Assets) -> Option<PlaceTree> {
    assets.place_tree_with(Lang::He, country_name).ok()
}

/// "ישראל › ירושלים › רמות": the place's country, city and (when not the whole city) neighbourhood.
pub fn place_path(tree: &PlaceTree, id: u32) -> String {
    let country = tree.country_of(id).to_string();
    let city = tree.city_of(id);
    let mut parts = vec![
        tree.countries.iter().find(|c| c.key == country).map(|c| c.name.clone()),
        tree.cities_of(&country).iter().find(|c| c.key == city).map(|c| c.name.clone()),
    ];
    if city != id {
        parts.push(tree.places_of(city).iter().find(|p| p.key == id).map(|p| p.name.clone()));
    }
    parts.into_iter().flatten().collect::<Vec<_>>().join(" › ")
}

// ── The week (vue-frontend useWeeklyView.ts, DayRow.vue, fastTimes.ts, specialDayZmanim.ts) ──

/// The place is in Israel (its holidays, parasha and days of Yom Tov).
pub fn in_israel(place: &Place) -> bool {
    place.tzid == "Asia/Jerusalem"
}

/// The community's line per group (candles from the place's custom when it names none).
pub fn primary_lines(assets: &Assets, settings: &Settings, place_id: u32) -> BTreeMap<ZmanGroup, ZmanName> {
    let id = match settings.community.as_str() {
        "" => Some(DEFAULT_COMMUNITY),
        "none" => None,
        c => Some(c),
    };
    assets.primary_zmanim(id, Some(place_id)).unwrap_or_default()
}

/// One line of a day's extras: the text and its rounding sign ('+', '-' or '').
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Extra {
    pub text: String,
    pub sign: &'static str,
    /// Candle lighting / havdalah (drawn in the accent colour).
    pub strong: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WeekRow {
    pub date: Ymd,
    pub day_name: &'static str,
    pub hebrew: String,
    pub parasha: Option<String>,
    pub holidays: Vec<String>,
    pub chanukah: Option<String>,
    pub extras: Vec<Extra>,
}

fn timed(day: &BTreeMap<ZmanName, Option<Zman>>, name: ZmanName) -> Option<&Zman> {
    day.get(&name).and_then(Option::as_ref)
}

fn edge_line(edge: FastEdge, primary: &BTreeMap<ZmanGroup, ZmanName>) -> ZmanName {
    match edge {
        FastEdge::MinorStart => primary.get(&ZmanGroup::Alot).copied().unwrap_or(ZmanName::Alot90),
        FastEdge::MajorStart => primary.get(&ZmanGroup::Sunset).copied().unwrap_or(ZmanName::Sunset),
        FastEdge::End => primary.get(&ZmanGroup::Tzeit).copied().unwrap_or(ZmanName::Tzeit18Sun),
    }
}

/// A fast edge's time: the starts round down (a deadline), the end up (nightfall).
fn edge_time(
    day: &BTreeMap<ZmanName, Option<Zman>>,
    edge: FastEdge,
    name: ZmanName,
    tz: &str,
) -> Option<(String, &'static str)> {
    let r = if edge == FastEdge::End { Rounding::Up } else { Rounding::Down };
    let z = timed(day, name)?;
    Some((format_time(z.ms as f64, r, tz).ok()?, round_sign(z.ms, r)))
}

/// The seven days from Sunday `start`, with the times of candle lighting, havdalah and fasts.
pub fn week_rows(assets: &Assets, place: &Place, settings: &Settings, start: Ymd) -> Vec<WeekRow> {
    let il = in_israel(place);
    let primary = primary_lines(assets, settings, place.id);
    (0..7)
        .map(|i| {
            let date = add_days(start, i);
            let day = day_zmanim(assets, place, date);
            let sun_sets = timed(&day, ZmanName::Sunset).is_some();
            let w = luach::week_day_of(hdate(date), il, sun_sets, luach::Shown::Torah);
            let mut extras = Vec::new();
            let mut push = |text: String, sign: &'static str, strong: bool| extras.push(Extra { text, sign, strong });
            if w.havdalah {
                let line = primary.get(&ZmanGroup::TzeitShabbat).copied().unwrap_or(ZmanName::Tzeit18Sun);
                if let Some(z) = timed(&day, line) {
                    push(format!("צאת שבת: {}", z.printed), z.sign, true);
                }
            }
            if let Some(z) = primary.get(&ZmanGroup::Candles).and_then(|&n| timed(&day, n)).filter(|_| w.candles) {
                push(format!("הדלקת נרות: {}", z.printed), z.sign, true);
            }
            if let Some(o) = &w.omer {
                push(o.clone(), "", false);
            }
            if let Some(y) = &w.yom_kippur_katan {
                push(y.clone(), "", false);
            }
            for fast in [&w.fast_start, &w.fast_end].into_iter().flatten() {
                let line = edge_line(fast.edge, &primary);
                if let Some((t, sign)) = edge_time(&day, fast.edge, line, &place.tzid) {
                    push(format!("{}: {t}", fast.label), sign, false);
                }
                // The other common opinion, as a second line.
                let alt = match fast.edge {
                    FastEdge::MinorStart => Some(ZmanName::Alot),
                    FastEdge::End => Some(ZmanName::Tzeit7083),
                    FastEdge::MajorStart => None,
                };
                if let Some((alt, (t, sign))) =
                    alt.filter(|&a| a != line).and_then(|a| Some((a, edge_time(&day, fast.edge, a, &place.tzid)?)))
                {
                    push(format!("{}: {t}", zman_label(alt)), sign, false);
                }
            }
            if let Some(m) = &w.shabbat_mevarchim {
                push(m.clone(), "", false);
            }
            if let Some(m) = &w.molad {
                push(m.clone(), "", false);
            }
            WeekRow {
                date,
                day_name: DAY_NAMES[day_of_week(date)],
                hebrew: day_letters(hdate(date)),
                parasha: w.parasha,
                holidays: w.holidays,
                chanukah: w.chanukah_candles,
                extras,
            }
        })
        .collect()
}

/// The special-day lines of `date` (erev Pesach, a minor fast, kiddush levana): (label, time, sign).
pub fn special_rows(assets: &Assets, place: &Place, date: Ymd) -> Vec<(&'static str, String, &'static str)> {
    let hd = hdate(date);
    let mut kinds = Vec::new();
    if hd.month == 1 && hd.day == 14 {
        kinds.push(SpecialKind::ErevPesach);
    }
    if luach::week_day_of(hd, in_israel(place), true, luach::Shown::Torah)
        .fast_start
        .as_ref()
        .is_some_and(|f| f.edge == FastEdge::MinorStart)
    {
        kinds.push(SpecialKind::FastDay);
    }
    kinds.push(SpecialKind::KiddushLevana);
    let mut c = place.coordinates.clone();
    if c.atmospheres.is_none() {
        c.atmospheres = assets.get_atmospheres().ok();
    }
    let civil = CivilDate::new(date.0, date.1, date.2);
    let mut rows = Vec::new();
    for kind in kinds {
        let Ok(instants) = special_zman_instants(&c, civil, kind) else { continue };
        for &name in kind.zmanim() {
            let ms = instants.get(&name).copied().flatten();
            let printed = ms.and_then(|ms| {
                let t = format_time(ms as f64, name.rounding(), &place.tzid).ok()?;
                Some((t, round_sign(ms, name.rounding()), local_date(ms, &place.tzid)))
            });
            match (kind, printed) {
                // Kiddush levana: only the lines that fall on this day.
                (SpecialKind::KiddushLevana, Some((t, sign, d))) if d == Some(date) => {
                    rows.push((special_label(name), t, sign))
                }
                (SpecialKind::KiddushLevana, _) => {}
                (_, Some((t, sign, _))) => rows.push((special_label(name), t, sign)),
                (_, None) => rows.push((special_label(name), "—".into(), "")),
            }
        }
    }
    rows
}

fn local_date(ms: i64, tz: &str) -> Option<Ymd> {
    let d = jiff::Timestamp::from_millisecond(ms).ok()?.in_tz(tz).ok()?.date();
    Some((d.year() as i32, d.month() as u32, d.day() as u32))
}

/// The app's he/hebrewCalendar.json specialZmanim labels.
pub fn special_label(name: SpecialZmanName) -> &'static str {
    use SpecialZmanName as S;
    match name {
        S::SofAchilatChametzMga => "סוף זמן אכילת חמץ – מגן אברהם (72 דקות קבועות)",
        S::SofAchilatChametzMga16 => "סוף זמן אכילת חמץ – מגן אברהם (72 דקות)",
        S::SofAchilatChametzGra => "סוף זמן אכילת חמץ – הגר״א",
        S::SofBiurChametzMga => "סוף זמן ביעור חמץ – מגן אברהם (72 דקות קבועות)",
        S::SofBiurChametzMga16 => "סוף זמן ביעור חמץ – מגן אברהם (72 דקות)",
        S::SofBiurChametzGra => "סוף זמן ביעור חמץ – הגר״א",
        S::FastStart90 => "תחילת הצום – 90 דקות לפני הנץ",
        S::FastStart72 => "תחילת הצום – 72 דקות לפני הנץ",
        S::FastStart16 => "תחילת הצום – 72 דקות",
        S::KiddushLevanaStart3 => "קידוש לבנה מ־(3 ימים)",
        S::KiddushLevanaStart7 => "קידוש לבנה מ־(7 ימים)",
        S::KiddushLevanaEndHalf => "סוף קידוש לבנה (חצי החודש)",
        S::KiddushLevanaEnd15 => "סוף קידוש לבנה (15 יום)",
    }
}

// ── Daily learning ────────────────────────────────────────────────────────

/// Reviews ("chavruta shas"): each portion again 1, 8, 37 and 127 days later. Daily cycles only.
pub const REVIEW_DAYS_BACK: [i64; 4] = [1, 8, 37, 127];
const WEEKLY_KEYS: [&str; 3] = ["weekly-parsha", "pirkei-avot", "daf-weekly"];
pub const REVIEW_LABELS: [&str; 4] =
    ["חזרה ראשונה (אתמול)", "חזרה שנייה (לפני שבוע)", "חזרה שלישית (לפני חודש)", "חזרה רביעית (לפני ארבעה חודשים)"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub key: &'static str,
    /// The cycle's label: the log's cycle column.
    pub label: &'static str,
    /// 0 = the day's own portion; 1..4 = that review of an earlier portion.
    pub review: usize,
    pub location: String,
    /// The day the portion belongs to: marks go on that day's row, the link opens that day's portion.
    pub date: Ymd,
}

pub fn learning_lines(day: Ymd, reviews: bool) -> Vec<Line> {
    let items = luach::learning_items(hdate(day));
    let earlier: Vec<(Ymd, Vec<luach::LearningItem>)> = if reviews {
        REVIEW_DAYS_BACK.iter().map(|&n| add_days(day, -n)).map(|d| (d, luach::learning_items(hdate(d)))).collect()
    } else {
        Vec::new()
    };
    let mut lines = Vec::new();
    for item in items {
        let weekly = WEEKLY_KEYS.contains(&item.key);
        lines.push(Line { key: item.key, label: item.label, review: 0, location: item.location, date: day });
        if weekly {
            continue;
        }
        for (i, (date, past)) in earlier.iter().enumerate() {
            if let Some(p) = past.iter().find(|p| p.key == item.key) {
                lines.push(Line {
                    key: p.key,
                    label: p.label,
                    review: i + 1,
                    location: p.location.clone(),
                    date: *date,
                });
            }
        }
    }
    lines
}

/// kitveihakodeshapp://daily-learning/<cycle>?date=YYYY-MM-DD (DailyLearningLink.cs).
pub fn learning_link(key: &str, date: Ymd) -> String {
    format!("kitveihakodeshapp://daily-learning/{key}?date={}", iso(date))
}

// ── Settings (a file beside the exe) ──────────────────────────────────────

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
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
}

pub const JERUSALEM: u32 = 1;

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_starts_on_sunday_and_has_six_weeks() {
        let g = month_grid(2026, 12, true);
        assert_eq!(g.len(), 42);
        assert_eq!(g[0].date, (2026, 11, 29));
        assert_eq!(day_of_week(g[0].date), 0);
        assert!(g.iter().filter(|c| c.in_month).count() == 31);
        // Chanukah begins 4 Dec 2026 (25 Kislev 5787).
        let chanukah = g.iter().find(|c| c.date == (2026, 12, 5)).unwrap();
        assert!(chanukah.holidays.iter().any(|h| h.contains("חנוכה")), "{:?}", chanukah.holidays);
        assert_eq!(hebrew_label(2026, 12), "כסלו – טבת תשפ״ז");
        assert_eq!(hebrew_label(2026, 9), "אלול תשפ״ו – תשרי תשפ״ז");
        assert_eq!(greg_label(2026, 12), "דצמבר 2026");
    }

    #[test]
    fn jerusalem_rows() {
        let assets = Assets::bundled();
        let place = assets.get_place(JERUSALEM).unwrap();
        let friday = (2026, 12, 4);
        let day = day_zmanim(assets, &place, friday);
        let shown = shown_lines(assets, &Settings::default(), JERUSALEM);
        let rows = zman_rows(&day, friday, &shown, None);
        assert!(rows.iter().any(|r| r.name == ZmanName::Chatzot && !r.missing));
        assert!(rows.iter().any(|r| is_candle_line(r.name)), "candle lighting on Friday");
        let sunday = (2026, 12, 6);
        let rows = zman_rows(&day_zmanim(assets, &place, sunday), sunday, &shown, None);
        assert!(!rows.iter().any(|r| is_candle_line(r.name)), "no candle lighting on Sunday");
        assert!(rows.iter().all(|r| !r.label.ends_with(')')));
        // Today's table: the first line after "now" is next, the ones before it passed.
        let day = day_zmanim(assets, &place, sunday);
        let noon = day[&ZmanName::Chatzot].as_ref().unwrap().ms;
        let rows = zman_rows(&day, sunday, &shown, Some(noon));
        assert_eq!(rows.iter().filter(|r| r.next).count(), 1);
        assert!(rows.iter().find(|r| r.name == ZmanName::Misheyakir).unwrap().passed);
        let tree = place_tree(assets).unwrap();
        assert_eq!(place_path(&tree, JERUSALEM), "ישראל › ירושלים");
    }

    #[test]
    fn learning_with_reviews() {
        let day = (2026, 12, 7);
        let plain = learning_lines(day, false);
        assert!(plain.iter().all(|l| l.review == 0));
        assert!(plain.iter().any(|l| l.key == "daf-yomi"));
        let with = learning_lines(day, true);
        let daf: Vec<&Line> = with.iter().filter(|l| l.key == "daf-yomi").collect();
        assert_eq!(daf.iter().map(|l| l.review).collect::<Vec<_>>(), [0, 1, 2, 3, 4]);
        assert_eq!(daf[4].date, add_days(day, -127));
        assert_eq!(learning_link("daf-yomi", day), "kitveihakodeshapp://daily-learning/daf-yomi?date=2026-12-07");
    }

    #[test]
    fn settings_round_trip() {
        let s = Settings { place_id: Some(5), community: "none".into(), show_reviews: true, ..Default::default() };
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back, s);
        assert_eq!(serde_json::from_str::<Settings>("{}").unwrap().place(), JERUSALEM);
    }

    #[test]
    fn week_of_chanukah_in_jerusalem() {
        let assets = Assets::bundled();
        let place = assets.get_place(JERUSALEM).unwrap();
        let rows = week_rows(assets, &place, &Settings::default(), (2026, 12, 6));
        assert_eq!(rows.len(), 7);
        assert_eq!(rows[0].date, (2026, 12, 6));
        let friday = &rows[5];
        assert!(friday.extras.iter().any(|e| e.strong && e.text.starts_with("הדלקת נרות: ")), "{friday:?}");
        let shabbat = &rows[6];
        assert!(shabbat.extras.iter().any(|e| e.strong && e.text.starts_with("צאת שבת: ")), "{shabbat:?}");
        assert!(shabbat.parasha.is_some());
        assert!(rows.iter().any(|r| r.chanukah.is_some()));
        // Asara b'Tevet, 2026-12-20: the fast's start and end.
        let fast = week_rows(assets, &place, &Settings::default(), (2026, 12, 20));
        assert!(fast[0].extras.len() >= 2, "{:?}", fast[0]);
        assert!(special_rows(assets, &place, (2026, 12, 20)).iter().any(|r| r.0.starts_with("תחילת הצום")));
        assert_eq!(hebrew_range_label((2026, 12, 6), (2026, 12, 12)), "כסלו – טבת תשפ״ז");
        assert_eq!(greg_range_label((2026, 11, 29), (2026, 12, 5)), "נובמבר – דצמבר 2026");
        assert_eq!(hebrew_months(5787)[0].1, "תשרי");
        // Torah days only: no Chag HaBanot (Rosh Chodesh Tevet), no state days (Yom HaAtzma'ut 5787).
        let tevet = month_grid(2026, 12, true).into_iter().find(|c| c.date == (2026, 12, 10)).unwrap();
        assert!(!tevet.holidays.iter().any(|h| h.contains("הבנות")), "{tevet:?}");
        assert!(
            month_grid(2027, 5, true)
                .iter()
                .all(|c| !c.holidays.iter().any(|h| h.contains("העצמאות") || h.contains("ירושלים")))
        );
    }
}
