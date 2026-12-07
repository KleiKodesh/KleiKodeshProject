//! The main window's picture: the header, the month and the side panel (zmanim, daily learning),
//! and where each click lands. Hebrew, laid out right to left.

use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::{IntersectClipRect, RestoreDC, SaveDC};

use super::gfx::*;
use super::{Action, App};
use crate::model;

pub const HEADER: f32 = 48.0;
pub const SIDE: f32 = 340.0;

/// A Segoe icon button; returns its rectangle (added to the click targets).
fn icon_button(app: &mut App, c: &mut Canvas, r: RECT, icon: &str, on: bool, tint: Color, action: Action) {
    let t = app.theme;
    let hover = contains(&r, app.mouse.0, app.mouse.1);
    if hover || on {
        c.round(r, hover.then_some(t.hover), on.then_some((t.border, 1)), 4.0);
    }
    c.text(r, icon, ICON, if on { t.text } else { tint }, LINE | windows::Win32::Graphics::Gdi::DT_CENTER);
    app.hits.push((r, action));
}

pub fn paint(app: &mut App, c: &mut Canvas, w: i32, h: i32) {
    app.hits.clear();
    let t = app.theme;
    c.fill(rect(0, 0, w, h), t.bg);
    header(app, c, w);
    let top = c.px(HEADER);
    let side = if app.settings.hide_side_panel { 0 } else { c.px(SIDE).min(w / 2) };
    if side > 0 {
        side_panel(app, c, rect(0, top, side, h - top));
    }
    month(app, c, rect(side, top, w - side, h - top));
}

fn header(app: &mut App, c: &mut Canvas, w: i32) {
    let t = app.theme;
    let hh = c.px(HEADER);
    c.fill(rect(0, 0, w, hh), t.panel);
    c.fill(rect(0, hh - 1, w, 1), t.border);
    let pad = c.px(16.0);
    let label_w = w / 3;
    let greg = model::greg_label(app.month.0, app.month.1);
    c.text(rect(pad, 0, label_w, hh), &greg, TITLE, t.text, LINE);
    let heb = model::hebrew_label(app.month.0, app.month.1);
    c.text(rect(w - pad - label_w, 0, label_w, hh), &heb, TITLE, t.text, LINE | RTL);

    // Physical left to right (the reverse of the app's right-to-left order).
    let dark = app.theme.dark;
    let panel = !app.settings.hide_side_panel;
    let buttons: [(Option<&str>, bool, Action); 8] = [
        (Some("\u{E8A7}"), false, Action::OpenApp),
        (Some(if dark { "\u{E706}" } else { "\u{E708}" }), false, Action::ToggleTheme),
        (Some("\u{E90C}"), panel, Action::TogglePanel),
        (Some("\u{EA8F}"), false, Action::Reminders),
        (Some("\u{E80F}"), false, Action::Today),
        (None, false, Action::Today),
        (Some("\u{E76C}"), false, Action::Prev),
        (Some("\u{E76B}"), false, Action::Next),
    ];
    let b = c.px(28.0);
    let gap = c.px(2.0);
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
                c.fill(rect(x + sep / 2, y + c.px(5.0), 1, b - c.px(10.0)), t.border);
                x += sep;
            }
        }
    }
}

const DOW: [&str; 7] = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];

fn month(app: &mut App, c: &mut Canvas, area: RECT) {
    let t = app.theme;
    let m = c.px(4.0);
    let head = c.px(24.0);
    let x0 = area.left + m;
    let width = area.right - area.left - 2 * m;
    let cw = width as f32 / 7.0;
    let ch = (area.bottom - area.top - head - 2 * m) as f32 / 6.0;
    // Sunday on the right.
    let col_x = |col: usize| x0 + (width as f32 - (col + 1) as f32 * cw).round() as i32;
    for (i, name) in DOW.iter().enumerate() {
        let r = rect(col_x(i), area.top + m, cw.round() as i32, head);
        c.text(
            r,
            name,
            LABEL_BOLD,
            if i == 6 { t.accent } else { t.muted },
            LINE | windows::Win32::Graphics::Gdi::DT_CENTER,
        );
    }
    let g = c.px(2.0);
    for i in 0..app.cells.len() {
        let cell = app.cells[i].clone();
        let (col, row) = (i % 7, i / 7);
        let r = RECT {
            left: col_x(col) + g,
            top: area.top + m + head + (row as f32 * ch).round() as i32 + g,
            right: col_x(col) + cw.round() as i32 - g,
            bottom: area.top + m + head + ((row + 1) as f32 * ch).round() as i32 - g,
        };
        let today = cell.date == app.today;
        let selected = cell.date == app.selected;
        let hover = contains(&r, app.mouse.0, app.mouse.1);
        // Days outside the month are faded (mixed toward the background).
        let fade = |col: Color| if cell.in_month { col } else { mix(col, t.bg, 0.55) };
        let bg = if selected {
            mix(t.bg, t.accent, 0.10)
        } else if hover {
            t.hover
        } else if !cell.holidays.is_empty() {
            mix(t.bg, t.warning, 0.06)
        } else if model::day_of_week(cell.date) == 6 {
            mix(t.bg, t.muted, 0.06)
        } else {
            t.bg
        };
        let border = if selected {
            (t.accent, c.px(2.0))
        } else if today {
            (mix(t.bg, t.accent, 0.55), c.px(2.0))
        } else {
            (mix(t.bg, t.border, 0.6), 1)
        };
        c.round(r, Some(fade(bg)), Some((fade(border.0), border.1)), 3.0);
        unsafe {
            let saved = SaveDC(c.dc);
            IntersectClipRect(c.dc, r.left, r.top, r.right, r.bottom);
            let p = c.px(5.0);
            let inner = RECT { left: r.left + p, top: r.top + c.px(2.0), right: r.right - p, bottom: r.bottom - p };
            let num_h = c.px(24.0);
            let greg_color = if today { t.accent } else { t.text };
            c.text(
                rect(inner.left, inner.top, inner.right - inner.left, num_h),
                &cell.date.2.to_string(),
                if today { DAY_BOLD } else { DAY },
                fade(greg_color),
                LINE | windows::Win32::Graphics::Gdi::DT_RIGHT,
            );
            c.text(
                rect(inner.left, inner.top, inner.right - inner.left, num_h),
                &cell.hebrew,
                if today { LABEL_BOLD } else { Font(13, 400, false) },
                fade(if today { t.accent } else { t.muted }),
                LINE | RTL_LEFT,
            );
            let mut y = inner.top + num_h;
            let wdt = inner.right - inner.left;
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

fn side_panel(app: &mut App, c: &mut Canvas, area: RECT) {
    let t = app.theme;
    c.fill(area, t.bg);
    c.fill(rect(area.right - 1, area.top, 1, area.bottom - area.top), t.border);
    unsafe {
        let saved = SaveDC(c.dc);
        IntersectClipRect(c.dc, area.left, area.top, area.right - 1, area.bottom);
        let pad = c.px(12.0);
        let x = area.left + pad;
        let wdt = area.right - area.left - 2 * pad;
        let start = area.top + pad - app.side_scroll;
        let mut y = start;
        let first_hit = app.hits.len();

        // Zmanim
        let b = c.px(28.0);
        icon_button(app, c, rect(x, y, b, b), "\u{E713}", false, t.muted, Action::Settings);
        let path = app.place_path.clone();
        c.text(rect(x + b + c.px(6.0), y, wdt - b - c.px(6.0), b), &path, LABEL_BOLD, t.text, LINE | RTL);
        y += b;
        let title = app.day_title.clone();
        let (_, th) = c.measure(wdt, &title, LABEL, RTL | WRAP);
        c.text(rect(x, y, wdt, th), &title, LABEL, t.muted, RTL | WRAP);
        y += th + c.px(4.0);
        let row_h = c.px(20.0);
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
        y += th + c.px(14.0);
        c.fill(rect(x, y, wdt, 1), t.border);
        y += c.px(14.0);

        // Daily learning
        let mut bx = x;
        if app.has_log {
            icon_button(app, c, rect(bx, y, b, b), "\u{E8A5}", false, t.muted, Action::OpenLog);
            bx += b + c.px(2.0);
            icon_button(app, c, rect(bx, y, b, b), "\u{E838}", false, t.muted, Action::ShowLog);
            bx += b + c.px(2.0);
        }
        icon_button(app, c, rect(bx, y, b, b), "\u{E8DE}", false, t.muted, Action::ChooseFolder);
        bx += b + c.px(2.0);
        let reviews = app.settings.show_reviews;
        icon_button(app, c, rect(bx, y, b, b), "\u{E8EE}", reviews, t.muted, Action::ToggleReviews);
        bx += b + c.px(2.0);
        c.text(rect(bx, y, x + wdt - bx, b), "לימוד יומי", SECTION, t.text, LINE | RTL);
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
                if times > 0 { "\u{EC61}" } else { "\u{EA3A}" },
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
                    "\u{E738}",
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
        y += th + c.px(4.0) + pad;
        app.side_content = y - start + pad;
        // Targets scrolled out of the panel cannot be clicked.
        for hit in app.hits[first_hit..].iter_mut() {
            hit.0.top = hit.0.top.max(area.top);
            hit.0.bottom = hit.0.bottom.min(area.bottom);
        }
        let _ = RestoreDC(c.dc, saved);
    }
}
