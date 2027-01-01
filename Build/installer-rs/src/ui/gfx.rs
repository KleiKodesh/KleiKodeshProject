//! Drawing with GDI: colours, fonts, text, smooth rounded rectangles, vector icons and images.
//! Sizes come in logical pixels and are drawn at the window's scale (DPI).

use std::cell::RefCell;
use std::collections::HashMap;

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::COLORREF;
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::{
    AlphaBlend, BitBlt, CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW, GetTextFaceW, GetTextMetricsW, IntersectClipRect,
    RestoreDC, SaveDC, SelectObject, SetBkMode, SetTextColor, SetViewportOrgEx, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION,
    CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, DT_CALCRECT, DT_LEFT, DT_NOCLIP, DT_NOPREFIX, DT_RTLREADING,
    DT_SINGLELINE, FF_DONTCARE, HBITMAP, HDC, HFONT, NONANTIALIASED_QUALITY, OUT_DEFAULT_PRECIS, SRCCOPY, TEXTMETRICW, TRANSPARENT,
};

/// 0x00BBGGRR, as GDI takes it.
pub type Color = u32;

pub const fn rgb(v: u32) -> Color {
    ((v >> 16) & 0xff) | (v & 0xff00) | ((v & 0xff) << 16)
}

pub const WHITE: Color = rgb(0xffffff);
pub const BLACK: Color = rgb(0x000000);

/// `a` with `t` (0..1) of `b` mixed in.
pub fn mix(a: Color, b: Color, t: f32) -> Color {
    let ch = |c: Color, s: u32| ((c >> s) & 0xff) as f32;
    let m = |s: u32| ((ch(a, s) * (1.0 - t) + ch(b, s) * t).round() as u32) << s;
    m(0) | m(8) | m(16)
}

/// The installer's colours: Kitvei Hakodesh's own light and dark (themes.json), and WinUI's where it has none.
#[derive(Clone, Copy)]
pub struct Theme {
    pub dark: bool,
    /// The page, and the soft blocks on it (also the title bar).
    pub page: Color,
    pub card: Color,
    pub border: Color,
    pub text: Color,
    pub muted: Color,
    pub accent: Color,
    pub on_accent: Color,
    /// A scroll bar's thumb, and the line a progress bar fills.
    pub strong: Color,
}

impl Theme {
    /// `c` under the mouse, and while pressed.
    pub fn hover(&self, c: Color) -> Color {
        if self.dark {
            mix(c, WHITE, 0.08)
        } else {
            mix(c, BLACK, 0.06)
        }
    }
    pub fn active(&self, c: Color) -> Color {
        if self.dark {
            mix(c, WHITE, 0.12)
        } else {
            mix(c, BLACK, 0.09)
        }
    }
}

pub fn theme(dark: bool) -> Theme {
    if dark {
        Theme {
            dark,
            page: rgb(0x2d2d2d),
            card: rgb(0x1e1e1e),
            border: rgb(0x3b3b3b),
            text: WHITE,
            muted: rgb(0xa6a6a6),
            accent: rgb(0xa57bff),
            on_accent: BLACK,
            strong: mix(rgb(0x2d2d2d), WHITE, 0.545),
        }
    } else {
        Theme {
            dark,
            page: WHITE,
            card: rgb(0xf8f8f8),
            border: rgb(0xe5e5e5),
            text: rgb(0x1f1f1f),
            muted: rgb(0x5a5a5a),
            accent: rgb(0x7333ff),
            on_accent: WHITE,
            strong: mix(WHITE, BLACK, 0.45),
        }
    }
}

/// A font: size in tenths of a logical pixel (12.5 px = 125) and weight.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Font(pub i32, pub i32);

impl Font {
    pub const fn px(size: f32, weight: i32) -> Font {
        Font((size * 10.0) as i32, weight)
    }
    pub fn size(self) -> f32 {
        self.0 as f32 / 10.0
    }
}

/// Whether Windows has this face (it substitutes a missing one: the name it chose tells).
fn has_face(face: PCWSTR) -> bool {
    unsafe {
        let dc = CreateCompatibleDC(None);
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
            face,
        );
        let old = SelectObject(dc, f);
        let mut buf = [0u16; 64];
        let n = GetTextFaceW(dc, Some(&mut buf)).max(1) as usize - 1;
        SelectObject(dc, old);
        let _ = DeleteObject(f);
        let _ = DeleteDC(dc);
        String::from_utf16_lossy(&buf[..n]).eq_ignore_ascii_case(&face.to_string().unwrap_or_default())
    }
}

/// The text face: Segoe UI, else the first installed of Tahoma, Arial, Microsoft Sans Serif (all
/// with Hebrew); chosen once.
pub fn ui_face() -> PCWSTR {
    static FACE: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    const FACES: [PCWSTR; 4] = [w!("Segoe UI"), w!("Tahoma"), w!("Arial"), w!("Microsoft Sans Serif")];
    FACES[*FACE.get_or_init(|| FACES.iter().position(|f| has_face(*f)).unwrap_or(0))]
}

/// The face for a weight: Segoe UI keeps its light, semibold and black weights as faces of their
/// own (GDI finds them only by those names); without them the plain face at that weight.
fn face_for(weight: i32) -> PCWSTR {
    static LIGHT: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    static SEMI: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    static BLACK_FACE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    let segoe = ui_face() == w!("Segoe UI");
    match weight {
        w if w <= 300 && segoe && *LIGHT.get_or_init(|| has_face(w!("Segoe UI Light"))) => w!("Segoe UI Light"),
        500 | 600 if segoe && *SEMI.get_or_init(|| has_face(w!("Segoe UI Semibold"))) => w!("Segoe UI Semibold"),
        w if w >= 800 && segoe && *BLACK_FACE.get_or_init(|| has_face(w!("Segoe UI Black"))) => w!("Segoe UI Black"),
        _ => ui_face(),
    }
}

/// A measurement's key: text, font, scale, width, wrap.
type SizeKey = (String, Font, u32, i32, bool);
type MaskKey = (String, Font, u32, i32, i32, bool);

/// Text is drawn and measured this many times larger, then scaled down.
const K: i32 = 4;
/// Widths are measured this many times larger: GDI rounds each letter's advance to a whole
/// pixel, so only a large size gives the font's own (Slint's) widths.
const KM: f32 = 32.0;

/// The fonts made so far, by font and device size, and measured text. A dropped cache deletes
/// its fonts.
#[derive(Default)]
pub struct Fonts {
    map: HashMap<(Font, i32), HFONT>,
    sizes: HashMap<SizeKey, (f32, f32)>,
    /// Drawn lines: (text, font, scale, sub-pixel x and y, right to left) to their coverage.
    masks: HashMap<MaskKey, (i32, i32, Vec<u8>)>,
    /// Exact single-line widths in device pixels (text, font, scale).
    widths: HashMap<(String, Font, u32), f32>,
    /// Line height / font size, per weight (Segoe UI: (2210 + 514) / 2048).
    ratio: HashMap<i32, f32>,
}

impl Fonts {
    /// The font at `px` device pixels, without hinting smoothing (drawn 4x and averaged down).
    fn get_px(&mut self, f: Font, px: i32) -> HFONT {
        *self.map.entry((f, px)).or_insert_with(|| unsafe {
            CreateFontW(
                -px,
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
                NONANTIALIASED_QUALITY.0 as u32,
                (DEFAULT_PITCH.0 | FF_DONTCARE.0) as u32,
                face_for(f.1),
            )
        })
    }

    /// The face's line height per pixel of font size (its ascent plus descent).
    fn line_ratio(&mut self, dc: HDC, weight: i32) -> f32 {
        if let Some(r) = self.ratio.get(&weight) {
            return *r;
        }
        let r = unsafe {
            let f = CreateFontW(
                -1000,
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                DEFAULT_CHARSET.0 as u32,
                OUT_DEFAULT_PRECIS.0 as u32,
                CLIP_DEFAULT_PRECIS.0 as u32,
                CLEARTYPE_QUALITY.0 as u32,
                (DEFAULT_PITCH.0 | FF_DONTCARE.0) as u32,
                face_for(weight),
            );
            let old = SelectObject(dc, f);
            let mut tm = TEXTMETRICW::default();
            let _ = GetTextMetricsW(dc, &mut tm);
            SelectObject(dc, old);
            let _ = DeleteObject(f);
            if tm.tmHeight > 0 {
                tm.tmHeight as f32 / 1000.0
            } else {
                1.33
            }
        };
        self.ratio.insert(weight, r);
        r
    }
}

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

/// A rectangle in logical pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct R {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl R {
    pub const fn new(x: f32, y: f32, w: f32, h: f32) -> R {
        R { x, y, w, h }
    }
    pub fn right(&self) -> f32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> f32 {
        self.y + self.h
    }
    pub fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }
    pub fn intersect(&self, o: &R) -> R {
        let x = self.x.max(o.x);
        let y = self.y.max(o.y);
        R::new(x, y, (self.right().min(o.right()) - x).max(0.0), (self.bottom().min(o.bottom()) - y).max(0.0))
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum HAlign {
    Left,
    Center,
    Right,
}

/// Whether the first strong character reads right to left (the paragraph's direction).
pub fn is_rtl(s: &str) -> bool {
    for c in s.chars() {
        match c as u32 {
            0x0590..=0x08FF | 0xFB1D..=0xFDFF | 0xFE70..=0xFEFF => return true,
            _ if c.is_alphabetic() => return false,
            _ => {}
        }
    }
    false
}

/// A text run to draw: the font, colour and how it sits in its box.
#[derive(Clone, Copy)]
pub struct TextStyle {
    pub font: Font,
    pub color: Color,
    pub align: HAlign,
    pub vcenter: bool,
    pub wrap: bool,
    pub elide: bool,
}

pub struct Canvas<'a> {
    pub dc: HDC,
    pub s: f32,
    pub fonts: &'a mut Fonts,
    /// The visible area (logical), for hit regions inside scrolled or clipped parts.
    pub clip: R,
}

impl Canvas<'_> {
    /// Logical pixels to device pixels.
    pub fn px(&self, v: f32) -> i32 {
        (v * self.s).round() as i32
    }

    pub fn dev(&self, r: R) -> RECT {
        RECT { left: self.px(r.x), top: self.px(r.y), right: self.px(r.right()), bottom: self.px(r.bottom()) }
    }

    /// WinUI's line heights: 12/16, 14/20, 18/24, 20/28.
    fn line_height(font: Font) -> f32 {
        (font.size() * 1.4 / 4.0).round() * 4.0
    }

    /// The width of one line in device pixels, as Slint's (unhinted): measured with the font
    /// `KM` times larger (GDI rounds widths at small sizes per letter).
    fn line_width(&mut self, s: &str, font: Font) -> f32 {
        if s.is_empty() {
            return 0.0;
        }
        let key = (s.to_string(), font, self.s.to_bits());
        if let Some(w) = self.fonts.widths.get(&key) {
            return *w;
        }
        let w = unsafe {
            let f = self.fonts.get_px(font, (font.size() * self.s * KM).round() as i32);
            let old = SelectObject(self.dc, f);
            let mut r = RECT { left: 0, top: 0, right: 1_000_000, bottom: 0 };
            let mut flags = DT_CALCRECT | DT_NOPREFIX | DT_SINGLELINE;
            if is_rtl(s) {
                flags |= DT_RTLREADING;
            }
            DrawTextW(self.dc, &mut wide(s), &mut r, flags);
            SelectObject(self.dc, old);
            (r.right - r.left) as f32 / KM
        };
        if self.fonts.widths.len() > 20_000 {
            self.fonts.widths.clear();
        }
        self.fonts.widths.insert(key, w);
        w
    }

    /// The text broken into lines that fit `width` (logical), at spaces and line ends; a longer word
    /// (a file's path) is cut where it must.
    fn wrap_lines(&mut self, s: &str, font: Font, width: f32) -> Vec<String> {
        let max = width * self.s + 0.01;
        let mut out = Vec::new();
        for para in s.split('\n') {
            let mut line = String::new();
            let words: Vec<String> = para.split(' ').filter(|w| !w.is_empty()).flat_map(|w| self.cut_word(w, font, max)).collect();
            for word in &words {
                if line.is_empty() {
                    line = word.to_string();
                    continue;
                }
                let candidate = format!("{line} {word}");
                // The space after the word counts too, as in Slint's line breaking.
                if self.line_width(&candidate, font) + self.line_width(" ", font) <= max {
                    line = candidate;
                } else {
                    out.push(std::mem::replace(&mut line, word.to_string()));
                }
            }
            out.push(line);
        }
        out
    }

    /// A word in pieces that fit `max` (device pixels): one, unless it is longer.
    fn cut_word(&mut self, word: &str, font: Font, max: f32) -> Vec<String> {
        let space = self.line_width(" ", font);
        let mut pieces = vec![String::new()];
        if self.line_width(word, font) <= max {
            return vec![word.to_string()];
        }
        for c in word.chars() {
            let longer = format!("{}{c}", pieces[pieces.len() - 1]);
            if pieces[pieces.len() - 1].is_empty() || self.line_width(&longer, font) + space <= max {
                let last = pieces.len() - 1;
                pieces[last] = longer;
            } else {
                pieces.push(c.to_string());
            }
        }
        pieces
    }

    /// The size the text takes in logical pixels: (width, height), as Slint's layout reports
    /// it (rounded up); `wrap` breaks it to `width`.
    pub fn measure(&mut self, s: &str, font: Font, width: f32, wrap: bool) -> (f32, f32) {
        let lh = Self::line_height(font);
        if s.is_empty() {
            return (0.0, lh.ceil());
        }
        let wrap = wrap && width > 0.0;
        let key = (s.to_string(), font, self.s.to_bits(), if wrap { (width * 64.0) as i32 } else { 0 }, wrap);
        if let Some(size) = self.fonts.sizes.get(&key) {
            return *size;
        }
        let size = if wrap {
            let lines = self.wrap_lines(s, font, width);
            let w = lines.iter().map(|l| self.line_width(l, font)).fold(0.0, f32::max);
            ((w / self.s).ceil(), (lines.len() as f32 * lh).ceil())
        } else {
            ((self.line_width(s, font) / self.s).ceil(), lh.ceil())
        };
        if self.fonts.sizes.len() > 20_000 {
            self.fonts.sizes.clear();
        }
        self.fonts.sizes.insert(key, size);
        size
    }

    /// One line of text, its top at `top` (logical): drawn `K` times larger in black on white,
    /// averaged down to coverage and blended in the text colour - grayscale smoothing at the
    /// exact size, as Slint draws text (GDI alone rounds 12.5 px fonts and hints widths).
    fn draw_line(&mut self, r: R, top: f32, s: &str, st: &TextStyle, rtl: bool) {
        let mut s = s.to_string();
        let full = self.line_width(&s, st.font);
        let avail = r.w * self.s;
        if st.elide && full > avail + 0.01 {
            // Cut at the end (in reading order) until the text and "…" fit.
            let mut chars: Vec<char> = s.chars().collect();
            while !chars.is_empty() {
                chars.pop();
                let t: String = chars.iter().collect::<String>().trim_end().to_string() + "…";
                if self.line_width(&t, st.font) <= avail + 0.01 {
                    break;
                }
            }
            s = chars.iter().collect::<String>().trim_end().to_string() + "…";
        }
        let w = self.line_width(&s, st.font);
        let x = match st.align {
            HAlign::Left => r.x * self.s,
            HAlign::Center => r.x * self.s + (avail - w) / 2.0,
            HAlign::Right => r.right() * self.s - w,
        };
        let y = top * self.s;
        let (x0, y0) = (x.floor(), y.floor());
        // Sub-pixel offsets in steps of 1/K.
        let (fx, fy) = (((x - x0) * K as f32).round() as i32, ((y - y0) * K as f32).round() as i32);
        let key = (s.clone(), st.font, self.s.to_bits(), fx, fy, rtl);
        let mask = match self.fonts.masks.get(&key) {
            Some(m) => m.clone(),
            None => {
                let m = self.text_mask(&s, st.font, fx, fy, rtl);
                if self.fonts.masks.len() > 4000 {
                    self.fonts.masks.clear();
                }
                self.fonts.masks.insert(key, m.clone());
                m
            }
        };
        let (mw, mh, cov) = (mask.0, mask.1, &mask.2);
        let c = st.color;
        let ch = |sh: u32| ((c >> sh) & 0xff) as f32;
        let (cr, cg, cb) = (ch(0), ch(8), ch(16));
        let pixels: Vec<u32> = cov
            .iter()
            .map(|&a| {
                let k = a as f32 / 255.0;
                let q = |v: f32| (v * k).round() as u32;
                q(cb) | q(cg) << 8 | q(cr) << 16 | (a as u32) << 24
            })
            .collect();
        // Clipped by the box when eliding; otherwise text may overflow its box, as in Slint.
        if st.elide {
            let token = self.push_clip(r);
            self.blend(x0 as i32 - 1, y0 as i32, mw, mh, &pixels, 255);
            self.pop_clip(token);
        } else {
            self.blend(x0 as i32 - 1, y0 as i32, mw, mh, &pixels, 255);
        }
    }

    /// The coverage of one line (width, height, alpha per pixel), its left edge 1 px in.
    fn text_mask(&mut self, s: &str, font: Font, fx: i32, fy: i32, rtl: bool) -> (i32, i32, Vec<u8>) {
        let w_hi = (self.line_width(s, font) * K as f32).ceil() as i32 + 2 * K;
        unsafe {
            let f = self.fonts.get_px(font, (font.size() * self.s * K as f32).round() as i32);
            let mut tm = TEXTMETRICW::default();
            let old = SelectObject(self.dc, f);
            let _ = GetTextMetricsW(self.dc, &mut tm);
            SelectObject(self.dc, old);
            let (bw, bh) = (w_hi + 3 * K + fx, tm.tmHeight + K + fy);
            let (mw, mh) = ((bw + K - 1) / K, (bh + K - 1) / K);
            let (bw, bh) = (mw * K, mh * K);
            let (mem, bmp, bits) = dib(self.dc, bw, bh);
            if bits.is_null() {
                return (0, 0, Vec::new());
            }
            let oldb = SelectObject(mem, bmp);
            std::ptr::write_bytes(bits as *mut u8, 0xff, (bw * bh * 4) as usize);
            let oldf = SelectObject(mem, f);
            SetBkMode(mem, TRANSPARENT);
            SetTextColor(mem, COLORREF(0));
            let mut rc = RECT { left: K + fx, top: fy, right: bw, bottom: bh };
            let mut flags = DT_NOPREFIX | DT_SINGLELINE | DT_LEFT | DT_NOCLIP;
            if rtl {
                flags |= DT_RTLREADING;
            }
            DrawTextW(mem, &mut wide(s), &mut rc, flags);
            let _ = windows::Win32::Graphics::Gdi::GdiFlush();
            let src = std::slice::from_raw_parts(bits as *const u32, (bw * bh) as usize);
            let mut cov = vec![0u8; (mw * mh) as usize];
            for my in 0..mh {
                for mx in 0..mw {
                    let mut sum = 0u32;
                    for yy in 0..K {
                        let row = ((my * K + yy) * bw + mx * K) as usize;
                        for xx in 0..K as usize {
                            sum += 255 - (src[row + xx] & 0xff);
                        }
                    }
                    cov[(my * mw + mx) as usize] = (sum / (K * K) as u32) as u8;
                }
            }
            SelectObject(mem, oldf);
            SelectObject(mem, oldb);
            let _ = DeleteObject(bmp);
            let _ = DeleteDC(mem);
            (mw, mh, cov)
        }
    }

    /// Draws text in `r` (logical): at the top, or centred by its height with `vcenter`;
    /// wrapped at the same places `measure` broke it.
    pub fn text(&mut self, r: R, s: &str, st: &TextStyle) {
        if s.is_empty() || r.w <= 0.0 {
            return;
        }
        let lh = Self::line_height(st.font);
        // The letters stand in the middle of their line.
        let above = (lh - st.font.size() * self.fonts.line_ratio(self.dc, st.font.1)) / 2.0;
        let rtl = is_rtl(s);
        let lines = if st.wrap { self.wrap_lines(s, st.font, r.w) } else { vec![s.to_string()] };
        let total = lines.len() as f32 * lh;
        let top = if st.vcenter { r.y + (r.h - total) / 2.0 } else { r.y };
        for (i, line) in lines.iter().enumerate() {
            self.draw_line(r, top + above + i as f32 * lh, line, st, rtl);
        }
    }

    /// Draws `pixels` (premultiplied BGRA, `w` x `h`) at device (x, y), `alpha` (0..255) more transparent.
    pub fn blend(&self, x: i32, y: i32, w: i32, h: i32, pixels: &[u32], alpha: u8) {
        if w <= 0 || h <= 0 {
            return;
        }
        unsafe {
            let (mem, bmp, bits) = dib(self.dc, w, h);
            if bits.is_null() {
                return;
            }
            std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits as *mut u32, (w * h) as usize);
            let old = SelectObject(mem, bmp);
            let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: alpha, AlphaFormat: AC_SRC_ALPHA as u8 };
            let _ = AlphaBlend(self.dc, x, y, w, h, mem, 0, 0, w, h, blend);
            SelectObject(mem, old);
            let _ = DeleteObject(bmp);
            let _ = DeleteDC(mem);
        }
    }

    /// A rectangle, smooth rounded corners: filled, with a border inside its edge (Slint's).
    pub fn rrect(&self, r: R, radius: f32, fill: Option<Color>, border: Option<(Color, f32)>) {
        let d = self.dev(r);
        let (w, h) = (d.right - d.left, d.bottom - d.top);
        if w <= 0 || h <= 0 {
            return;
        }
        let rad = (radius * self.s).min(w as f32 / 2.0).min(h as f32 / 2.0);
        let bw = border.map_or(0.0, |b| (b.1 * self.s).round().max(1.0));
        let key = (w, h, rad.to_bits(), fill, border.map(|b| (b.0, bw.to_bits())));
        let pixels = RRECTS.with(|c| {
            let mut c = c.borrow_mut();
            if c.len() > 400 {
                c.clear();
            }
            c.entry(key).or_insert_with(|| rrect_pixels(w, h, rad, fill, border.map(|b| (b.0, bw)))).clone()
        });
        self.blend(d.left, d.top, w, h, &pixels, 255);
    }

    /// A vector icon `size` logical pixels a side at (x, y).
    pub fn shape(&self, x: f32, y: f32, size: f32, icon: &'static Shape, color: Color) {
        let n = self.px(size).max(1);
        let pixels =
            SHAPES.with(|c| c.borrow_mut().entry((icon as *const Shape as usize, n, color)).or_insert_with(|| rasterize(icon, n as usize, color)).clone());
        self.blend(self.px(x), self.px(y), n, n, &pixels, 255);
    }

    /// An embedded PNG scaled into `r`.
    pub fn image(&self, r: R, png: &'static [u8]) {
        let d = self.dev(r);
        let (w, h) = (d.right - d.left, d.bottom - d.top);
        if w <= 0 || h <= 0 {
            return;
        }
        if let Some(pixels) = scaled_png(png, w, h) {
            self.blend(d.left, d.top, w, h, &pixels, 255);
        }
    }

    /// Clips drawing to `r` until `restore` (with the token returned).
    pub fn push_clip(&mut self, r: R) -> (i32, R) {
        let d = self.dev(r);
        let token = unsafe { SaveDC(self.dc) };
        unsafe {
            IntersectClipRect(self.dc, d.left, d.top, d.right, d.bottom);
        }
        let old = self.clip;
        self.clip = self.clip.intersect(&r);
        (token, old)
    }

    pub fn pop_clip(&mut self, token: (i32, R)) {
        unsafe {
            let _ = RestoreDC(self.dc, token.0);
        }
        self.clip = token.1;
    }

    /// Starts drawing `r` into a layer, to be shown more transparent (Slint's `opacity`).
    pub fn begin_layer(&mut self, r: R) -> Option<Layer> {
        let d = self.dev(r);
        let (w, h) = (d.right - d.left, d.bottom - d.top);
        if w <= 0 || h <= 0 {
            return None;
        }
        unsafe {
            let (mem, bmp, bits) = dib(self.dc, w, h);
            if bits.is_null() {
                return None;
            }
            let old = SelectObject(mem, bmp);
            let _ = BitBlt(mem, 0, 0, w, h, self.dc, d.left, d.top, SRCCOPY);
            let _ = SetViewportOrgEx(mem, -d.left, -d.top, None);
            let layer = Layer { mem, bmp, old, parent: self.dc, rect: d };
            self.dc = mem;
            Some(layer)
        }
    }

    /// Puts the layer back onto the window at `opacity` (0..1).
    pub fn end_layer(&mut self, layer: Layer, opacity: f32) {
        let d = layer.rect;
        let (w, h) = (d.right - d.left, d.bottom - d.top);
        unsafe {
            let _ = SetViewportOrgEx(layer.mem, 0, 0, None);
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: (opacity.clamp(0.0, 1.0) * 255.0).round() as u8,
                AlphaFormat: 0,
            };
            let _ = AlphaBlend(layer.parent, d.left, d.top, w, h, layer.mem, 0, 0, w, h, blend);
            SelectObject(layer.mem, layer.old);
            let _ = DeleteObject(layer.bmp);
            let _ = DeleteDC(layer.mem);
        }
        self.dc = layer.parent;
    }
}

pub struct Layer {
    mem: HDC,
    bmp: HBITMAP,
    old: windows::Win32::Graphics::Gdi::HGDIOBJ,
    parent: HDC,
    rect: RECT,
}

/// A memory DC and a 32-bit top-down DIB of `w` x `h` (not selected yet); null bits on failure.
unsafe fn dib(dc: HDC, w: i32, h: i32) -> (HDC, HBITMAP, *mut std::ffi::c_void) {
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    let mem = CreateCompatibleDC(dc);
    let mut bits = std::ptr::null_mut();
    match CreateDIBSection(mem, &info, DIB_RGB_COLORS, &mut bits, None, 0) {
        Ok(bmp) => (mem, bmp, bits),
        Err(_) => {
            let _ = DeleteDC(mem);
            (HDC::default(), HBITMAP::default(), std::ptr::null_mut())
        }
    }
}

type RRectKey = (i32, i32, u32, Option<Color>, Option<(Color, u32)>);

thread_local! {
    static RRECTS: RefCell<HashMap<RRectKey, Vec<u32>>> = Default::default();
    static SHAPES: RefCell<HashMap<(usize, i32, Color), Vec<u32>>> = Default::default();
    static IMAGES: RefCell<HashMap<(usize, i32, i32), Vec<u32>>> = Default::default();
}

/// How much of the pixel centred at (x, y) lies inside a `w` x `h` box with corners of radius `r`.
fn rr_coverage(x: f32, y: f32, w: f32, h: f32, r: f32) -> f32 {
    let qx = (x - w / 2.0).abs() - (w / 2.0 - r);
    let qy = (y - h / 2.0).abs() - (h / 2.0 - r);
    let outside = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt() + qx.max(qy).min(0.0) - r;
    (0.5 - outside).clamp(0.0, 1.0)
}

fn rrect_pixels(w: i32, h: i32, r: f32, fill: Option<Color>, border: Option<(Color, f32)>) -> Vec<u32> {
    let mut out = vec![0u32; (w * h) as usize];
    let (wf, hf) = (w as f32, h as f32);
    for y in 0..h {
        for x in 0..w {
            let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
            let outer = rr_coverage(px, py, wf, hf, r);
            if outer <= 0.0 {
                continue;
            }
            // The inside of the border: the box inset by its width, radius smaller by as much.
            let inner = match border {
                Some((_, bw)) => rr_coverage(px - bw, py - bw, wf - 2.0 * bw, hf - 2.0 * bw, (r - bw).max(0.0)),
                None => outer,
            };
            let mut acc = [0f32; 4];
            let mut over = |c: Color, a: f32| {
                let ch = |s: u32| ((c >> s) & 0xff) as f32 / 255.0;
                let src = [ch(16) * a, ch(8) * a, ch(0) * a, a];
                for j in 0..4 {
                    acc[j] = src[j] + acc[j] * (1.0 - a);
                }
            };
            if let Some(f) = fill {
                over(f, if border.is_some() { inner.min(outer) } else { outer });
            }
            if let Some((bc, _)) = border {
                over(bc, (outer - inner).max(0.0));
            }
            let q = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u32;
            out[(y * w + x) as usize] = q(acc[0]) | q(acc[1]) << 8 | q(acc[2]) << 16 | q(acc[3]) << 24;
        }
    }
    out
}

/// The PNG decoded and scaled to `w` x `h` (Windows Imaging Component): premultiplied BGRA.
fn scaled_png(png: &'static [u8], w: i32, h: i32) -> Option<Vec<u32>> {
    let key = (png.as_ptr() as usize, w, h);
    if let Some(p) = IMAGES.with(|c| c.borrow().get(&key).cloned()) {
        return Some(p);
    }
    use windows::Win32::Graphics::Imaging::*;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    let pixels = unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok()?;
        let stream = factory.CreateStream().ok()?;
        stream.InitializeFromMemory(png).ok()?;
        let decoder = factory.CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand).ok()?;
        let frame = decoder.GetFrame(0).ok()?;
        let conv = factory.CreateFormatConverter().ok()?;
        conv.Initialize(&frame, &GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom).ok()?;
        let (mut sw, mut sh) = (0u32, 0u32);
        frame.GetSize(&mut sw, &mut sh).ok()?;
        let mut buf = vec![0u8; (sw * sh * 4) as usize];
        conv.CopyPixels(std::ptr::null(), sw * 4, &mut buf).ok()?;
        area_scale(&buf, sw as usize, sh as usize, w as usize, h as usize)
    };
    IMAGES.with(|c| c.borrow_mut().insert(key, pixels.clone()));
    Some(pixels)
}

/// Scales premultiplied BGRA bytes (`sw` x `sh`) to `w` x `h` by averaging the source area each
/// pixel covers: smooth at any reduction (the screenshots shrink about four times).
fn area_scale(src: &[u8], sw: usize, sh: usize, w: usize, h: usize) -> Vec<u32> {
    // The source spans (and how much of each source pixel) one destination pixel covers.
    let spans = |s: usize, d: usize| -> Vec<Vec<(usize, f32)>> {
        let k = s as f32 / d as f32;
        (0..d)
            .map(|i| {
                let (a, b) = (i as f32 * k, (i + 1) as f32 * k);
                let mut v = Vec::new();
                let mut p = a.floor() as usize;
                while (p as f32) < b && p < s {
                    let cover = (b.min(p as f32 + 1.0) - a.max(p as f32)).max(0.0);
                    if cover > 0.0 {
                        v.push((p, cover / k));
                    }
                    p += 1;
                }
                v
            })
            .collect()
    };
    let (xs, ys) = (spans(sw, w), spans(sh, h));
    let mut out = vec![0u32; w * h];
    for (y, yspan) in ys.iter().enumerate() {
        for (x, xspan) in xs.iter().enumerate() {
            let mut acc = [0f32; 4];
            for &(sy, wy) in yspan {
                for &(sx, wx) in xspan {
                    let o = (sy * sw + sx) * 4;
                    for (j, a) in acc.iter_mut().enumerate() {
                        *a += src[o + j] as f32 * wx * wy;
                    }
                }
            }
            let q = |v: f32| (v.round().clamp(0.0, 255.0)) as u32;
            out[y * w + x] = q(acc[0]) | q(acc[1]) << 8 | q(acc[2]) << 16 | q(acc[3]) << 24;
        }
    }
    out
}

// ── Vector icons: SVG paths drawn smooth (4×4 samples a pixel), cached per size and colour ──────

/// One part of an icon: its outline (SVG path), filled or stroked, in its own colour or the
/// icon's (`None`).
pub struct Part {
    pub d: &'static str,
    pub color: Option<Color>,
    /// Stroke width (and whether the ends and corners are round); `None` fills.
    pub stroke: Option<(f32, bool)>,
}

/// An icon: square, `view` units a side (its SVG viewBox).
pub struct Shape {
    pub view: f32,
    pub parts: &'static [Part],
}

/// An SVG path (M, L, H, V, C, S, Q, T, A, Z) as polylines; closed ones end on their start.
fn flatten(d: &str) -> Vec<(Vec<(f32, f32)>, bool)> {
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
    let mut polys: Vec<(Vec<(f32, f32)>, bool)> = Vec::new();
    let mut cur: Vec<(f32, f32)> = Vec::new();
    let (mut x, mut y, mut sx, mut sy) = (0f32, 0f32, 0f32, 0f32);
    let mut last_ctrl: Option<(f32, f32)> = None;
    let mut cmd = b'M';
    let cubic = |cur: &mut Vec<(f32, f32)>, p0: (f32, f32), c1: (f32, f32), c2: (f32, f32), p: (f32, f32)| {
        for k in 1..=12 {
            let t = k as f32 / 12.0;
            let m = 1.0 - t;
            let (a, bb, c, e) = (m * m * m, 3.0 * m * m * t, 3.0 * m * t * t, t * t * t);
            cur.push((a * p0.0 + bb * c1.0 + c * c2.0 + e * p.0, a * p0.1 + bb * c1.1 + c * c2.1 + e * p.1));
        }
    };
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
        let (ox, oy) = if cmd.is_ascii_lowercase() { (x, y) } else { (0.0, 0.0) };
        let mut ctrl = None;
        match cmd.to_ascii_uppercase() {
            b'M' => {
                let (Some(a), Some(c)) = (num(&mut i), num(&mut i)) else { break };
                if cur.len() > 1 {
                    polys.push((std::mem::take(&mut cur), false));
                }
                cur.clear();
                (x, y) = (ox + a, oy + c);
                (sx, sy) = (x, y);
                cur.push((x, y));
            }
            b'L' => {
                let (Some(a), Some(c)) = (num(&mut i), num(&mut i)) else { break };
                (x, y) = (ox + a, oy + c);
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
                let (Some(a), Some(c), Some(e), Some(f)) = (num(&mut i), num(&mut i), num(&mut i), num(&mut i)) else { break };
                let (c2, p) = ((ox + a, oy + c), (ox + e, oy + f));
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
                arc(&mut cur, (x, y), (rx, ry, rot), (large, sweep), p);
                (x, y) = p;
            }
            b'Z' => {
                if cur.len() > 1 {
                    polys.push((std::mem::take(&mut cur), true));
                }
                (x, y) = (sx, sy);
                cur.push((x, y));
            }
            _ => break,
        }
        last_ctrl = ctrl;
    }
    if cur.len() > 1 {
        polys.push((cur, false));
    }
    polys
}

/// An SVG arc (endpoint form) as points, by its centre (SVG 1.1 implementation notes F.6).
fn arc(out: &mut Vec<(f32, f32)>, p0: (f32, f32), radii: (f32, f32, f32), flags: (bool, bool), p: (f32, f32)) {
    let (mut rx, mut ry, rot) = (radii.0.abs(), radii.1.abs(), radii.2);
    let (large, sweep) = flags;
    if rx == 0.0 || ry == 0.0 || p0 == p {
        out.push(p);
        return;
    }
    let (s, c) = rot.to_radians().sin_cos();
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

/// A circle as a polygon.
fn circle(cx: f32, cy: f32, r: f32) -> Vec<(f32, f32)> {
    (0..32).map(|k| (k as f32 / 32.0 * std::f32::consts::TAU).sin_cos()).map(|(s, c)| (cx + r * c, cy + r * s)).collect()
}

/// A stroked polyline as filled polygons (one quad a segment, discs at the joints; round ends
/// get discs too), all wound the same way so that they unite under the nonzero rule.
fn stroke(line: &[(f32, f32)], closed: bool, width: f32, round: bool) -> Vec<Vec<(f32, f32)>> {
    let h = width / 2.0;
    let mut out = Vec::new();
    let n = line.len();
    let segs = if closed { n } else { n - 1 };
    for i in 0..segs {
        let (a, b) = (line[i], line[(i + 1) % n]);
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let len = (dx * dx + dy * dy).sqrt();
        if len < 1e-6 {
            continue;
        }
        let (nx, ny) = (-dy / len * h, dx / len * h);
        let mut quad = vec![(a.0 + nx, a.1 + ny), (b.0 + nx, b.1 + ny), (b.0 - nx, b.1 - ny), (a.0 - nx, a.1 - ny)];
        // One winding direction for all parts.
        let area: f32 = (0..4).map(|k| quad[k].0 * quad[(k + 1) % 4].1 - quad[(k + 1) % 4].0 * quad[k].1).sum();
        if area < 0.0 {
            quad.reverse();
        }
        out.push(quad);
    }
    for (i, p) in line.iter().enumerate() {
        let end = !closed && (i == 0 || i == n - 1);
        if !end || round {
            out.push(circle(p.0, p.1, h));
        }
    }
    out
}

/// The icon at `n` pixels a side in `color`: premultiplied BGRA, top row first.
fn rasterize(icon: &Shape, n: usize, color: Color) -> Vec<u32> {
    const SS: usize = 4;
    let k = n as f32 / icon.view;
    let mut px = vec![[0f32; 4]; n * n];
    for part in icon.parts {
        let mut polys: Vec<Vec<(f32, f32)>> = Vec::new();
        for (line, closed) in flatten(part.d) {
            match part.stroke {
                Some((w, round)) => polys.extend(stroke(&line, closed, w, round)),
                None => polys.push(line),
            }
        }
        // Circles written as "c cx cy r" are not SVG: icons use arcs instead.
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
                if wind == 0 {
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
        let c = part.color.unwrap_or(color);
        let ch = |s: u32| ((c >> s) & 0xff) as f32 / 255.0;
        for (i, cov) in cover.iter().enumerate() {
            if *cov <= 0.0 {
                continue;
            }
            let a = cov.min(1.0);
            // DIB order: blue, green, red, alpha (GDI colours are 0x00BBGGRR).
            let src = [ch(16) * a, ch(8) * a, ch(0) * a, a];
            let dst = &mut px[i];
            for j in 0..4 {
                dst[j] = src[j] + dst[j] * (1.0 - a);
            }
        }
    }
    px.iter()
        .map(|p| {
            let q = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u32;
            q(p[0]) | q(p[1]) << 8 | q(p[2]) << 16 | q(p[3]) << 24
        })
        .collect()
}
