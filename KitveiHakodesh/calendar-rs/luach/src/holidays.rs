//! The holidays of a Hebrew year (port of @hebcal/core `holidays.js`, `staticHolidays.js` and
//! `modern.js`; GPL-2.0-or-later, Danny Sadinoff, Eyal Schachter, Michael J. Radwin).

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use crate::event::flags::*;
use crate::event::{Event, Kind};
use crate::hdate::*;
use crate::sedra::Sedra;

/// The year's events by day, in hebcal's order. A day's key is its (year, month, day); an event whose
/// date normalized into another year is kept but never looked up, as in hebcal.
pub type YearMap = HashMap<(i32, i32, i32), Vec<Event>>;

struct Static {
    mm: i32,
    dd: i32,
    desc: &'static str,
    flags: u32,
}

const fn s(mm: i32, dd: i32, desc: &'static str, flags: u32) -> Static {
    Static { mm, dd, desc, flags }
}

const STATIC: &[Static] = &[
    s(TISHREI, 2, "Rosh Hashana II", CHAG | YOM_TOV_ENDS),
    s(TISHREI, 9, "Erev Yom Kippur", EREV | LIGHT_CANDLES),
    s(TISHREI, 10, "Yom Kippur", CHAG | MAJOR_FAST | YOM_TOV_ENDS),
    s(TISHREI, 14, "Erev Sukkot", CHUL_ONLY | EREV | LIGHT_CANDLES),
    s(TISHREI, 15, "Sukkot I", CHUL_ONLY | CHAG | LIGHT_CANDLES_TZEIS),
    s(TISHREI, 16, "Sukkot II", CHUL_ONLY | CHAG | YOM_TOV_ENDS),
    s(TISHREI, 17, "Sukkot III (CH''M)", CHUL_ONLY | CHOL_HAMOED),
    s(TISHREI, 18, "Sukkot IV (CH''M)", CHUL_ONLY | CHOL_HAMOED),
    s(TISHREI, 19, "Sukkot V (CH''M)", CHUL_ONLY | CHOL_HAMOED),
    s(TISHREI, 20, "Sukkot VI (CH''M)", CHUL_ONLY | CHOL_HAMOED),
    s(TISHREI, 22, "Shmini Atzeret", CHUL_ONLY | CHAG | LIGHT_CANDLES_TZEIS),
    s(TISHREI, 23, "Simchat Torah", CHUL_ONLY | CHAG | YOM_TOV_ENDS),
    s(TISHREI, 14, "Erev Sukkot", IL_ONLY | EREV | LIGHT_CANDLES),
    s(TISHREI, 15, "Sukkot I", IL_ONLY | CHAG | YOM_TOV_ENDS),
    s(TISHREI, 16, "Sukkot II (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(TISHREI, 17, "Sukkot III (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(TISHREI, 18, "Sukkot IV (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(TISHREI, 19, "Sukkot V (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(TISHREI, 20, "Sukkot VI (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(TISHREI, 22, "Shmini Atzeret", IL_ONLY | CHAG | YOM_TOV_ENDS),
    s(TISHREI, 21, "Sukkot VII (Hoshana Raba)", LIGHT_CANDLES | CHOL_HAMOED),
    s(SHVAT, 15, "Tu BiShvat", MINOR_HOLIDAY),
    s(ADAR_II, 13, "Erev Purim", EREV | MINOR_HOLIDAY),
    s(ADAR_II, 14, "Purim", MINOR_HOLIDAY),
    s(ADAR_II, 15, "Shushan Purim", MINOR_HOLIDAY),
    s(NISAN, 14, "Erev Pesach", IL_ONLY | EREV | LIGHT_CANDLES),
    s(NISAN, 15, "Pesach I", IL_ONLY | CHAG | YOM_TOV_ENDS),
    s(NISAN, 16, "Pesach II (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(NISAN, 17, "Pesach III (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(NISAN, 18, "Pesach IV (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(NISAN, 19, "Pesach V (CH''M)", IL_ONLY | CHOL_HAMOED),
    s(NISAN, 20, "Pesach VI (CH''M)", IL_ONLY | CHOL_HAMOED | LIGHT_CANDLES),
    s(NISAN, 21, "Pesach VII", IL_ONLY | CHAG | YOM_TOV_ENDS),
    s(NISAN, 14, "Erev Pesach", CHUL_ONLY | EREV | LIGHT_CANDLES),
    s(NISAN, 15, "Pesach I", CHUL_ONLY | CHAG | LIGHT_CANDLES_TZEIS),
    s(NISAN, 16, "Pesach II", CHUL_ONLY | CHAG | YOM_TOV_ENDS),
    s(NISAN, 17, "Pesach III (CH''M)", CHUL_ONLY | CHOL_HAMOED),
    s(NISAN, 18, "Pesach IV (CH''M)", CHUL_ONLY | CHOL_HAMOED),
    s(NISAN, 19, "Pesach V (CH''M)", CHUL_ONLY | CHOL_HAMOED),
    s(NISAN, 20, "Pesach VI (CH''M)", CHUL_ONLY | CHOL_HAMOED | LIGHT_CANDLES),
    s(NISAN, 21, "Pesach VII", CHUL_ONLY | CHAG | LIGHT_CANDLES_TZEIS),
    s(NISAN, 22, "Pesach VIII", CHUL_ONLY | CHAG | YOM_TOV_ENDS),
    s(IYYAR, 14, "Pesach Sheni", MINOR_HOLIDAY),
    s(IYYAR, 18, "Lag BaOmer", MINOR_HOLIDAY),
    s(SIVAN, 5, "Erev Shavuot", EREV | LIGHT_CANDLES),
    s(SIVAN, 6, "Shavuot", IL_ONLY | CHAG | YOM_TOV_ENDS),
    s(SIVAN, 6, "Shavuot I", CHUL_ONLY | CHAG | LIGHT_CANDLES_TZEIS),
    s(SIVAN, 7, "Shavuot II", CHUL_ONLY | CHAG | YOM_TOV_ENDS),
    s(AV, 15, "Tu B'Av", MINOR_HOLIDAY),
    s(ELUL, 1, "Rosh Hashana LaBehemot", MINOR_HOLIDAY),
    s(ELUL, 29, "Erev Rosh Hashana", EREV | LIGHT_CANDLES),
];

enum Move {
    None,
    FriSatToThu,
    FriSatToSun,
    SatToSun,
}

struct Modern {
    first_year: i32,
    mm: i32,
    dd: i32,
    desc: &'static str,
    chul: bool,
    mv: Move,
}

const MODERN: &[Modern] = &[
    Modern { first_year: 5727, mm: IYYAR, dd: 28, desc: "Yom Yerushalayim", chul: true, mv: Move::None },
    Modern { first_year: 5737, mm: KISLEV, dd: 6, desc: "Ben-Gurion Day", chul: false, mv: Move::FriSatToSun },
    Modern { first_year: 5750, mm: SHVAT, dd: 30, desc: "Family Day", chul: false, mv: Move::None },
    Modern {
        first_year: 5758,
        mm: CHESHVAN,
        dd: 12,
        desc: "Yitzhak Rabin Memorial Day",
        chul: false,
        mv: Move::FriSatToThu,
    },
    Modern { first_year: 5764, mm: IYYAR, dd: 10, desc: "Herzl Day", chul: false, mv: Move::SatToSun },
    Modern { first_year: 5765, mm: TAMUZ, dd: 29, desc: "Jabotinsky Day", chul: false, mv: Move::SatToSun },
    Modern { first_year: 5769, mm: CHESHVAN, dd: 29, desc: "Sigd", chul: true, mv: Move::FriSatToThu },
    Modern { first_year: 5777, mm: NISAN, dd: 10, desc: "Yom HaAliyah", chul: true, mv: Move::None },
    Modern {
        first_year: 5777,
        mm: CHESHVAN,
        dd: 7,
        desc: "Yom HaAliyah School Observance",
        chul: false,
        mv: Move::None,
    },
    Modern { first_year: 5773, mm: TEVET, dd: 21, desc: "Hebrew Language Day", chul: false, mv: Move::FriSatToThu },
];

const SUN: i32 = 0;
const TUE: i32 = 2;
const THU: i32 = 4;
const FRI: i32 = 5;
const SAT: i32 = 6;

fn yom_hashoah(year: i32) -> Option<HDate> {
    if year < 5711 {
        return None;
    }
    let d = HDate::new(27, NISAN, year);
    Some(match d.day_of_week() {
        FRI => HDate::new(26, NISAN, year),
        SUN => HDate::new(28, NISAN, year),
        _ => d,
    })
}

fn yom_hazikaron(year: i32) -> Option<HDate> {
    if year < 5708 {
        return None;
    }
    let pdow = HDate::new(15, NISAN, year).day_of_week();
    let day = if pdow == SUN {
        2
    } else if pdow == SAT {
        3
    } else if year < 5764 {
        4
    } else if pdow == TUE {
        5
    } else {
        4
    };
    Some(HDate::new(day, IYYAR, year))
}

fn birkat_hachama(year: i32) -> Option<i64> {
    let leap = is_leap_year(year);
    let base = hebrew_to_abs(year, if leap { ADAR_II } else { NISAN }, if leap { 20 } else { 1 });
    (0..=40).map(|d| base + d).find(|abs| (abs + 1373429) % 10227 == 172)
}

fn build(year: i32) -> YearMap {
    let mut map: YearMap = HashMap::new();
    let mut add = |ev: Event| {
        let key = (ev.date.year, ev.date.month, ev.date.day);
        match map.get_mut(&key) {
            Some(day) => {
                if day[0].flags & EREV != 0 {
                    day.insert(0, ev);
                } else {
                    day.push(ev);
                }
            }
            None => {
                map.insert(key, vec![ev]);
            }
        }
    };
    let h = |d: i32, m: i32| HDate::new(d, m, year);
    let abs = HDate::from_abs;
    let hol = |date: HDate, desc: &str, flags: u32| Event::holiday(date, desc, flags);

    for s in STATIC {
        add(hol(h(s.dd, s.mm), s.desc, s.flags));
    }
    let rh = h(1, TISHREI);
    let pesach = h(15, NISAN);
    add(Event::new(rh, format!("Rosh Hashana {year}"), CHAG | LIGHT_CANDLES_TZEIS, Kind::RoshHashana(year)));
    add(hol(h(if rh.day_of_week() == THU { 4 } else { 3 }, TISHREI), "Tzom Gedaliah", MINOR_FAST));
    add(hol(abs(day_on_or_before(SAT, 7 + rh.abs())), "Shabbat Shuva", SPECIAL_SHABBAT));
    let rch_tevet = if short_kislev(year) { h(1, TEVET) } else { h(30, KISLEV) };
    add(hol(rch_tevet, "Chag HaBanot", MINOR_HOLIDAY));
    add(hol(h(24, KISLEV), "Chanukah: 1 Candle", EREV | MINOR_HOLIDAY | CHANUKAH_CANDLES));
    for candles in 2..=8 {
        add(hol(
            h(23 + candles, KISLEV),
            format!("Chanukah: {candles} Candles").as_str(),
            MINOR_HOLIDAY | CHANUKAH_CANDLES,
        ));
    }
    add(hol(h(32, KISLEV), "Chanukah: 8th Day", MINOR_HOLIDAY));
    add(hol(h(10, TEVET), "Asara B'Tevet", MINOR_FAST));
    let pesach_abs = pesach.abs();
    add(hol(abs(day_on_or_before(SAT, pesach_abs - 43)), "Shabbat Shekalim", SPECIAL_SHABBAT));
    add(hol(abs(day_on_or_before(SAT, pesach_abs - 30)), "Shabbat Zachor", SPECIAL_SHABBAT));
    add(hol(abs(pesach_abs - if pesach.day_of_week() == TUE { 33 } else { 31 }), "Ta'anit Esther", MINOR_FAST));
    let hachodesh = day_on_or_before(SAT, pesach_abs - 14);
    add(hol(abs(hachodesh - 7), "Shabbat Parah", SPECIAL_SHABBAT));
    add(hol(abs(hachodesh), "Shabbat HaChodesh", SPECIAL_SHABBAT));
    add(hol(abs(day_on_or_before(SAT, pesach_abs - 1)), "Shabbat HaGadol", SPECIAL_SHABBAT));
    let bechorot = if pesach.prev().day_of_week() == SAT { pesach.on_or_before(THU) } else { h(14, NISAN) };
    add(hol(bechorot, "Ta'anit Bechorot", MINOR_FAST));
    add(hol(abs(day_on_or_before(SAT, HDate::new(1, TISHREI, year + 1).abs() - 4)), "Leil Selichot", MINOR_HOLIDAY));
    if pesach.day_of_week() == SUN {
        add(hol(h(16, ADAR_II), "Purim Meshulash", MINOR_HOLIDAY));
    }
    if is_leap_year(year) {
        add(hol(h(14, ADAR_I), "Purim Katan", MINOR_HOLIDAY));
        add(hol(h(15, ADAR_I), "Shushan Purim Katan", MINOR_HOLIDAY));
    }
    if let Some(d) = yom_hashoah(year) {
        add(hol(d, "Yom HaShoah", MODERN_HOLIDAY));
    }
    if let Some(d) = yom_hazikaron(year) {
        add(hol(d, "Yom HaZikaron", MODERN_HOLIDAY));
        add(hol(d.next(), "Yom HaAtzma'ut", MODERN_HOLIDAY));
    }
    for m in MODERN {
        if year >= m.first_year {
            let mut d = h(m.dd, m.mm);
            let dow = d.day_of_week();
            match m.mv {
                Move::FriSatToThu if dow == FRI || dow == SAT => d = d.on_or_before(THU),
                Move::FriSatToSun if dow == FRI => d = abs(d.abs() + 2),
                Move::FriSatToSun | Move::SatToSun if dow == SAT => d = d.next(),
                _ => {}
            }
            add(hol(d, m.desc, if m.chul { MODERN_HOLIDAY } else { MODERN_HOLIDAY | IL_ONLY }));
        }
    }
    let mut tamuz17 = h(17, TAMUZ);
    if tamuz17.day_of_week() == SAT {
        tamuz17 = h(18, TAMUZ);
    }
    add(hol(tamuz17, "Tzom Tammuz", MINOR_FAST));
    let mut av9 = h(9, AV);
    let mut av9_title = "Tish'a B'Av".to_string();
    if av9.day_of_week() == SAT {
        av9 = av9.next();
        av9_title.push_str(" (observed)");
    }
    let av9_abs = av9.abs();
    add(hol(abs(day_on_or_before(SAT, av9_abs)), "Shabbat Chazon", SPECIAL_SHABBAT));
    add(hol(av9.prev(), "Erev Tish'a B'Av", EREV | MAJOR_FAST));
    add(hol(av9, &av9_title, MAJOR_FAST));
    add(hol(abs(day_on_or_before(SAT, av9_abs + 7)), "Shabbat Nachamu", SPECIAL_SHABBAT));

    let months = months_in_year(year);
    for month in 1..=months {
        let name = month_name(month, year);
        let prev_len = if month == NISAN {
            days_in_month(months_in_year(year - 1), year - 1)
        } else {
            days_in_month(month - 1, year)
        };
        if prev_len == 30 {
            add(Event::new(h(1, month), format!("Rosh Chodesh {name}"), ROSH_CHODESH, Kind::RoshChodesh(name)));
            add(Event::new(h(30, month - 1), format!("Rosh Chodesh {name}"), ROSH_CHODESH, Kind::RoshChodesh(name)));
        } else if month != TISHREI {
            add(Event::new(h(1, month), format!("Rosh Chodesh {name}"), ROSH_CHODESH, Kind::RoshChodesh(name)));
        }
    }
    for month in IYYAR..=months {
        let next = month + 1;
        if next == TISHREI || next == CHESHVAN || next == TEVET {
            continue;
        }
        let mut ykk = h(29, month);
        let dow = ykk.day_of_week();
        if dow == FRI || dow == SAT {
            ykk = ykk.on_or_before(THU);
        }
        let name = month_name(next, year);
        add(Event::new(
            ykk,
            format!("Yom Kippur Katan {name}"),
            MINOR_FAST | YOM_KIPPUR_KATAN,
            Kind::YomKippurKatan(name),
        ));
    }
    if let Some(shirah) = Sedra::new(year, false).find(15) {
        add(hol(shirah, "Shabbat Shirah", SPECIAL_SHABBAT));
    }
    if let Some(b) = birkat_hachama(year) {
        add(hol(abs(b), "Birkat Hachamah", MINOR_HOLIDAY));
    }
    map
}

thread_local! {
    static CACHE: RefCell<HashMap<i32, Rc<YearMap>>> = RefCell::new(HashMap::new());
}

/// hebcal `getHolidaysForYear_`: every holiday of the Hebrew year, IL and diaspora.
pub fn holidays_for_year(year: i32) -> Rc<YearMap> {
    CACHE.with(|c| {
        if let Some(m) = c.borrow().get(&year) {
            return m.clone();
        }
        let m = Rc::new(build(year));
        let mut c = c.borrow_mut();
        if c.len() > 120 {
            c.clear();
        }
        c.insert(year, m.clone());
        m
    })
}

/// The holidays of one day, as hebcal lists them (both IL and diaspora ones).
pub fn holidays_on(hd: HDate) -> Vec<Event> {
    holidays_for_year(hd.year).get(&(hd.year, hd.month, hd.day)).cloned().unwrap_or_default()
}
