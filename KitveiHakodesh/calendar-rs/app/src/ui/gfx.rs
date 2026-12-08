//! Drawing with GDI: colours, fonts, rectangles and right-to-left text (DrawTextW).

use std::collections::HashMap;

use windows::Win32::Foundation::{COLORREF, RECT};
use windows::Win32::Graphics::Gdi::{
    CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, CreateFontW, CreatePen, CreateSolidBrush, DEFAULT_CHARSET, DEFAULT_PITCH,
    DRAW_TEXT_FORMAT, DT_CALCRECT, DT_END_ELLIPSIS, DT_NOPREFIX, DT_RIGHT, DT_RTLREADING, DT_SINGLELINE, DT_VCENTER,
    DT_WORDBREAK, DeleteObject, DrawTextW, FF_DONTCARE, FillRect, GetStockObject, HDC, HFONT, HGDIOBJ, NULL_BRUSH,
    OUT_DEFAULT_PRECIS, PS_SOLID, RectVisible, RoundRect, SelectObject, SetBkMode, SetTextColor, TRANSPARENT,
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
pub const TITLE: Font = Font(15, 700, false);
pub const SECTION: Font = Font(14, 700, false);

/// The text face: Segoe UI, else the first installed of Tahoma, Arial, Microsoft Sans Serif (all
/// with Hebrew), else whatever Windows maps to its default; chosen once.
pub fn ui_face() -> windows::core::PCWSTR {
    use windows::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, GetTextFaceW, SelectObject};
    static FACE: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    const FACES: [windows::core::PCWSTR; 4] = [
        windows::core::w!("Segoe UI"),
        windows::core::w!("Tahoma"),
        windows::core::w!("Arial"),
        windows::core::w!("Microsoft Sans Serif"),
    ];
    let i = *FACE.get_or_init(|| unsafe {
        let dc = CreateCompatibleDC(None);
        let found = FACES.iter().position(|face| {
            let f = CreateFontW(
                -12,
                0,
                0,
                0,
                400,
                0,
                0,
                0,
                DEFAULT_CHARSET.0 as u32,
                OUT_DEFAULT_PRECIS.0 as u32,
                CLIP_DEFAULT_PRECIS.0 as u32,
                CLEARTYPE_QUALITY.0 as u32,
                (DEFAULT_PITCH.0 | FF_DONTCARE.0) as u32,
                *face,
            );
            let old = SelectObject(dc, f);
            let mut buf = [0u16; 64];
            let n = GetTextFaceW(dc, Some(&mut buf)).max(1) as usize - 1;
            SelectObject(dc, old);
            let _ = DeleteObject(f);
            // Windows substitutes a missing face: the name it chose tells.
            String::from_utf16_lossy(&buf[..n]).eq_ignore_ascii_case(&face.to_string().unwrap_or_default())
        });
        let _ = DeleteDC(dc);
        found.unwrap_or(0)
    });
    FACES[i]
}

/// The fonts made so far, by font and scale. Kept across scales: a resize steps through a few
/// scales and back, and a dialog's controls hold their font while the main window repaints at
/// another scale (clearing on a scale change deleted fonts still in use).
/// A measurement's key: text, font, scale, width, flags.
type SizeKey = (String, Font, u32, i32, u32);

#[derive(Default)]
pub struct Fonts {
    map: HashMap<(Font, u32), HFONT>,
    /// Measured text (text, font, scale, width, flags): shaping Hebrew is a paint's main cost,
    /// and the same labels are measured at every paint.
    sizes: HashMap<SizeKey, (i32, i32)>,
}

impl Fonts {
    pub fn get(&mut self, f: Font, scale: f32) -> HFONT {
        *self.map.entry((f, scale.to_bits())).or_insert_with(|| {
            let face = if f.2 { windows::core::w!("Segoe MDL2 Assets") } else { ui_face() };
            unsafe {
                CreateFontW(
                    // Never under 10 device pixels: tiny labels stay readable in a small window.
                    -((f.0 as f32 * scale).round().max(10.0) as i32),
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

    pub fn len(&self) -> usize {
        self.map.len()
    }
}

/// A dropped cache deletes its fonts (a dialog's owner-drawn rows make one per draw).
impl Drop for Fonts {
    fn drop(&mut self) {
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
            // Outside the clip (scrolled away, or past a cell): nothing to draw.
            if !RectVisible(self.dc, &r).as_bool() {
                return;
            }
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
        let key = (s.to_string(), font, self.s.to_bits(), width, flags.0);
        if let Some(size) = self.fonts.sizes.get(&key) {
            return *size;
        }
        let size = unsafe {
            let f = self.fonts.get(font, self.s);
            let old = SelectObject(self.dc, f);
            let mut r = rect(0, 0, width, 0);
            DrawTextW(self.dc, &mut wide(s), &mut r, flags | DT_CALCRECT | DT_NOPREFIX);
            SelectObject(self.dc, old);
            (r.right - r.left, r.bottom - r.top)
        };
        if self.fonts.sizes.len() > 20_000 {
            self.fonts.sizes.clear();
        }
        self.fonts.sizes.insert(key, size);
        size
    }
}

// ── Icons: SVG paths drawn smooth (4×4 samples a pixel), cached per size and colour ──────────

/// How a path is filled: the button's colour, or the logo's gradient (from the bottom-right
/// corner, `from`, to the top-left, `to`) at an opacity.
#[derive(Clone, Copy)]
pub enum Paint {
    Current,
    Gradient { from: Color, to: Color, opacity: f32 },
}

pub struct Path {
    pub d: &'static str,
    pub evenodd: bool,
    pub paint: Paint,
}

/// An icon: square, `view` units a side (its SVG viewBox).
pub struct Icon {
    pub view: f32,
    pub paths: &'static [Path],
}

/// An SVG path as polygons (curves and arcs flattened).
fn flatten(d: &str) -> Vec<Vec<(f32, f32)>> {
    let b = d.as_bytes();
    let mut i = 0;
    let skip = |i: &mut usize| {
        while *i < b.len() && (b[*i] == b' ' || b[*i] == b',' || b[*i] == b'\n' || b[*i] == b'\t') {
            *i += 1;
        }
    };
    let num = |i: &mut usize| -> Option<f32> {
        skip(i);
        let start = *i;
        if *i < b.len() && (b[*i] == b'-' || b[*i] == b'+') {
            *i += 1;
        }
        let mut dot = false;
        while *i < b.len() && (b[*i].is_ascii_digit() || (b[*i] == b'.' && !dot)) {
            dot |= b[*i] == b'.';
            *i += 1;
        }
        if *i < b.len() && (b[*i] == b'e' || b[*i] == b'E') {
            *i += 1;
            if *i < b.len() && (b[*i] == b'-' || b[*i] == b'+') {
                *i += 1;
            }
            while *i < b.len() && b[*i].is_ascii_digit() {
                *i += 1;
            }
        }
        d[start..*i].parse().ok()
    };
    let flag = |i: &mut usize| -> Option<bool> {
        skip(i);
        let f = *b.get(*i)?;
        *i += 1;
        Some(f == b'1')
    };
    let mut polys: Vec<Vec<(f32, f32)>> = Vec::new();
    let mut cur: Vec<(f32, f32)> = Vec::new();
    let (mut x, mut y, mut sx, mut sy) = (0f32, 0f32, 0f32, 0f32);
    let mut last_ctrl: Option<(f32, f32)> = None;
    let mut cmd = b'M';
    loop {
        skip(&mut i);
        if i >= b.len() {
            break;
        }
        if b[i].is_ascii_alphabetic() {
            cmd = b[i];
            i += 1;
        } else if cmd == b'M' {
            cmd = b'L';
        } else if cmd == b'm' {
            cmd = b'l';
        }
        let rel = cmd.is_ascii_lowercase();
        let (ox, oy) = if rel { (x, y) } else { (0.0, 0.0) };
        let cubic = |cur: &mut Vec<(f32, f32)>, p0: (f32, f32), c1: (f32, f32), c2: (f32, f32), p: (f32, f32)| {
            for k in 1..=12 {
                let t = k as f32 / 12.0;
                let m = 1.0 - t;
                let a = m * m * m;
                let bb = 3.0 * m * m * t;
                let c = 3.0 * m * t * t;
                let e = t * t * t;
                cur.push((a * p0.0 + bb * c1.0 + c * c2.0 + e * p.0, a * p0.1 + bb * c1.1 + c * c2.1 + e * p.1));
            }
        };
        let mut ctrl = None;
        match cmd.to_ascii_uppercase() {
            b'M' => {
                let (Some(a), Some(c)) = (num(&mut i), num(&mut i)) else { break };
                if cur.len() > 1 {
                    polys.push(std::mem::take(&mut cur));
                }
                cur.clear();
                x = ox + a;
                y = oy + c;
                sx = x;
                sy = y;
                cur.push((x, y));
            }
            b'L' => {
                let (Some(a), Some(c)) = (num(&mut i), num(&mut i)) else { break };
                x = ox + a;
                y = oy + c;
                cur.push((x, y));
            }
            b'H' => {
                let Some(a) = num(&mut i) else { break };
                x = ox + a;
                cur.push((x, y));
            }
            b'V' => {
                let Some(a) = num(&mut i) else { break };
                y = oy + a;
                cur.push((x, y));
            }
            b'C' | b'S' => {
                let c1 = if cmd.eq_ignore_ascii_case(&b'C') {
                    let (Some(a), Some(c)) = (num(&mut i), num(&mut i)) else { break };
                    (ox + a, oy + c)
                } else {
                    last_ctrl.map_or((x, y), |(cx, cy)| (2.0 * x - cx, 2.0 * y - cy))
                };
                let (Some(a), Some(c), Some(e), Some(f)) = (num(&mut i), num(&mut i), num(&mut i), num(&mut i)) else {
                    break;
                };
                let c2 = (ox + a, oy + c);
                let p = (ox + e, oy + f);
                cubic(&mut cur, (x, y), c1, c2, p);
                (x, y) = p;
                ctrl = Some(c2);
            }
            b'Q' | b'T' => {
                let q = if cmd.eq_ignore_ascii_case(&b'Q') {
                    let (Some(a), Some(c)) = (num(&mut i), num(&mut i)) else { break };
                    (ox + a, oy + c)
                } else {
                    last_ctrl.map_or((x, y), |(cx, cy)| (2.0 * x - cx, 2.0 * y - cy))
                };
                let (Some(e), Some(f)) = (num(&mut i), num(&mut i)) else { break };
                let p = (ox + e, oy + f);
                let c1 = (x + 2.0 / 3.0 * (q.0 - x), y + 2.0 / 3.0 * (q.1 - y));
                let c2 = (p.0 + 2.0 / 3.0 * (q.0 - p.0), p.1 + 2.0 / 3.0 * (q.1 - p.1));
                cubic(&mut cur, (x, y), c1, c2, p);
                (x, y) = p;
                ctrl = Some(q);
            }
            b'A' => {
                let (Some(rx), Some(ry), Some(rot)) = (num(&mut i), num(&mut i), num(&mut i)) else { break };
                let (Some(large), Some(sweep)) = (flag(&mut i), flag(&mut i)) else { break };
                let (Some(e), Some(f)) = (num(&mut i), num(&mut i)) else { break };
                let p = (ox + e, oy + f);
                arc(&mut cur, (x, y), rx, ry, rot, large, sweep, p);
                (x, y) = p;
            }
            b'Z' => {
                if cur.len() > 1 {
                    polys.push(std::mem::take(&mut cur));
                }
                x = sx;
                y = sy;
                cur.push((x, y));
            }
            _ => break,
        }
        last_ctrl = ctrl;
    }
    if cur.len() > 1 {
        polys.push(cur);
    }
    polys
}

/// An SVG arc (endpoint form) as points, by its centre (SVG 1.1 implementation notes F.6).
#[allow(clippy::too_many_arguments)]
fn arc(out: &mut Vec<(f32, f32)>, p0: (f32, f32), rx: f32, ry: f32, rot: f32, large: bool, sweep: bool, p: (f32, f32)) {
    let (mut rx, mut ry) = (rx.abs(), ry.abs());
    if rx == 0.0 || ry == 0.0 || p0 == p {
        out.push(p);
        return;
    }
    let phi = rot.to_radians();
    let (s, c) = phi.sin_cos();
    let dx = (p0.0 - p.0) / 2.0;
    let dy = (p0.1 - p.1) / 2.0;
    let x1 = c * dx + s * dy;
    let y1 = -s * dx + c * dy;
    let l = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry);
    if l > 1.0 {
        rx *= l.sqrt();
        ry *= l.sqrt();
    }
    let num = (rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1).max(0.0);
    let den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    let mut k = (num / den).sqrt();
    if large == sweep {
        k = -k;
    }
    let cx1 = k * rx * y1 / ry;
    let cy1 = -k * ry * x1 / rx;
    let cx = c * cx1 - s * cy1 + (p0.0 + p.0) / 2.0;
    let cy = s * cx1 + c * cy1 + (p0.1 + p.1) / 2.0;
    let ang = |ux: f32, uy: f32| uy.atan2(ux);
    let t1 = ang((x1 - cx1) / rx, (y1 - cy1) / ry);
    let mut dt = ang((-x1 - cx1) / rx, (-y1 - cy1) / ry) - t1;
    let tau = std::f32::consts::TAU;
    if sweep && dt < 0.0 {
        dt += tau;
    } else if !sweep && dt > 0.0 {
        dt -= tau;
    }
    let n = ((dt.abs() / (std::f32::consts::PI / 16.0)).ceil() as usize).max(2);
    for k in 1..=n {
        let t = t1 + dt * k as f32 / n as f32;
        let (st, ct) = t.sin_cos();
        out.push((cx + c * rx * ct - s * ry * st, cy + s * rx * ct + c * ry * st));
    }
}

/// The icon at `n` pixels a side in `color`: premultiplied BGRA, top row first.
fn rasterize(icon: &Icon, n: usize, color: Color) -> Vec<u32> {
    const SS: usize = 4;
    let k = n as f32 / icon.view;
    let mut px = vec![[0f32; 4]; n * n]; // premultiplied r, g, b, a
    for path in icon.paths {
        let polys = flatten(path.d);
        let mut cover = vec![0f32; n * n];
        let mut xs: Vec<(f32, i32)> = Vec::new();
        for sy in 0..n * SS {
            let y = (sy as f32 + 0.5) / (SS as f32 * k);
            xs.clear();
            for poly in &polys {
                for (i, &(x0, y0)) in poly.iter().enumerate() {
                    let (x1, y1) = poly[(i + 1) % poly.len()];
                    if (y0 <= y && y < y1) || (y1 <= y && y < y0) {
                        let x = x0 + (y - y0) * (x1 - x0) / (y1 - y0);
                        xs.push((x * k * SS as f32, if y1 > y0 { 1 } else { -1 }));
                    }
                }
            }
            xs.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut wind = 0;
            for j in 0..xs.len().saturating_sub(1) {
                wind += xs[j].1;
                let inside = if path.evenodd { (j + 1) % 2 == 1 } else { wind != 0 };
                if !inside {
                    continue;
                }
                let a = (xs[j].0 - 0.5).ceil().max(0.0) as usize;
                let b = ((xs[j + 1].0 - 0.5).ceil().max(0.0) as usize).min(n * SS);
                let row = (sy / SS) * n;
                for sx in a..b {
                    cover[row + sx / SS] += 1.0 / (SS * SS) as f32;
                }
            }
        }
        // The path's own box, for the gradient.
        let pts = polys.iter().flatten();
        let (mut bx0, mut by0, mut bx1, mut by1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        for &(x, y) in pts {
            (bx0, by0, bx1, by1) = (bx0.min(x), by0.min(y), bx1.max(x), by1.max(y));
        }
        for (i, cov) in cover.iter().enumerate() {
            if *cov <= 0.0 {
                continue;
            }
            let (c, alpha) = match path.paint {
                Paint::Current => (color, 1.0),
                Paint::Gradient { from, to, opacity } => {
                    let u = (((i % n) as f32 + 0.5) / k - bx0) / (bx1 - bx0).max(1e-3);
                    let v = (((i / n) as f32 + 0.5) / k - by0) / (by1 - by0).max(1e-3);
                    (mix(from, to, ((2.0 - u - v) / 2.0).clamp(0.0, 1.0)), opacity)
                }
            };
            let a = cov.min(1.0) * alpha;
            let ch = |s: u32| ((c >> s) & 0xff) as f32 / 255.0;
            let dst = &mut px[i];
            // GDI colours are 0x00BBGGRR: r = bits 0-7.
            let src = [ch(0) * a, ch(8) * a, ch(16) * a, a];
            for j in 0..4 {
                dst[j] = src[j] + dst[j] * (1.0 - a);
            }
        }
    }
    px.iter()
        .map(|p| {
            let q = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u32;
            // DIB order: blue, green, red, alpha.
            q(p[2]) | q(p[1]) << 8 | q(p[0]) << 16 | q(p[3]) << 24
        })
        .collect()
}

thread_local! {
    static ICONS: std::cell::RefCell<HashMap<(usize, usize, Color), Vec<u32>>> = Default::default();
}

impl Canvas<'_> {
    /// The icon `size` logical pixels a side, centred in `r`.
    pub fn icon(&self, r: RECT, icon: &'static Icon, color: Color, size: f32) {
        use windows::Win32::Graphics::Gdi::{
            AC_SRC_ALPHA, AC_SRC_OVER, AlphaBlend, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, CreateCompatibleDC,
            CreateDIBSection, DIB_RGB_COLORS, DeleteDC,
        };
        let n = self.px(size).max(1) as usize;
        let pixels = ICONS.with(|c| {
            c.borrow_mut()
                .entry((icon as *const Icon as usize, n, color))
                .or_insert_with(|| rasterize(icon, n, color))
                .clone()
        });
        let x = r.left + (r.right - r.left - n as i32) / 2;
        let y = r.top + (r.bottom - r.top - n as i32) / 2;
        unsafe {
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: n as i32,
                    biHeight: -(n as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mem = CreateCompatibleDC(self.dc);
            let mut bits = std::ptr::null_mut();
            let Ok(bmp) = CreateDIBSection(mem, &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
                let _ = DeleteDC(mem);
                return;
            };
            std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits as *mut u32, pixels.len());
            let old = SelectObject(mem, bmp);
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            let _ = AlphaBlend(self.dc, x, y, n as i32, n as i32, mem, 0, 0, n as i32, n as i32, blend);
            SelectObject(mem, old);
            let _ = DeleteObject(bmp);
            let _ = DeleteDC(mem);
        }
    }
}

/// The icon as a bitmap for a Windows button (BM_SETIMAGE) or list row; the caller owns it.
pub fn icon_bitmap(icon: &'static Icon, n: usize, color: Color) -> windows::Win32::Graphics::Gdi::HBITMAP {
    use windows::Win32::Graphics::Gdi::{BITMAPINFO, BITMAPINFOHEADER, CreateDIBSection, DIB_RGB_COLORS, HBITMAP};
    let pixels = rasterize(icon, n, color);
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: n as i32,
            biHeight: -(n as i32),
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits = std::ptr::null_mut();
    unsafe {
        match CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(bmp) => {
                std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits as *mut u32, pixels.len());
                bmp
            }
            Err(_) => HBITMAP::default(),
        }
    }
}
