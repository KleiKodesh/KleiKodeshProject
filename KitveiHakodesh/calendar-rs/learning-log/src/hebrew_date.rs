//! Hebrew dates as people write them ("כ״ה כסלו תשפ״ז") to and from a civil day key (yyyymmdd).
//! A port of Core's `DailyLearning/HebrewDates.cs`, which reads through .NET's HebrewCalendar: the
//! same leniency (any geresh style or none, plene month spellings, "אדר א" / "אדר ראשון", the year
//! with or without the thousands) and the same range (.NET's: 1583-01-01 to 2239-09-29).

use luach::HDate;
use luach::hdate::{days_in_month, is_leap_year, months_in_year};

/// The civil day key of a date: yyyymmdd.
pub fn day_key(year: i32, month: u32, day: u32) -> i32 {
    year * 10000 + month as i32 * 100 + day as i32
}

/// yyyy-MM-dd -> yyyymmdd; None when not a date.
pub fn iso_day_key(iso: &str) -> Option<i32> {
    let b = iso.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let num = |s: &str| if s.bytes().all(|c| c.is_ascii_digit()) { s.parse::<u32>().ok() } else { None };
    let (y, m, d) = (num(&iso[0..4])?, num(&iso[5..7])?, num(&iso[8..10])?);
    if y == 0 || !(1..=12).contains(&m) || d == 0 || d > greg_days_in_month(y as i32, m) {
        return None;
    }
    Some(day_key(y as i32, m, d))
}

fn greg_days_in_month(y: i32, m: u32) -> u32 {
    match m {
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// .NET HebrewCalendar's range.
const MIN_KEY: i32 = 15830101;
const MAX_KEY: i32 = 22390929;

/// Month names in .NET's order for a common year (Tishrei = 1 ... Elul = 12).
const COMMON_MONTHS: [&str; 12] =
    ["תשרי", "חשון", "כסלו", "טבת", "שבט", "אדר", "ניסן", "אייר", "סיון", "תמוז", "אב", "אלול"];

/// .NET month number (Tishrei = 1) -> luach's (Nisan = 1, Adar I = 12, Adar II = 13).
fn to_luach_month(year: i32, m: i32) -> i32 {
    let leap = is_leap_year(year);
    match m {
        1..=5 => m + 6,
        6 => 12,
        7 if leap => 13,
        _ if leap => m - 7,
        _ => m - 6,
    }
}

/// luach's month -> .NET's.
fn to_net_month(year: i32, m: i32) -> i32 {
    let leap = is_leap_year(year);
    match m {
        7..=11 => m - 6,
        12 => 6,
        13 => 7,
        _ if leap => m + 7,
        _ => m + 6,
    }
}

/// The Hebrew date of a day key, e.g. "כ״ה כסלו תשפ״ז".
pub fn format(day_key: i32) -> String {
    let hd = HDate::from_greg(day_key / 10000, (day_key / 100 % 100) as u32, (day_key % 100) as u32);
    let month = to_net_month(hd.year, hd.month);
    format!("{} {} {}", letters(hd.day as u32), month_name(hd.year, month), letters((hd.year % 1000) as u32))
}

fn month_name(year: i32, month: i32) -> &'static str {
    if !is_leap_year(year) {
        return COMMON_MONTHS[month as usize - 1];
    }
    match month {
        6 => "אדר א׳",
        7 => "אדר ב׳",
        ..6 => COMMON_MONTHS[month as usize - 1],
        _ => COMMON_MONTHS[month as usize - 2],
    }
}

/// The day key of a written Hebrew date; None when the text is not one.
pub fn parse(text: &str) -> Option<i32> {
    let words = regroup(text);
    if words.len() < 3 {
        return None;
    }
    let year_word = &words[words.len() - 1];
    // "התשפז": the leading ה is the thousands (5000).
    let thousands = year_word.chars().count() > 2 && year_word.starts_with('ה');
    let day = value(&words[0])?;
    let mut year = value(if thousands { &year_word['ה'.len_utf8()..] } else { year_word })?;
    if year < 1000 {
        year += 5000;
    }
    let month = month_number(&words[1..words.len() - 1].join(" "), year)?;
    // .NET's HebrewCalendar knows 5343-5999 only (it throws outside them).
    if !(5343..=5999).contains(&year) || month > months_in_year(year) {
        return None;
    }
    let lm = to_luach_month(year, month);
    if day < 1 || day > days_in_month(lm, year) {
        return None;
    }
    let (gy, gm, gd) = HDate { year, month: lm, day }.greg();
    let key = self::day_key(gy, gm, gd);
    (MIN_KEY..=MAX_KEY).contains(&key).then_some(key)
}

/// Words with geresh marks removed from inside them (כ״ה -> כה), split on spaces.
fn regroup(text: &str) -> Vec<String> {
    let s: String = text.trim().chars().filter(|c| !matches!(c, '׳' | '״' | '\'' | '"' | '’' | '”')).collect();
    s.replace(['־', '-'], " ").split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect()
}

fn month_number(text: &str, year: i32) -> Option<i32> {
    // "בכסלו": the ב is "in", not part of the month.
    let mut text = text;
    if text.chars().count() > 2 && text.starts_with('ב') && !text.starts_with("בשבט") {
        text = &text['ב'.len_utf8()..];
    }
    let m = text
        .replace("מרחשון", "חשון")
        .replace("מרחשוון", "חשון")
        .replace("חשוון", "חשון")
        .replace("סיוון", "סיון")
        .replace("ראשון", "א")
        .replace("שני", "ב");
    let m = m.trim();
    let leap = is_leap_year(year);
    match m {
        "אדר א" | "אדרא" => return leap.then_some(6),
        "אדר ב" | "אדרב" => return leap.then_some(7),
        "אדר" => return Some(if leap { 7 } else { 6 }), // plain Adar in a leap year: Adar II
        _ => {}
    }
    let month = COMMON_MONTHS.iter().position(|x| *x == m)? as i32 + 1;
    Some(if leap && month > 6 { month + 1 } else { month })
}

fn letter_value(c: char) -> Option<i32> {
    Some(match c {
        'א' => 1,
        'ב' => 2,
        'ג' => 3,
        'ד' => 4,
        'ה' => 5,
        'ו' => 6,
        'ז' => 7,
        'ח' => 8,
        'ט' => 9,
        'י' => 10,
        'כ' | 'ך' => 20,
        'ל' => 30,
        'מ' | 'ם' => 40,
        'נ' | 'ן' => 50,
        'ס' => 60,
        'ע' => 70,
        'פ' | 'ף' => 80,
        'צ' | 'ץ' => 90,
        'ק' => 100,
        'ר' => 200,
        'ש' => 300,
        'ת' => 400,
        _ => return None,
    })
}

/// A gematria number (letters only) or plain digits; None otherwise.
fn value(word: &str) -> Option<i32> {
    if !word.is_empty() && word.bytes().all(|b| b.is_ascii_digit()) {
        return word.parse().ok();
    }
    let mut sum = 0i32;
    for c in word.chars() {
        sum = sum.wrapping_add(letter_value(c)?);
    }
    (sum > 0).then_some(sum)
}

/// 1..999 as gematria with geresh / gershayim (15 = ט״ו, 16 = ט״ז).
fn letters(mut n: u32) -> String {
    let mut s = String::new();
    while n >= 400 {
        s.push('ת');
        n -= 400;
    }
    for (v, l) in [(300, 'ש'), (200, 'ר'), (100, 'ק')] {
        if n >= v {
            s.push(l);
            n -= v;
        }
    }
    if n == 15 || n == 16 {
        s.push('ט');
        s.push(if n == 15 { 'ו' } else { 'ז' });
        n = 0;
    }
    for (v, l) in [(90, 'צ'), (80, 'פ'), (70, 'ע'), (60, 'ס'), (50, 'נ'), (40, 'מ'), (30, 'ל'), (20, 'כ'), (10, 'י')]
    {
        if n >= v {
            s.push(l);
            n -= v;
        }
    }
    if n > 0 {
        s.push("אבגדהוזחט".chars().nth(n as usize - 1).unwrap());
    }
    let mut chars: Vec<char> = s.chars().collect();
    if chars.is_empty() {
        return s;
    } else if chars.len() == 1 {
        chars.push('׳');
    } else {
        chars.insert(chars.len() - 1, '״');
    }
    chars.into_iter().collect()
}
