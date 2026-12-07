//! Calendar events and their Hebrew text (port of @hebcal/core `event.js`, `HolidayEvent.js`,
//! `ParshaEvent.js`, `parshaName.js`, `MevarchimChodeshEvent.js`, `YomKippurKatanEvent.js`,
//! `TimedEvent.js`, `omer.js`, `molad.js`; GPL-2.0-or-later).

use crate::hdate::HDate;
use crate::molad::Molad;
use crate::text::{curly, gematriya, gettext, lookup, nfc};

/// hebcal `flags`.
pub mod flags {
    pub const CHAG: u32 = 0x000001;
    pub const LIGHT_CANDLES: u32 = 0x000002;
    pub const YOM_TOV_ENDS: u32 = 0x000004;
    pub const CHUL_ONLY: u32 = 0x000008;
    pub const IL_ONLY: u32 = 0x000010;
    pub const LIGHT_CANDLES_TZEIS: u32 = 0x000020;
    pub const CHANUKAH_CANDLES: u32 = 0x000040;
    pub const ROSH_CHODESH: u32 = 0x000080;
    pub const MINOR_FAST: u32 = 0x000100;
    pub const SPECIAL_SHABBAT: u32 = 0x000200;
    pub const PARSHA_HASHAVUA: u32 = 0x000400;
    pub const OMER_COUNT: u32 = 0x001000;
    pub const MODERN_HOLIDAY: u32 = 0x002000;
    pub const MAJOR_FAST: u32 = 0x004000;
    pub const SHABBAT_MEVARCHIM: u32 = 0x008000;
    pub const MOLAD: u32 = 0x010000;
    pub const MINOR_HOLIDAY: u32 = 0x080000;
    pub const EREV: u32 = 0x100000;
    pub const CHOL_HAMOED: u32 = 0x200000;
    pub const YOM_KIPPUR_KATAN: u32 = 0x800000;
}

/// What kind of event, for its text.
#[derive(Debug, Clone, PartialEq)]
pub enum Kind {
    /// HolidayEvent, ChanukahEvent, AsaraBTevetEvent, FastDayEvent: the description translated.
    Holiday,
    /// Rosh Hashana and the Hebrew year (number) after it.
    RoshHashana(i32),
    /// Rosh Chodesh of the month named (English).
    RoshChodesh(&'static str),
    /// The week's parasha: one or two names (English).
    Parsha(Vec<&'static str>),
    Omer(u32),
    /// The molad of the month (year, month).
    Molad(i32, i32),
    /// Shabbat Mevarchim of the month named (English).
    Mevarchim(&'static str),
    /// Yom Kippur Katan before the month named (English).
    YomKippurKatan(&'static str),
    /// Candle lighting, "Fast begins", "Fast ends" (the time is not rendered here).
    Timed,
    Havdalah,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    pub date: HDate,
    pub desc: String,
    pub flags: u32,
    pub kind: Kind,
}

impl Event {
    pub fn new(date: HDate, desc: impl Into<String>, flags: u32, kind: Kind) -> Event {
        Event { date, desc: desc.into(), flags, kind }
    }

    pub fn holiday(date: HDate, desc: impl Into<String>, flags: u32) -> Event {
        Event::new(date, desc, flags, Kind::Holiday)
    }

    pub fn observed_in(&self, il: bool) -> bool {
        if il { self.flags & flags::CHUL_ONLY == 0 } else { self.flags & flags::IL_ONLY == 0 }
    }

    /// hebcal `basename()`.
    pub fn basename(&self) -> String {
        match &self.kind {
            Kind::Holiday | Kind::RoshHashana(_) => {
                let mut s = self.desc.clone();
                let strip_suffix = |s: &mut String, re: &dyn Fn(&str) -> Option<usize>| {
                    if let Some(n) = re(s) {
                        s.truncate(n);
                    }
                };
                // / \d{4}$/
                strip_suffix(&mut s, &|s| {
                    let b = s.as_bytes();
                    (b.len() >= 5 && b[b.len() - 5] == b' ' && b[b.len() - 4..].iter().all(u8::is_ascii_digit))
                        .then(|| b.len() - 5)
                });
                for suffix in [" (CH''M)", " (observed)", " (Hoshana Raba)"] {
                    strip_suffix(&mut s, &|s| s.ends_with(suffix).then(|| s.len() - suffix.len()));
                }
                // / [IV]+$/
                strip_suffix(&mut s, &|s| {
                    let t = s.trim_end_matches(['I', 'V']);
                    (t.len() < s.len() && t.ends_with(' ')).then(|| t.len() - 1)
                });
                // /: \d Candles?$/
                strip_suffix(&mut s, &|s| {
                    let b = s.as_bytes();
                    for tail in [" Candles", " Candle"] {
                        if s.ends_with(tail) {
                            let n = s.len() - tail.len();
                            if n >= 3 && b[n - 1].is_ascii_digit() && &s[n - 3..n - 1] == ": " {
                                return Some(n - 3);
                            }
                        }
                    }
                    None
                });
                strip_suffix(&mut s, &|s| s.ends_with(": 8th Day").then(|| s.len() - ": 8th Day".len()));
                if let Some(rest) = s.strip_prefix("Erev ") {
                    s = rest.to_string();
                }
                s
            }
            Kind::Parsha(names) => names.join("-"),
            _ => self.desc.clone(),
        }
    }

    /// hebcal `render('he')`.
    pub fn render(&self) -> String {
        match &self.kind {
            Kind::Holiday => curly(&gettext(&self.desc)),
            Kind::RoshHashana(year) => format!("{} {year}", gettext("Rosh Hashana")),
            Kind::RoshChodesh(month) => format!("{} {}", gettext("Rosh Chodesh"), curly(&gettext(month))),
            Kind::Parsha(names) => {
                let mut name = gettext(names[0]);
                if let Some(second) = names.get(1) {
                    name.push('־');
                    name.push_str(&gettext(second));
                }
                nfc(&format!("{} {}", gettext("Parashat"), curly(&name)))
            }
            Kind::Omer(day) => format!("{} {}", gematriya(*day), gettext("day of the Omer")),
            Kind::Molad(year, month) => Molad::new(*year, *month).render_he(),
            Kind::Mevarchim(month) => format!("{} {}", gettext("Shabbat Mevarchim Chodesh"), curly(&gettext(month))),
            Kind::YomKippurKatan(month) => format!("{} {}", gettext("Yom Kippur Katan"), curly(&gettext(month))),
            Kind::Timed | Kind::Havdalah => self.render_brief(),
        }
    }

    /// hebcal `renderBrief('he')`.
    pub fn render_brief(&self) -> String {
        match &self.kind {
            Kind::Holiday | Kind::RoshHashana(_) | Kind::RoshChodesh(_) => curly(&self.render()),
            Kind::Mevarchim(_) => {
                let s = self.render();
                match s.find(' ') {
                    Some(i) => s[i + 1..].to_string(),
                    None => s,
                }
            }
            Kind::YomKippurKatan(_) => gettext("Yom Kippur Katan"),
            Kind::Omer(day) => format!("{} {} {day}", gettext("Omer"), gettext("day")),
            Kind::Timed | Kind::Havdalah => gettext(&self.desc),
            _ => self.render(),
        }
    }
}

/// hebcal's `Locale.lookupTranslation('min', 'he') ?? 'minutes'`.
pub(crate) fn minutes_word() -> String {
    lookup("min").unwrap_or("minutes").to_string()
}
