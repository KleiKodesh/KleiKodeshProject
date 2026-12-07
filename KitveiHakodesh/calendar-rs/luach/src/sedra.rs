//! The weekly Torah reading (port of @hebcal/core `sedra.js`; GPL-2.0-or-later). Year types after
//! the emacs calendar routines of Nachum Dershowitz.

use crate::hdate::{HDate, TISHREI, day_on_or_before, is_leap_year, long_cheshvan, short_kislev};

pub const PARSHIOT: [&str; 54] = [
    "Bereshit",
    "Noach",
    "Lech-Lecha",
    "Vayera",
    "Chayei Sara",
    "Toldot",
    "Vayetzei",
    "Vayishlach",
    "Vayeshev",
    "Miketz",
    "Vayigash",
    "Vayechi",
    "Shemot",
    "Vaera",
    "Bo",
    "Beshalach",
    "Yitro",
    "Mishpatim",
    "Terumah",
    "Tetzaveh",
    "Ki Tisa",
    "Vayakhel",
    "Pekudei",
    "Vayikra",
    "Tzav",
    "Shmini",
    "Tazria",
    "Metzora",
    "Achrei Mot",
    "Kedoshim",
    "Emor",
    "Behar",
    "Bechukotai",
    "Bamidbar",
    "Nasso",
    "Beha'alotcha",
    "Sh'lach",
    "Korach",
    "Chukat",
    "Balak",
    "Pinchas",
    "Matot",
    "Masei",
    "Devarim",
    "Vaetchanan",
    "Eikev",
    "Re'eh",
    "Shoftim",
    "Ki Teitzei",
    "Ki Tavo",
    "Nitzavim",
    "Vayeilech",
    "Ha'azinu",
    "Vezot Haberakhah",
];

/// One Shabbat of the year's table: a parasha (index), a doubled pair (first index), or a festival.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Week {
    One(usize),
    Double(usize),
    Chag(&'static str),
}

use Week::{Chag, Double, One};

const RH: Week = Chag("Rosh Hashana");
const YK: Week = Chag("Yom Kippur");
const SUKKOT: Week = Chag("Sukkot");
const CHMSUKOT: Week = Chag("Sukkot Shabbat Chol ha-Moed");
const SHMINI: Week = Chag("Shmini Atzeret");
const PESACH: Week = Chag("Pesach");
const PESACH1: Week = Chag("Pesach I");
const CHMPESACH: Week = Chag("Pesach Shabbat Chol ha-Moed");
const PESACH7: Week = Chag("Pesach VII");
const PESACH8: Week = Chag("Pesach VIII");
const SHAVUOT: Week = Chag("Shavuot");

/// Builds a table from pieces: `r(a, b)` = parshiot a..=b, `d(n)` = the pair starting at n.
struct T(Vec<Week>);

impl T {
    fn new(start: &[Week]) -> T {
        T(start.to_vec())
    }
    fn r(mut self, a: usize, b: usize) -> T {
        self.0.extend((a..=b).map(One));
        self
    }
    fn o(mut self, n: usize) -> T {
        self.0.push(One(n));
        self
    }
    fn d(mut self, n: usize) -> T {
        self.0.push(Double(n));
        self
    }
    fn c(mut self, w: Week) -> T {
        self.0.push(w);
        self
    }
}

fn table(key: &str) -> Option<Vec<Week>> {
    let vayeilech = || T::new(&[One(51), One(52), CHMSUKOT]);
    let haazinu = || T::new(&[One(52), YK, CHMSUKOT]);
    let rh = || T::new(&[RH, One(52), SUKKOT, SHMINI]);
    let t = match key {
        "020" | "0221" | "0311" => vayeilech()
            .r(0, 20)
            .d(21)
            .o(23)
            .o(24)
            .c(CHMPESACH)
            .o(25)
            .d(26)
            .d(28)
            .o(30)
            .d(31)
            .r(33, 40)
            .d(41)
            .r(43, 49)
            .d(50),
        "0220" | "0310" => vayeilech()
            .r(0, 20)
            .d(21)
            .o(23)
            .o(24)
            .c(CHMPESACH)
            .o(25)
            .d(26)
            .d(28)
            .o(30)
            .d(31)
            .o(33)
            .c(SHAVUOT)
            .r(34, 37)
            .d(38)
            .o(40)
            .d(41)
            .r(43, 49)
            .d(50),
        "0510" => haazinu()
            .r(0, 20)
            .d(21)
            .o(23)
            .o(24)
            .c(PESACH1)
            .c(PESACH8)
            .o(25)
            .d(26)
            .d(28)
            .o(30)
            .d(31)
            .r(33, 40)
            .d(41)
            .r(43, 50),
        "0511" => haazinu().r(0, 20).d(21).o(23).o(24).c(PESACH).o(25).d(26).d(28).r(30, 40).d(41).r(43, 50),
        "052" => haazinu().r(0, 24).c(PESACH7).o(25).d(26).d(28).o(30).d(31).r(33, 40).d(41).r(43, 50),
        "070" => rh().r(0, 20).d(21).o(23).o(24).c(PESACH7).o(25).d(26).d(28).o(30).d(31).r(33, 40).d(41).r(43, 50),
        "072" => {
            rh().r(0, 20).d(21).o(23).o(24).c(CHMPESACH).o(25).d(26).d(28).o(30).d(31).r(33, 40).d(41).r(43, 49).d(50)
        }
        "1200" => vayeilech().r(0, 27).c(CHMPESACH).r(28, 33).c(SHAVUOT).r(34, 37).d(38).o(40).d(41).r(43, 49).d(50),
        "1201" => vayeilech().r(0, 27).c(CHMPESACH).r(28, 40).d(41).r(43, 49).d(50),
        "1220" | "1310" => vayeilech().r(0, 27).c(PESACH1).c(PESACH8).r(28, 40).d(41).r(43, 50),
        "1221" | "1311" => vayeilech().r(0, 27).c(PESACH).r(28, 50),
        "150" => haazinu().r(0, 28).c(PESACH7).r(29, 50),
        "152" => haazinu().r(0, 28).c(CHMPESACH).r(29, 49).d(50),
        "170" | "1721" => rh().r(0, 27).c(CHMPESACH).r(28, 40).d(41).r(43, 49).d(50),
        "1720" => rh().r(0, 27).c(CHMPESACH).r(28, 33).c(SHAVUOT).r(34, 37).d(38).o(40).d(41).r(43, 49).d(50),
        _ => return None,
    };
    Some(t.0)
}

/// The parasha of a Shabbat, or the festival read instead.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Parsha {
    pub date: HDate,
    /// One or two parsha names (English), or the festival's name when `chag`.
    pub names: Vec<&'static str>,
    pub chag: bool,
}

pub struct Sedra {
    year: i32,
    il: bool,
    rh: i64,
    first_saturday: i64,
    weeks: Vec<Week>,
}

impl Sedra {
    pub fn new(year: i32, il: bool) -> Sedra {
        let rh0 = HDate::new(1, TISHREI, year);
        let rh = rh0.abs();
        let rh_day = rh0.day_of_week() + 1;
        let first_saturday = day_on_or_before(6, rh + 6);
        let leap = is_leap_year(year) as i32;
        let (lc, sk) = (long_cheshvan(year), short_kislev(year));
        let kind = if lc && !sk {
            2
        } else if !lc && sk {
            0
        } else {
            1
        };
        let key = format!("{leap}{rh_day}{kind}");
        let weeks = table(&key)
            .or_else(|| table(&format!("{key}{}", il as i32)))
            .unwrap_or_else(|| panic!("improper sedra year type {key} for {year}"));
        Sedra { year, il, rh, first_saturday, weeks }
    }

    /// The Shabbat on which parsha index `n` (0-based, not doubled) is read this year.
    pub fn find(&self, n: usize) -> Option<HDate> {
        let i = self.weeks.iter().position(|w| *w == One(n))?;
        Some(HDate::from_abs(self.first_saturday + i as i64 * 7))
    }

    /// The reading of the Shabbat on or after `abs`.
    pub fn lookup(&self, abs: i64) -> Parsha {
        assert!(abs >= self.rh, "date before the start of Hebrew year {}", self.year);
        let saturday = day_on_or_before(6, abs + 6);
        let week = ((saturday - self.first_saturday) / 7) as usize;
        let Some(w) = self.weeks.get(week) else {
            return Sedra::new(self.year + 1, self.il).lookup(saturday);
        };
        let date = HDate::from_abs(saturday);
        match *w {
            Chag(name) => Parsha { date, names: vec![name], chag: true },
            One(n) => Parsha { date, names: vec![PARSHIOT[n]], chag: false },
            Double(n) => Parsha { date, names: vec![PARSHIOT[n], PARSHIOT[n + 1]], chag: false },
        }
    }
}
