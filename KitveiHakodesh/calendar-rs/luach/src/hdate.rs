//! Hebrew dates (port of @hebcal/hdate `hdateBase.js`, `hdate.js`, `greg.js`; GPL-2.0-or-later,
//! Danny Sadinoff, Michael J. Radwin and others). Days are counted as R.D. ("abs") days:
//! day 1 = Monday 1 January 1 of the proleptic Gregorian calendar.

pub const NISAN: i32 = 1;
pub const IYYAR: i32 = 2;
pub const SIVAN: i32 = 3;
pub const TAMUZ: i32 = 4;
pub const AV: i32 = 5;
pub const ELUL: i32 = 6;
pub const TISHREI: i32 = 7;
pub const CHESHVAN: i32 = 8;
pub const KISLEV: i32 = 9;
pub const TEVET: i32 = 10;
pub const SHVAT: i32 = 11;
pub const ADAR_I: i32 = 12;
pub const ADAR_II: i32 = 13;

const EPOCH: i64 = -1373428;
const AVG_HEBYEAR_DAYS: f64 = 365.24682220597794;

pub fn is_leap_year(year: i32) -> bool {
    (1 + year as i64 * 7).rem_euclid(19) < 7
}

pub fn months_in_year(year: i32) -> i32 {
    12 + is_leap_year(year) as i32
}

/// Days from the epoch to Rosh Hashana of `year` (the four postponements included).
pub fn elapsed_days(year: i32) -> i64 {
    let prev = year as i64 - 1;
    let m_elapsed = 235 * prev.div_euclid(19) + 12 * prev.rem_euclid(19) + (prev.rem_euclid(19) * 7 + 1).div_euclid(19);
    let p_elapsed = 204 + 793 * m_elapsed.rem_euclid(1080);
    let h_elapsed = 5 + 12 * m_elapsed + 793 * m_elapsed.div_euclid(1080) + p_elapsed.div_euclid(1080);
    let parts = p_elapsed.rem_euclid(1080) + 1080 * h_elapsed.rem_euclid(24);
    let day = 1 + 29 * m_elapsed + h_elapsed.div_euclid(24);
    let mut alt = day;
    if parts >= 19440
        || (day.rem_euclid(7) == 2 && parts >= 9924 && !is_leap_year(year))
        || (day.rem_euclid(7) == 1 && parts >= 16789 && is_leap_year(year - 1))
    {
        alt += 1;
    }
    if matches!(alt.rem_euclid(7), 0 | 3 | 5) { alt + 1 } else { alt }
}

pub fn days_in_year(year: i32) -> i64 {
    elapsed_days(year + 1) - elapsed_days(year)
}

pub fn long_cheshvan(year: i32) -> bool {
    days_in_year(year) % 10 == 5
}

pub fn short_kislev(year: i32) -> bool {
    days_in_year(year) % 10 == 3
}

pub fn days_in_month(month: i32, year: i32) -> i32 {
    match month {
        IYYAR | TAMUZ | ELUL | TEVET | ADAR_II => 29,
        ADAR_I if !is_leap_year(year) => 29,
        CHESHVAN if !long_cheshvan(year) => 29,
        KISLEV if short_kislev(year) => 29,
        _ => 30,
    }
}

/// R.D. day of a valid Hebrew date.
pub fn hebrew_to_abs(year: i32, month: i32, day: i32) -> i64 {
    let mut temp = day as i64;
    if month < TISHREI {
        for m in TISHREI..=months_in_year(year) {
            temp += days_in_month(m, year) as i64;
        }
        for m in NISAN..month {
            temp += days_in_month(m, year) as i64;
        }
    } else {
        for m in TISHREI..month {
            temp += days_in_month(m, year) as i64;
        }
    }
    EPOCH + elapsed_days(year) + temp - 1
}

fn new_year(year: i32) -> i64 {
    EPOCH + elapsed_days(year)
}

/// English month name (hebcal's key for its translations).
pub fn month_name(month: i32, year: i32) -> &'static str {
    const BASE: [&str; 12] =
        ["", "Nisan", "Iyyar", "Sivan", "Tamuz", "Av", "Elul", "Tishrei", "Cheshvan", "Kislev", "Tevet", "Sh'vat"];
    match month {
        1..=11 => BASE[month as usize],
        12 if is_leap_year(year) => "Adar I",
        12 => "Adar",
        13 if is_leap_year(year) => "Adar II",
        13 => "Nisan",
        14 if is_leap_year(year) => "Nisan",
        _ => panic!("bad month {month}"),
    }
}

/// A Hebrew date. Equality is the calendar day.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct HDate {
    pub year: i32,
    pub month: i32,
    pub day: i32,
}

impl HDate {
    /// From day, month, year, normalized as hebcal does (day 30 of a 29-day month is the 1st of the next,
    /// Adar II in a common year is Adar, month 0 is the previous year's last month, ...).
    pub fn new(day: i32, month: i32, year: i32) -> HDate {
        let mut h = HDate { year, month: 1, day: 1 };
        h.month = month;
        h.fix();
        h.day = day;
        h.fix();
        h
    }

    pub fn from_abs(abs: i64) -> HDate {
        let mut year = ((abs - EPOCH) as f64 / AVG_HEBYEAR_DAYS).floor() as i32;
        while new_year(year) <= abs {
            year += 1;
        }
        year -= 1;
        let mut month = if abs < hebrew_to_abs(year, 1, 1) { 7 } else { 1 };
        while abs > hebrew_to_abs(year, month, days_in_month(month, year)) {
            month += 1;
        }
        let day = 1 + abs - hebrew_to_abs(year, month, 1);
        HDate { year, month, day: day as i32 }
    }

    pub fn from_greg(year: i32, month: u32, day: u32) -> HDate {
        HDate::from_abs(greg_to_abs(year, month, day))
    }

    pub fn abs(&self) -> i64 {
        hebrew_to_abs(self.year, self.month, self.day)
    }

    /// 0 = Sunday ... 6 = Saturday.
    pub fn day_of_week(&self) -> i32 {
        self.abs().rem_euclid(7) as i32
    }

    pub fn greg(&self) -> (i32, u32, u32) {
        abs_to_greg(self.abs())
    }

    pub fn is_leap_year(&self) -> bool {
        is_leap_year(self.year)
    }

    pub fn month_name(&self) -> &'static str {
        month_name(self.month, self.year)
    }

    pub fn next(&self) -> HDate {
        HDate::from_abs(self.abs() + 1)
    }

    pub fn prev(&self) -> HDate {
        HDate::from_abs(self.abs() - 1)
    }

    /// The `dow` (0 = Sunday) on or before this day.
    pub fn on_or_before(&self, dow: i32) -> HDate {
        HDate::from_abs(day_on_or_before(dow, self.abs()))
    }

    fn fix(&mut self) {
        self.fix_month();
        self.fix_date();
    }

    fn fix_date(&mut self) {
        if self.day < 1 {
            if self.month == TISHREI {
                self.year -= 1;
            }
            self.day += days_in_month(self.month, self.year);
            self.month -= 1;
            self.fix();
        }
        if self.day > days_in_month(self.month, self.year) {
            if self.month == ELUL {
                self.year += 1;
            }
            self.day -= days_in_month(self.month, self.year);
            if self.month == months_in_year(self.year) {
                self.month = 1;
            } else {
                self.month += 1;
            }
            self.fix();
        }
        self.fix_month();
    }

    fn fix_month(&mut self) {
        if self.month == ADAR_II && !self.is_leap_year() {
            self.month -= 1;
            self.fix();
        } else if self.month < 1 {
            self.month += months_in_year(self.year);
            self.year -= 1;
            self.fix();
        } else if self.month > months_in_year(self.year) {
            self.month -= months_in_year(self.year);
            self.year += 1;
            self.fix();
        }
    }
}

/// hebcal `HDate.dayOnOrBefore` (JS `%` keeps the dividend's sign).
pub fn day_on_or_before(dow: i32, abs: i64) -> i64 {
    abs - (abs - dow as i64) % 7
}

// ── Gregorian (proleptic) ─────────────────────────────────────────────────────

fn greg_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

const MONTH_DAYS: [[i64; 13]; 2] =
    [[0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31], [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]];

pub fn greg_to_abs(year: i32, month: u32, day: u32) -> i64 {
    let y = year as i64;
    let leap = greg_leap(y) as usize;
    let doy = day as i64 + MONTH_DAYS[leap][1..month as usize].iter().sum::<i64>();
    let p = y - 1;
    doy + 365 * p + p.div_euclid(4) - p.div_euclid(100) + p.div_euclid(400)
}

pub fn abs_to_greg(abs: i64) -> (i32, u32, u32) {
    // Year: count from day 1 (1 Jan 1), as hebcal's yearFromFixed.
    let l0 = abs - 1;
    let n400 = l0.div_euclid(146097);
    let d1 = l0.rem_euclid(146097);
    let n100 = d1.div_euclid(36524);
    let d2 = d1.rem_euclid(36524);
    let n4 = d2.div_euclid(1461);
    let d3 = d2.rem_euclid(1461);
    let n1 = d3.div_euclid(365);
    let mut year = 400 * n400 + 100 * n100 + 4 * n4 + n1;
    if !(n100 == 4 || n1 == 4) {
        year += 1;
    }
    let leap = greg_leap(year) as usize;
    let mut rem = abs - greg_to_abs(year as i32, 1, 1) + 1;
    let mut month = 1;
    while rem > MONTH_DAYS[leap][month] {
        rem -= MONTH_DAYS[leap][month];
        month += 1;
    }
    (year as i32, month as u32, rem as u32)
}

/// 0 = Sunday for a Gregorian date.
pub fn greg_day_of_week(year: i32, month: u32, day: u32) -> i32 {
    greg_to_abs(year, month, day).rem_euclid(7) as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        for abs in [1, 700_000, 738_000, 739_955, 800_000] {
            let h = HDate::from_abs(abs);
            assert_eq!(h.abs(), abs);
            let (y, m, d) = abs_to_greg(abs);
            assert_eq!(greg_to_abs(y, m, d), abs);
        }
        // 7 December 2026 = 27 Kislev 5787
        let h = HDate::from_greg(2026, 12, 7);
        assert_eq!((h.day, h.month, h.year), (27, KISLEV, 5787));
        assert_eq!(h.day_of_week(), 1);
    }
}
