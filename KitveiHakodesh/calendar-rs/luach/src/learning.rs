//! The daily-learning cycles (port of @hebcal/learning 6.8.0, BSD-2-Clause, Michael J. Radwin; Daf Yomi
//! after hebcal GPL-2.0-or-later) and the calendar widget's Hebrew text for them
//! (`vue-frontend/src/features/hebrew-calendar/hebrewCalendarLearning.ts`). A cycle that has not
//! begun yet on a day, or that hebcal cannot answer, is `None` (the widget catches the error).

use crate::hdate::{ADAR_I, ADAR_II, AV, CHESHVAN, HDate, KISLEV, TISHREI, days_in_month, greg_to_abs};
use crate::learning_data::{CC_LEAP, CC_SIMPLE, KITZUR, MISHNAYOT, MISHNEH_TORAH};
use crate::text::{gematriya, gettext, strip, strip_geresh};

const SUN: i32 = 0;
const SAT: i32 = 6;

/// The widget's daily learning of a day.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DailyLearning {
    pub daf_yomi: Option<String>,
    pub mishna_yomi: Option<String>,
    pub nach_yomi: Option<String>,
    pub yerushalmi_vilna: Option<String>,
    pub rambam1: Option<String>,
    pub rambam3: Option<String>,
    pub kitzur_shulchan_aruch: Option<String>,
    pub chofetz_chaim: Option<String>,
    pub psalms: Option<String>,
    pub perek_yomi: Option<String>,
    pub dirshu_amud_yomi: Option<String>,
}

pub fn daily_learning(hd: HDate) -> DailyLearning {
    let abs = hd.abs();
    DailyLearning {
        daf_yomi: daf_yomi(abs).map(|(name, blatt)| clean(&format!("{} דף {}", gettext(name), gematriya(blatt)))),
        mishna_yomi: mishna_yomi(abs).map(format_mishna_yomi),
        nach_yomi: nach_yomi(abs).map(|(k, v)| clean(&format!("{} {}", gettext(k), gematriya(v)))),
        yerushalmi_vilna: yerushalmi_vilna(hd)
            .map(|(name, blatt)| clean(&format!("{} דף {}", gettext(name), gematriya_nn(blatt)))),
        rambam1: rambam1(abs).map(|r| clean(&render_rambam(&r))),
        rambam3: rambam3(abs).map(|rs| nums_to_gem(&rs.iter().map(render_rambam).collect::<Vec<_>>().join(", "))),
        kitzur_shulchan_aruch: kitzur(hd).map(|s| clean(&s)),
        chofetz_chaim: chofetz_chaim(hd).map(|s| nums_to_gem(&s)),
        psalms: Some(nums_to_gem(&psalms(hd))),
        perek_yomi: perek_yomi(abs).map(|(k, v)| clean(&format!("{} {}", gettext(k), gematriya(v)))),
        dirshu_amud_yomi: dirshu(abs).map(|(name, amud, side)| {
            clean(&format!("{} {} {}", gettext(name), gematriya(amud), if side == 'a' { "א" } else { "ב" }))
        }),
    }
}

// ── The widget's clean-ups ─────────────────────────────────────────────────────

fn clean(s: &str) -> String {
    strip_geresh(&strip(s))
}

/// gematriya without geresh; a number hebcal cannot write (0) stays digits.
fn num_to_he(n: u64) -> String {
    if n == 0 || n > u32::MAX as u64 { n.to_string() } else { strip_geresh(&gematriya(n as u32)) }
}

/// Every run of digits as letters.
fn digits_to_he(s: &str) -> String {
    let mut out = String::new();
    let mut run = String::new();
    for c in s.chars() {
        if c.is_ascii_digit() {
            run.push(c);
            continue;
        }
        if !run.is_empty() {
            out.push_str(&num_to_he(run.parse().unwrap_or(0)));
            run.clear();
        }
        out.push(c);
    }
    if !run.is_empty() {
        out.push_str(&num_to_he(run.parse().unwrap_or(0)));
    }
    out
}

fn nums_to_gem(s: &str) -> String {
    digits_to_he(&clean(s))
}

/// @hebcal/learning `gematriyaNN`.
fn gematriya_nn(n: u32) -> String {
    strip_geresh(&gematriya(n))
}

/// JS `parseInt(s, 10)` of a reading's number; `None` where hebcal's gematriya throws (NaN or 0).
fn parse_int(s: &str) -> Option<u32> {
    let digits: String = s.trim_start().chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok().filter(|n| *n > 0)
}

pub(crate) fn start(y: i32, m: u32, d: u32) -> i64 {
    greg_to_abs(y, m, d)
}

// ── Daf Yomi ──────────────────────────────────────────────────────────────────

pub(crate) const SHAS: [(&str, u32); 40] = [
    ("Berachot", 64),
    ("Shabbat", 157),
    ("Eruvin", 105),
    ("Pesachim", 121),
    ("Shekalim", 22),
    ("Yoma", 88),
    ("Sukkah", 56),
    ("Beitzah", 40),
    ("Rosh Hashana", 35),
    ("Taanit", 31),
    ("Megillah", 32),
    ("Moed Katan", 29),
    ("Chagigah", 27),
    ("Yevamot", 122),
    ("Ketubot", 112),
    ("Nedarim", 91),
    ("Nazir", 66),
    ("Sotah", 49),
    ("Gitin", 90),
    ("Kiddushin", 82),
    ("Baba Kamma", 119),
    ("Baba Metzia", 119),
    ("Baba Batra", 176),
    ("Sanhedrin", 113),
    ("Makkot", 24),
    ("Shevuot", 49),
    ("Avodah Zarah", 76),
    ("Horayot", 14),
    ("Zevachim", 120),
    ("Menachot", 110),
    ("Chullin", 142),
    ("Bechorot", 61),
    ("Arachin", 34),
    ("Temurah", 34),
    ("Keritot", 28),
    ("Meilah", 22),
    ("Kinnim", 4),
    ("Tamid", 9),
    ("Midot", 5),
    ("Niddah", 73),
];

pub(crate) fn daf_yomi(cday: i64) -> Option<(&'static str, u32)> {
    let osday = start(1923, 9, 11);
    let nsday = start(1975, 6, 24);
    if cday < osday {
        return None;
    }
    let (cno, dno) = if cday >= nsday {
        (8 + (cday - nsday) / 2711, (cday - nsday) % 2711)
    } else {
        (1 + (cday - osday) / 2702, (cday - osday) % 2702)
    };
    let mut shas = SHAS;
    if cno <= 7 {
        shas[4].1 = 13;
    }
    Some(find_daf(&shas, dno))
}

/// hebcal's findDaf: the daf `dno` days into a cycle of `shas`.
pub(crate) fn find_daf(shas: &[(&'static str, u32); 40], dno: i64) -> (&'static str, u32) {
    let (mut total, mut blatt, mut count) = (0i64, 0i64, -1i64);
    let mut j = 0;
    while j < 40 {
        count += 1;
        total += shas[j].1 as i64 - 1;
        if dno < total {
            blatt = shas[j].1 as i64 + 1 - (total - dno);
            match count {
                36 => blatt += 21,
                37 => blatt += 24,
                38 => blatt += 32,
                _ => {}
            }
            j = 41;
        }
        j += 1;
    }
    (shas[count as usize].0, blatt as u32)
}

// ── Mishna Yomi, Perek Yomi ───────────────────────────────────────────────────

/// The widget's own tractate names (TRACTATE_HE), by hebcal's name.
pub(crate) fn tractate_he(k: &str) -> &str {
    const T: [(&str, &str); 63] = [
        ("Berakhot", "ברכות"),
        ("Peah", "פאה"),
        ("Demai", "דמאי"),
        ("Kilayim", "כלאים"),
        ("Sheviit", "שביעית"),
        ("Terumot", "תרומות"),
        ("Maasrot", "מעשרות"),
        ("Maaser Sheni", "מעשר שני"),
        ("Challah", "חלה"),
        ("Orlah", "ערלה"),
        ("Bikkurim", "ביכורים"),
        ("Shabbat", "שבת"),
        ("Eruvin", "עירובין"),
        ("Pesachim", "פסחים"),
        ("Shekalim", "שקלים"),
        ("Yoma", "יומא"),
        ("Sukkah", "סוכה"),
        ("Beitzah", "ביצה"),
        ("Rosh Hashanah", "ראש השנה"),
        ("Taanit", "תענית"),
        ("Megillah", "מגילה"),
        ("Moed Katan", "מועד קטן"),
        ("Chagigah", "חגיגה"),
        ("Yevamot", "יבמות"),
        ("Ketubot", "כתובות"),
        ("Nedarim", "נדרים"),
        ("Nazir", "נזיר"),
        ("Sotah", "סוטה"),
        ("Gittin", "גיטין"),
        ("Kiddushin", "קידושין"),
        ("Bava Kamma", "בבא קמא"),
        ("Bava Metzia", "בבא מציעא"),
        ("Bava Batra", "בבא בתרא"),
        ("Sanhedrin", "סנהדרין"),
        ("Makkot", "מכות"),
        ("Shevuot", "שבועות"),
        ("Eduyot", "עדויות"),
        ("Avodah Zarah", "עבודה זרה"),
        ("Avot", "אבות"),
        ("Horayot", "הוריות"),
        ("Zevachim", "זבחים"),
        ("Menachot", "מנחות"),
        ("Chullin", "חולין"),
        ("Bekhorot", "בכורות"),
        ("Arakhin", "ערכין"),
        ("Temurah", "תמורה"),
        ("Keritot", "כריתות"),
        ("Meilah", "מעילה"),
        ("Tamid", "תמיד"),
        ("Middot", "מידות"),
        ("Kinnim", "קינים"),
        ("Kelim", "כלים"),
        ("Oholot", "אהלות"),
        ("Negaim", "נגעים"),
        ("Parah", "פרה"),
        ("Tahorot", "טהרות"),
        ("Mikvaot", "מקוואות"),
        ("Niddah", "נידה"),
        ("Makhshirin", "מכשירין"),
        ("Zavim", "זבים"),
        ("Tevul Yom", "טבול יום"),
        ("Yadayim", "ידיים"),
        ("Oktzin", "עוקצין"),
    ];
    T.iter().find(|(e, _)| *e == k).map_or(k, |(_, h)| h)
}

/// The two mishnayot of the day: (tractate, chapter, mishna) each.
pub(crate) fn mishna_yomi(cday: i64) -> Option<[(&'static str, u32, u32); 2]> {
    let first = start(1947, 5, 20);
    if cday < first {
        return None;
    }
    let total: u32 = MISHNAYOT.iter().map(|(_, v)| v.iter().map(|n| *n as u32).sum::<u32>()).sum();
    let day = ((cday - first) % (total as i64 / 2)) as u32;
    let nth = |mut i: u32| {
        for (k, v) in MISHNAYOT {
            for (chap, n) in v.iter().enumerate() {
                if i < *n as u32 {
                    return (*k, chap as u32 + 1, i + 1);
                }
                i -= *n as u32;
            }
        }
        unreachable!("mishna index")
    };
    Some([nth(day * 2), nth(day * 2 + 1)])
}

fn format_mishna_yomi(m: [(&str, u32, u32); 2]) -> String {
    let tractate = tractate_he(m[0].0);
    let v = |(_, c, n): (&str, u32, u32)| (num_to_he(c as u64), num_to_he(n as u64));
    let ((c1, v1), (c2, v2)) = (v(m[0]), v(m[1]));
    if c1 == c2 { format!("{tractate} {c1}:{v1}-{v2}") } else { format!("{tractate} {c1}:{v1}, {c2}:{v2}") }
}

pub(crate) fn perek_yomi(cday: i64) -> Option<(&'static str, u32)> {
    let first = start(2002, 2, 9);
    if cday < first {
        return None;
    }
    let mut total = ((cday - first) % 525) as usize;
    for (k, v) in MISHNAYOT {
        if total < v.len() {
            return Some((k, total as u32 + 1));
        }
        total -= v.len();
    }
    None
}

// ── Nach Yomi ─────────────────────────────────────────────────────────────────

const NACH: [(&str, u32); 34] = [
    ("Joshua", 24),
    ("Judges", 21),
    ("I Samuel", 31),
    ("II Samuel", 24),
    ("I Kings", 22),
    ("II Kings", 25),
    ("Isaiah", 66),
    ("Jeremiah", 52),
    ("Ezekiel", 48),
    ("Hosea", 14),
    ("Joel", 4),
    ("Amos", 9),
    ("Obadiah", 1),
    ("Jonah", 4),
    ("Micah", 7),
    ("Nachum", 3),
    ("Habakkuk", 3),
    ("Zephaniah", 3),
    ("Haggai", 2),
    ("Zechariah", 14),
    ("Malachi", 3),
    ("Psalms", 150),
    ("Proverbs", 31),
    ("Job", 42),
    ("Song of Songs", 8),
    ("Ruth", 4),
    ("Lamentations", 5),
    ("Ecclesiastes", 12),
    ("Esther", 10),
    ("Daniel", 12),
    ("Ezra", 10),
    ("Nehemiah", 13),
    ("I Chronicles", 29),
    ("II Chronicles", 36),
];

pub(crate) fn nach_yomi(cday: i64) -> Option<(&'static str, u32)> {
    let first = start(2007, 11, 1);
    if cday < first {
        return None;
    }
    let mut i = ((cday - first) % 742) as u32;
    for (k, n) in NACH {
        if i < n {
            return Some((k, i + 1));
        }
        i -= n;
    }
    None
}

// ── Yerushalmi Yomi (Vilna) ───────────────────────────────────────────────────

const VILNA: [(&str, u32); 39] = [
    ("Berakhot", 68),
    ("Peah", 37),
    ("Demai", 34),
    ("Kilayim", 44),
    ("Sheviit", 31),
    ("Terumot", 59),
    ("Maasrot", 26),
    ("Maaser Sheni", 33),
    ("Challah", 28),
    ("Orlah", 20),
    ("Bikkurim", 13),
    ("Shabbat", 92),
    ("Eruvin", 65),
    ("Pesachim", 71),
    ("Beitzah", 22),
    ("Rosh Hashanah", 22),
    ("Yoma", 42),
    ("Sukkah", 26),
    ("Taanit", 26),
    ("Shekalim", 33),
    ("Megillah", 34),
    ("Chagigah", 22),
    ("Moed Katan", 19),
    ("Yevamot", 85),
    ("Ketubot", 72),
    ("Sotah", 47),
    ("Nedarim", 40),
    ("Nazir", 47),
    ("Gittin", 54),
    ("Kiddushin", 48),
    ("Bava Kamma", 44),
    ("Bava Metzia", 37),
    ("Bava Batra", 34),
    ("Shevuot", 44),
    ("Makkot", 9),
    ("Sanhedrin", 57),
    ("Avodah Zarah", 37),
    ("Horayot", 19),
    ("Niddah", 13),
];

/// Yom Kippur and Tish'a B'Av (observed) between two days, both included.
fn special_days(a: i64, b: i64) -> i64 {
    let mut n = 0;
    for year in HDate::from_abs(a).year..=HDate::from_abs(b).year {
        let yk = HDate::new(10, TISHREI, year).abs();
        if (a..=b).contains(&yk) {
            n += 1;
        }
        let mut av9 = HDate::new(9, AV, year);
        if av9.day_of_week() == SAT {
            av9 = av9.next();
        }
        if (a..=b).contains(&av9.abs()) {
            n += 1;
        }
    }
    n
}

pub(crate) fn yerushalmi_vilna(hd: HDate) -> Option<(&'static str, u32)> {
    let first = start(1980, 2, 2);
    let cday = hd.abs();
    if cday < first {
        return None;
    }
    let (m, d, dow) = (hd.month, hd.day, hd.day_of_week());
    if (m == TISHREI && d == 10) || (m == AV && ((d == 9 && dow != SAT) || (d == 10 && dow == SUN))) {
        return None;
    }
    let num: i64 = VILNA.iter().map(|(_, n)| *n as i64).sum();
    let (mut prev, mut next) = (first, first);
    while cday >= next {
        prev = next;
        next += num;
        let n = special_days(prev, next);
        let n2 = special_days(next, next + n);
        next += n + n2;
    }
    let mut total = cday - prev - special_days(prev, cday);
    for (name, n) in VILNA {
        if total < n as i64 {
            return Some((name, total as u32 + 1));
        }
        total -= n as i64;
    }
    None
}

// ── Daily Rambam ──────────────────────────────────────────────────────────────

/// A chapter, or a range of chapters / mitzvot written out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Perek {
    Num(u32),
    Text(String),
}

impl std::fmt::Display for Perek {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Perek::Num(n) => write!(f, "{n}"),
            Perek::Text(s) => f.write_str(s),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Reading {
    pub(crate) name: &'static str,
    pub(crate) perek: Perek,
}

const FIRST4: [[&str; 3]; 4] = [
    ["1-21", "22-33", "34-45"],
    ["1-83", "84-166", "167-248"],
    ["1-122", "123-245", "246-365"],
    ["1:1-4:8", "5:1-9:9", "10:1-14:10"],
];

fn chapter(idx: u32, books: &[(&'static str, u16)]) -> Reading {
    let mut total = idx;
    for (j, (name, ch)) in books.iter().enumerate() {
        if total < *ch as u32 {
            let n = total + 1;
            let perek = if j < 4 { Perek::Text(FIRST4[j][n as usize - 1].to_string()) } else { Perek::Num(n) };
            return Reading { name, perek };
        }
        total -= *ch as u32;
    }
    unreachable!("rambam chapter")
}

pub(crate) fn rambam1(cday: i64) -> Option<Reading> {
    let first = start(1984, 4, 29);
    if cday < first {
        return None;
    }
    let mut r = chapter(((cday - first) % 1017) as u32, MISHNEH_TORAH);
    if r.name == "The Order of Prayer" && r.perek == Perek::Num(4) {
        r.perek = Perek::Text("4-5".into());
    }
    Some(r)
}

fn combine(r1: &Reading, r2: &Reading) -> Option<Reading> {
    let perek = match (&r1.perek, &r2.perek) {
        (Perek::Num(a), b) => format!("{a}-{b}"),
        (Perek::Text(a), Perek::Text(b)) => {
            let first = a.split('-').next().unwrap_or("");
            // JS `last[1]` of a split without '-' is undefined.
            let last = b.split('-').nth(1).unwrap_or("undefined");
            format!("{first}-{last}")
        }
        // hebcal calls .split on a number here and throws.
        (Perek::Text(_), Perek::Num(_)) => return None,
    };
    Some(Reading { name: r1.name, perek: Perek::Text(perek) })
}

/// hebcal's dailyRambam3: the day's three chapters, as they are.
pub(crate) fn rambam3_chapters(cday: i64) -> Option<[Reading; 3]> {
    let first = start(1984, 4, 29);
    if cday < first {
        return None;
    }
    let mut books = MISHNEH_TORAH.to_vec();
    books[15].1 = 5;
    books[20].1 = 8;
    let idx = ((cday - first) % 339) as u32 * 3;
    let mut r1 = chapter(idx, &books);
    if r1.name == "Leavened and Unleavened Bread" && r1.perek == Perek::Num(8) {
        r1.perek = Perek::Text("8-9".into());
    }
    Some([r1, chapter(idx + 1, &books), chapter(idx + 2, &books)])
}

/// DailyRambam3Event's readings: chapters of the same book combined.
fn rambam3(cday: i64) -> Option<Vec<Reading>> {
    let r = rambam3_chapters(cday)?;
    Some(if r[0].name == r[1].name && r[1].name == r[2].name {
        vec![combine(&r[0], &r[2])?]
    } else if r[0].name == r[1].name {
        vec![combine(&r[0], &r[1])?, r[2].clone()]
    } else if r[1].name == r[2].name {
        vec![r[0].clone(), combine(&r[1], &r[2])?]
    } else {
        r.to_vec()
    })
}

fn render_rambam(r: &Reading) -> String {
    let perek = match &r.perek {
        Perek::Num(n) => gematriya_nn(*n),
        Perek::Text(s) => s.clone(),
    };
    format!("{} פרק {perek}", gettext(r.name))
}

// ── Kitzur Shulchan Arukh ─────────────────────────────────────────────────────

/// The day's reading, rendered as hebcal's `renderBrief('he')`; `None` on the 30th of Adar I and
/// Cheshvan and where hebcal fails.
pub(crate) fn kitzur(hd: HDate) -> Option<String> {
    let (dd, mm) = (hd.day, hd.month);
    if dd == 30 && (mm == ADAR_I || mm == CHESHVAN) {
        return None;
    }
    let leap_adar2 = hd.is_leap_year() && mm == ADAR_II;
    let key = if leap_adar2 {
        "Leap Option A"
    } else if mm == ADAR_I {
        "Adar"
    } else {
        hd.month_name()
    };
    let readings = KITZUR.iter().find(|(k, _)| *k == key)?.1;
    let reading = readings.get(dd as usize - 1)?;
    let mut parts = reading.split('-');
    let b = parts.next().unwrap_or("");
    let e = parts.next();
    let mut s = String::new();
    if leap_adar2 {
        s.push_str(&gettext("Hilchot Shmita v'Terumah"));
        s.push(' ');
    }
    if b == "Klalim" {
        s.push_str(&gettext(b));
        return Some(s);
    }
    let cv1: Vec<&str> = b.split(':').collect();
    let begin = cv1
        .iter()
        .map(|x| if *x == "Shmita" { Some("שמיטה".to_string()) } else { parse_int(x).map(gematriya_nn) })
        .collect::<Option<Vec<_>>>()?
        .join(":");
    s.push_str(&begin);
    if let Some(e) = e.filter(|e| !e.is_empty()) {
        let or_sof = |x: &str| if x == "E" { Some("סוף".to_string()) } else { parse_int(x).map(gematriya_nn) };
        let end: Vec<&str> = e.split(':').collect();
        let chap = or_sof(end[0])?;
        match end.get(1).filter(|v| !v.is_empty()) {
            None => s.push_str(&format!("-{chap}")),
            Some(v) => {
                let verse = or_sof(v)?;
                let colon = if end[0] == cv1[0] { String::new() } else { format!("{chap}:") };
                s.push_str(&format!("-{colon}{verse}"));
            }
        }
    }
    Some(s)
}

// ── Sefer Chofetz Chaim ───────────────────────────────────────────────────────

/// A reading's last page: none, one, or several.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum E {
    None,
    Num(&'static str),
    Arr(&'static [&'static str]),
}

/// One row of hebcal's schedule: (day, month) pairs, book, first and last page.
pub(crate) struct CcRow {
    pub dates: &'static [i32],
    pub k: &'static str,
    pub b: Option<&'static str>,
    pub e: E,
}

pub(crate) struct CcReading {
    pub(crate) k: &'static str,
    pub(crate) b: Option<&'static str>,
    pub(crate) e: E,
}

fn cc_lookup(rows: &[CcRow], day: i32, month: i32) -> CcReading {
    let mut r = CcReading { k: "", b: Some("0"), e: E::Num("0") };
    for row in rows {
        for pair in row.dates.chunks(2) {
            if pair[0] == day && pair[1] == month {
                if r.k.is_empty() {
                    r.k = row.k;
                    r.b = row.b;
                }
                // hebcal: an array last page is replaced by its last element, else by this row's.
                r.e = match r.e {
                    E::Arr(a) => a.last().map_or(E::None, |x| E::Num(x)),
                    _ => row.e,
                };
            }
        }
    }
    r
}

/// hebcal's chofetzChaim(): the day's reading.
pub(crate) fn cc_reading(hd: HDate) -> Option<CcReading> {
    if hd.abs() < HDate::new(1, TISHREI, 5634).abs() {
        return None;
    }
    let rows = if hd.is_leap_year() { CC_LEAP } else { CC_SIMPLE };
    let (day, month) = (hd.day, hd.month);
    let mut r = cc_lookup(rows, day, month);
    if day == 29 && (month == KISLEV || month == CHESHVAN) && days_in_month(month, hd.year) == 29 {
        r.e = cc_lookup(rows, 30, month).e;
    }
    Some(r)
}

fn chofetz_chaim(hd: HDate) -> Option<String> {
    let r = cc_reading(hd)?;
    let mut s = gettext(&r.k.replace("Hilchos", "Hilchos "));
    if let Some(b) = r.b {
        s.push(' ');
        s.push_str(b);
        match r.e {
            E::Arr(a) => {
                s.push_str(", ");
                s.push_str(&a.join(", "));
            }
            E::Num(e) if e != b => {
                s.push('-');
                s.push_str(e);
            }
            _ => {}
        }
    }
    Some(s)
}

// ── Tehillim by the day of the month ──────────────────────────────────────────

/// hebcal's dailyPsalms() as the app's list reads it: the 25th and 26th ("119:1"-"119:96",
/// "119:97"-"119:176") through parseInt, i.e. 119-119.
pub(crate) fn psalms_range(hd: HDate) -> (u32, u32) {
    match hd.day {
        25 | 26 => (119, 119),
        29 if days_in_month(hd.month, hd.year) == 29 => (140, 150),
        d => PSALMS[d as usize],
    }
}

const PSALMS: [(u32, u32); 31] = [
    (0, 0),
    (1, 9),
    (10, 17),
    (18, 22),
    (23, 28),
    (29, 34),
    (35, 38),
    (39, 43),
    (44, 48),
    (49, 54),
    (55, 59),
    (60, 65),
    (66, 68),
    (69, 71),
    (72, 76),
    (77, 78),
    (79, 82),
    (83, 87),
    (88, 89),
    (90, 96),
    (97, 103),
    (104, 105),
    (106, 107),
    (108, 112),
    (113, 118),
    (0, 0),
    (0, 0),
    (120, 134),
    (135, 139),
    (140, 144),
    (145, 150),
];

fn psalms(hd: HDate) -> String {
    let book = gettext("Psalms");
    let dd = hd.day;
    if dd == 25 {
        return format!("{book} 119:1-119:96");
    }
    if dd == 26 {
        return format!("{book} 119:97-119:176");
    }
    let (a, b) = if dd == 29 && days_in_month(hd.month, hd.year) == 29 { (140, 150) } else { PSALMS[dd as usize] };
    format!("{book} {}-{}", gematriya(a), gematriya(b))
}

// ── Dirshu Amud HaYomi ────────────────────────────────────────────────────────

const DIRSHU: [(&str, u32); 40] = [
    ("Berachot", 125),
    ("Shabbat", 312),
    ("Eruvin", 207),
    ("Pesachim", 240),
    ("Shekalim", 42),
    ("Yoma", 173),
    ("Sukkah", 110),
    ("Beitzah", 78),
    ("Rosh Hashana", 68),
    ("Taanit", 59),
    ("Megillah", 61),
    ("Moed Katan", 55),
    ("Chagigah", 51),
    ("Yevamot", 242),
    ("Ketubot", 222),
    ("Nedarim", 180),
    ("Nazir", 130),
    ("Sotah", 96),
    ("Gitin", 178),
    ("Kiddushin", 162),
    ("Baba Kamma", 236),
    ("Baba Metzia", 235),
    ("Baba Batra", 350),
    ("Sanhedrin", 224),
    ("Makkot", 46),
    ("Shevuot", 96),
    ("Avodah Zarah", 150),
    ("Horayot", 25),
    ("Zevachim", 238),
    ("Menachot", 217),
    ("Chullin", 281),
    ("Bechorot", 119),
    ("Arachin", 65),
    ("Temurah", 65),
    ("Keritot", 54),
    ("Meilah", 41),
    ("Kinnim", 6),
    ("Tamid", 17),
    ("Midot", 8),
    ("Niddah", 143),
];

pub(crate) fn dirshu(cday: i64) -> Option<(&'static str, u32, char)> {
    let first = start(2023, 10, 16);
    if cday < first {
        return None;
    }
    let total_amudim: i64 = DIRSHU.iter().map(|(_, n)| *n as i64).sum();
    let dno = (cday - first) % total_amudim;
    let mut total = 0;
    for (name, n) in DIRSHU {
        if dno < total + n as i64 {
            let idx = dno - total;
            return Some((name, 2 + (idx / 2) as u32, if idx % 2 == 0 { 'a' } else { 'b' }));
        }
        total += n as i64;
    }
    None
}
