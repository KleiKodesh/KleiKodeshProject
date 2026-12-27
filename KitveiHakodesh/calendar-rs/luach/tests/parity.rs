//! Every string the calendar shows, checked against hebcal (tests/fixtures/luach-gen.mjs).
//!
//! LUACH_REFERENCE = a reference file or a folder of them (GitHub Actions: every day of 1800-2400);
//! default: the committed tests/fixtures/luach-reference.json.

use std::path::{Path, PathBuf};

use luach::{DailyLearning, Fast, FastEdge, HDate, daily_learning, day};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Week {
    holidays: Vec<String>,
    parasha: Option<String>,
    candles: Option<String>,
    ends: bool,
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
struct Learning {
    daf_yomi: Option<String>,
    mishna_yomi: Option<String>,
    nach_yomi: Option<String>,
    yerushalmi_vilna: Option<String>,
    rambam1: Option<String>,
    rambam3: Option<String>,
    kitzur_shulchan_aruch: Option<String>,
    chofetz_chaim: Option<String>,
    psalms: Option<String>,
    perek_yomi: Option<String>,
    dirshu_amud_yomi: Option<String>,
}

#[derive(Deserialize)]
struct Item {
    key: String,
    label: String,
    location: String,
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
    /// On the Israel entry of each day only.
    learning: Option<Learning>,
    /// The app's daily-learning list, on the Israel entry of each day only.
    items: Option<Vec<Item>>,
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
    let mut learning_days = 0;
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
                candles: d.week.candles.as_deref().map(|c| match c {
                    "beforeSunset" => day::Candles::BeforeSunset,
                    _ => day::Candles::AfterNightfall,
                }),
                ends: d.week.ends,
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
            if let Some(l) = &d.learning {
                let want_l = DailyLearning {
                    daf_yomi: l.daf_yomi.clone(),
                    mishna_yomi: l.mishna_yomi.clone(),
                    nach_yomi: l.nach_yomi.clone(),
                    yerushalmi_vilna: l.yerushalmi_vilna.clone(),
                    rambam1: l.rambam1.clone(),
                    rambam3: l.rambam3.clone(),
                    kitzur_shulchan_aruch: l.kitzur_shulchan_aruch.clone(),
                    chofetz_chaim: l.chofetz_chaim.clone(),
                    psalms: l.psalms.clone(),
                    perek_yomi: l.perek_yomi.clone(),
                    dirshu_amud_yomi: l.dirshu_amud_yomi.clone(),
                };
                let got = daily_learning(hd);
                if got != want_l {
                    failures.push(format!("{hd:?} greg={:?} learning\n  rust {got:?}\n  js   {want_l:?}", hd.greg()));
                }
                learning_days += 1;
            }
            if let Some(items) = &d.items {
                let got: Vec<(String, String, String)> = luach::learning_items(hd)
                    .into_iter()
                    .map(|i| (i.key.to_string(), i.label.to_string(), i.location))
                    .collect();
                let want: Vec<(String, String, String)> =
                    items.iter().map(|i| (i.key.clone(), i.label.clone(), i.location.clone())).collect();
                if got != want {
                    let diff: Vec<String> = want
                        .iter()
                        .zip(&got)
                        .filter(|(w, g)| w != g)
                        .map(|(w, g)| format!("    js {w:?}\n    rs {g:?}"))
                        .collect();
                    failures.push(format!(
                        "{hd:?} greg={:?} items ({} js, {} rust)\n{}",
                        hd.greg(),
                        want.len(),
                        got.len(),
                        diff.join("\n")
                    ));
                }
            }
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
    println!(
        "luach parity: {checked} day entries ({learning_days} with the daily learning), {} differ",
        failures.len()
    );
    for f in failures.iter().take(20) {
        println!("{f}");
    }
    assert!(checked > 0 && learning_days > 0);
    assert!(failures.is_empty(), "{} of {checked} days differ from hebcal", failures.len());
}
