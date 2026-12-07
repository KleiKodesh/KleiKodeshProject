//! The main window's picture: the header, the month and the side panel (zmanim, daily learning),
//! and where each click lands. Hebrew, laid out right to left.

use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::{IntersectClipRect, RestoreDC, SaveDC};

use super::gfx::*;
use super::{Action, App, Menu, icons};
use crate::model;

pub const HEADER: f32 = 48.0;
pub const SIDE: f32 = 340.0;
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
    let t = app.theme;
    c.fill(rect(0, 0, w, h), t.bg);
    header(app, c, w);
    let top = c.px(HEADER);
    if app.compact() {
        compact(app, c, rect(0, top, w, h - top));
        tooltip(app, c, w, h);
        return;
    }
    let side = if app.settings.hide_side_panel { 0 } else { c.px(SIDE).min(w / 2) };
    if side > 0 {
        side_panel(app, c, rect(0, top, side, h - top));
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
        let start = area.top - app.side_scroll;
        let mut y = start;
        let pad = c.px(12.0);
        let line = mix(t.bg, t.border, 0.8);
        let mut opened = None;
        for row in app.week.clone() {
            // The seven days fill the window's height (no shorter than the pills need).
            let rh = ((area.bottom - area.top) / 7).max(c.px(72.0));
            let r = rect(area.left, y, area.right - area.left, rh);
            day_row(app, c, r, &row);
            // The pills, bottom left of the row's middle (after the Gregorian date).
            let ph = c.px(24.0);
            let mut x = r.left + c.px(14.0 + 78.0 + 14.0);
            for (i, label) in ["זמני היום", "לימוד יומי"].iter().enumerate() {
                let on = app.selected == row.date && app.open == Some(i);
                let (tw, _) = c.measure(1000, label, NORMAL_BOLD, LINE | RTL);
                let pr = rect(x, r.bottom - ph - c.px(8.0), tw + c.px(34.0), ph);
                let hover = contains(&pr, app.mouse.0, app.mouse.1);
                c.round(
                    pr,
                    Some(mix(
                        t.bg,
                        t.muted,
                        if on {
                            0.0
                        } else if hover {
                            0.2
                        } else {
                            0.12
                        },
                    )),
                    None,
                    4.0,
                );
                if on {
                    c.round(pr, Some(mix(t.bg, t.accent, 0.18)), None, 4.0);
                }
                let col = if on { t.accent } else { t.text };
                let chev = if on { &icons::CHEVRON_UP_20_REGULAR } else { &icons::CHEVRON_DOWN_20_REGULAR };
                c.icon(rect(pr.left + c.px(4.0), pr.top, c.px(16.0), ph), chev, col, 12.0);
                c.text(
                    rect(pr.left + c.px(20.0), pr.top, tw + c.px(10.0), ph),
                    label,
                    NORMAL_BOLD,
                    col,
                    LINE | DT_CENTER | RTL_LEFT,
                );
                app.hits.push((pr, Action::Expand(row.date, i)));
                x = pr.right + c.px(6.0);
            }
            y = r.bottom;
            if let Some(i) = app.open.filter(|_| app.selected == row.date) {
                let body_top = y;
                y = panel_body(app, c, area.left + pad, area.right - area.left - 2 * pad, y + pad, i) + pad;
                // The open part belongs to the day: its tint, its accent edge.
                c.fill(rect(area.right - c.px(3.0), body_top, c.px(3.0), y - body_top), t.accent);
                opened = Some((body_top - rh, y));
                c.fill(rect(area.left, y - 1, area.right - area.left, 1), line);
            }
        }
        app.side_content = y - start;
        // A day just opened: scroll so its row and what opened are in view (the row first).
        if std::mem::take(&mut app.reveal)
            && let Some((top, bottom)) = opened
        {
            let view = area.bottom - area.top;
            let (top, bottom) = (top - start, bottom - start);
            let mut s = app.side_scroll;
            if bottom - s > view {
                s = bottom - view;
            }
            s = s.min(top).max(0);
            if s != app.side_scroll {
                app.side_scroll = s;
                app.invalidate();
            }
        }
        for hit in app.hits[first_hit..].iter_mut() {
            hit.0.top = hit.0.top.max(area.top);
            hit.0.bottom = hit.0.bottom.min(area.bottom);
        }
        let _ = RestoreDC(c.dc, saved);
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
    c.fill(rect(0, 0, w, hh), t.bg);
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

const DOW: [&str; 7] = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];

/// A day's background: flat tints for the selected day, hover, holidays and Shabbat.
fn day_fill(t: &Theme, selected: bool, hover: bool, holiday: bool, shabbat: bool) -> Color {
    if selected {
        mix(t.bg, t.accent, if hover { 0.16 } else { 0.11 })
    } else if hover {
        t.hover
    } else if holiday {
        mix(t.bg, t.warning, 0.07)
    } else if shabbat {
        mix(t.bg, t.muted, 0.07)
    } else {
        t.bg
    }
}

/// The month: a flat grid, one hairline between days, Sunday on the right.
fn month(app: &mut App, c: &mut Canvas, area: RECT) {
    let t = app.theme;
    let head = c.px(28.0);
    let x0 = area.left;
    let width = area.right - area.left;
    let cw = width as f32 / 7.0;
    let top = area.top + head;
    let ch = (area.bottom - top) as f32 / 6.0;
    let col_x = |col: usize| x0 + (width as f32 - (col + 1) as f32 * cw).round() as i32;
    for (i, name) in DOW.iter().enumerate() {
        let r = rect(col_x(i), area.top, cw.round() as i32, head);
        c.text(r, name, LABEL_BOLD, if i == 6 { t.accent } else { t.muted }, LINE | DT_CENTER);
    }
    let line = mix(t.bg, t.border, 0.8);
    c.fill(rect(area.left, top - 1, width, 1), line);
    for i in 0..app.cells.len() {
        let cell = app.cells[i].clone();
        let (col, row) = (i % 7, i / 7);
        let left = col_x(col);
        let right = if col == 0 { area.right } else { col_x(col - 1) };
        let r = RECT {
            left,
            top: top + (row as f32 * ch).round() as i32,
            right,
            bottom: top + ((row + 1) as f32 * ch).round() as i32,
        };
        let today = cell.date == app.today;
        let selected = cell.date == app.selected;
        let hover = contains(&r, app.mouse.0, app.mouse.1);
        let fade = |col: Color| if cell.in_month { col } else { mix(col, t.bg, 0.55) };
        let shabbat = model::day_of_week(cell.date) == 6;
        c.fill(r, fade(day_fill(&t, selected, hover, !cell.holidays.is_empty(), shabbat)));
        // Hairlines: below and on the left of each day.
        c.fill(rect(r.left, r.bottom - 1, r.right - r.left, 1), line);
        if col != 6 {
            c.fill(rect(r.left, r.top, 1, r.bottom - r.top), line);
        }
        if selected {
            c.fill(rect(r.left, r.top, r.right - r.left, c.px(3.0)), t.accent);
        }
        unsafe {
            let saved = SaveDC(c.dc);
            IntersectClipRect(c.dc, r.left, r.top, r.right, r.bottom);
            let p = c.px(7.0);
            let inner = RECT { left: r.left + p, top: r.top + c.px(5.0), right: r.right - p, bottom: r.bottom - p };
            let num_h = c.px(26.0);
            let wdt = inner.right - inner.left;
            let num = cell.date.2.to_string();
            // Today: the number bold in the accent colour (as the app's widget).
            c.text(
                rect(inner.left, inner.top, wdt, num_h),
                &num,
                if today { DAY_BOLD } else { DAY },
                fade(if today { t.accent } else { t.text }),
                LINE | DT_RIGHT,
            );
            c.text(
                rect(inner.left, inner.top, wdt, num_h),
                &cell.hebrew,
                if today { LABEL_BOLD } else { Font(13, 400, false) },
                fade(if today { t.accent } else { t.muted }),
                LINE | RTL_LEFT,
            );
            let mut y = inner.top + num_h + c.px(2.0);
            let lines = cell
                .parasha
                .iter()
                .map(|p| (p.as_str(), t.accent))
                .chain(cell.holidays.iter().map(|h| (h.as_str(), t.warning)));
            for (text, color) in lines {
                let (_, th) = c.measure(wdt, text, EVENT, RTL | WRAP);
                c.text(rect(inner.left, y, wdt, th), text, EVENT, fade(color), RTL | WRAP);
                y += th;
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
    let n = rows.len().max(1) as f32;
    let rh = (area.bottom - area.top) as f32 / n;
    for (i, row) in rows.iter().enumerate() {
        let r = RECT {
            left: area.left,
            top: area.top + (i as f32 * rh).round() as i32,
            right: area.right,
            bottom: area.top + ((i + 1) as f32 * rh).round() as i32,
        };
        day_row(app, c, r, row);
    }
}

/// One day of the week view in `r`.
fn day_row(app: &mut App, c: &mut Canvas, r: RECT, row: &model::WeekRow) {
    let t = app.theme;
    let line = mix(t.bg, t.border, 0.8);
    let today = row.date == app.today;
    let selected = row.date == app.selected;
    let hover = contains(&r, app.mouse.0, app.mouse.1);
    let shabbat = model::day_of_week(row.date) == 6;
    c.fill(r, day_fill(&t, selected, hover, !row.holidays.is_empty(), shabbat));
    c.fill(rect(r.left, r.bottom - 1, r.right - r.left, 1), line);
    if selected {
        c.fill(rect(r.right - c.px(3.0), r.top, c.px(3.0), r.bottom - r.top), t.accent);
    }
    unsafe {
        let saved = SaveDC(c.dc);
        IntersectClipRect(c.dc, r.left, r.top, r.right, r.bottom);
        let p = c.px(14.0);
        let date_w = c.px(78.0);
        // DayRow.vue: the Hebrew number accented on Shabbat (not today); the Gregorian on today or Shabbat.
        let accent_day = shabbat && !today;
        // Hebrew date (right): the day's name over its letters.
        let hr = rect(r.right - p - date_w, r.top, date_w, r.bottom - r.top);
        let mid = (r.top + r.bottom) / 2;
        c.text(rect(hr.left, mid - c.px(30.0), date_w, c.px(20.0)), row.day_name, LABEL, t.muted, LINE | RTL);
        c.text(
            rect(hr.left, mid - c.px(12.0), date_w, c.px(34.0)),
            &row.hebrew,
            Font(24, if today { 700 } else { 400 }, false),
            if accent_day { t.accent } else { t.text },
            LINE | RTL,
        );
        // Gregorian date (left).
        let gr = rect(r.left + p, r.top, date_w, r.bottom - r.top);
        c.text(
            rect(gr.left, mid - c.px(30.0), date_w, c.px(20.0)),
            DOW[model::day_of_week(row.date)],
            LABEL,
            t.muted,
            LINE,
        );
        c.text(
            rect(gr.left, mid - c.px(12.0), date_w, c.px(34.0)),
            &row.date.2.to_string(),
            Font(24, if today { 700 } else { 300 }, false),
            if today || shabbat { t.accent } else { t.text },
            LINE,
        );
        // The middle: chips, then the extras.
        let cx = gr.right + p;
        let cw = hr.left - p - cx;
        let mut y = r.top + c.px(10.0);
        let chips: Vec<(&str, Color)> = row
            .parasha
            .iter()
            .map(|s| (s.as_str(), t.accent))
            .chain(row.holidays.iter().map(|s| (s.as_str(), t.warning)))
            .chain(row.chanukah.iter().map(|s| (s.as_str(), t.warning)))
            .collect();
        let mut x = cx + cw;
        let chip_h = c.px(24.0);
        for (text, color) in chips {
            let (tw, _) = c.measure(1000, text, NORMAL_BOLD, LINE | RTL);
            let w = (tw + c.px(18.0)).min(cw);
            if x - w < cx && x != cx + cw {
                x = cx + cw;
                y += chip_h + c.px(4.0);
            }
            let chip = rect(x - w, y, w, chip_h);
            c.round(chip, Some(mix(t.bg, color, 0.13)), None, 4.0);
            c.text(chip, text, NORMAL_BOLD, color, LINE | DT_CENTER | RTL_LEFT);
            x -= w + c.px(6.0);
        }
        if x != cx + cw {
            y += chip_h + c.px(6.0);
        }
        let mut x = cx + cw;
        let eh = c.px(20.0);
        for e in &row.extras {
            let text = with_sign(&e.text, e.sign);
            let font = if e.strong { NORMAL_BOLD } else { NORMAL };
            let (tw, _) = c.measure(1000, &text, font, LINE | RTL);
            if x - tw < cx && x != cx + cw {
                x = cx + cw;
                y += eh;
            }
            let color = if e.strong { t.accent } else { t.muted };
            c.text(rect(x - tw, y, tw, eh), &text, font, color, LINE | RTL);
            x -= tw + c.px(18.0);
        }
        let _ = RestoreDC(c.dc, saved);
    }
    app.hits.push((r, Action::Pick(row.date)));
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
            let text = with_sign(&e.text, e.sign);
            let font = if e.strong { NORMAL_BOLD } else { NORMAL };
            let (_, th) = c.measure(wdt, &text, font, RTL | WRAP);
            c.text(rect(x, y, wdt, th), &text, font, if e.strong { t.accent } else { t.muted }, RTL | WRAP);
            y += th + c.px(2.0);
        }
        let row_h = c.px(20.0);
        // Special lines (erev Pesach, a fast, kiddush levana) above the day's.
        for (label, time, sign) in app.specials.clone() {
            let (tw, _) = c.measure(wdt, &time, NORMAL, LINE);
            c.text(rect(x, y, tw + 1, row_h), &time, NORMAL, t.warning, LINE);
            if !sign.is_empty() {
                c.text(
                    rect(x + tw + c.px(1.0), y, c.px(10.0), row_h / 2 + c.px(3.0)),
                    sign,
                    Font(10, 600, false),
                    if sign == "+" { t.earlier } else { t.later },
                    LINE,
                );
            }
            c.text(rect(x + tw + c.px(16.0), y, wdt - tw - c.px(16.0), row_h), label, NORMAL, t.warning, LINE | RTL);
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
                    z.sign,
                    Font(10, 600, false),
                    if z.sign == "+" { t.earlier } else { t.later },
                    LINE,
                );
            }
            c.text(rect(x + tw + c.px(16.0), y, wdt - tw - c.px(16.0), row_h), &z.label, font, color, LINE | RTL);
            y += row_h;
        }
        let disclaimer = kleikodesh_zmanim::DISCLAIMER.1;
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
            let label = if line.review == 0 { line.label } else { model::REVIEW_LABELS[line.review - 1] };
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
