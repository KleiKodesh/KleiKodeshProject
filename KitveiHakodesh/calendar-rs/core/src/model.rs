//! What the calendar shows, without the UI: the month grid, the picked day's zmanim and its daily
//! learning. Ports of the app's widget logic (vue-frontend MonthlyView.vue, useNextZman.ts,
//! zmanimShown.ts, zmanimCommunity.ts, DailyLearningWidget.vue).

use std::collections::{BTreeMap, BTreeSet};

use kleikodesh_zmanim::{
    Assets, CivilDate, CommunityChoice, DEFAULT_COMMUNITY, DEFAULT_SHOWN, Lang, Place, PlaceTree, Rounding,
    SpecialKind, SpecialZmanName, ZmanGroup, ZmanName, format_time, is_candle_line, special_zman_instants,
    zman_instants,
};
use luach::HDate;
use luach::day::{day_letters, month_label, year_letters};
use luach::{Candles, FastEdge};

use crate::countries::COUNTRIES;
use crate::zman_labels::{GROUPS, ZMANIM};

pub use kleikodesh_calendar_types::{Cell, JERUSALEM, RowTime, Settings, WeekRow, Ymd, add_days, day_of_week, iso};

pub const GREG_MONTHS: [&str; 12] =
    ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
pub const DAY_NAMES: [&str; 7] = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

fn hdate(d: Ymd) -> HDate {
    HDate::from_greg(d.0, d.1, d.2)
}

// ── The month grid ────────────────────────────────────────────────────────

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
            let z = instants.get(&name).copied().flatten().and_then(|ms| {
                let printed = format_time(ms as f64, name.rounding(), &place.tzid).ok()?;
                Some(Zman { ms, printed, sign: round_sign(ms, name.rounding()) })
            });
            (name, z)
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZmanRow {
    /// None for a special time.
    pub name: Option<ZmanName>,
    pub label: String,
    pub time: String,
    pub sign: &'static str,
    pub ms: Option<i64>,
    pub missing: bool,
    pub next: bool,
    pub passed: bool,
}

/// The shown lines in the library's order (the optional lines only where they have a time, candle lighting
/// only on days that have it), with every special time right before the first line that is later than it,
/// else at the end (timeSlots.ts). `now`: today's table, with the passed lines and the next one marked.
pub fn zman_rows(
    day: &BTreeMap<ZmanName, Option<Zman>>,
    shown: &BTreeSet<ZmanName>,
    (events, candles): &(Vec<Event>, bool),
    now: Option<i64>,
) -> Vec<ZmanRow> {
    let visible = |name: ZmanName| {
        shown.contains(&name)
            && !(OPTIONAL.contains(&name) && timed(day, name).is_none())
            // Once: as the special time.
            && !(is_candle_line(name) && (!candles || events.iter().any(|e| e.line == Some(name))))
    };
    let row = |name: Option<ZmanName>, label: String, time: String, sign: &'static str, ms: Option<i64>| ZmanRow {
        name,
        label,
        time,
        sign,
        ms,
        missing: ms.is_none(),
        next: false,
        passed: ms.zip(now).is_some_and(|(ms, now)| ms <= now),
    };
    let lines: Vec<ZmanRow> = ZmanName::ALL
        .iter()
        .filter(|&&n| visible(n))
        .map(|&n| match timed(day, n) {
            Some(z) => row(Some(n), zman_label(n), z.printed.clone(), z.sign, Some(z.ms)),
            None => row(Some(n), zman_label(n), "—".into(), "", None),
        })
        .collect();
    let mut events: Vec<&Event> = events.iter().collect();
    events.sort_by_key(|e| e.ms);
    let mut slots: Vec<Vec<ZmanRow>> = vec![Vec::new(); lines.len() + 1];
    for e in events {
        let slot = e.ms.map_or(0, |ms| lines.iter().position(|l| l.ms.is_some_and(|l| l > ms)).unwrap_or(lines.len()));
        slots[slot].push(row(None, e.label.clone(), e.time.clone(), e.sign, e.ms));
    }
    let mut slots = slots.into_iter();
    let mut rows = slots.next().unwrap_or_default();
    for (line, after) in lines.into_iter().zip(slots) {
        rows.push(line);
        rows.extend(after);
    }
    if let Some(now) = now {
        let next = rows.iter().filter_map(|r| r.ms).filter(|&ms| ms > now).min();
        for r in &mut rows {
            r.next = r.ms.is_some() && r.ms == next;
        }
    }
    rows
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

fn timed(day: &BTreeMap<ZmanName, Option<Zman>>, name: ZmanName) -> Option<&Zman> {
    day.get(&name).and_then(Option::as_ref)
}

fn edge_line(edge: FastEdge, primary: &BTreeMap<ZmanGroup, ZmanName>) -> ZmanName {
    match edge {
        FastEdge::MinorStart => primary.get(&ZmanGroup::Alot).copied().unwrap_or(ZmanName::Alot90),
        // The visible sunset, whatever the community's own sunset line.
        FastEdge::MajorStart => ZmanName::Sunset,
        // Three medium stars, not a weekday nightfall of 3/4 mil (fastTimes.ts).
        FastEdge::End => primary
            .get(&ZmanGroup::Tzeit)
            .copied()
            .filter(|n| !matches!(n, ZmanName::Tzeit13p5z | ZmanName::Tzeit18Sun))
            .unwrap_or(ZmanName::Tzeit645),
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

/// The end of Shabbat / Yom Tov (shabbatEnd.ts): never the weekday nightfall but three small stars, the sun
/// 8.5 deg below the horizon (Shulchan Aruch OC 293:2, Biur Halacha there).
const SHABBAT_END: ZmanName = ZmanName::Tzeit;

/// What a custom is called beside the regular end of Shabbat or of a fast.
fn shabbat_end_label(name: ZmanName) -> String {
    match name {
        ZmanName::Tzeit => "שלושה כוכבים קטנים".into(),
        ZmanName::Tzeit45 => "חזון איש (45 דקות)".into(),
        ZmanName::TzeitRt72 => "רבנו תם (72 דקות)".into(),
        ZmanName::TzeitRt72Zmanis => "רבנו תם (72 דקות זמניות)".into(),
        ZmanName::TzeitRt96 => "רבנו תם (96 דקות)".into(),
        other => zman_label(other),
    }
}

/// The customs shown in every community, at the end of Shabbat and of a fast alike: the Chazon Ish (45 min), and
/// Rabbeinu Tam (the community's own line of his, else 72 min).
fn always_shown_ends(primary: &BTreeMap<ZmanGroup, ZmanName>) -> [ZmanName; 2] {
    let own = primary.get(&ZmanGroup::TzeitShabbat).copied().filter(|n| n.as_str().starts_with("tzeitRt"));
    [ZmanName::Tzeit45, own.unwrap_or(ZmanName::TzeitRt72)]
}

/// The regular custom first (three small stars, or the community's own line when it is not Rabbeinu Tam), then
/// the Chazon Ish and Rabbeinu Tam.
fn shabbat_end_lines(primary: &BTreeMap<ZmanGroup, ZmanName>) -> [ZmanName; 3] {
    let own = primary.get(&ZmanGroup::TzeitShabbat).copied().filter(|n| !n.as_str().starts_with("tzeitRt"));
    let [chazon_ish, rabbeinu_tam] = always_shown_ends(primary);
    [own.unwrap_or(SHABBAT_END), chazon_ish, rabbeinu_tam]
}

/// The first line, and of the rest those not before it (shabbatEnd.ts notBeforeFirst): far north, and by Rav
/// Moshe's 50 minutes, a custom counted in minutes comes before the regular one.
fn not_before_first(lines: Vec<ZmanName>, day: &BTreeMap<ZmanName, Option<Zman>>) -> Vec<ZmanName> {
    let first = lines.first().and_then(|&n| timed(day, n)).map(|z| z.ms);
    let keep = |n| timed(day, n).is_some_and(|z| first.is_none_or(|f| z.ms >= f));
    lines.into_iter().enumerate().filter(|&(i, n)| i == 0 || keep(n)).map(|(_, n)| n).collect()
}

/// A special time of a day; `ms` None (time "—") where the sun never reaches it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub label: String,
    pub time: String,
    pub sign: &'static str,
    pub ms: Option<i64>,
    /// The library line it is, when it is one (candle lighting).
    pub line: Option<ZmanName>,
    /// Shown in the day's own row of the week too, not only among its zmanim.
    pub main: bool,
}

/// The special times of `date` (its zmanim in `day`): candle lighting, end of Shabbat / Yom Tov, fast start
/// and end, erev Pesach, kiddush levana. Also whether candles are lit before sunset that day.
pub fn day_events(
    assets: &Assets,
    place: &Place,
    settings: &Settings,
    date: Ymd,
    day: &BTreeMap<ZmanName, Option<Zman>>,
) -> (Vec<Event>, bool) {
    let primary = primary_lines(assets, settings, place.id);
    let sun_sets = timed(day, ZmanName::Sunset).is_some();
    let w = luach::week_day_of(hdate(date), in_israel(place), sun_sets, luach::Shown::Torah);
    let mut events = Vec::new();
    let mut push = |label: String, line: ZmanName, main: bool| {
        let z = timed(day, line);
        events.push(Event {
            label,
            time: z.map_or("—".into(), |z| z.printed.clone()),
            sign: z.map_or("", |z| z.sign),
            ms: z.map(|z| z.ms),
            line: is_candle_line(line).then_some(line),
            main,
        });
    };
    let ends = not_before_first(shabbat_end_lines(&primary).to_vec(), day);
    if w.ends {
        let hd = hdate(date);
        let label = match (day_of_week(date), hd.month, hd.day) {
            (_, 7, 10) => "צאת יום הכיפורים",
            (6, ..) => "צאת שבת",
            _ => "צאת החג",
        };
        for (i, &name) in ends.iter().enumerate() {
            push(if i == 0 { label.into() } else { format!("{label} – {}", shabbat_end_label(name)) }, name, true);
        }
    }
    match (w.candles, primary.get(&ZmanGroup::Candles)) {
        (Some(Candles::BeforeSunset), Some(&line)) => push("הדלקת נרות".into(), line, true),
        (Some(Candles::AfterNightfall), _) => {
            push("הדלקת נרות אחרי צאת הכוכבים".into(), ends[0], true);
        }
        _ => {}
    }
    for fast in [&w.fast_start, &w.fast_end].into_iter().flatten() {
        let line = edge_line(fast.edge, &primary);
        let mut lines = vec![(line, fast.label.to_string(), true)];
        // Also three small stars, and the Chazon Ish and Rabbeinu Tam (the start's others are the fast day's own special lines).
        if fast.edge == FastEdge::End {
            let always = always_shown_ends(&primary);
            let all = [line, SHABBAT_END, always[0], always[1]].to_vec();
            let more = not_before_first(all, day).into_iter().skip(1).filter(|&n| n != line);
            lines.extend(more.map(|n| (n, format!("{} – {}", fast.label, shabbat_end_label(n)), always.contains(&n))));
        }
        for (name, label, main) in lines {
            if let Some((time, sign)) = edge_time(day, fast.edge, name, &place.tzid) {
                events.push(Event { label, time, sign, ms: timed(day, name).map(|z| z.ms), line: None, main });
            }
        }
    }
    events.extend(special_rows(assets, place, date));
    (events, w.candles == Some(Candles::BeforeSunset))
}

/// The seven days from Sunday `start`, each with its main special times.
pub fn week_rows(assets: &Assets, place: &Place, settings: &Settings, start: Ymd) -> Vec<WeekRow> {
    (0..7)
        .map(|i| {
            let date = add_days(start, i);
            let w = luach::week_day_of(hdate(date), in_israel(place), true, luach::Shown::Torah);
            let (mut events, _) = day_events(assets, place, settings, date, &day_zmanim(assets, place, date));
            events.retain(|e| e.main && e.ms.is_some());
            events.sort_by_key(|e| e.ms);
            WeekRow {
                date,
                day_name: DAY_NAMES[day_of_week(date)].to_string(),
                hebrew: day_letters(hdate(date)),
                parasha: w.parasha,
                holidays: w.holidays,
                chanukah: w.chanukah_candles,
                times: events
                    .into_iter()
                    .map(|e| RowTime { label: e.label, time: e.time, sign: e.sign.to_string() })
                    .collect(),
                extras: [w.omer, w.yom_kippur_katan, w.shabbat_mevarchim, w.molad].into_iter().flatten().collect(),
            }
        })
        .collect()
}

/// The special-day lines of `date` (erev Pesach, a minor fast, kiddush levana).
pub fn special_rows(assets: &Assets, place: &Place, date: Ymd) -> Vec<Event> {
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
            let event = |time: String, sign, ms| Event {
                label: special_label(name).into(),
                time,
                sign,
                ms,
                line: None,
                main: false,
            };
            match (kind, printed) {
                // Kiddush levana: only the lines that fall on this day.
                (SpecialKind::KiddushLevana, Some((t, sign, d))) if d == Some(date) => rows.push(event(t, sign, ms)),
                (SpecialKind::KiddushLevana, _) => {}
                (_, Some((t, sign, _))) => rows.push(event(t, sign, ms)),
                (_, None) => rows.push(event("—".into(), "", None)),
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
    fn below_sea_level_has_a_sunset() {
        let assets = Assets::bundled();
        let tiberias = assets.get_place(100).unwrap();
        assert!(tiberias.elevation < 0.0);
        let day = day_zmanim(assets, &tiberias, (2026, 12, 25));
        let shown = shown_lines(assets, &Settings::default(), 100);
        let rows = zman_rows(&day, &shown, &Default::default(), None);
        assert!(rows.iter().any(|r| r.name == Some(ZmanName::SunsetElevated) && !r.missing));
        assert_eq!(timed(&day, ZmanName::SunsetElevated).map(|z| z.ms), timed(&day, ZmanName::Sunset).map(|z| z.ms));
    }

    #[test]
    fn jerusalem_rows() {
        let assets = Assets::bundled();
        let place = assets.get_place(JERUSALEM).unwrap();
        let friday = (2026, 12, 4);
        let shown = shown_lines(assets, &Settings::default(), JERUSALEM);
        let table = |date, now| {
            let day = day_zmanim(assets, &place, date);
            let events = day_events(assets, &place, &Settings::default(), date, &day);
            zman_rows(&day, &shown, &events, now)
        };
        let at = |rows: &[ZmanRow], label: &str| rows.iter().position(|r| r.label == label).unwrap();
        let rows = table(friday, None);
        assert!(rows.iter().any(|r| r.name == Some(ZmanName::Chatzot) && !r.missing));
        // Candle lighting: once, a special time, in its own slot before sunset.
        assert_eq!(rows.iter().filter(|r| r.label.contains("נרות")).count(), 1);
        let candles = at(&rows, "הדלקת נרות");
        assert!(rows[candles].name.is_none());
        assert!(rows[candles - 1].ms <= rows[candles].ms && rows[candles].ms < rows[candles + 1].ms);
        // Shabbat ends after the weekday nightfall, never at it; the other opinions follow in time order.
        let rows = table((2026, 12, 5), None);
        let nightfall = rows.iter().position(|r| r.name == Some(ZmanName::Tzeit18Sun)).unwrap();
        let end = at(&rows, "צאת שבת");
        assert!(nightfall < end && rows[nightfall].ms < rows[end].ms);
        assert!(end < at(&rows, "צאת שבת – חזון איש (45 דקות)"));
        assert!(at(&rows, "צאת שבת – חזון איש (45 דקות)") < at(&rows, "צאת שבת – רבנו תם (72 דקות)"));
        // Rosh Hashana on Shabbat: candles only after nightfall; Yom Kippur has its own name.
        let rows = table((2026, 9, 12), None);
        assert!(rows.iter().all(|r| r.label != "הדלקת נרות"), "{rows:?}");
        assert!(rows[at(&rows, "הדלקת נרות אחרי צאת הכוכבים")].ms >= rows[at(&rows, "צאת שבת")].ms);
        at(&table((2026, 9, 21), None), "צאת יום הכיפורים");
        // Asara b'Tevet: the fast starts and ends at its own time.
        let rows = table((2026, 12, 20), None);
        let starts = rows.iter().position(|r| r.name.is_none() && r.label.starts_with("תחילת הצום")).unwrap();
        assert!(starts < rows.iter().position(|r| r.name == Some(ZmanName::Chatzot)).unwrap());
        assert!(rows.iter().rposition(|r| r.name.is_none()).unwrap() > starts + 1, "{rows:?}");
        let sunday = (2026, 12, 6);
        let rows = table(sunday, None);
        assert!(!rows.iter().any(|r| r.label.contains("נרות")), "no candle lighting on Sunday");
        assert!(rows.iter().filter(|r| r.name.is_some()).all(|r| !r.label.ends_with(')')));
        // Today's table: the first line after "now" is next, the ones before it passed.
        let day = day_zmanim(assets, &place, sunday);
        let noon = day[&ZmanName::Chatzot].as_ref().unwrap().ms;
        let rows = table(sunday, Some(noon));
        assert_eq!(rows.iter().filter(|r| r.next).count(), 1);
        assert!(rows.iter().find(|r| r.name == Some(ZmanName::Misheyakir)).unwrap().passed);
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
        let shabbat = &rows[6];
        let times = |r: &WeekRow| r.times.iter().map(|t| t.label.clone()).collect::<Vec<_>>();
        assert_eq!(times(&rows[5]), ["הדלקת נרות"]);
        let ends = ["צאת שבת", "צאת שבת – חזון איש (45 דקות)", "צאת שבת – רבנו תם (72 דקות)"];
        assert_eq!(times(shabbat), ends);
        // A community's own Rabbeinu Tam line replaces the 72 minutes.
        let mizrach = Settings { community: "mizrach".into(), ..Default::default() };
        let both = week_rows(assets, &place, &mizrach, (2026, 12, 6));
        assert_eq!(times(&both[6]), [ends[0], ends[1], "צאת שבת – רבנו תם (72 דקות זמניות)"]);
        // Asara b'Tevet, 2026-12-20: the fast's start, its regular end, the Chazon Ish and Rabbeinu Tam.
        let fast = week_rows(assets, &place, &Settings::default(), (2026, 12, 20));
        assert_eq!(fast[0].times.len(), 4, "{:?}", fast[0]);
        // On a Friday too (10 Tevet 5785).
        let friday = week_rows(assets, &place, &Settings::default(), (2025, 1, 5));
        assert!(times(&friday[5]).contains(&"סיום הצום".to_string()), "{:?}", friday[5]);
        assert!(shabbat.parasha.is_some());
        assert!(rows.iter().any(|r| r.chanukah.is_some()));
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
