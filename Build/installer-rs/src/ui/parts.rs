//! The blocks every page is made of: text, buttons, tick boxes, cards, the bottom row, scroll bars.
//! Windows 11's look (WinUI's sizes and type scale) in Kitvei Hakodesh's colours.

use super::art;
use super::gfx::{mix, rgb, Canvas, Color, Font, HAlign, TextStyle, Theme, R, WHITE};
use super::layout::{Align, Node, ScrollState, BAR};
use super::{Act, App, EMAIL, SIZE};
use crate::i18n::Text;
use crate::products::Product;

pub const NONE: [f32; 4] = [0.0; 4];
/// A page's margins.
const SIDE: f32 = 24.0;
const TOP: f32 = 16.0;
pub const INNER: f32 = SIZE.0 - 2.0 * SIDE;
const BOTTOM_ROW: f32 = 64.0;
const SOFT: f32 = 8.0;

/// What every builder reads.
pub struct P<'a> {
    pub app: &'a App,
    pub t: Theme,
    pub en: bool,
}

/// How a line of text looks: its size and weight, and its colour.
#[derive(Clone, Copy)]
pub struct Look(pub f32, pub i32, pub Color);

/// A card's text and picture.
#[derive(Default)]
pub struct Card {
    pub title: String,
    pub caption: String,
    pub icon: Option<Product>,
}

impl Card {
    pub fn new(title: impl Into<String>) -> Self {
        Card { title: title.into(), ..Default::default() }
    }
    pub fn caption(self, caption: impl Into<String>) -> Self {
        Card { caption: caption.into(), ..self }
    }
    pub fn icon(self, product: Product) -> Self {
        Card { icon: Some(product), ..self }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Tick {
    On,
    Off,
    /// Some of them.
    Some,
}

impl From<bool> for Tick {
    fn from(on: bool) -> Self {
        if on {
            Tick::On
        } else {
            Tick::Off
        }
    }
}

/// Keeps a left-to-right part (a path, a size) in one piece inside Hebrew.
pub fn ltr(text: &str) -> String {
    format!("\u{202a}{text}\u{202c}")
}

impl<'a> P<'a> {
    pub fn tr(&self, he: &'static str, en: &'static str) -> &'static str {
        Text::new(he, en).get(self.en)
    }

    /// Children in reading order: as given in English, reversed in Hebrew.
    pub fn row(&self, mut v: Vec<Node<'a>>) -> Vec<Node<'a>> {
        if !self.en {
            v.reverse();
        }
        v
    }

    fn style(&self, look: Look) -> TextStyle {
        let align = if self.en { HAlign::Left } else { HAlign::Right };
        TextStyle { font: Font::px(look.0, look.1), color: look.2, align, vcenter: false, wrap: false, elide: false }
    }

    pub fn body_text(&self) -> Look {
        Look(14.0, 400, self.t.text)
    }
    pub fn strong_text(&self) -> Look {
        Look(14.0, 600, self.t.text)
    }
    pub fn caption_text(&self) -> Look {
        Look(13.0, 400, self.t.muted)
    }

    /// Text that goes on in further lines when it is long.
    pub fn text(&self, text: impl Into<String>, look: Look) -> Node<'a> {
        Node::text(text, TextStyle { wrap: true, ..self.style(look) })
    }

    fn line(&self, text: impl Into<String>, look: Look) -> Node<'a> {
        Node::text(text, self.style(look))
    }

    fn hot(&self, act: Act) -> bool {
        self.app.hot == Some(act)
    }

    /// `c` as it is now: under the mouse, pressed, or neither.
    fn touched(&self, act: Act, c: Color) -> Color {
        match (self.hot(act), self.app.pressed == Some(act)) {
            (true, true) => self.t.active(c),
            (true, false) => self.t.hover(c),
            _ => c,
        }
    }

    /// WinUI's focus ring, a little outside the control.
    fn ring(&self, act: Act, radius: f32) -> impl Fn(&mut Canvas, R) + 'a {
        let (on, color) = (self.app.focus == Some(act), self.t.text);
        move |c, r| {
            if on {
                c.rrect(R::new(r.x - 3.0, r.y - 3.0, r.w + 6.0, r.h + 6.0), radius + 3.0, None, Some((color, 2.0)));
            }
        }
    }

    /// In the middle of its row's height.
    pub fn middle(&self, n: Node<'a>) -> Node<'a> {
        Node::vbox(0.0, NONE, Align::Center, vec![n])
    }

    // ── Controls ──

    pub fn button(&self, text: &str, act: Act, primary: bool, enabled: bool) -> Node<'a> {
        let t = self.t;
        let (pressed, hot) = (self.app.pressed == Some(act) && self.hot(act), self.hot(act));
        let (fill, border, color) = if !enabled {
            (t.hover(t.page), Some((t.border, 1.0)), mix(t.page, t.text, 0.36))
        } else if primary {
            let fill = if pressed { mix(t.accent, t.card, 0.2) } else { mix(t.accent, t.card, if hot { 0.1 } else { 0.0 }) };
            (fill, None, t.on_accent)
        } else {
            (self.touched(act, t.page), Some((t.border, 1.0)), if pressed { t.muted } else { t.text })
        };
        let style = TextStyle { align: HAlign::Center, vcenter: true, ..self.style(Look(14.0, 400, color)) };
        Node::hbox(0.0, [12.0, 0.0, 12.0, 0.0], Align::Stretch, vec![Node::text(text, style)])
            .min_width(96.0)
            .height(32.0)
            .paint(move |c, r| c.rrect(r, 4.0, Some(fill), border))
            .overlay(self.ring(act, 4.0))
            .hit(enabled.then_some(act))
            // Removing, and the engine's questions, want a button that was chosen.
            .default(primary && !matches!(act, Act::Remove | Act::Answer(_)))
    }

    pub fn primary(&self, text: &str, act: Act) -> Node<'a> {
        self.button(text, act, true, true)
    }

    pub fn plain(&self, text: &str, act: Act) -> Node<'a> {
        self.button(text, act, false, true)
    }

    /// A pale box, and only the tick in the accent colour. `row`: the whole row ticks it.
    fn tick_box(&self, tick: Tick, row: Option<Act>) -> Node<'a> {
        let t = self.t;
        let soft = mix(t.page, t.accent, if row.is_some_and(|a| self.hot(a)) { 0.24 } else { 0.16 });
        let n = Node::sized(20.0, 20.0).paint(move |c, r| match tick {
            Tick::Off => c.rrect(r, 6.0, Some(t.page), Some((mix(t.page, t.text, 0.25), 1.0))),
            Tick::On => {
                c.rrect(r, 6.0, Some(soft), None);
                c.shape(r.x + 4.0, r.y + 4.0, 12.0, &art::TICK, t.accent);
            }
            Tick::Some => {
                c.rrect(r, 6.0, Some(soft), None);
                c.rrect(R::new(r.x + 5.0, r.y + 9.0, 10.0, 2.0), 0.0, Some(t.accent), None);
            }
        });
        let n = match row {
            Some(act) => n.overlay(self.ring(act, 6.0)),
            None => n.opacity(0.4),
        };
        self.middle(n)
    }

    // ── Cards: soft grey blocks without outlines ──

    fn card_body(&self, lead: Option<Node<'a>>, card: Card, enabled: bool, end: Option<Node<'a>>) -> Node<'a> {
        let mut text = vec![self.text(card.title, if enabled { self.strong_text() } else { Look(14.0, 600, self.t.muted) })];
        if !card.caption.is_empty() {
            text.push(self.text(card.caption, self.caption_text()));
        }
        let icon = card.icon.map(|id| self.middle(Node::sized(40.0, 40.0).paint(move |c, r| draw_icon(c, r, id)).opacity(if enabled { 1.0 } else { 0.4 })));
        let text = Node::vbox(0.0, NONE, Align::Center, text).hstretch(1.0);
        Node::hbox(12.0, [16.0, 7.0, 16.0, 7.0], Align::Stretch, self.row(lead.into_iter().chain(icon).chain([text]).chain(end).collect()))
    }

    /// A card with a box to tick; without `act` it cannot be.
    pub fn tick_card(&self, act: Option<Act>, tick: impl Into<Tick>, card: Card) -> Node<'a> {
        let fill = act.map_or(self.t.card, |a| self.touched(a, self.t.card));
        self.card_body(Some(self.tick_box(tick.into(), act)), card, act.is_some(), None).paint(move |c, r| c.rrect(r, SOFT, Some(fill), None)).hit(act)
    }

    /// A card that does its work as soon as it is pressed.
    pub fn press_card(&self, act: Act, card: Card) -> Node<'a> {
        self.pressable(Some(act), card, None)
    }

    /// The same, greyed and not to be pressed.
    pub fn off_card(&self, card: Card) -> Node<'a> {
        self.pressable(None, card, None)
    }

    /// A card that opens a page: it has an arrow.
    pub fn open_card(&self, act: Act, title: &str) -> Node<'a> {
        let (en, color) = (self.en, self.t.muted);
        let arrow = Node::sized(12.0, 12.0).paint(move |c, r| c.shape(r.x, r.y, 12.0, if en { &art::OPENS_RIGHT } else { &art::OPENS_LEFT }, color));
        self.pressable(Some(act), Card::new(title), Some(self.middle(arrow)))
    }

    fn pressable(&self, act: Option<Act>, card: Card, end: Option<Node<'a>>) -> Node<'a> {
        let fill = act.map_or(self.t.card, |a| self.touched(a, self.t.card));
        let n = self.card_body(None, card, act.is_some(), end).paint(move |c, r| c.rrect(r, SOFT, Some(fill), None)).hit(act);
        match act {
            Some(act) => n.overlay(self.ring(act, SOFT)),
            None => n,
        }
    }

    /// A card that only says something.
    pub fn info_card(&self, title: impl Into<String>, caption: impl Into<String>) -> Node<'a> {
        let mut text = vec![self.text(title, self.body_text())];
        let caption = caption.into();
        if !caption.is_empty() {
            text.push(self.text(caption, self.caption_text()));
        }
        self.block(text)
    }

    /// A card with how far the work has come.
    pub fn track_card(&self, status: String, fraction: f32) -> Node<'a> {
        let (t, en) = (self.t, self.en);
        let track = Node::rect().height(19.0).paint(move |c, r| {
            c.rrect(R::new(r.x, r.y + 9.0, r.w, 1.0), 0.5, Some(t.strong), None);
            let w = r.w * fraction.clamp(0.0, 1.0);
            c.rrect(R::new(if en { r.x } else { r.right() - w }, r.y + 8.0, w, 3.0), 1.5, Some(t.accent), None);
        });
        self.block(vec![self.text(status, self.body_text()), track])
    }

    fn block(&self, content: Vec<Node<'a>>) -> Node<'a> {
        let fill = self.t.card;
        Node::vbox(0.0, [16.0, 7.0, 16.0, 7.0], Align::Center, content).paint(move |c, r| c.rrect(r, SOFT, Some(fill), None))
    }

    /// Cards one under another; five or more stand a little closer, to fit.
    pub fn cards(&self, cards: Vec<Node<'a>>) -> Node<'a> {
        let (gap, height) = if cards.len() > 4 { (6.0, 58.0) } else { (8.0, 70.0) };
        Node::vbox(gap, NONE, Align::Start, cards.into_iter().map(|c| c.min_height(height)).collect())
    }

    /// "Select all" above the list it ticks.
    pub fn all_row(&self, act: Act, tick: Tick, title: &str) -> Node<'a> {
        self.tick_card(Some(act), tick, Card::new(title)).height(44.0)
    }

    /// One short line with a box to tick, in a list.
    pub fn tick_line(&self, act: Act, on: bool, title: &str, width: f32) -> Node<'a> {
        let fill = self.hot(act).then(|| self.t.hover(self.t.card));
        let name = Node::text(title, TextStyle { vcenter: true, elide: true, ..self.style(self.body_text()) }).hstretch(1.0);
        Node::hbox(12.0, [11.0, 0.0, 11.0, 0.0], Align::Stretch, self.row(vec![self.tick_box(on.into(), Some(act)), name]))
            .width(width)
            .height(32.0)
            .paint(move |c, r| {
                if fill.is_some() {
                    c.rrect(r, 4.0, fill, None);
                }
            })
            .hit(Some(act))
    }

    pub fn link(&self, text: &str, act: Act) -> Node<'a> {
        let (hot, color, ring) = (self.hot(act), self.t.accent, self.ring(act, 2.0));
        let n = self.line(text, Look(13.0, 400, color)).hit(Some(act)).overlay(move |c, r| {
            ring(c, r);
            if hot {
                c.rrect(R::new(r.x, r.bottom() - 2.0, r.w, 1.0), 0.0, Some(color), None);
            }
        });
        Node::hbox(0.0, [2.0, 0.0, 2.0, 0.0], if self.en { Align::Start } else { Align::End }, vec![n])
    }

    // ── Pages ──

    /// A page: its heading and what is under it (it scrolls when there is more than fits), then the bottom row.
    pub fn page(&self, title: &str, content: Vec<Node<'a>>, buttons: Vec<Node<'a>>) -> Node<'a> {
        let body = Node::vbox(12.0, [SIDE, TOP, SIDE, TOP], Align::Start, self.under_title(title, content));
        Node::vbox(0.0, NONE, Align::Stretch, vec![Node::scroll(0, body), self.bottom_row(buttons)])
    }

    /// A page with one long list that scrolls by itself, in a soft block. `above`: what stands over it.
    pub fn listing(&self, title: &str, above: Vec<Node<'a>>, list: Vec<Node<'a>>, pad: [f32; 4], buttons: Vec<Node<'a>>) -> Node<'a> {
        let fill = self.t.card;
        // Room for the scroll bar at the lines' end.
        let pad = if self.en { [pad[0], pad[1], pad[2] + BAR, pad[3]] } else { [pad[0] + BAR, pad[1], pad[2], pad[3]] };
        let list = Node::scroll(0, Node::vbox(0.0, pad, Align::Start, list)).paint(move |c, r| c.rrect(r, SOFT, Some(fill), None));
        let content = above.into_iter().chain([list]).collect();
        let body = Node::vbox(12.0, [SIDE, TOP, SIDE, TOP], Align::Stretch, self.under_title(title, content)).vstretch(1.0);
        Node::vbox(0.0, NONE, Align::Stretch, vec![body, self.bottom_row(buttons)])
    }

    fn under_title(&self, title: &str, content: Vec<Node<'a>>) -> Vec<Node<'a>> {
        [self.text(title, Look(20.0, 600, self.t.text))].into_iter().chain(content).collect()
    }

    /// The email, the language and the theme at the start of the row, and the page's buttons at its end.
    fn bottom_row(&self, buttons: Vec<Node<'a>>) -> Node<'a> {
        let line = self.t.border;
        let mut v = vec![self.middle(self.email()), Node::rect().width(0.0), self.middle(self.language_button()), self.middle(self.theme_button())];
        v.push(Node::rect().hstretch(1.0));
        v.extend(buttons.into_iter().map(|b| self.middle(b)));
        Node::hbox(8.0, [SIDE, 0.0, SIDE, 0.0], Align::Stretch, self.row(v))
            .height(BOTTOM_ROW)
            .paint(move |c, r| c.rrect(R::new(r.x, r.y, r.w, 1.0), 0.0, Some(line), None))
    }

    fn email(&self) -> Node<'a> {
        let t = self.t;
        let label = if self.app.copied {
            let style = TextStyle { vcenter: true, ..self.style(Look(12.0, 400, t.on_accent)) };
            Node::hbox(0.0, [8.0, 0.0, 8.0, 0.0], Align::Stretch, vec![Node::text(self.tr("הועתק ✓", "Copied ✓"), style)])
                .height(20.0)
                .paint(move |c, r| c.rrect(r, 4.0, Some(t.accent), None))
        } else {
            self.middle(self.line(self.tr("דוא״ל:", "Email:"), Look(12.0, 400, t.muted)))
        };
        // One click copies the address.
        let color = if self.hot(Act::CopyEmail) { t.accent } else { t.muted };
        let address = self.line(EMAIL, Look(12.0, 400, color)).hit(Some(Act::CopyEmail));
        Node::hbox(6.0, NONE, Align::Stretch, self.row(vec![label, self.middle(address)]))
    }

    fn bar_button(&self, act: Act, content: impl Fn(&mut Canvas, R) + 'a) -> Node<'a> {
        let fill = self.hot(act).then(|| self.touched(act, self.t.page));
        Node::sized(32.0, 32.0)
            .paint(move |c, r| {
                if fill.is_some() {
                    c.rrect(r, 4.0, fill, None);
                }
                content(c, r);
            })
            .overlay(self.ring(act, 4.0))
            .hit(Some(act))
    }

    fn language_button(&self) -> Node<'a> {
        let label = if self.en { "עב" } else { "EN" };
        let style = TextStyle { align: HAlign::Center, vcenter: true, ..self.style(Look(12.0, 600, self.t.muted)) };
        self.bar_button(Act::ToggleLang, move |c, r| c.text(r, label, &style))
    }

    fn theme_button(&self) -> Node<'a> {
        let t = self.t;
        self.bar_button(Act::ToggleTheme, move |c, r| c.shape(r.x + 8.0, r.y + 8.0, 16.0, if t.dark { &art::SUN } else { &art::MOON }, t.muted))
    }
}

/// Draws a product's logo, the add-in's with its badge.
fn draw_icon(c: &mut Canvas, r: R, product: Product) {
    let size = r.w;
    match product {
        Product::WordAddin => c.image(r, art::KLEIKODESH_LOGO),
        Product::KitveiApp => c.shape(r.x, r.y, size, &art::KITVEI_LOGO, 0),
        Product::CalendarApp => c.shape(r.x, r.y, size, &art::CALENDAR, 0),
        Product::TypingTutor => c.image(r, art::TUTOR_LOGO),
    }
    if product == Product::WordAddin {
        // "Add-in" badge: Office's add-in glyph on a white disc in the bottom corner.
        let bw = size * 0.5;
        let b = R::new(r.x + size * 0.58, r.y + size * 0.58, bw, bw);
        c.rrect(b, bw / 2.0, Some(WHITE), Some((rgb(0xd0d0d0), 1.0)));
        let g = bw * 0.66;
        c.shape(b.x + (bw - g) / 2.0, b.y + (bw - g) / 2.0, g, &art::ADDIN, rgb(0x185abd));
    }
}

/// WinUI's scroll bar: a thin thumb, wider with arrows under the mouse.
pub fn scroll_bar(c: &mut Canvas, bar: R, st: &ScrollState, t: &Theme, wide: bool) {
    let size = if wide { 6.0 } else { 2.0 };
    if wide {
        c.rrect(bar, 7.0, Some(t.hover(t.card)), None);
        c.shape(bar.x + 3.0, bar.y + 3.0, 8.0, &art::ARROW_UP, t.strong);
        c.shape(bar.x + 3.0, bar.bottom() - 11.0, 8.0, &art::ARROW_DOWN, t.strong);
    }
    let track = bar.h - 32.0;
    let th = 16f32.min(bar.h).max(track * st.view.h / (st.maximum + st.view.h));
    let y = bar.y + 16.0 + (track - th) * (st.offset / st.maximum);
    c.rrect(R::new(bar.x + 10.0 - size, y, size, th), size / 2.0, Some(t.strong), None);
}
