//! The app's daily-learning list (`vue-frontend/src/features/home/homeDailyLearningItems.ts`, labels from
//! `i18n/locales/he/home.json` "daily"): what the calendar lists for a day, what it writes to the shared
//! learning log (label = the log's cycle column, location = its place column) and the key of the
//! `kitveihakodeshapp://daily-learning/<key>` link that opens the reading in the app. A cycle hebcal
//! has no reading for (or throws on) gives no item, as in the app.

use crate::hdate::{AV, HDate, NISAN, SIVAN, TISHREI, day_on_or_before, greg_to_abs};
use crate::learning::{
    E, Perek, Reading, SHAS, cc_reading, daf_yomi, find_daf, kitzur, mishna_yomi, nach_yomi, perek_yomi, psalms_range,
    rambam1, rambam3_chapters, tractate_he, yerushalmi_vilna,
};
use crate::learning_data::SHEMIRAT_HALASHON;
use crate::sedra::Sedra;
use crate::text::{gematriya, gettext};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LearningItem {
    /// The app's key (homeDailyLearningTypes.ts): daf-yomi, rambam-1, ...
    pub key: &'static str,
    pub label: &'static str,
    pub location: String,
}

/// normalizeHeadingText: maqaf as a space, no niqqud or geresh, single spaces.
fn heading(text: &str) -> String {
    let s: String = text
        .chars()
        .filter_map(|c| match c {
            '־' => Some(' '),
            '\u{0591}'..='\u{05BD}' | '\u{05BF}'..='\u{05C7}' | '׳' | '״' | '\'' | '"' => None,
            c => Some(c),
        })
        .collect();
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn letters(n: u32) -> String {
    if n == 0 { String::new() } else { heading(&gematriya(n)) }
}

pub fn learning_items(hd: HDate) -> Vec<LearningItem> {
    let abs = hd.abs();
    let mut items = Vec::new();
    let mut add = |key: &'static str, label: &'static str, location: Option<String>| {
        if let Some(location) = location {
            items.push(LearningItem { key, label, location });
        }
    };

    add("weekly-parsha", "פרשת השבוע", {
        let p = Sedra::new(hd.year, true).lookup(abs);
        (!p.chag).then(|| p.names.iter().map(|n| heading(&gettext(n))).collect::<Vec<_>>().join("-"))
    });
    add(
        "nach-yomi",
        "נ\"ך יומי",
        nach_yomi(abs).and_then(|(k, v)| {
            let rendered = heading(&format!("{} {}", gettext(k), gematriya(v)));
            let last_space = rendered.rfind(' ').filter(|&i| i > 0)?;
            Some(format!("{} {}", &rendered[..last_space], letters(v)))
        }),
    );
    add("daily-psalms", "תהילים יומי", {
        let (a, b) = psalms_range(hd);
        Some(format!("תהילים {}-{}", letters(a), letters(b)))
    });
    add(
        "mishnah-yomit",
        "משנה יומית",
        mishna_yomi(abs)
            .map(|[(k, chapter, mishna), _]| format!("{} {}:{}", tractate_he(k), letters(chapter), letters(mishna))),
    );
    add("perek-yomi", "פרק יומי", perek_yomi(abs).map(|(k, v)| format!("{} {}", tractate_he(k), letters(v))));
    add(
        "pirkei-avot",
        "פרקי אבות",
        pirkei_avot(hd, false)
            .map(|c| format!("פרקי אבות {}", c.iter().map(|&n| letters(n)).collect::<Vec<_>>().join("-"))),
    );
    add("daf-yomi", "דף יומי", daf_yomi(abs).map(daf_text));
    add("daf-weekly", "דף שבועי", daf_weekly(abs).map(daf_text));
    add(
        "amud-yomi",
        "עמוד יומי",
        crate::learning::dirshu(abs).map(|(name, amud, side)| {
            heading(&format!("{} דף {} {}", gettext(name), gematriya(amud), if side == 'a' { "ע״א" } else { "ע״ב" }))
        }),
    );
    add(
        "yerushalmi-yomi",
        "ירושלמי יומי",
        yerushalmi_vilna(hd).map(|(name, blatt)| format!("{} דף {}", tractate_he(name), letters(blatt))),
    );
    add("rambam-1", "רמב\"ם פרק אחד", rambam1(abs).map(|r| rambam_text(&[r])));
    add("rambam-3", "רמב\"ם שלושה פרקים", rambam3_chapters(abs).map(|rs| rambam_text(&rs)));
    add(
        "chofetz-chaim",
        "חפץ חיים",
        cc_reading(hd).map(|r| {
            let section = match r.k {
                "HilchosLH" => Some("הלכות לשון הרע"),
                "HilchosRechilus" => Some("הלכות רכילות"),
                _ => None,
            };
            let klal = r.b.unwrap_or("").split('.').next().and_then(parse_int).filter(|&n| n > 0);
            match (section, klal) {
                (Some(section), Some(klal)) => format!("{section} כלל {}", letters(klal)),
                _ => {
                    let e = match r.e {
                        E::None => "undefined".to_string(),
                        E::Num(e) => e.to_string(),
                        E::Arr(a) => a.join(","),
                    };
                    format!("חפץ חיים {}-{e}", r.b.unwrap_or("undefined"))
                }
            }
        }),
    );
    add("shemirat-halashon", "שמירת הלשון", shemirat_halashon(hd));
    add("kitzur-shulchan-aruch", "קיצור שולחן ערוך", kitzur(hd).map(|s| heading(&s)));
    items
}

/// JS parseInt of a leading run of digits (after white space, with a sign).
fn parse_int(s: &str) -> Option<u32> {
    let t = s.trim_start();
    let t = t.strip_prefix('+').unwrap_or(t);
    let digits: String = t.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

fn daf_text((name, blatt): (&str, u32)) -> String {
    heading(&format!("{} דף {}", gettext(name), gematriya(blatt)))
}

/// Daf-a-Week (dafWeekly): one daf of the new-cycle Shas a week, from 6 March 2005.
fn daf_weekly(abs: i64) -> Option<(&'static str, u32)> {
    let start = greg_to_abs(2005, 3, 6);
    if abs < start {
        return None;
    }
    let week = ((abs - start) % (2711 * 7)) / 7;
    Some(find_daf(&SHAS, week))
}

/// Consecutive readings of the same halachot collapse: "הלכות X יז יח".
fn rambam_text(readings: &[Reading]) -> String {
    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    for r in readings {
        let name = heading(&gettext(r.name));
        let perek = match &r.perek {
            Perek::Num(n) => letters(*n),
            Perek::Text(t) => t.clone(),
        };
        match groups.last_mut() {
            Some((last, perakim)) if *last == name => {
                if !perakim.contains(&perek) {
                    perakim.push(perek);
                }
            }
            _ => groups.push((name, vec![perek])),
        }
    }
    groups.iter().map(|(n, p)| format!("{n} {}", p.join(" "))).collect::<Vec<_>>().join(", ")
}

/// Shemirat HaLashon (from 21 Shvat 5636): the part, the gate (part one), the chapter.
fn shemirat_halashon(hd: HDate) -> Option<String> {
    if hd.abs() < HDate::new(21, crate::hdate::SHVAT, 5636).abs() {
        return None;
    }
    let leap = hd.is_leap_year();
    let (bk, k, b) = SHEMIRAT_HALASHON
        .iter()
        .find(|r| (if leap { r.1 } else { r.0 }) == (hd.day, hd.month))
        .map_or((0, "", 0.0), |r| (r.2, r.3, r.4));
    let chapter = b.floor();
    let chapter = (chapter > 0.0).then(|| letters(chapter as u32));
    let gate = match k {
        "Hakdamah" => Some("הקדמה"),
        "Shar Hazechira" => Some("שער הזכירה"),
        "Shar Hatvuna" => Some("שער התבונה"),
        "Shar Hatorah" => Some("שער התורה"),
        "Chasimas Hasefer" => Some("חתימת הספר"),
        _ => None,
    };
    let mut parts = vec![format!("חלק {}", letters(bk))];
    parts.extend(gate.map(str::to_string));
    if let Some(c) = chapter.filter(|_| gate != Some("הקדמה")) {
        parts.push(format!("פרק {c}"));
    }
    Some(parts.join(" "))
}

fn ceil7(days: i64) -> i64 {
    (days as f64 / 7.0).ceil() as i64
}

/// Pirkei Avot on the Shabbatot from Pesach to Rosh Hashana (hebcal's pirkeiAvot).
fn pirkei_avot(hd: HDate, il: bool) -> Option<Vec<u32>> {
    if hd.day_of_week() != 6 {
        return None;
    }
    let abs = hd.abs();
    let shvi = HDate::new(21, NISAN, hd.year).abs();
    if abs <= shvi {
        return None;
    }
    let first = day_on_or_before(6, shvi + 7);
    let mut week_diff = ceil7(abs - first);
    let mut holidays = Vec::new();
    if !il {
        holidays.push(shvi + 1);
        holidays.push(HDate::new(7, SIVAN, hd.year).abs());
    }
    let erev9av = HDate::new(8, AV, hd.year).abs();
    holidays.push(erev9av);
    holidays.push(erev9av + 1);
    for day in holidays {
        if day == abs {
            return None;
        }
        if day - abs <= 0 && day.rem_euclid(7) == 6 {
            week_diff -= 1;
        }
    }
    if week_diff < 0 {
        return None;
    }
    if week_diff < 18 {
        return Some(vec![(week_diff % 6) as u32 + 1]);
    }
    let rh = HDate::new(1, TISHREI, hd.year + 1).abs();
    let last = day_on_or_before(6, rh - 1);
    match ceil7(last - abs) {
        0 => Some(vec![5, 6]),
        1 => Some(vec![3, 4]),
        2 => Some(if week_diff % 6 == 1 { vec![2] } else { vec![1, 2] }),
        3 => Some(vec![1]),
        _ => None,
    }
}
