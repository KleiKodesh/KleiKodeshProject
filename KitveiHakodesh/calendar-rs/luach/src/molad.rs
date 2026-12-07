//! The molad (port of @hebcal/core `moladBase.js` and `molad.js`; GPL-2.0-or-later, after KosherJava,
//! LGPL-2.1).

use crate::event::minutes_word;
use crate::hdate::{HDate, is_leap_year, month_name};
use crate::text::gettext;

const JEWISH_EPOCH: i64 = -1373429;
const CHALAKIM_PER_MINUTE: i64 = 18;
const CHALAKIM_PER_HOUR: i64 = 1080;
const CHALAKIM_PER_DAY: i64 = 25920;
const CHALAKIM_PER_MONTH: i64 = 765433;
const CHALAKIM_MOLAD_TOHU: i64 = 31524;

/// The molad of a month: its Hebrew day and its time (Jerusalem mean time, hour 0..23 from midnight).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Molad {
    pub year: i32,
    pub month: i32,
    pub date: HDate,
    pub hour: i64,
    pub minutes: i64,
    pub chalakim: i64,
}

fn month_of_year(year: i32, month: i32) -> i64 {
    let leap = is_leap_year(year);
    ((month as i64 + if leap { 6 } else { 5 }) % if leap { 13 } else { 12 }) + 1
}

/// Chalakim from Molad Tohu to the molad of `month` of `year`.
pub fn chalakim_since_molad_tohu(year: i32, month: i32) -> i64 {
    let y = year as i64 - 1;
    let months = 235 * (y / 19) + 12 * (y % 19) + (7 * (y % 19) + 1) / 19 + (month_of_year(year, month) - 1);
    CHALAKIM_MOLAD_TOHU + CHALAKIM_PER_MONTH * months
}

impl Molad {
    pub fn new(year: i32, month: i32) -> Molad {
        let chalakim = chalakim_since_molad_tohu(year, month);
        let mut date = HDate::from_abs(chalakim / CHALAKIM_PER_DAY + JEWISH_EPOCH);
        let parts = chalakim - (chalakim / CHALAKIM_PER_DAY) * CHALAKIM_PER_DAY;
        let mut hour = parts / CHALAKIM_PER_HOUR;
        let rest = parts - hour * CHALAKIM_PER_HOUR;
        let minutes = rest / CHALAKIM_PER_MINUTE;
        if hour >= 6 {
            date = date.next();
        }
        hour = (hour + 18) % 24;
        Molad { year, month, date, hour, minutes, chalakim: rest - minutes * CHALAKIM_PER_MINUTE }
    }

    /// hebcal `Molad.render('he')`.
    pub fn render_he(&self) -> String {
        const DAYS: [&str; 7] = ["רִאשׁוֹן", "שֵׁנִי", "שְׁלִישִׁי", "רְבִיעִי", "חֲמִישִׁי", "שִׁישִּׁי", "שַׁבָּת"];
        let night = "בַּלַּ֥יְלָה";
        let ampm = match self.hour {
            h if h < 5 => night,
            h if h < 12 => "בַּבֹּקֶר",
            h if h < 17 => "בַּצׇּהֳרַיִים",
            h if h < 21 => "בָּעֶרֶב",
            _ => night,
        };
        let mut s = format!(
            "{} {} יִהְיֶה בַּיּוֹם {} בשָׁבוּעַ, בְּשָׁעָה {} {ampm}, ו-{} {}",
            gettext("Molad"),
            gettext(month_name(self.month, self.year)),
            DAYS[self.date.day_of_week() as usize],
            self.hour,
            self.minutes,
            minutes_word(),
        );
        if self.chalakim != 0 {
            s.push_str(&format!(" ו-{} {}", self.chalakim, gettext("chalakim")));
        }
        s
    }
}
