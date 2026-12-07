//! Every string the calendar shows, checked against hebcal (tests/fixtures/luach-gen.mjs).
//!
//! LUACH_REFERENCE = a reference file or a folder of them (GitHub Actions: every day of 1800-2400);
//! default: the committed tests/fixtures/luach-reference.json.

use std::path::{Path, PathBuf};

use luach::{Fast, FastEdge, HDate, day};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Week {
    holidays: Vec<String>,
    parasha: Option<String>,
    candles: bool,
    havdalah: bool,
    omer: Option<String>,
    chanukah_candles: Option<String>,
    shabbat_mevarchim: Option<String>,
    molad: Option<String>,
    yom_kippur_katan: Option<String>,
    fast_start: Option<(String, String)>,
    fast_end: Option<(String, String)>,
}

#[derive(Deserialize)]
struct Month {
    holidays: Vec<String>,
    parasha: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Day {
    abs: i64,
    il: bool,
    week: Week,
    month: Month,
    day_gem: String,
    year_gem: String,
}

#[derive(Deserialize)]
struct Reference {
    days: Vec<Day>,
}

fn files() -> Vec<PathBuf> {
    let p = std::env::var("LUACH_REFERENCE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/luach-reference.json"));
    if p.is_dir() {
        let mut v: Vec<PathBuf> = std::fs::read_dir(&p)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|f| f.extension().is_some_and(|x| x == "json"))
            .collect();
        v.sort();
        v
    } else {
        vec![p]
    }
}

fn fast(f: &Option<(String, String)>) -> Option<Fast> {
    f.as_ref().map(|(label, edge)| Fast {
        label: label.clone(),
        edge: match edge.as_str() {
            "majorStart" => FastEdge::MajorStart,
            "minorStart" => FastEdge::MinorStart,
            "end" => FastEdge::End,
            e => panic!("edge {e}"),
        },
    })
}

#[test]
fn calendar_matches_hebcal() {
    let mut checked = 0;
    let mut failures = Vec::new();
    for file in files() {
        let r: Reference = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        for d in &r.days {
            let hd = HDate::from_abs(d.abs);
            let w = day::week_day(hd, d.il, true);
            let m = day::month_cell(hd, d.il);
            let want = day::WeekDay {
                holidays: d.week.holidays.clone(),
                parasha: d.week.parasha.clone(),
                candles: d.week.candles,
                havdalah: d.week.havdalah,
                omer: d.week.omer.clone(),
                chanukah_candles: d.week.chanukah_candles.clone(),
                shabbat_mevarchim: d.week.shabbat_mevarchim.clone(),
                molad: d.week.molad.clone(),
                yom_kippur_katan: d.week.yom_kippur_katan.clone(),
                fast_start: fast(&d.week.fast_start),
                fast_end: fast(&d.week.fast_end),
            };
            let want_m = day::MonthCell { holidays: d.month.holidays.clone(), parasha: d.month.parasha.clone() };
            let (gem, year) = (day::day_letters(hd), day::year_letters(hd.year));
            if w != want || m != want_m || gem != d.day_gem || year != d.year_gem {
                failures.push(format!(
                    "{:?} il={} greg={:?}\n  week rust {w:?}\n       js   {want:?}\n  month rust {m:?}\n        js   {want_m:?}\n  labels rust {gem} {year} js {} {}",
                    hd,
                    d.il,
                    hd.greg(),
                    d.day_gem,
                    d.year_gem
                ));
            }
            checked += 1;
        }
    }
    println!("luach parity: {checked} days, {} differ", failures.len());
    for f in failures.iter().take(20) {
        println!("{f}");
    }
    assert!(checked > 0);
    assert!(failures.is_empty(), "{} of {checked} days differ from hebcal", failures.len());
}
