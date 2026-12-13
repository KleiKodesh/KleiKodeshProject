//! The main window's picture: the header, the month and the side panel (zmanim, daily learning),
//! and where each click lands. Hebrew, laid out right to left.

use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::{IntersectClipRect, RestoreDC, SaveDC};

use super::gfx::*;
use super::{Action, App, Menu, icons};
use crate::model;

pub const HEADER: f32 = 48.0;
/// The side panel's width, as the Vue calendar (HebrewCalendarPage.vue): the calendar takes three
/// shares of the width and the panel two, the panel never under 240px.
pub fn side_width(w: i32, s: f32) -> i32 {
    (w * 2 / 5).max((240.0 * s) as i32)
}
/// The side panel's tabs (זמני היום / לימוד יומי).
pub const TABS: f32 = 40.0;

use windows::Win32::Graphics::Gdi::{DT_CENTER, DT_RIGHT};

/// An icon button (the widget's Fluent icon), flat: a fill on hover, the accent tint when on.
fn icon_button(app: &mut App, c: &mut Canvas, r: RECT, icon: &'static Icon, on: bool, tint: Color, action: Action) {
    let t = app.theme;
    let hover = contains(&r, app.mouse.0, app.mouse.1);
    if on {
        c.round(r, Some(mix(t.bg, t.accent, if hover { 0.22 } else { 0.14 })), None, 4.0);
    } else if hover {
        c.round(r, Some(t.hover), None, 4.0);
    }
    let size = if icon.view < 20.0 { 16.0 } else { 20.0 };
    c.icon(r, icon, if on { t.accent } else { tint }, size);
    app.hits.push((r, action));
}

/// A clickable piece of the header's label (opens its month or year menu).
fn label_button(app: &mut App, c: &mut Canvas, x: i32, h: i32, text: &str, menu: Menu) -> i32 {
    let t = app.theme;
    let (tw, _) = c.measure(1000, text, TITLE, LINE | RTL);
    let pad = c.px(6.0);
    let r = rect(x, (h - c.px(32.0)) / 2, tw + 2 * pad, c.px(32.0));
    if contains(&r, app.mouse.0, app.mouse.1) {
        c.round(r, Some(t.hover), None, 4.0);
    }
    c.text(r, text, TITLE, t.text, LINE | DT_CENTER | RTL_LEFT);
    app.hits.push((r, Action::Menu(menu)));
    r.right - r.left
}

pub fn paint(app: &mut App, c: &mut Canvas, w: i32, h: i32) {
    app.hits.clear();
    app.tips.clear();
    app.week_thumb = None;
    let t = app.theme;
    c.fill(rect(0, 0, w, h), t.bg);
    header(app, c, w);
    let top = c.px(HEADER);
    if app.compact() {
        compact(app, c, rect(0, top, w, h - top));
        tooltip(app, c, w, h);
        return;
    }
    // The side panel keeps its text size when the window shrinks or grows (DPI and zoom only, like
    // the Vue calendar's panel); only the calendar fits itself to the window.
    let mut side = 0;
    if !app.settings.hide_side_panel {
        // Shrinks slightly with the calendar (the fourth root of its fit, never larger than normal), and
        // a little more when the day's lines would be cut off at the bottom; never under 85% (stays readable), past that it
        // scrolls. The content's height comes from the last paint (logical pixels, so any scale reuses it).
        let fixed = app.dialog_scale();
        let follow = fixed * (c.s / fixed).powf(0.25).min(1.0);
        let logical = app.side_content as f32 / app.side_scale.max(0.01) + TABS;
        let fits = if app.side_content > 0 { (h - top) as f32 / logical } else { fixed };
        let ps = follow.min(fits).max(fixed * 0.85);
        side = side_width(w, ps);
        let fit = std::mem::replace(&mut c.s, ps);
        side_panel(app, c, rect(0, top, side, h - top));
        app.side_scale = ps;
        c.s = fit;
    }
    let area = rect(side, top, w - side, h - top);
    if app.weekly() {
        week(app, c, area)
    } else {
        month(app, c, area)
    }
    tooltip(app, c, w, h);
}

/// A narrow window: the week alone. Each day has two pills, זמני היום and לימוד יומי; a click
/// opens that day's row to show them (one day and one at a time), all in one scrolling column.
fn compact(app: &mut App, c: &mut Canvas, area: RECT) {
    let t = app.theme;
    let first_hit = app.hits.len();
    unsafe {
        let saved = SaveDC(c.dc);
        IntersectClipRect(c.dc, area.left, area.top, area.right, area.bottom);
        let start = area.top - app.week_scroll;
        let mut y = start;
        let line = mix(t.bg, t.border, 0.8);
        let mut opened = None;
        for row in app.week.clone() {
            // The seven days fill the window's height (no shorter than the pills need).
            let rh = ((area.bottom - area.top) / 7).max(c.px(72.0));
            let r = rect(area.left, y, area.right - area.left, rh);
            day_row(app, c, r, &row);
            y = r.bottom;
            if let Some(i) = app.open.filter(|_| app.selected == row.date) {
                let body_top = y;
                c.fill(rect(area.left, y, area.right - area.left, 1), mix(t.bg, t.border, 0.4));
                y = day_panel(app, c, area.left + c.px(14.0), area.right - area.left - c.px(28.0), y + c.px(6.0), i)
                    + c.px(10.0);
                // The open part belongs to the day: its tint, its accent edge.
                c.fill(rect(area.right - c.px(3.0), body_top, c.px(3.0), y - body_top), t.accent);
                opened = Some((body_top - rh, y));
                c.fill(rect(area.left, y - 1, area.right - area.left, 1), line);
            }
        }
        let content = y - start;
        // Content that got shorter (a day closed, from a scrolled week view) shows no blank space.
        let max = (content - (area.bottom - area.top)).max(0);
        if app.week_scroll > max {
            app.week_scroll = max;
            app.invalidate();
        }
        // A day just opened: scroll so its row and what opened are in view (the row first).
        if std::mem::take(&mut app.reveal)
            && let Some((top, bottom)) = opened
        {
            let view = area.bottom - area.top;
            let (top, bottom) = (top - start, bottom - start);
            let mut s = app.week_scroll;
            if bottom - s > view {
                s = bottom - view;
            }
            s = s.min(top).max(0);
            if s != app.week_scroll {
                app.week_scroll = s;
                app.invalidate();
            }
        }
        for hit in app.hits[first_hit..].iter_mut() {
            hit.0.top = hit.0.top.max(area.top);
            hit.0.bottom = hit.0.bottom.min(area.bottom);
        }
        let _ = RestoreDC(c.dc, saved);
        scrollbar(app, c, area, content);
    }
}

/// The hover text in a flat box below the mouse, kept inside the window.
fn tooltip(app: &mut App, c: &mut Canvas, w: i32, h: i32) {
    let Some((text, (mx, my))) = app.tip.clone() else { return };
    let t = app.theme;
    let pad = c.px(8.0);
    let (tw, th) = c.measure(c.px(320.0), &text, LABEL, RTL | WRAP);
    let (bw, bh) = (tw + 2 * pad, th + c.px(10.0));
    let x = (mx - bw / 2).clamp(0, (w - bw).max(0));
    let mut y = my + c.px(22.0);
    if y + bh > h {
        y = my - bh - c.px(8.0);
    }
    let r = rect(x, y, bw, bh);
    c.round(r, Some(if t.dark { mix(t.bg, 0xffffff, 0.08) } else { 0xffffff }), Some((t.border, 1)), 4.0);
    c.text(rect(x + pad, y + c.px(5.0), tw, th), &text, LABEL, t.text, RTL | WRAP);
}

/// Splits "כסלו – טבת תשפ״ז" into the months and the year (no split when the label has two years).
fn split_year(label: &str, year: &str) -> (String, Option<String>) {
    match label.strip_suffix(year).map(str::trim_end) {
        Some(rest)
            if !rest.is_empty()
                && !rest.ends_with('–')
                && rest.matches('׳').count() + rest.matches('״').count() == 0 =>
        {
            (rest.to_string(), Some(year.to_string()))
        }
        _ => (label.to_string(), None),
    }
}

fn header(app: &mut App, c: &mut Canvas, w: i32) {
    let t = app.theme;
    let hh = c.px(HEADER);
    // The widget's header: the secondary background over a border.
    c.fill(rect(0, 0, w, hh), mix(t.bg, t.muted, 0.05));
    c.fill(rect(0, hh - 1, w, 1), t.border);
    let pad = c.px(10.0);
    let gap = c.px(2.0);
    let (heb, greg) = app.labels();
    let (_, _, hy) = model::hebrew_parts(app.selected);

    // Hebrew on the right: the months, then the year to their left.
    let (months, year) = split_year(&heb, &model::year_label(hy));
    let (mw, _) = c.measure(1000, &months, TITLE, LINE | RTL);
    let mut x = w - pad - mw - c.px(12.0);
    label_button(app, c, x, hh, &months, Menu::HebMonth);
    if let Some(y) = year {
        let (yw, _) = c.measure(1000, &y, TITLE, LINE | RTL);
        x -= yw + c.px(12.0) + gap;
        label_button(app, c, x, hh, &y, Menu::HebYear);
    }

    // Gregorian on the left: the year leftmost, the month to its right.
    let gy = app.selected.0.to_string();
    let gmonths = greg.strip_suffix(&gy).map(str::trim_end).filter(|m| !m.contains(char::is_numeric));
    match gmonths {
        Some(m) => {
            let x = pad + label_button(app, c, pad, hh, &gy, Menu::GregYear) + gap;
            label_button(app, c, x, hh, m, Menu::GregMonth);
        }
        None => {
            label_button(app, c, pad, hh, &greg, Menu::GregMonth);
        }
    }

    // Physical left to right. Time runs right to left: "next" on the left (pointing left).
    let dark = app.theme.dark;
    let panel = !app.settings.hide_side_panel;
    let weekly = app.weekly();
    let compact = app.compact();
    // "Open Kitvei Hakodesh" only where it is installed (beside the calendar or one folder up).
    let kitvei = app.has_kitvei;
    let buttons: Vec<(Option<&'static Icon>, bool, Action)> = [
        (Some(&icons::CALENDAR_AGENDA_20_REGULAR), weekly, Action::Weekly),
        (Some(&icons::CALENDAR_MONTH_20_REGULAR), !weekly, Action::Monthly),
        (None, false, Action::Today),
        (Some(&icons::KITVEI), false, Action::OpenApp),
        (
            Some(if dark { &icons::WEATHER_MOON_20_REGULAR } else { &icons::BRIGHTNESS_HIGH_20_REGULAR }),
            false,
            Action::ToggleTheme,
        ),
        (
            Some(if panel { &icons::PANEL_LEFT_20_FILLED } else { &icons::PANEL_LEFT_20_REGULAR }),
            panel,
            Action::TogglePanel,
        ),
        (Some(&icons::ALERT_20_REGULAR), false, Action::Reminders),
        (Some(&icons::HOME_20_REGULAR), false, Action::Today),
        (None, false, Action::Today),
        (Some(&icons::CHEVRON_LEFT_20_REGULAR), false, Action::Next),
        (Some(&icons::CHEVRON_RIGHT_20_REGULAR), false, Action::Prev),
    ]
    .into_iter()
    .filter(|(_, _, a)| kitvei || *a != Action::OpenApp)
    // A narrow window is always the week, with no side panel.
    .filter(|(_, _, a)| !compact || !matches!(a, Action::Weekly | Action::Monthly | Action::TogglePanel))
    .collect();
    let b = c.px(30.0);
    let sep = c.px(9.0);
    let total: i32 = buttons.iter().map(|(i, _, _)| if i.is_some() { b + gap } else { sep }).sum();
    let mut x = (w - total) / 2;
    let y = (hh - b) / 2;
    for (icon, on, action) in buttons {
        match icon {
            Some(icon) => {
                icon_button(app, c, rect(x, y, b, b), icon, on, t.muted, action);
                x += b + gap;
            }
            None => {
                c.fill(rect(x + sep / 2, y + c.px(6.0), 1, b - c.px(12.0)), t.border);
                x += sep;
            }
        }
    }
}

/// "הדלקת נרות: 15:55" with its rounding mark after the time: left-to-right marks (which GDI
/// draws, unlike the isolates) keep the mark to the right of the time in Hebrew text.
fn with_sign(text: &str, sign: &str) -> String {
    match text.rfind(": ") {
        Some(i) if !sign.is_empty() => format!("{}: \u{200E}{}{sign}\u{200E}", &text[..i], &text[i + 2..]),
        _ => text.to_string(),
    }
}

/// The widget's day names over the Gregorian dates (GREG_DAY_ABBR).
const GREG_DOW: [&str; 7] = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/// A day's background: flat tints for the selected day, hover, holidays and Shabbat.
fn day_fill(t: &Theme, selected: bool, hover: bool, holiday: bool, shabbat: bool) -> Color {
    if selected {
        mix(t.bg, t.accent, 0.14)
    } else if hover {
        mix(t.bg, t.text, 0.06)
    } else if holiday {
        mix(t.bg, t.warning, 0.06)
    } else if shabbat {
        mix(t.bg, t.muted, 0.05)
    } else {
        t.bg
    }
}

/// The month as the widget's separate-app grid (MonthlyView.vue, `fill`): a card per day with a
/// 1px gap, the Gregorian number on the right and the Hebrew on the left, sizes following the cell.
fn month(app: &mut App, c: &mut Canvas, area: RECT) {
    let t = app.theme;
    let area = RECT {
        left: area.left + c.px(4.0),
        top: area.top + c.px(4.0),
        right: area.right - c.px(4.0),
        bottom: area.bottom - c.px(4.0),
    };
    let head = c.px(18.0);
    let x0 = area.left;
    let width = area.right - area.left;
    let gap = c.px(1.0).max(1);
    let cw = (width + gap) as f32 / 7.0;
    let top = area.top + head + c.px(2.0);
    let rows = (app.cells.len() / 7).max(1);
    let ch = (area.bottom - top + gap) as f32 / rows as f32;
    let col_x = |col: usize| x0 + (width as f32 + gap as f32 - (col + 1) as f32 * cw).round() as i32;
    for (i, name) in GREG_DOW.iter().enumerate() {
        let r = rect(col_x(i), area.top, cw.round() as i32 - gap, head);
        c.text(r, name, Font(11, 700, false), t.muted, LINE | DT_CENTER);
    }
    // The cell's container size in logical pixels (CSS cqmin).
    let cq = (cw.min(ch) - gap as f32) / c.s;
    let clamp = |lo: f32, v: f32, hi: f32| v.clamp(lo, hi).round() as i32;
    let num_size = clamp(11.0, cq * 0.18, 20.0);
    let heb_size = clamp(9.0, cq * 0.12, 14.0);
    let ev_size = clamp(9.0, cq * 0.10, 12.0);
    for i in 0..app.cells.len() {
        let cell = app.cells[i].clone();
        let (col, row) = (i % 7, i / 7);
        let left = col_x(col);
        let r = RECT {
            left,
            top: top + (row as f32 * ch).round() as i32,
            right: left + cw.round() as i32 - gap,
            bottom: top + ((row + 1) as f32 * ch).round() as i32 - gap,
        };
        let today = cell.date == app.today;
        let selected = cell.date == app.selected;
        let hover = contains(&r, app.mouse.0, app.mouse.1);
        // Outside the month: the whole cell at 35% (selected: in full).
        let fade = |col: Color| if cell.in_month || selected { col } else { mix(t.bg, col, 0.35) };
        let shabbat = model::day_of_week(cell.date) == 6;
        let fill = day_fill(&t, selected, hover, !cell.holidays.is_empty(), shabbat);
        let border = if today { (t.accent, c.px(2.0).max(2)) } else { (fade(mix(t.bg, t.border, 0.5)), 1) };
        c.round(r, Some(fade(fill)), Some(border), 3.0);
        unsafe {
            let saved = SaveDC(c.dc);
            IntersectClipRect(c.dc, r.left, r.top, r.right, r.bottom);
            let inner = RECT {
                left: r.left + c.px(3.0) + 1,
                top: r.top + c.px(2.0) + 1,
                right: r.right - c.px(3.0) - 1,
                bottom: r.bottom - c.px(2.0),
            };
            let wdt = inner.right - inner.left;
            let num_h = c.px(num_size as f32 * 1.15);
            let num = cell.date.2.to_string();
            c.text(
                rect(inner.left, inner.top, wdt, num_h),
                &num,
                Font(num_size, if today { 600 } else { 300 }, false),
                fade(if today { t.accent } else { t.text }),
                LINE | DT_RIGHT,
            );
            // The Hebrew letters on the number's baseline.
            let heb_h = c.px(heb_size as f32 * 1.15);
            c.text(
                rect(inner.left, inner.top + num_h - heb_h, wdt, heb_h),
                &cell.hebrew,
                Font(heb_size, 400, false),
                fade(t.muted),
                LINE | RTL_LEFT,
            );
            let mut y = inner.top + num_h + c.px(1.0);
            let ev_h = c.px(ev_size as f32 * 1.2);
            let lines = cell
                .parasha
                .iter()
                .map(|p| (p.as_str(), t.text))
                .chain(cell.holidays.iter().map(|h| (h.as_str(), t.warning)));
            for (text, color) in lines {
                c.text(rect(inner.left, y, wdt, ev_h), text, Font(ev_size, 600, false), fade(color), LINE | RTL);
                y += ev_h + c.px(1.0);
            }
            let _ = RestoreDC(c.dc, saved);
        }
        app.hits.push((r, Action::Select(i)));
    }
}

/// The week: a row per day, the Hebrew date on the right, the Gregorian on the left, and between
/// them the parasha, holidays, candle lighting, havdalah, fasts, omer and molad.
fn week(app: &mut App, c: &mut Canvas, area: RECT) {
    let rows = app.week.clone();
    let n = rows.len().max(1) as i32;
    let view = area.bottom - area.top;
    // The rows fill the height, but never get shorter than their dates need; then the week scrolls.
    let min = c.px(72.0);
    let overflow = view < min * n;
    let content = if overflow { min * n } else { view };
    app.week_scroll = app.week_scroll.clamp(0, (content - view).max(0));
    let first_hit = app.hits.len();
    unsafe {
        let saved = SaveDC(c.dc);
        IntersectClipRect(c.dc, area.left, area.top, area.right, area.bottom);
        let top = area.top - app.week_scroll;
        for (i, row) in rows.iter().enumerate() {
            let r = RECT {
                left: area.left,
                top: top + (i as i64 * content as i64 / n as i64) as i32,
                right: area.right,
                bottom: top + ((i as i64 + 1) * content as i64 / n as i64) as i32,
            };
            if r.bottom > area.top && r.top < area.bottom {
                day_row(app, c, r, row);
            }
        }
        // Targets scrolled out of view cannot be clicked.
        for hit in app.hits[first_hit..].iter_mut() {
            hit.0.top = hit.0.top.max(area.top);
            hit.0.bottom = hit.0.bottom.min(area.bottom);
        }
        let _ = RestoreDC(c.dc, saved);
    }
    scrollbar(app, c, area, content);
}

/// A thin scrollbar on the calendar's left edge for the week
/// (`app.week_scroll` over `content`), when it is taller than `area`; its thumb can be dragged.
fn scrollbar(app: &mut App, c: &mut Canvas, area: RECT, content: i32) {
    let view = area.bottom - area.top;
    app.week_content = content;
    app.week_view = area;
    app.week_thumb = None;
    if content <= view || view <= 0 {
        return;
    }
    let t = app.theme;
    let bw = c.px(6.0);
    let x = area.left + c.px(2.0);
    let len = ((view as i64 * view as i64) / content as i64) as i32;
    let pos = ((app.week_scroll as i64 * view as i64) / content as i64) as i32;
    let thumb = rect(x, area.top + pos, bw, len.max(c.px(24.0)));
    let hot = app.week_drag.is_some() || contains(&thumb, app.mouse.0, app.mouse.1);
    c.round(thumb, Some(mix(t.bg, t.text, if hot { 0.45 } else { 0.25 })), None, 3.0);
    // A little wider to grab.
    app.week_thumb = Some(rect(x - c.px(2.0), thumb.top, bw + c.px(6.0), thumb.bottom - thumb.top));
}

/// One day of the week view in `r` (DayRow.vue): the Hebrew date on the right, the Gregorian on
/// the left, the parasha and holidays centred between them; in a narrow window also the pills
/// that open the day's zmanim and learning.
fn day_row(app: &mut App, c: &mut Canvas, r: RECT, row: &model::WeekRow) {
    let t = app.theme;
    let today = row.date == app.today;
    let selected = row.date == app.selected;
    let hover = contains(&r, app.mouse.0, app.mouse.1);
    let dow = model::day_of_week(row.date);
    let shabbat = dow == 6;
    c.fill(r, day_fill(&t, selected, hover, !row.holidays.is_empty(), dow >= 5));
    c.fill(rect(r.left, r.bottom - 1, r.right - r.left, 1), mix(t.bg, t.border, 0.6));
    if today {
        c.fill(rect(r.right - c.px(3.0), r.top, c.px(3.0), r.bottom - r.top), t.accent);
    }
    app.hits.push((r, Action::Pick(row.date)));
    unsafe {
        let saved = SaveDC(c.dc);
        IntersectClipRect(c.dc, r.left, r.top, r.right, r.bottom);
        let p = c.px(8.0 + 4.0);
        let date_w = c.px(44.0);
        let mid = (r.top + r.bottom) / 2;
        let (name_h, num_h) = (c.px(11.0), c.px(28.0));
        let top = mid - (name_h + num_h) / 2;
        // Hebrew (right): the day's name over its letters; accented on Shabbat (not today).
        let hx = r.right - p - date_w;
        c.text(rect(hx, top, date_w, name_h), &row.day_name, Font(9, 700, false), t.muted, LINE | RTL);
        let accent_heb = shabbat && !today;
        c.text(
            rect(hx - c.px(20.0), top + name_h, date_w + c.px(20.0), num_h),
            &row.hebrew,
            Font(26, if accent_heb { 500 } else { 300 }, false),
            if accent_heb { t.accent } else { t.text },
            LINE | RTL,
        );
        // Gregorian (left): the English day's name over the number; accented today and on Shabbat.
        let gx = r.left + p;
        c.text(rect(gx, top, date_w, name_h), GREG_DOW[dow], Font(9, 700, false), t.muted, LINE);
        let accent_greg = today || shabbat;
        c.text(
            rect(gx, top + name_h, date_w + c.px(20.0), num_h),
            &row.date.2.to_string(),
            Font(26, if accent_greg { 500 } else { 300 }, false),
            if accent_greg { t.accent } else { t.text },
            LINE,
        );
        // The middle: centred chips, wrapping.
        let cx = gx + date_w + c.px(26.0);
        let cw = hx - c.px(26.0) - cx;
        let green = rgb(0x3a, 0x9e, 0x6e);
        let mut chips: Vec<(String, Color, Option<Action>)> = row
            .parasha
            .iter()
            .map(|s| (s.clone(), t.muted, None))
            .chain(row.holidays.iter().map(|s| (s.clone(), t.warning, None)))
            .chain(row.chanukah.iter().map(|s| (s.clone(), rgb(0xe8, 0xa0, 0x20), None)))
            .collect();
        if app.compact() {
            chips.push(("זמני היום".into(), t.accent, Some(Action::Expand(row.date, 0))));
            chips.push(("לימוד יומי".into(), green, Some(Action::Expand(row.date, 1))));
        }
        let font = Font(11, 600, false);
        let (chip_h, gap) = (c.px(16.0), c.px(3.0));
        let widths: Vec<i32> =
            chips.iter().map(|(s, _, _)| (c.measure(1000, s, font, LINE | RTL).0 + c.px(10.0)).min(cw)).collect();
        // Lines of chips (right to left), then each line centred.
        let mut lines: Vec<Vec<usize>> = vec![Vec::new()];
        let mut used = 0;
        for (i, w) in widths.iter().enumerate() {
            if used > 0 && used + gap + w > cw {
                lines.push(Vec::new());
                used = 0;
            }
            used += if used > 0 { gap } else { 0 } + w;
            lines.last_mut().unwrap().push(i);
        }
        let total_h = lines.len() as i32 * chip_h + (lines.len() as i32 - 1) * gap;
        let mut y = mid - total_h / 2;
        for line in lines {
            let lw: i32 = line.iter().map(|&i| widths[i]).sum::<i32>() + gap * (line.len() as i32 - 1).max(0);
            let mut x = cx + (cw + lw) / 2;
            for i in line {
                let (text, color, action) = &chips[i];
                let chip = rect(x - widths[i], y, widths[i], chip_h);
                if let Some(a) = action {
                    let on = matches!(a, Action::Expand(_, k) if selected && app.open == Some(*k));
                    if on || contains(&chip, app.mouse.0, app.mouse.1) {
                        c.round(chip, Some(mix(t.bg, *color, 0.10)), None, 4.0);
                    }
                    app.hits.push((chip, *a));
                }
                c.text(chip, text, font, *color, LINE | DT_CENTER | RTL_LEFT);
                x -= widths[i] + gap;
            }
            y += chip_h + gap;
        }
        let _ = RestoreDC(c.dc, saved);
    }
}

/// A narrow window's opened day (DayRow.vue's panels): 0 = the day's extras over a zmanim table
/// (label right, time left, the community's main zmanim bold) and the disclaimer; 1 = the
/// learning, a line each. Returns where it ends.
fn day_panel(app: &mut App, c: &mut Canvas, x: i32, wdt: i32, mut y: i32, tab: usize) -> i32 {
    let t = app.theme;
    let sep = mix(t.bg, t.border, 0.4);
    let thin = mix(t.bg, t.border, 0.2);
    let f = Font(12, 400, false);
    let fb = Font(12, 600, false);
    let fp = Font(12, 700, false);
    let rh = c.px(21.0);
    if tab == 0 {
        if app.tomorrow {
            c.text(rect(x, y, wdt, rh), "זמני מחר", fp, t.muted, LINE | RTL);
            y += rh;
        }
        let extras = app.week.iter().find(|r| r.date == app.selected).map(|r| r.extras.clone()).unwrap_or_default();
        if !extras.is_empty() {
            for e in &extras {
                let text = with_sign(&e.text, &e.sign);
                let color = if e.strong { t.accent } else { t.muted };
                c.text(
                    rect(x, y, wdt, c.px(16.0)),
                    &text,
                    Font(11, if e.strong { 600 } else { 400 }, false),
                    color,
                    LINE | RTL,
                );
                y += c.px(16.0);
            }
            y += c.px(4.0);
            c.fill(rect(x, y, wdt, 1), sep);
            y += c.px(6.0);
        }
        let mut rows: Vec<(String, String, String, bool, Color)> =
            app.specials.iter().map(|s| (s.label.clone(), s.time.clone(), s.sign.clone(), false, t.warning)).collect();
        for z in &app.zmanim {
            let primary = app.primary.contains(&z.name);
            let color = if z.next {
                t.accent
            } else if primary {
                t.text
            } else {
                t.muted
            };
            let time = if z.missing { "—".to_string() } else { z.time.clone() };
            rows.push((z.label.clone(), time, z.sign.clone(), primary || z.next, color));
        }
        for (label, time, sign, strong, color) in rows {
            let lf = if strong { fp } else { f };
            let vf = if strong { fp } else { fb };
            let vcolor = if color == t.muted { t.text } else { color };
            let (tw, _) = c.measure(wdt, &time, vf, LINE);
            c.text(rect(x, y, tw + 1, rh), &time, vf, vcolor, LINE);
            if !sign.is_empty() {
                c.text(
                    rect(x + tw + c.px(1.0), y, c.px(10.0), rh / 2 + c.px(3.0)),
                    &sign,
                    Font(10, 600, false),
                    if sign == "+" { t.earlier } else { t.later },
                    LINE,
                );
            }
            c.text(rect(x + tw + c.px(16.0), y, wdt - tw - c.px(16.0), rh), &label, lf, color, LINE | RTL);
            c.fill(rect(x, y + rh - 1, wdt, 1), thin);
            y += rh;
        }
        let disclaimer = model::disclaimer();
        y += c.px(4.0);
        let (_, th) = c.measure(wdt, disclaimer, TINY, RTL | WRAP);
        c.text(rect(x, y, wdt, th), disclaimer, TINY, t.muted, RTL | WRAP);
        y += th;
    } else {
        let green = rgb(0x3a, 0x9e, 0x6e);
        let lh = c.px(20.0);
        for i in 0..app.lines.len() {
            let line = app.lines[i].clone();
            if line.review > 0 {
                continue;
            }
            let label = format!("{}\u{a0}", line.label);
            let (lw, _) = c.measure(wdt, &label, fb, LINE | RTL);
            let (vw, _) = c.measure(wdt, &line.location, f, LINE | RTL);
            let row = rect(x + wdt - lw - vw - c.px(8.0), y, lw + vw + c.px(8.0), lh);
            if contains(&row, app.mouse.0, app.mouse.1) {
                c.round(row, Some(mix(t.bg, green, 0.10)), None, 4.0);
            }
            c.text(rect(x + wdt - c.px(4.0) - lw, y, lw, lh), &label, fb, t.text, LINE | RTL);
            c.text(rect(x + wdt - c.px(4.0) - lw - vw, y, vw, lh), &line.location, f, t.muted, LINE | RTL);
            app.hits.push((row, Action::OpenLine(i)));
            y += lh + c.px(2.0);
        }
    }
    y
}

/// The side panel's tabs, flat: the chosen one in the accent colour over an accent line.
fn side_tabs(app: &mut App, c: &mut Canvas, area: RECT) {
    let t = app.theme;
    let w = (area.right - area.left - 1) / 2;
    let line = mix(t.bg, t.border, 0.8);
    c.fill(rect(area.left, area.bottom - 1, area.right - area.left - 1, 1), line);
    // Right to left: זמני היום on the right.
    for (i, label) in ["זמני היום", "לימוד יומי"].iter().enumerate() {
        let r = rect(area.right - 1 - (i as i32 + 1) * w, area.top, w, area.bottom - area.top);
        let on = app.side_tab == i;
        if !on && contains(&r, app.mouse.0, app.mouse.1) {
            c.fill(rect(r.left, r.top, r.right - r.left, r.bottom - r.top - 1), t.hover);
        }
        c.text(r, label, SECTION, if on { t.accent } else { t.muted }, LINE | DT_CENTER | RTL_LEFT);
        if on {
            c.fill(rect(r.left + c.px(16.0), r.bottom - c.px(3.0), r.right - r.left - c.px(32.0), c.px(3.0)), t.accent);
        }
        app.hits.push((r, Action::Tab(i)));
    }
}

fn side_panel(app: &mut App, c: &mut Canvas, area: RECT) {
    let t = app.theme;
    c.fill(area, t.bg);
    c.fill(rect(area.right - 1, area.top, 1, area.bottom - area.top), t.border);
    let tabs = c.px(TABS);
    side_tabs(app, c, rect(area.left, area.top, area.right - area.left, tabs));
    let area = RECT { top: area.top + tabs, ..area };
    unsafe {
        let saved = SaveDC(c.dc);
        IntersectClipRect(c.dc, area.left, area.top, area.right - 1, area.bottom);
        let pad = c.px(12.0);
        let x = area.left + pad;
        let wdt = area.right - area.left - 2 * pad;
        let start = area.top + pad - app.side_scroll;
        let mut y = start;
        let first_hit = app.hits.len();

        y = panel_body(app, c, x, wdt, y, app.side_tab);
        y += pad;
        app.side_content = y - start + pad;
        // Targets scrolled out of the panel cannot be clicked.
        for hit in app.hits[first_hit..].iter_mut() {
            hit.0.top = hit.0.top.max(area.top);
            hit.0.bottom = hit.0.bottom.min(area.bottom);
        }
        let _ = RestoreDC(c.dc, saved);
    }
}

/// A tab's content (0 = זמני היום, 1 = לימוד יומי) from `y` down; returns where it ends.
fn panel_body(app: &mut App, c: &mut Canvas, x: i32, wdt: i32, mut y: i32, tab: usize) -> i32 {
    let t = app.theme;
    let b = c.px(28.0);
    if tab == 0 {
        icon_button(app, c, rect(x, y, b, b), &icons::SETTINGS_20_REGULAR, false, t.muted, Action::Settings);
        let path = app.place_path.clone();
        let path_r = rect(x + b + c.px(6.0), y, wdt - b - c.px(6.0), b);
        c.text(path_r, &path, LABEL_BOLD, t.text, LINE | RTL);
        app.tips.push((path_r, path.clone()));
        y += b;
        let title = app.day_title.clone();
        let (_, th) = c.measure(wdt, &title, LABEL, RTL | WRAP);
        c.text(rect(x, y, wdt, th), &title, LABEL, t.muted, RTL | WRAP);
        y += th + c.px(4.0);
        // The day's candle lighting, havdalah, fasts, omer (from the week).
        let extras = app.week.iter().find(|r| r.date == app.selected).map(|r| r.extras.clone()).unwrap_or_default();
        for e in extras {
            let text = with_sign(&e.text, &e.sign);
            let font = if e.strong { NORMAL_BOLD } else { NORMAL };
            let (_, th) = c.measure(wdt, &text, font, RTL | WRAP);
            c.text(rect(x, y, wdt, th), &text, font, if e.strong { t.accent } else { t.muted }, RTL | WRAP);
            y += th + c.px(2.0);
        }
        let row_h = c.px(20.0);
        // Special lines (erev Pesach, a fast, kiddush levana) above the day's.
        for model::Special { label, time, sign } in app.specials.clone() {
            let (tw, _) = c.measure(wdt, &time, NORMAL, LINE);
            c.text(rect(x, y, tw + 1, row_h), &time, NORMAL, t.warning, LINE);
            if !sign.is_empty() {
                c.text(
                    rect(x + tw + c.px(1.0), y, c.px(10.0), row_h / 2 + c.px(3.0)),
                    &sign,
                    Font(10, 600, false),
                    if sign == "+" { t.earlier } else { t.later },
                    LINE,
                );
            }
            c.text(rect(x + tw + c.px(16.0), y, wdt - tw - c.px(16.0), row_h), &label, NORMAL, t.warning, LINE | RTL);
            y += row_h;
        }
        if app.tomorrow {
            c.text(rect(x, y, wdt, row_h), "זמני מחר", LABEL_BOLD, t.muted, LINE | RTL);
            y += row_h;
        }
        for z in app.zmanim.clone() {
            let color = if z.next {
                t.accent
            } else if z.passed {
                t.muted
            } else {
                t.text
            };
            let font = if z.next { NORMAL_BOLD } else { NORMAL };
            let (tw, _) = c.measure(wdt, &z.time, font, LINE);
            c.text(rect(x, y, tw + 1, row_h), &z.time, font, color, LINE);
            let time_r = rect(x, y, tw + c.px(12.0), row_h);
            if z.missing {
                app.tips.push((time_r, "השמש אינה מגיעה לזווית זו הלילה".into()));
            } else if !z.sign.is_empty() {
                let tip = if z.sign == "+" { "בעיגול כלפי מטה" } else { "בעיגול כלפי מעלה" };
                app.tips.push((time_r, tip.into()));
            }
            if !z.sign.is_empty() {
                c.text(
                    rect(x + tw + c.px(1.0), y, c.px(10.0), row_h / 2 + c.px(3.0)),
                    &z.sign,
                    Font(10, 600, false),
                    if z.sign == "+" { t.earlier } else { t.later },
                    LINE,
                );
            }
            c.text(rect(x + tw + c.px(16.0), y, wdt - tw - c.px(16.0), row_h), &z.label, font, color, LINE | RTL);
            y += row_h;
        }
        let disclaimer = model::disclaimer();
        let (_, th) = c.measure(wdt, disclaimer, TINY, RTL | WRAP);
        c.text(rect(x, y, wdt, th), disclaimer, TINY, t.muted, RTL | WRAP);
        y += th;
    } else {
        let mut bx = x;
        if app.has_log {
            icon_button(app, c, rect(bx, y, b, b), &icons::EXCEL, false, t.muted, Action::OpenLog);
            bx += b + c.px(2.0);
            icon_button(app, c, rect(bx, y, b, b), &icons::FOLDER_OPEN_20_REGULAR, false, t.muted, Action::ShowLog);
            bx += b + c.px(2.0);
        }
        icon_button(
            app,
            c,
            rect(bx, y, b, b),
            &icons::FOLDER_ARROW_RIGHT_20_REGULAR,
            false,
            t.muted,
            Action::ChooseFolder,
        );
        bx += b + c.px(2.0);
        let reviews = app.settings.show_reviews;
        icon_button(
            app,
            c,
            rect(bx, y, b, b),
            if reviews { &icons::ARROW_REPEAT_ALL_OFF_20_REGULAR } else { &icons::ARROW_REPEAT_ALL_20_REGULAR },
            reviews,
            t.muted,
            Action::ToggleReviews,
        );
        y += b + c.px(2.0);
        if !app.log_error.is_empty() {
            let e = app.log_error.clone();
            let (_, th) = c.measure(wdt, &e, LABEL, RTL | WRAP);
            c.text(rect(x, y, wdt, th), &e, LABEL, t.danger, RTL | WRAP);
            y += th + c.px(2.0);
        }
        let lh = c.px(28.0);
        for i in 0..app.lines.len() {
            let line = app.lines[i].clone();
            let times = app.marks.get(i).copied().unwrap_or(0);
            let right = x + wdt - if line.review > 0 { c.px(16.0) } else { 0 };
            // The mark button on the right, then "unmark", then the line itself.
            let mark = rect(right - b, y, b, lh);
            icon_button(
                app,
                c,
                mark,
                if times > 0 { &icons::CHECKMARK_CIRCLE_20_FILLED } else { &icons::CHECKMARK_CIRCLE_20_REGULAR },
                false,
                if times > 0 { t.accent } else { t.muted },
                Action::Mark(i),
            );
            if times > 1 {
                c.text(
                    rect(mark.left, mark.bottom - c.px(13.0), c.px(12.0), c.px(12.0)),
                    &times.to_string(),
                    Font(9, 700, false),
                    t.accent,
                    LINE,
                );
            }
            let mut row_right = mark.left - c.px(2.0);
            if times > 0 {
                let u = c.px(24.0);
                icon_button(
                    app,
                    c,
                    rect(row_right - u, y + (lh - u) / 2, u, u),
                    &icons::SUBTRACT_16_REGULAR,
                    false,
                    t.muted,
                    Action::Unmark(i),
                );
                row_right -= u + c.px(2.0);
            }
            let row = RECT { left: x, top: y, right: row_right, bottom: y + lh };
            if contains(&row, app.mouse.0, app.mouse.1) {
                c.round(row, Some(t.hover), None, 4.0);
            }
            let ip = c.px(8.0);
            let label = if line.review == 0 { line.label.as_str() } else { model::REVIEW_LABELS[line.review - 1] };
            let font = if line.review == 0 { NORMAL_BOLD } else { NORMAL };
            let (lw, _) = c.measure(row.right - row.left, label, font, LINE);
            let lw = lw.min((row.right - row.left) * 2 / 3);
            c.text(
                rect(row.right - ip - lw, y, lw, lh),
                label,
                font,
                if line.review == 0 { t.text } else { t.muted },
                LINE | RTL,
            );
            c.text(
                rect(row.left + ip, y, row.right - row.left - lw - 3 * ip, lh),
                &line.location,
                NORMAL,
                t.text,
                LINE | RTL_LEFT,
            );
            app.hits.push((row, Action::OpenLine(i)));
            y += lh;
        }
        let caption = if app.has_log {
            "הסימונים נשמרים בקובץ שאפשר לפתוח ולערוך באקסל או בליברה אופיס"
        } else {
            "בחר תיקייה לשמירת הסימונים (אפשר לערוך אותם באקסל או בליברה אופיס)"
        };
        let (_, th) = c.measure(wdt, caption, SMALL, RTL | WRAP);
        c.text(rect(x, y + c.px(4.0), wdt, th), caption, SMALL, t.muted, RTL | WRAP);
        y += th + c.px(4.0);
    }
    y
}
