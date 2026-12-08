//! The library's methods: a name and MessagePack arguments in (a map), MessagePack out (maps with
//! named fields; the C API's `kk_calendar_call`, and [`call`] for Rust). Dates are `[year, month, day]`; a place is its id (Jerusalem when left
//! out or unknown); `settings` is the calendar's settings object (place, community, shown lines).
//!
//! | method | arguments | answer |
//! |---|---|---|
//! | `month` | `year`, `month`, `place` | 42 [`Cell`]s from the Sunday on or before the 1st |
//! | `week` | `start` (a Sunday), `settings` | 7 [`WeekRow`]s with candle lighting, havdalah, fasts |
//! | `day` | `date`, `settings`, `now` (ms; today only) | [`Day`]: title, zmanim table, special lines |
//! | `learning` | `date`, `reviews` | [`Line`]s with their app links |
//! | `labels` | `year`, `month` or `from`, `to` | `{hebrew, greg}` header labels |
//! | `hebrew_parts` | `date` | `[day, month, year]` (months 1 = Nisan) |
//! | `from_hebrew` | `day`, `month`, `year` | the civil date |
//! | `hebrew_months` | `year` | `[[month, name], …]` in the year's order |
//! | `year_label` | `year` | "תשפ״ז" |
//! | `place_picker` | `place`, `country` | [`PlacePicker`] |
//! | `search_places` | `text`, `limit` | `[{key, name}]`, name = "country › city › place" |
//! | `communities` | | `{default, list: [{key, name}]}` |
//! | `opinions` | `settings` | [`OpinionGroup`]s, each line shown or not |
//! | `toggle_opinion` | `settings`, `name` | the shown lines after turning `name` on or off |
//! | `disclaimer` | | the zmanim disclaimer (Hebrew) |

use kleikodesh_calendar_types::*;
use kleikodesh_zmanim::{Assets, DEFAULT_COMMUNITY, Lang, Place, PlaceTree, ZmanName, opinion_group_list};
use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::model;

fn assets() -> &'static Assets {
    Assets::bundled()
}

thread_local! {
    /// The place tree (its lists are cached inside it, per thread).
    static TREE: Option<PlaceTree> = model::place_tree(assets());
}

fn with_tree<R>(f: impl FnOnce(&PlaceTree) -> R) -> Option<R> {
    TREE.with(|t| t.as_ref().map(f))
}

fn place(id: Option<u32>) -> Option<Place> {
    let a = assets();
    a.get_place(id.unwrap_or(JERUSALEM)).or_else(|_| a.get_place(JERUSALEM)).ok()
}

/// A failure: `{"error": text}`.
pub fn error(text: &str) -> Vec<u8> {
    #[derive(serde::Serialize)]
    struct Failure<'a> {
        error: &'a str,
    }
    rmp_serde::to_vec_named(&Failure { error: text }).unwrap_or_default()
}

/// Runs a method; the answer as MessagePack (`{"error": …}` for an unknown method or bad arguments).
/// Empty `args` = no arguments.
pub fn call(method: &str, args: &[u8]) -> Vec<u8> {
    match run(method, if args.is_empty() { &[0x80] } else { args }) {
        Ok(v) => v,
        Err(e) => error(&e),
    }
}

fn parse<T: DeserializeOwned>(args: &[u8]) -> Result<T, String> {
    rmp_serde::from_slice(args).map_err(|e| format!("bad arguments: {e}"))
}

fn to(v: impl serde::Serialize) -> Result<Vec<u8>, String> {
    rmp_serde::to_vec_named(&v).map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
struct Labels {
    hebrew: String,
    greg: String,
}

#[derive(serde::Serialize)]
struct Communities {
    default: &'static str,
    list: Vec<Named<String>>,
}

#[derive(Deserialize)]
struct MonthArgs {
    year: i32,
    month: u32,
    place: Option<u32>,
}

#[derive(Deserialize)]
struct WeekArgs {
    start: Ymd,
    #[serde(default)]
    settings: Settings,
}

#[derive(Deserialize)]
struct DayArgs {
    date: Ymd,
    #[serde(default)]
    settings: Settings,
    now: Option<i64>,
}

#[derive(Deserialize)]
struct LearningArgs {
    date: Ymd,
    #[serde(default)]
    reviews: bool,
}

#[derive(Deserialize)]
struct LabelArgs {
    year: Option<i32>,
    month: Option<u32>,
    from: Option<Ymd>,
    to: Option<Ymd>,
}

#[derive(Deserialize)]
struct DateArgs {
    date: Ymd,
}

#[derive(Deserialize)]
struct HebrewArgs {
    day: i32,
    month: i32,
    year: i32,
}

#[derive(Deserialize)]
struct YearArgs {
    year: i32,
}

#[derive(Deserialize)]
struct PickerArgs {
    place: Option<u32>,
    #[serde(default)]
    country: String,
}

#[derive(Deserialize)]
struct SearchArgs {
    text: String,
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct SettingsArgs {
    #[serde(default)]
    settings: Settings,
}

#[derive(Deserialize)]
struct ToggleArgs {
    #[serde(default)]
    settings: Settings,
    name: String,
}

fn run(method: &str, args: &[u8]) -> Result<Vec<u8>, String> {
    let a = assets();
    match method {
        "month" => {
            let x: MonthArgs = parse(args)?;
            let il = place(x.place).as_ref().is_none_or(model::in_israel);
            to(model::month_grid(x.year, x.month, il))
        }
        "week" => {
            let x: WeekArgs = parse(args)?;
            let p = place(x.settings.place_id).ok_or("no place")?;
            to(model::week_rows(a, &p, &x.settings, x.start))
        }
        "day" => {
            let x: DayArgs = parse(args)?;
            to(day(&x.settings, x.date, x.now))
        }
        "learning" => {
            let x: LearningArgs = parse(args)?;
            let lines: Vec<Line> = model::learning_lines(x.date, x.reviews)
                .into_iter()
                .map(|l| Line {
                    link: model::learning_link(l.key, l.date),
                    key: l.key.to_string(),
                    label: l.label.to_string(),
                    review: l.review,
                    location: l.location,
                    date: l.date,
                })
                .collect();
            to(lines)
        }
        "labels" => {
            let x: LabelArgs = parse(args)?;
            let (hebrew, greg) = match (x.year, x.month, x.from, x.to) {
                (Some(y), Some(m), _, _) => (model::hebrew_label(y, m), model::greg_label(y, m)),
                (_, _, Some(f), Some(t)) => (model::hebrew_range_label(f, t), model::greg_range_label(f, t)),
                _ => return Err("labels: year and month, or from and to".into()),
            };
            to(Labels { hebrew, greg })
        }
        "hebrew_parts" => {
            let x: DateArgs = parse(args)?;
            to(model::hebrew_parts(x.date))
        }
        "from_hebrew" => {
            let x: HebrewArgs = parse(args)?;
            to(model::from_hebrew(x.day, x.month, x.year))
        }
        "hebrew_months" => {
            let x: YearArgs = parse(args)?;
            to(model::hebrew_months(x.year))
        }
        "year_label" => {
            let x: YearArgs = parse(args)?;
            to(model::year_label(x.year))
        }
        "place_picker" => {
            let x: PickerArgs = parse(args)?;
            to(place_picker(x.place.unwrap_or(JERUSALEM), &x.country))
        }
        "search_places" => {
            let x: SearchArgs = parse(args)?;
            let text = x.text.trim();
            let found = if text.is_empty() {
                Vec::new()
            } else {
                a.search_places(text, Lang::He, x.limit.unwrap_or(12)).unwrap_or_default()
            };
            let named: Vec<Named<u32>> = found
                .into_iter()
                .map(|(key, name)| Named {
                    key,
                    name: with_tree(|t| model::place_path(t, key)).filter(|p| !p.is_empty()).unwrap_or(name),
                })
                .collect();
            to(named)
        }
        "communities" => {
            let list: Vec<Named<String>> = a
                .list_communities(Lang::He)
                .unwrap_or_default()
                .into_iter()
                .map(|(key, name)| Named { key, name })
                .collect();
            to(Communities { default: DEFAULT_COMMUNITY, list })
        }
        "opinions" => {
            let x: SettingsArgs = parse(args)?;
            let shown = model::shown_lines(a, &x.settings, x.settings.place());
            let groups: Vec<OpinionGroup> = opinion_group_list()
                .into_iter()
                .map(|(group, names)| OpinionGroup {
                    label: model::group_label(group).to_string(),
                    lines: names
                        .into_iter()
                        .map(|n| Opinion {
                            name: n.as_str().to_string(),
                            label: model::zman_full_label(n).to_string(),
                            shown: shown.contains(&n),
                        })
                        .collect(),
                })
                .collect();
            to(groups)
        }
        "toggle_opinion" => {
            let x: ToggleArgs = parse(args)?;
            let name: ZmanName = x.name.parse().map_err(|_| format!("unknown zman {}", x.name))?;
            let mut shown = model::shown_lines(a, &x.settings, x.settings.place());
            if !shown.remove(&name) {
                shown.insert(name);
            }
            let list: Vec<String> =
                ZmanName::ALL.iter().filter(|n| shown.contains(n)).map(|n| n.as_str().to_string()).collect();
            to(list)
        }
        "disclaimer" => to(kleikodesh_zmanim::DISCLAIMER.1),
        _ => Err(format!("unknown method {method}")),
    }
}

/// The picked day's panel; after today's last zman, tomorrow's table (useNextZman.ts).
fn day(settings: &Settings, date: Ymd, now: Option<i64>) -> Day {
    let a = assets();
    let mut out = Day { title: model::day_title(date), ..Default::default() };
    let Some(p) = place(settings.place_id) else { return out };
    out.place_path = with_tree(|t| model::place_path(t, p.id)).unwrap_or_default();
    let shown = model::shown_lines(a, settings, p.id);
    out.primary = model::primary_lines(a, settings, p.id).into_values().map(|n| n.as_str().to_string()).collect();
    let mut rows = model::zman_rows(&model::day_zmanim(a, &p, date), date, &shown, now);
    if now.is_some() && !rows.is_empty() && rows.iter().all(|z| z.passed || z.missing) {
        let next = add_days(date, 1);
        rows = model::zman_rows(&model::day_zmanim(a, &p, next), next, &shown, now);
        out.tomorrow = true;
    }
    out.zmanim = rows
        .into_iter()
        .map(|z| ZmanRow {
            name: z.name.as_str().to_string(),
            label: z.label,
            time: z.time,
            sign: z.sign.to_string(),
            missing: z.missing,
            next: z.next,
            passed: z.passed,
        })
        .collect();
    out.specials = model::special_rows(a, &p, date)
        .into_iter()
        .map(|(label, time, sign)| Special { label: label.to_string(), time, sign: sign.to_string() })
        .collect();
    out
}

fn place_picker(id: u32, country: &str) -> PlacePicker {
    with_tree(|t| picker_of(t, id, country)).unwrap_or_default()
}

fn picker_of(t: &PlaceTree, id: u32, country: &str) -> PlacePicker {
    let place_country = t.country_of(id).to_string();
    let country = if country.is_empty() { place_country.as_str() } else { country };
    let city = t.city_of(id);
    PlacePicker {
        countries: t.countries.iter().map(|c| Named { key: c.key.clone(), name: c.name.clone() }).collect(),
        cities: t.cities_of(country).iter().map(|c| Named { key: c.key, name: c.name.clone() }).collect(),
        city,
        places: if country == place_country {
            t.places_of(city).iter().map(|p| Named { key: p.key, name: p.name.clone() }).collect()
        } else {
            Vec::new()
        },
        place_country,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use serde_json::{Value, json};

    fn get(method: &str, args: Value) -> Value {
        let v: Value = rmp_serde::from_slice(&call(method, &rmp_serde::to_vec_named(&args).unwrap())).unwrap();
        assert!(v.get("error").is_none(), "{method}: {v}");
        v
    }

    #[test]
    fn methods_answer() {
        assert_eq!(get("month", json!({"year": 2026, "month": 12})).as_array().unwrap().len(), 42);
        let week = get("week", json!({"start": [2026, 12, 6]}));
        assert_eq!(week.as_array().unwrap().len(), 7);
        let day = get("day", json!({"date": [2026, 12, 4]}));
        assert_eq!(day["place_path"], "ישראל › ירושלים");
        assert!(day["zmanim"].as_array().unwrap().len() > 5);
        assert!(!day["primary"].as_array().unwrap().is_empty());
        assert!(get("learning", json!({"date": [2026, 12, 7], "reviews": true})).as_array().unwrap().len() > 5);
        assert_eq!(get("labels", json!({"year": 2026, "month": 12}))["hebrew"], "כסלו – טבת תשפ״ז");
        assert_eq!(get("year_label", json!({"year": 5787})), "תשפ״ז");
        let picker = get("place_picker", json!({"place": 1}));
        assert_eq!(picker["place_country"], "IL");
        assert!(!get("search_places", json!({"text": "ירושלים"})).as_array().unwrap().is_empty());
        assert!(!get("communities", json!({}))["list"].as_array().unwrap().is_empty());
        let groups = get("opinions", json!({}));
        let first = &groups[0]["lines"][0];
        let name = first["name"].as_str().unwrap();
        let after = get("toggle_opinion", json!({"name": name}));
        assert_eq!(after.as_array().unwrap().iter().any(|n| n == name), !first["shown"].as_bool().unwrap());
        let failed = |b: Vec<u8>| rmp_serde::from_slice::<Value>(&b).unwrap().get("error").is_some();
        assert!(failed(call("nope", &[])));
        assert!(failed(call("month", &[0xc1])));
    }
}
