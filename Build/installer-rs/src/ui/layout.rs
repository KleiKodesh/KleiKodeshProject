//! Box layouts: rows and columns that size and place what is in them by its minimum, maximum and
//! preferred size and its stretch (the rules of i-slint-core's `layout.rs`).

use super::gfx::{Canvas, TextStyle, R};
use super::Act;

pub const MAX: f32 = f32::MAX;
/// The width of a scroll bar.
pub const BAR: f32 = 14.0;

/// What a cell asks of its layout along one axis.
#[derive(Clone, Copy, Debug)]
pub struct Info {
    pub min: f32,
    pub max: f32,
    pub pref: f32,
    pub stretch: f32,
}

impl Info {
    const fn new(min: f32, max: f32, pref: f32, stretch: f32) -> Info {
        Info { min, max, pref, stretch }
    }
    fn bounded(&self) -> f32 {
        self.pref.min(self.max).max(self.min)
    }
    fn merge(&self, o: &Info) -> Info {
        Info { min: self.min.max(o.min), max: self.max.min(o.max), pref: self.pref.max(o.pref), stretch: self.stretch.min(o.stretch) }
    }
}

/// Explicit sizes on an element (`width`, `min-width`, `horizontal-stretch`...): each replaces
/// what the element would report.
#[derive(Clone, Copy, Default)]
pub struct Lim {
    pub min: Option<f32>,
    pub max: Option<f32>,
    pub pref: Option<f32>,
    pub stretch: Option<f32>,
}

impl Lim {
    fn apply(&self, mut i: Info) -> Info {
        if let Some(v) = self.min {
            i.min = v;
        }
        if let Some(v) = self.max {
            i.max = v;
        }
        if let Some(v) = self.pref {
            i.pref = v;
        }
        if let Some(v) = self.stretch {
            i.stretch = v;
        }
        i
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Align {
    Stretch,
    Start,
    Center,
    End,
}

pub type Paint<'a> = Box<dyn Fn(&mut Canvas, R) + 'a>;

pub enum Kind<'a> {
    /// A Rectangle, Image or similar without a layout inside: no size of its own.
    Leaf {
        stretch: f32,
    },
    Text {
        text: String,
        style: TextStyle,
    },
    Layout {
        vertical: bool,
        spacing: f32,
        pad: [f32; 4],
        align: Align,
        children: Vec<Node<'a>>,
    },
    /// A Fluent ScrollView (vertical only) around a layout; `id` picks the scroll position.
    Scroll {
        id: usize,
        child: Box<Node<'a>>,
    },
}

pub struct Node<'a> {
    pub kind: Kind<'a>,
    pub w: Lim,
    pub h: Lim,
    /// Drawn under the children (background, border, image).
    pub paint: Option<Paint<'a>>,
    /// Drawn over the children (focus ring).
    pub overlay: Option<Paint<'a>>,
    pub hit: Option<Act>,
    /// What Enter does while nothing else takes it.
    pub default: bool,
    pub opacity: f32,
    /// At least this wide and high, and more when what is in it needs more.
    pub at_least: (f32, f32),
}

impl<'a> Node<'a> {
    pub fn new(kind: Kind<'a>) -> Self {
        Node { kind, w: Lim::default(), h: Lim::default(), paint: None, overlay: None, hit: None, default: false, opacity: 1.0, at_least: (0.0, 0.0) }
    }
    /// An empty Rectangle: grows with stretch 1.
    pub fn rect() -> Self {
        Self::new(Kind::Leaf { stretch: 1.0 })
    }
    /// A fixed-size Image or Rectangle.
    pub fn sized(w: f32, h: f32) -> Self {
        Self::rect().width(w).height(h)
    }
    pub fn text(text: impl Into<String>, style: TextStyle) -> Self {
        Self::new(Kind::Text { text: text.into(), style })
    }
    pub fn hbox(spacing: f32, pad: [f32; 4], align: Align, children: Vec<Node<'a>>) -> Self {
        Self::new(Kind::Layout { vertical: false, spacing, pad, align, children })
    }
    pub fn vbox(spacing: f32, pad: [f32; 4], align: Align, children: Vec<Node<'a>>) -> Self {
        Self::new(Kind::Layout { vertical: true, spacing, pad, align, children })
    }
    pub fn scroll(id: usize, child: Node<'a>) -> Self {
        // Fluent's ScrollView: at least 50 px, stretches both ways.
        let mut n = Self::new(Kind::Scroll { id, child: Box::new(child) });
        n.w = Lim { min: Some(50.0), stretch: Some(1.0), ..Default::default() };
        n.h = Lim { min: Some(50.0), stretch: Some(1.0), ..Default::default() };
        n
    }
    pub fn width(mut self, v: f32) -> Self {
        self.w.min = Some(v);
        self.w.max = Some(v);
        self
    }
    pub fn height(mut self, v: f32) -> Self {
        self.h.min = Some(v);
        self.h.max = Some(v);
        self
    }
    pub fn min_width(mut self, v: f32) -> Self {
        self.at_least.0 = v;
        self
    }
    pub fn min_height(mut self, v: f32) -> Self {
        self.at_least.1 = v;
        self
    }
    pub fn hstretch(mut self, v: f32) -> Self {
        self.w.stretch = Some(v);
        self
    }
    pub fn vstretch(mut self, v: f32) -> Self {
        self.h.stretch = Some(v);
        self
    }
    pub fn paint(mut self, f: impl Fn(&mut Canvas, R) + 'a) -> Self {
        self.paint = Some(Box::new(f));
        self
    }
    pub fn overlay(mut self, f: impl Fn(&mut Canvas, R) + 'a) -> Self {
        self.overlay = Some(Box::new(f));
        self
    }
    pub fn hit(mut self, a: Option<Act>) -> Self {
        self.hit = a;
        self
    }
    pub fn default(mut self, on: bool) -> Self {
        self.default = on;
        self
    }
    pub fn opacity(mut self, v: f32) -> Self {
        self.opacity = v;
        self
    }

    /// The horizontal layout info.
    pub fn hinfo(&self, c: &mut Canvas) -> Info {
        let i = match &self.kind {
            Kind::Leaf { stretch } => Info::new(0.0, MAX, 0.0, *stretch),
            Kind::Text { text, style } => {
                let (w, _) = c.measure(text, style.font, 0.0, false);
                let min = if style.wrap {
                    0.0
                } else if style.elide {
                    w.min(c.measure("…", style.font, 0.0, false).0)
                } else {
                    w
                };
                Info::new(min, MAX, w, 0.0)
            }
            Kind::Layout { vertical: false, spacing, pad, align, children } => {
                let cells: Vec<Info> = children.iter().map(|ch| ch.hinfo(c)).collect();
                box_info(&cells, *spacing, pad[0] + pad[2], *align)
            }
            Kind::Layout { vertical: true, pad, children, .. } => {
                let cells: Vec<Info> = children.iter().map(|ch| ch.hinfo(c)).collect();
                ortho_info(&cells, pad[0] + pad[2])
            }
            Kind::Scroll { .. } => Info::new(0.0, MAX, 0.0, 1.0),
        };
        let mut i = self.w.apply(i);
        (i.min, i.pref) = (i.min.max(self.at_least.0), i.pref.max(self.at_least.0));
        i
    }

    /// The vertical layout info at width `w`.
    pub fn vinfo(&self, c: &mut Canvas, w: f32) -> Info {
        let i = match &self.kind {
            Kind::Leaf { stretch } => Info::new(0.0, MAX, 0.0, *stretch),
            Kind::Text { text, style } => {
                let h = c.measure(text, style.font, w, style.wrap).1;
                Info::new(h, MAX, h, 0.0)
            }
            Kind::Layout { vertical: true, spacing, pad, align, children } => {
                let inner = w - pad[0] - pad[2];
                let cells: Vec<Info> = children
                    .iter()
                    .map(|ch| {
                        let hi = ch.hinfo(c);
                        ch.vinfo(c, inner.min(hi.max).max(hi.min))
                    })
                    .collect();
                box_info(&cells, *spacing, pad[1] + pad[3], *align)
            }
            Kind::Layout { vertical: false, spacing, pad, align, children } => {
                let his: Vec<Info> = children.iter().map(|ch| ch.hinfo(c)).collect();
                let geo = solve(&his, w, pad[0], pad[2], *spacing, *align);
                let cells: Vec<Info> = children.iter().zip(&geo).map(|(ch, g)| ch.vinfo(c, g.1)).collect();
                ortho_info(&cells, pad[1] + pad[3])
            }
            Kind::Scroll { .. } => Info::new(0.0, MAX, 0.0, 1.0),
        };
        let mut i = self.h.apply(i);
        (i.min, i.pref) = (i.min.max(self.at_least.1), i.pref.max(self.at_least.1));
        i
    }
}

/// `box_layout_info`: the info of a layout along its own axis.
fn box_info(cells: &[Info], spacing: f32, pad: f32, align: Align) -> Info {
    let stretch_align = align == Align::Stretch;
    if cells.is_empty() {
        return Info::new(pad, if stretch_align { pad } else { MAX }, pad, 0.0);
    }
    let extra = pad + spacing * (cells.len() - 1) as f32;
    let min = cells.iter().map(|c| c.min).sum::<f32>() + extra;
    let max = if stretch_align { cells.iter().fold(extra, |a, c| sat_add(a, c.max)).max(min) } else { MAX };
    let pref = cells.iter().map(|c| c.bounded()).sum::<f32>() + extra;
    let stretch = cells.iter().map(|c| c.stretch).sum();
    Info::new(min, max, pref, stretch)
}

/// `box_layout_info_ortho`: the info of a layout across its axis.
fn ortho_info(cells: &[Info], pad: f32) -> Info {
    let mut f = cells.iter().fold(Info::new(0.0, MAX, 0.0, f32::MAX), |a, b| a.merge(b));
    f.max = f.max.max(f.min);
    f.pref = f.pref.clamp(f.min, f.max);
    f.min += pad;
    f.max = sat_add(f.max, pad);
    f.pref += pad;
    f
}

fn sat_add(a: f32, b: f32) -> f32 {
    if a >= MAX || b >= MAX {
        MAX
    } else {
        (a + b).min(MAX)
    }
}

struct Data {
    min: f32,
    max: f32,
    pref: f32,
    stretch: f32,
    pos: f32,
    size: f32,
}

/// `adjust_items`: grows (or shrinks) the cells that can, by their stretch.
fn adjust(data: &mut [Data], target: f32, grow: bool) {
    let can = |it: &Data| if grow { it.max - it.size } else { it.size - it.min };
    for _ in 0..64 {
        let fixed: f32 = data.iter().filter(|it| can(it) <= 0.0).map(|it| it.size).sum();
        let total_stretch: f32 = data.iter().filter(|it| can(it) > 0.0).map(|it| it.stretch).sum();
        let actual = |s: f32| if total_stretch <= 0.0 { 1.0 } else { s };
        let Some(max_grow) = data.iter().filter(|it| can(it) > 0.0).map(|it| can(it) / actual(it.stretch)).min_by(|a, b| a.total_cmp(b)) else {
            return;
        };
        let current: f32 = data.iter().filter(|it| can(it) > 0.0).map(|it| it.size).sum();
        let to_distribute = if grow { target - (fixed + current) } else { (fixed + current) - target };
        if to_distribute <= 0.0 || max_grow <= 0.0 {
            return;
        }
        let count = data.iter().filter(|it| can(it) > 0.0).count() as f32;
        let step = if total_stretch <= 0.0 { to_distribute / count } else { to_distribute / total_stretch }.min(max_grow);
        let mut distributed = 0.0;
        for it in data.iter_mut().filter(|it| can(it) > 0.0) {
            let v = step * actual(it.stretch);
            if grow {
                it.size += v;
            } else {
                it.size -= v;
            }
            distributed += v;
        }
        if distributed <= 0.0 {
            return;
        }
    }
}

/// `solve_box_layout`: (position, size) of each cell along the layout's axis.
pub fn solve(cells: &[Info], size: f32, pad_begin: f32, pad_end: f32, spacing: f32, align: Align) -> Vec<(f32, f32)> {
    if cells.is_empty() {
        return Vec::new();
    }
    let inner = size - pad_begin - pad_end;
    let spacings = spacing * (cells.len() - 1) as f32;
    let mut data: Vec<Data> =
        cells.iter().map(|c| Data { min: c.min, max: c.max, pref: c.pref.min(c.max).max(c.min), stretch: c.stretch, pos: 0.0, size: 0.0 }).collect();
    let pref: f32 = data.iter().map(|d| d.pref).sum();
    let start = match align {
        Align::Stretch => None,
        _ if inner <= pref + spacings => None,
        Align::Center => Some(pad_begin + (inner - pref - spacings) / 2.0),
        Align::Start => Some(pad_begin),
        Align::End => Some(pad_begin + (inner - pref - spacings)),
    };
    match start {
        None => {
            let target = inner - spacings;
            for d in data.iter_mut() {
                d.size = d.pref;
            }
            adjust(&mut data, target, target >= pref);
            let mut pos = pad_begin;
            for d in data.iter_mut() {
                d.pos = pos;
                pos += d.size + spacing;
            }
        }
        Some(mut pos) => {
            for d in data.iter_mut() {
                d.pos = pos;
                d.size = d.pref;
                pos += spacing + d.size;
            }
        }
    }
    data.iter().map(|d| (d.pos, d.size)).collect()
}

/// `solve_box_layout_ortho` (stretch): each cell spans the layout, within its own limits.
fn solve_ortho(cell: &Info, size: f32, pad_begin: f32, pad_end: f32) -> (f32, f32) {
    let inner = size - pad_begin - pad_end;
    (pad_begin, inner.min(cell.max).max(cell.min))
}

/// Scroll positions and sizes, by ScrollView id.
#[derive(Default, Clone, Copy, Debug)]
pub struct ScrollState {
    pub offset: f32,
    /// Content height minus the visible height (0: nothing to scroll).
    pub maximum: f32,
    pub view: R,
}

impl ScrollState {
    /// Where its scroll bar stands.
    pub fn bar(&self, left: bool) -> R {
        let v = self.view;
        R::new(if left { v.x } else { v.right() - BAR }, v.y, BAR, v.h)
    }
}

/// What a paint pass leaves behind: the clickable areas, top first last, and the scroll views.
#[derive(Default)]
pub struct Frame {
    pub hits: Vec<(R, Act)>,
    /// What the keyboard reaches, also what is scrolled out of sight: its box, and the scroll view it is in.
    pub stops: Vec<(R, Act, Option<usize>)>,
    /// The page's default button.
    pub default: Option<Act>,
    pub scrolls: Vec<ScrollState>,
}

pub struct Ctx<'f> {
    pub frame: &'f mut Frame,
    /// The scroll view being drawn.
    pub view: Option<usize>,
    /// Scroll bars stand on the left (the page reads right to left).
    pub bars_left: bool,
    /// Scroll offsets by id (from the previous frames).
    pub offsets: &'f [f32],
    /// Draws a scroll bar for a view: (canvas, bar box, state).
    pub scrollbar: &'f dyn Fn(&mut Canvas, R, &ScrollState),
}

/// Lays `node` out in `r` and draws it.
pub fn draw(node: &Node, c: &mut Canvas, r: R, ctx: &mut Ctx) {
    let layer = if node.opacity < 1.0 { c.begin_layer(r) } else { None };
    if let Some(p) = &node.paint {
        p(c, r);
    }
    if let Some(a) = node.hit {
        ctx.frame.stops.push((r, a, ctx.view));
        if node.default {
            ctx.frame.default = Some(a);
        }
        let vis = r.intersect(&c.clip);
        if vis.w > 0.0 && vis.h > 0.0 {
            ctx.frame.hits.push((vis, a));
        }
    }
    match &node.kind {
        Kind::Leaf { .. } => {}
        Kind::Text { text, style } => c.text(r, text, style),
        Kind::Layout { vertical, spacing, pad, align, children } => {
            if *vertical {
                let his: Vec<Info> = children.iter().map(|ch| ch.hinfo(c)).collect();
                let widths: Vec<(f32, f32)> = his.iter().map(|hi| solve_ortho(hi, r.w, pad[0], pad[2])).collect();
                let vis: Vec<Info> = children.iter().zip(&widths).map(|(ch, wd)| ch.vinfo(c, wd.1)).collect();
                let geo = solve(&vis, r.h, pad[1], pad[3], *spacing, *align);
                for ((ch, (x, w)), (y, h)) in children.iter().zip(widths).zip(geo) {
                    draw(ch, c, R::new(r.x + x, r.y + y, w, h), ctx);
                }
            } else {
                let his: Vec<Info> = children.iter().map(|ch| ch.hinfo(c)).collect();
                let geo = solve(&his, r.w, pad[0], pad[2], *spacing, *align);
                for (ch, (x, w)) in children.iter().zip(geo) {
                    let vi = ch.vinfo(c, w);
                    let (y, h) = solve_ortho(&vi, r.h, pad[1], pad[3]);
                    draw(ch, c, R::new(r.x + x, r.y + y, w, h), ctx);
                }
            }
        }
        Kind::Scroll { id, child } => {
            // The content: the visible width, and at least the visible height (Flickable).
            let hi = child.hinfo(c);
            let cw = r.w.min(hi.max).max(hi.min);
            let vi = child.vinfo(c, cw);
            let ch_h = r.h.max(vi.min);
            let maximum = (ch_h - r.h).max(0.0);
            let offset = ctx.offsets.get(*id).copied().unwrap_or(0.0).clamp(0.0, maximum);
            let state = ScrollState { offset, maximum, view: r };
            if ctx.frame.scrolls.len() <= *id {
                ctx.frame.scrolls.resize(*id + 1, ScrollState::default());
            }
            ctx.frame.scrolls[*id] = state;
            let token = c.push_clip(r);
            let outer = ctx.view.replace(*id);
            draw(child, c, R::new(r.x, r.y - offset, cw, ch_h), ctx);
            ctx.view = outer;
            c.pop_clip(token);
            if maximum > 0.0 {
                (ctx.scrollbar)(c, state.bar(ctx.bars_left), &state);
            }
        }
    }
    if let Some(p) = &node.overlay {
        p(c, r);
    }
    if let Some(l) = layer {
        c.end_layer(l, node.opacity);
    }
}
