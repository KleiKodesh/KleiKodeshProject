//! One day's events (port of @hebcal/core `calendar.js` and `candles.js`, the parts the calendar uses;
//! GPL-2.0-or-later).
//!
//! hebcal also computes times (candle lighting, fast start and end); the app takes every time from
//! the kleikodesh-zmanim library instead, so here an event only says which day and which kind. Where
//! hebcal drops an event because the sun does not set (polar days), `sun_sets` answers instead.

use crate::event::flags::*;
use crate::event::{Event, Kind};
use crate::hdate::{ELUL, HDate, NISAN, SIVAN, hebrew_to_abs, month_name, months_in_year};
use crate::holidays::holidays_on;
use crate::sedra::Sedra;

/// What to list (hebcal `CalOptions`, the ones the calendar sets).
#[derive(Debug, Clone, Copy, Default)]
pub struct Options {
    /// Israel: one day of Yom Tov, the Israeli parasha cycle.
    pub il: bool,
    pub sedrot: bool,
    /// Candle lighting / havdalah days and fast start / end events.
    pub candlelighting: bool,
    pub omer: bool,
    pub shabbat_mevarchim: bool,
    pub molad: bool,
    pub yom_kippur_katan: bool,
}

const MASK_LIGHT_CANDLES: u32 = LIGHT_CANDLES | LIGHT_CANDLES_TZEIS | CHANUKAH_CANDLES | YOM_TOV_ENDS;

fn mask(o: &Options) -> u32 {
    let mut m = ROSH_CHODESH
        | YOM_TOV_ENDS
        | MINOR_FAST
        | SPECIAL_SHABBAT
        | MODERN_HOLIDAY
        | MAJOR_FAST
        | MINOR_HOLIDAY
        | EREV
        | CHOL_HAMOED
        | LIGHT_CANDLES
        | LIGHT_CANDLES_TZEIS
        | CHANUKAH_CANDLES;
    m |= if o.il { IL_ONLY } else { CHUL_ONLY };
    if o.sedrot {
        m |= PARSHA_HASHAVUA;
    }
    if o.omer {
        m |= OMER_COUNT;
    }
    if o.shabbat_mevarchim {
        m |= SHABBAT_MEVARCHIM;
    }
    if o.yom_kippur_katan {
        m |= YOM_KIPPUR_KATAN;
    }
    m
}

/// hebcal `makeCandleEvent` without the time: candle lighting or havdalah, `None` without a sunset.
fn candle_event(ev: Option<&Event>, hd: HDate, is_friday: bool, is_saturday: bool, sun_sets: bool) -> Option<Event> {
    let mut havdalah_title = false;
    let mut flags = ev.map_or(LIGHT_CANDLES, |e| e.flags);
    if let Some(e) = ev {
        if !is_friday && e.flags & (LIGHT_CANDLES_TZEIS | CHANUKAH_CANDLES) == 0 && e.flags & YOM_TOV_ENDS != 0 {
            havdalah_title = true;
        }
    } else if is_saturday {
        havdalah_title = true;
        flags = LIGHT_CANDLES_TZEIS;
    }
    if !sun_sets {
        return None;
    }
    Some(if havdalah_title {
        Event::new(hd, "Havdalah", flags, Kind::Havdalah)
    } else {
        Event::new(hd, "Candle lighting", flags | LIGHT_CANDLES, Kind::Timed)
    })
}

/// hebcal `makeFastStartEnd` without the times: the "Fast begins" / "Fast ends" events of a fast day; unlike
/// hebcal, a fast on a Friday has its end too (the app's fastTimes.ts fastEdges).
/// Yom Kippur Katan is skipped: the widget shows that day's name, not its edges.
fn fast_edges(ev: &Event) -> (Option<Event>, Option<Event>) {
    if ev.flags & YOM_KIPPUR_KATAN != 0 {
        return (None, None);
    }
    let edge = |desc: &str| Some(Event::new(ev.date, desc, ev.flags, Kind::Timed));
    if ev.desc == "Erev Tish'a B'Av" {
        (edge("Fast begins"), None)
    } else if ev.desc.starts_with("Tish'a B'Av") {
        (None, edge("Fast ends"))
    } else {
        let erev_pesach = ev.date.day == 14 && ev.date.month == NISAN;
        (edge("Fast begins"), if erev_pesach { None } else { edge("Fast ends") })
    }
}

/// The events of one day, in hebcal's order. `sun_sets`: the sun sets that day at the place
/// (hebcal makes no candle lighting or havdalah event otherwise).
pub fn day_events(hd: HDate, o: &Options, sun_sets: bool) -> Vec<Event> {
    let abs = hd.abs();
    let dow = hd.day_of_week();
    let (is_friday, is_saturday) = (dow == 5, dow == 6);
    let mask = mask(o);
    let mut evts = Vec::new();
    let mut candles: Option<Event> = None;

    for ev in holidays_on(hd).into_iter().filter(|e| e.observed_in(o.il)) {
        let f = ev.flags;
        if !o.yom_kippur_katan && f & YOM_KIPPUR_KATAN != 0 {
            continue;
        }
        let (major, minor) = (f & MAJOR_FAST != 0, f & MINOR_FAST != 0);
        let mut end = None;
        if o.candlelighting && (major || minor) && ev.desc != "Yom Kippur" {
            let (start, e) = fast_edges(&ev);
            if let Some(s) = start {
                evts.push(s);
            }
            end = e;
        }
        if f & mask != 0 {
            if o.candlelighting && f & MASK_LIGHT_CANDLES != 0 {
                candles = candle_event(Some(&ev), hd, is_friday, is_saturday, sun_sets);
                // Chanukah: hebcal swaps in its timed Chanukah event (same text and flags) and drops the
                // candle event, so Friday and Saturday get their own below.
                if f & CHANUKAH_CANDLES != 0 && candles.is_some() {
                    candles = None;
                }
            }
            evts.push(ev);
        }
        if let Some(e) = end {
            evts.push(e);
        }
    }
    if o.sedrot && is_saturday {
        let p = Sedra::new(hd.year, o.il).lookup(abs);
        if !p.chag {
            let desc = format!("Parashat {}", p.names.join("-"));
            evts.push(Event::new(p.date, desc, PARSHA_HASHAVUA, Kind::Parsha(p.names)));
        }
    }
    if o.omer {
        let begin = hebrew_to_abs(hd.year, NISAN, 16);
        let end = hebrew_to_abs(hd.year, SIVAN, 5);
        if (begin..=end).contains(&abs) {
            let day = (abs - begin + 1) as u32;
            evts.push(Event::new(hd, format!("Omer {day}"), OMER_COUNT, Kind::Omer(day)));
        }
    }
    if is_saturday && (o.molad || o.shabbat_mevarchim) && hd.month != ELUL && (23..=29).contains(&hd.day) {
        let year = hd.year;
        let next = if hd.month == months_in_year(year) { NISAN } else { hd.month + 1 };
        let name = month_name(next, year);
        if o.molad {
            evts.push(Event::new(hd, format!("Molad {name} {year}"), MOLAD, Kind::Molad(year, next)));
        }
        if o.shabbat_mevarchim {
            evts.push(Event::new(
                hd,
                format!("Shabbat Mevarchim Chodesh {name}"),
                SHABBAT_MEVARCHIM,
                Kind::Mevarchim(name),
            ));
        }
    }
    if candles.is_none() && o.candlelighting && (is_friday || is_saturday) {
        candles = candle_event(None, hd, is_friday, is_saturday, sun_sets);
    }
    if let Some(c) = candles {
        evts.push(c);
    }
    evts
}
