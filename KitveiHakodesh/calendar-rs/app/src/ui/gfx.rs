//! Drawing with GDI: colours, fonts, rectangles and right-to-left text (DrawTextW).

use std::collections::HashMap;

use windows::Win32::Foundation::{COLORREF, RECT};
use windows::Win32::Graphics::Gdi::{
    CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, CreateFontW, CreatePen, CreateSolidBrush, DEFAULT_CHARSET, DEFAULT_PITCH,
    DRAW_TEXT_FORMAT, DT_CALCRECT, DT_END_ELLIPSIS, DT_NOPREFIX, DT_RIGHT, DT_RTLREADING, DT_SINGLELINE, DT_VCENTER,
    DT_WORDBREAK, DeleteObject, DrawTextW, FF_DONTCARE, FillRect, GetStockObject, HDC, HFONT, HGDIOBJ, NULL_BRUSH,
    OUT_DEFAULT_PRECIS, PS_SOLID, RoundRect, SelectObject, SetBkMode, SetTextColor, TRANSPARENT,
};

/// 0x00BBGGRR, as GDI takes it.
pub type Color = u32;

pub const fn rgb(r: u8, g: u8, b: u8) -> Color {
    r as u32 | (g as u32) << 8 | (b as u32) << 16
}

/// `a` with `t` (0..1) of `b` mixed in: the stand-in for transparency over a known background.
pub fn mix(a: Color, b: Color, t: f32) -> Color {
    let ch = |c: Color, s: u32| ((c >> s) & 0xff) as f32;
    let m = |s: u32| ((ch(a, s) * (1.0 - t) + ch(b, s) * t).round() as u32) << s;
    m(0) | m(8) | m(16)
}

#[derive(Clone, Copy)]
pub struct Theme {
    pub dark: bool,
    pub bg: Color,
    pub panel: Color,
    pub border: Color,
    pub text: Color,
    pub muted: Color,
    pub accent: Color,
    pub warning: Color,
    pub danger: Color,
    pub hover: Color,
    pub earlier: Color,
    pub later: Color,
}

pub fn theme(dark: bool) -> Theme {
    if dark {
        Theme {
            dark,
            bg: rgb(0x20, 0x20, 0x20),
            panel: rgb(0x27, 0x27, 0x27),
            border: rgb(0x3a, 0x3a, 0x3a),
            text: rgb(0xf3, 0xf3, 0xf3),
            muted: rgb(0xa0, 0xa0, 0xa0),
            accent: rgb(0xa5, 0x7b, 0xff),
            warning: rgb(0xff, 0xb4, 0x54),
            danger: rgb(0xff, 0x99, 0xa4),
            hover: rgb(0x33, 0x33, 0x33),
            earlier: rgb(0x6c, 0xcb, 0x5f),
            later: rgb(0xff, 0x99, 0xa4),
        }
    } else {
        Theme {
            dark,
            bg: rgb(0xff, 0xff, 0xff),
            panel: rgb(0xf7, 0xf7, 0xf7),
            border: rgb(0xe0, 0xe0, 0xe0),
            text: rgb(0x1b, 0x1b, 0x1b),
            muted: rgb(0x61, 0x61, 0x61),
            accent: rgb(0x73, 0x33, 0xff),
            warning: rgb(0xb3, 0x5c, 0x00),
            danger: rgb(0xc4, 0x2b, 0x1c),
            hover: rgb(0xec, 0xec, 0xec),
            earlier: rgb(0x10, 0x7c, 0x10),
            later: rgb(0xc4, 0x2b, 0x1c),
        }
    }
}

/// A font: logical pixel size, weight, the icon font or Segoe UI.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Font(pub i32, pub i32, pub bool);

pub const SMALL: Font = Font(11, 400, false);
pub const TINY: Font = Font(10, 400, false);
pub const NORMAL: Font = Font(13, 400, false);
pub const NORMAL_BOLD: Font = Font(13, 600, false);
pub const LABEL: Font = Font(12, 400, false);
pub const LABEL_BOLD: Font = Font(12, 700, false);
pub const TITLE: Font = Font(18, 600, false);
pub const SECTION: Font = Font(14, 700, false);
pub const DAY: Font = Font(18, 300, false);
pub const DAY_BOLD: Font = Font(18, 700, false);
pub const EVENT: Font = Font(11, 600, false);
pub const ICON: Font = Font(14, 400, true);

#[derive(Default)]
pub struct Fonts {
    scale: f32,
    map: HashMap<Font, HFONT>,
}

impl Fonts {
    pub fn get(&mut self, f: Font, scale: f32) -> HFONT {
        if scale != self.scale {
            self.clear();
            self.scale = scale;
        }
        *self.map.entry(f).or_insert_with(|| {
            let face = if f.2 { windows::core::w!("Segoe MDL2 Assets") } else { windows::core::w!("Segoe UI") };
            unsafe {
                CreateFontW(
                    -((f.0 as f32 * scale).round() as i32),
                    0,
                    0,
                    0,
                    f.1,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET.0 as u32,
                    OUT_DEFAULT_PRECIS.0 as u32,
                    CLIP_DEFAULT_PRECIS.0 as u32,
                    CLEARTYPE_QUALITY.0 as u32,
                    (DEFAULT_PITCH.0 | FF_DONTCARE.0) as u32,
                    face,
                )
            }
        })
    }

    pub fn clear(&mut self) {
        for (_, f) in self.map.drain() {
            unsafe {
                let _ = DeleteObject(f);
            }
        }
    }
}

pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

pub fn rect(x: i32, y: i32, w: i32, h: i32) -> RECT {
    RECT { left: x, top: y, right: x + w, bottom: y + h }
}

pub fn contains(r: &RECT, x: i32, y: i32) -> bool {
    x >= r.left && x < r.right && y >= r.top && y < r.bottom
}

/// Text alignment: right-to-left reading, right aligned (Hebrew); or left (times, numbers).
pub const RTL: DRAW_TEXT_FORMAT = DRAW_TEXT_FORMAT(DT_RTLREADING.0 | DT_RIGHT.0);
/// Hebrew at the left edge.
pub const RTL_LEFT: DRAW_TEXT_FORMAT = DT_RTLREADING;
pub const LINE: DRAW_TEXT_FORMAT = DRAW_TEXT_FORMAT(DT_SINGLELINE.0 | DT_VCENTER.0 | DT_END_ELLIPSIS.0);
pub const WRAP: DRAW_TEXT_FORMAT = DT_WORDBREAK;

pub struct Canvas<'a> {
    pub dc: HDC,
    pub s: f32,
    pub fonts: &'a mut Fonts,
}

impl Canvas<'_> {
    /// Logical pixels to device pixels.
    pub fn px(&self, v: f32) -> i32 {
        (v * self.s).round() as i32
    }

    pub fn fill(&self, r: RECT, c: Color) {
        unsafe {
            let b = CreateSolidBrush(COLORREF(c));
            FillRect(self.dc, &r, b);
            let _ = DeleteObject(b);
        }
    }

    /// A rounded rectangle: filled (None = hollow) with a border (None = none).
    pub fn round(&self, r: RECT, fill: Option<Color>, border: Option<(Color, i32)>, radius: f32) {
        unsafe {
            let brush = fill.map(|c| CreateSolidBrush(COLORREF(c)));
            let pen =
                CreatePen(PS_SOLID, border.map_or(0, |b| b.1), COLORREF(border.map_or(fill.unwrap_or(0), |b| b.0)));
            let old_b = SelectObject(self.dc, brush.map_or(GetStockObject(NULL_BRUSH), HGDIOBJ::from));
            let old_p = SelectObject(self.dc, pen);
            let d = self.px(radius * 2.0);
            let _ = RoundRect(self.dc, r.left, r.top, r.right, r.bottom, d, d);
            SelectObject(self.dc, old_b);
            SelectObject(self.dc, old_p);
            let _ = DeleteObject(pen);
            if let Some(b) = brush {
                let _ = DeleteObject(b);
            }
        }
    }

    pub fn text(&mut self, r: RECT, s: &str, font: Font, color: Color, flags: DRAW_TEXT_FORMAT) {
        if s.is_empty() {
            return;
        }
        unsafe {
            let f = self.fonts.get(font, self.s);
            let old = SelectObject(self.dc, f);
            SetBkMode(self.dc, TRANSPARENT);
            SetTextColor(self.dc, COLORREF(color));
            let mut r = r;
            DrawTextW(self.dc, &mut wide(s), &mut r, flags | DT_NOPREFIX);
            SelectObject(self.dc, old);
        }
    }

    /// The size the text takes (wrapped to `width` with WRAP).
    pub fn measure(&mut self, width: i32, s: &str, font: Font, flags: DRAW_TEXT_FORMAT) -> (i32, i32) {
        if s.is_empty() {
            return (0, 0);
        }
        unsafe {
            let f = self.fonts.get(font, self.s);
            let old = SelectObject(self.dc, f);
            let mut r = rect(0, 0, width, 0);
            DrawTextW(self.dc, &mut wide(s), &mut r, flags | DT_CALCRECT | DT_NOPREFIX);
            SelectObject(self.dc, old);
            (r.right - r.left, r.bottom - r.top)
        }
    }
}
