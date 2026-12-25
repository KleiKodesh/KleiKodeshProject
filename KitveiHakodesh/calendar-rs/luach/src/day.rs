//! What the calendar shows for a day: the text of the Kitvei Hakodesh calendar widget
//! (`vue-frontend/src/features/hebrew-calendar`: `useWeeklyView.ts` buildWeek, `MonthlyView.vue`,
//! `isShownModernHoliday.ts`), without the times, which come from the zmanim library.

use crate::calendar::{Options, day_events};
use crate::event::flags::*;
use crate::event::{Event, Kind};
use crate::hdate::{HDate, TISHREI};
use crate::holidays::holidays_on;
use crate::text::{gematriya, gettext, strip, strip_geresh};

/// The only modern (state) days shown.
const SHOWN_MODERN: [&str; 4] = ["Yom HaShoah", "Yom HaZikaron", "Yom HaAtzma'ut", "Yom Yerushalayim"];

fn is_shown(e: &Event) -> bool {
    e.flags & MODERN_HOLIDAY == 0 || SHOWN_MODERN.contains(&e.basename().as_str())
}

/// Days of the Torah calendar only: no state days and no Chag HaBanot (the standalone calendar).
fn is_torah(e: &Event) -> bool {
    e.flags & MODERN_HOLIDAY == 0 && e.basename() != "Chag HaBanot"
}

/// Which days the calendar shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shown {
    /// As the app's widget (four state days).
    Widget,
    /// The Torah calendar only.
    Torah,
}

fn shown(e: &Event, which: Shown) -> bool {
    match which {
        Shown::Widget => is_shown(e),
        Shown::Torah => is_torah(e),
    }
}

pub const DAY_NAMES: [&str; 7] = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

/// The widget's month names: Adar I is "אדר" too.
pub fn month_label(month: i32) -> &'static str {
    const NAMES: [&str; 14] =
        ["", "ניסן", "אייר", "סיון", "תמוז", "אב", "אלול", "תשרי", "חשון", "כסלו", "טבת", "שבט", "אדר", "אדר ב׳"];
    NAMES.get(month as usize).copied().unwrap_or("")
}

/// The day of the month as letters, without geresh ("כה").
pub fn day_letters(hd: HDate) -> String {
    strip_geresh(&gematriya(hd.day as u32))
}

/// The year as letters with gershayim ("תשפ״ז").
pub fn year_letters(year: i32) -> String {
    gematriya(year as u32)
}

/// Which edge of a fast an event marks (the widget's `fastTime` edge).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FastEdge {
    MajorStart,
    MinorStart,
    End,
}

/// A fast's start or end: hebcal's label ("תחילת הצום"); the time comes from the zmanim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fast {
    pub label: String,
    pub edge: FastEdge,
}

/// When candles are lit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Candles {
    BeforeSunset,
    /// The day itself is Shabbat or Yom Tov.
    AfterNightfall,
}

/// Shabbat or Yom Tov (Yom Kippur too).
pub fn is_holy(hd: HDate, il: bool) -> bool {
    hd.day_of_week() == 6 || holidays_on(hd).iter().any(|e| e.observed_in(il) && e.flags & CHAG != 0)
}

/// When candles are lit, and whether the day's holiness ends: by whether the day is holy and whether the night
/// after it is (shabbatEnd.ts holyDayEdges), not by hebcal's candle events, which mark a second night like the
/// eve of Yom Tov.
pub fn holy_day_edges(hd: HDate, il: bool) -> (Option<Candles>, bool) {
    let (today, tonight, dow) = (is_holy(hd, il), is_holy(HDate::from_abs(hd.abs() + 1), il), hd.day_of_week());
    // Friday is always before sunset, a Yom Tov Friday too.
    let candles = tonight.then_some(if today && dow != 5 { Candles::AfterNightfall } else { Candles::BeforeSunset });
    // Shabbat ends even when Yom Tov follows it.
    (candles, today && (!tonight || dow == 6))
}

/// One day of the weekly view.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WeekDay {
    pub holidays: Vec<String>,
    pub parasha: Option<String>,
    pub candles: Option<Candles>,
    /// Shabbat or Yom Tov ends.
    pub ends: bool,
    pub omer: Option<String>,
    pub chanukah_candles: Option<String>,
    pub shabbat_mevarchim: Option<String>,
    pub molad: Option<String>,
    pub yom_kippur_katan: Option<String>,
    pub fast_start: Option<Fast>,
    pub fast_end: Option<Fast>,
}

fn parasha_text(e: &Event) -> String {
    let s = strip(&e.render());
    match s.strip_prefix("פרשת") {
        Some(rest) if rest.starts_with(char::is_whitespace) => rest.trim_start().to_string(),
        _ => s,
    }
}

/// The weekly view's day. `il`: the place is in Israel; `sun_sets`: the sun sets there that day.
pub fn week_day(hd: HDate, il: bool, sun_sets: bool) -> WeekDay {
    week_day_of(hd, il, sun_sets, Shown::Widget)
}

/// [`week_day`] with the chosen days.
pub fn week_day_of(hd: HDate, il: bool, sun_sets: bool, which: Shown) -> WeekDay {
    let o = Options {
        il,
        sedrot: true,
        candlelighting: true,
        omer: true,
        shabbat_mevarchim: true,
        molad: true,
        yom_kippur_katan: true,
    };
    let (candles, ends) = holy_day_edges(hd, il);
    let mut d = WeekDay { candles, ends, ..WeekDay::default() };
    // The timed candle events only repeat the day's own.
    let own = |e: &&Event| e.desc != "Candle lighting" && e.desc != "Havdalah";
    for e in day_events(hd, &o, sun_sets).iter().filter(|e| shown(e, which)).filter(own) {
        let f = e.flags;
        if f & PARSHA_HASHAVUA != 0 {
            d.parasha = Some(parasha_text(e));
        } else if f & OMER_COUNT != 0 {
            d.omer = Some(strip(&e.render()));
        } else if f & CHANUKAH_CANDLES != 0 {
            d.chanukah_candles = Some(strip(&e.render()));
        } else if f & SHABBAT_MEVARCHIM != 0 {
            d.shabbat_mevarchim = Some(strip(&e.render()));
        } else if f & MOLAD != 0 {
            d.molad = Some(strip(&e.render()));
        } else if f & YOM_KIPPUR_KATAN != 0 {
            d.yom_kippur_katan = Some(strip(&e.render()));
        } else if f & (MINOR_FAST | MAJOR_FAST) != 0 {
            if matches!(e.kind, Kind::Timed) && (e.desc == "Fast begins" || e.desc == "Fast ends") {
                let edge = if e.desc == "Fast ends" {
                    FastEdge::End
                } else if f & MAJOR_FAST != 0 {
                    FastEdge::MajorStart
                } else {
                    FastEdge::MinorStart
                };
                let fast = Fast { label: strip(&e.render_brief()), edge };
                if edge == FastEdge::End { d.fast_end = Some(fast) } else { d.fast_start = Some(fast) }
            } else {
                d.holidays.push(strip(&e.render()));
            }
        } else if f
            & (CHAG | ROSH_CHODESH | SPECIAL_SHABBAT | MODERN_HOLIDAY | CHOL_HAMOED | MINOR_HOLIDAY | LIGHT_CANDLES)
            != 0
        {
            d.holidays.push(strip(&e.render()));
        }
    }
    // Erev Yom Kippur: hebcal has no "Fast begins" event; the widget adds one.
    if hd.month == TISHREI && hd.day == 9 {
        d.fast_start = Some(Fast { label: strip(&gettext("Fast begins")), edge: FastEdge::MajorStart });
    }
    d
}

/// One cell of the monthly grid.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MonthCell {
    pub holidays: Vec<String>,
    pub parasha: Option<String>,
}

/// The monthly grid's day (holidays and parasha only).
pub fn month_cell(hd: HDate, il: bool) -> MonthCell {
    month_cell_of(hd, il, Shown::Widget)
}

/// [`month_cell`] with the chosen days.
pub fn month_cell_of(hd: HDate, il: bool, which: Shown) -> MonthCell {
    let o = Options { il, sedrot: true, ..Options::default() };
    let mut c = MonthCell::default();
    for e in day_events(hd, &o, true).iter().filter(|e| shown(e, which)) {
        let f = e.flags;
        if f & PARSHA_HASHAVUA != 0 {
            c.parasha = Some(parasha_text(e));
        } else if f
            & (CHAG
                | MINOR_FAST
                | MAJOR_FAST
                | ROSH_CHODESH
                | SPECIAL_SHABBAT
                | MODERN_HOLIDAY
                | CHOL_HAMOED
                | MINOR_HOLIDAY
                | CHANUKAH_CANDLES)
            != 0
        {
            c.holidays.push(strip(&e.render()));
        }
    }
    c
}
