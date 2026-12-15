//! The pictures: product logos, icons (SVG paths, drawn by `gfx::rasterize`) and the product
//! screenshots in each look (images/shots/<he|en>/<light|dark>/<name>.png).

use super::gfx::{rgb, Part, Shape};
use crate::i18n::Text;

pub const KLEIKODESH_LOGO: &[u8] = include_bytes!("../../images/kleikodesh-logo.png");
pub const TUTOR_LOGO: &[u8] = include_bytes!("../../images/tutor.png");
pub const OTZARIA_LOGO: &[u8] = include_bytes!("../../images/otzaria.png");

/// One screenshot in its four looks: Hebrew light, Hebrew dark, English light, English dark.
pub type Shot = [&'static [u8]; 4];

macro_rules! shot {
    ($name:literal) => {
        [
            include_bytes!(concat!("../../images/shots/he/light/", $name, ".png")),
            include_bytes!(concat!("../../images/shots/he/dark/", $name, ".png")),
            include_bytes!(concat!("../../images/shots/en/light/", $name, ".png")),
            include_bytes!(concat!("../../images/shots/en/dark/", $name, ".png")),
        ]
    };
}

pub fn pick(shot: &Shot, english: bool, dark: bool) -> &'static [u8] {
    shot[(english as usize) * 2 + dark as usize]
}

/// One gallery slide: its caption and screenshot.
pub struct Slide {
    pub title: Text,
    pub shot: Shot,
}

/// The Word add-in's gallery.
pub static ADDIN_SLIDES: [Slide; 8] = [
    Slide { title: Text::new("כתבי הקודש", "Kitvei Hakodesh"), shot: shot!("kitvei-home") },
    Slide { title: Text::new("עיצוב תורני — פסקאות", "Torah formatting: paragraphs"), shot: shot!("pane-docdesign") },
    Slide { title: Text::new("עיצוב תורני — איזון טורים", "Torah formatting: columns"), shot: shot!("pane-docdesign-columns") },
    Slide { title: Text::new("עיצוב תורני — מרווחים", "Torah formatting: spacing"), shot: shot!("pane-docdesign-spacing") },
    Slide { title: Text::new("ניקוד", "Nakdan"), shot: shot!("pane-nakdan") },
    Slide { title: Text::new("חיפוש רגקס", "Regex search"), shot: shot!("pane-regex") },
    Slide { title: Text::new("דרך האתרים", "Websites"), shot: shot!("pane-websites") },
    Slide { title: Text::new("קיוויקס", "Kiwix"), shot: shot!("pane-kiwix") },
];

/// Kitvei Hakodesh's gallery.
pub static KITVEI_SLIDES: [Slide; 9] = [
    Slide { title: Text::new("ספריה תורנית מבית אוצריא", "A Torah library by Otzaria"), shot: shot!("kitvei-home") },
    Slide { title: Text::new("עיון בספר", "Reading a book"), shot: shot!("kitvei-book") },
    Slide { title: Text::new("חיפוש בכל הספרייה", "Search the whole library"), shot: shot!("kitvei-search") },
    Slide { title: Text::new("חיפוש קבצים במחשב", "Find files on this computer"), shot: shot!("kitvei-filesearch") },
    Slide { title: Text::new("מציג מסמכים", "Document viewer"), shot: shot!("kitvei-docx") },
    Slide { title: Text::new("מציג PDF", "PDF viewer"), shot: shot!("kitvei-pdf") },
    Slide { title: Text::new("היברו-בוקס", "HebrewBooks"), shot: shot!("kitvei-hebrewbooks") },
    Slide { title: Text::new("מילון", "Dictionary"), shot: shot!("kitvei-dictionary") },
    Slide { title: Text::new("לוח שנה", "Calendar"), shot: shot!("kitvei-calendar") },
];

/// The typing tutor: one screenshot, the card's blurb as its caption.
pub static TUTOR_SLIDES: [Slide; 1] = [Slide { title: Text::new("", ""), shot: shot!("tutor") }];

/// images/kitvei-logo.svg
pub static KITVEI_LOGO: Shape = Shape {
    view: 800.0,
    parts: &[
        Part {
            d: "M400 165 C340 135 250 100 165 95 C125 95 100 125 100 160 L100 615 C185 625 270 655 350 692 C368 698 385 700 400 700 Z",
            color: Some(rgb(0xDDD6FB)),
            stroke: None,
        },
        Part {
            d: "M400 165 C460 135 550 100 635 95 C675 95 700 125 700 160 L700 615 C615 625 530 655 450 692 C432 698 415 700 400 700 Z",
            color: Some(rgb(0x7B3BEB)),
            stroke: None,
        },
        Part { d: "M250 110 L350 140 L350 375 L300 335 L250 360 Z", color: Some(rgb(0x5F58C0)), stroke: None },
    ],
};

/// images/calendar.svg
pub static CALENDAR: Shape = Shape {
    view: 24.0,
    parts: &[
        Part {
            d: "M3 8.5v9.25A3.25 3.25 0 0 0 6.25 21h11.5A3.25 3.25 0 0 0 21 17.75V8.5zm5.75-5.5H6.25A3.25 3.25 0 0 0 3 6.25V7h18v-.75A3.25 3.25 0 0 0 17.75 3z",
            color: Some(rgb(0x7B3BEB)),
            stroke: None,
        },
        Part {
            d: "M6 10.5h2.5V13H6zm4.75 0h2.5V13h-2.5zm4.75 0H18V13h-2.5zM6 15h2.5v2.5H6zm4.75 0h2.5v2.5h-2.5zm4.75 0H18v2.5h-2.5z",
            color: Some(rgb(0xFFFFFF)),
            stroke: None,
        },
    ],
};

/// images/addin.svg (Office's add-in glyph), in the colour asked for.
pub static ADDIN: Shape = Shape {
    view: 28.0,
    parts: &[Part {
        d: "M21 2a1 1 0 0 1 1 1v3h3a1 1 0 1 1 0 2h-3v3a1 1 0 1 1-2 0V8h-3a1 1 0 1 1 0-2h3V3a1 1 0 0 1 1-1M6 3a3 3 0 0 0-3 3v16a3 3 0 0 0 3 3h16a3 3 0 0 0 3-3v-6a3 3 0 0 0-3-3h-7V6a3 3 0 0 0-3-3zm7 10H5V6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1zm2 10v-8h7a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1zm-2 0H6a1 1 0 0 1-1-1v-7h8z",
        color: None,
        stroke: None,
    }],
};

/// images/done.svg: a lavender disc with a purple tick.
pub static DONE: Shape = Shape {
    view: 48.0,
    parts: &[
        Part { d: "M3 24 A21 21 0 1 1 45 24 A21 21 0 1 1 3 24 Z", color: Some(rgb(0xDDD6FB)), stroke: None },
        Part { d: "M14.5 24.5 L21 31 L34 17.5", color: Some(rgb(0x7B3BEB)), stroke: Some((4.2, true)) },
    ],
};

/// images/moon.svg
pub static MOON: Shape = Shape {
    view: 24.0,
    parts: &[Part {
        d: "M20.026 17.001c-2.762 4.784-8.879 6.423-13.663 3.661A10 10 0 0 1 3.13 17.68a.75.75 0 0 1 .365-1.132c3.767-1.348 5.785-2.91 6.956-5.146c1.233-2.353 1.551-4.93.689-8.463a.75.75 0 0 1 .769-.927a9.96 9.96 0 0 1 4.457 1.327c4.784 2.762 6.423 8.879 3.66 13.662m-8.247-4.903c-1.252 2.389-3.312 4.1-6.818 5.499a8.5 8.5 0 0 0 2.152 1.766a8.502 8.502 0 0 0 8.502-14.725a8.5 8.5 0 0 0-2.792-1.015c.647 3.384.23 6.043-1.045 8.475",
        color: None,
        stroke: None,
    }],
};

/// images/sun.svg
pub static SUN: Shape = Shape {
    view: 24.0,
    parts: &[Part {
        d: "M12 2a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 12 2m0 15a5 5 0 1 0 0-10a5 5 0 0 0 0 10m0-1.5a3.5 3.5 0 1 1 0-7a3.5 3.5 0 0 1 0 7m9.25-2.75a.75.75 0 0 0 0-1.5h-1.5a.75.75 0 0 0 0 1.5zM12 19a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 12 19m-7.75-6.25a.75.75 0 0 0 0-1.5h-1.5a.75.75 0 0 0 0 1.5zm-.03-8.53a.75.75 0 0 1 1.06 0l1.5 1.5a.75.75 0 0 1-1.06 1.06l-1.5-1.5a.75.75 0 0 1 0-1.06m1.06 15.56a.75.75 0 1 1-1.06-1.06l1.5-1.5a.75.75 0 1 1 1.06 1.06zm14.5-15.56a.75.75 0 0 0-1.06 0l-1.5 1.5a.75.75 0 0 0 1.06 1.06l1.5-1.5a.75.75 0 0 0 0-1.06m-1.06 15.56a.75.75 0 1 0 1.06-1.06l-1.5-1.5a.75.75 0 1 0-1.06 1.06z",
        color: None,
        stroke: None,
    }],
};

/// The checkbox tick (12 x 12, stroke 1.8).
pub static TICK: Shape = Shape { view: 12.0, parts: &[Part { d: "M 2 6.5 L 5 9.5 L 10 3", color: None, stroke: Some((1.8, false)) }] };

/// The warning triangle (16 units drawn 18 px, stroke 1.5 px, round
/// corners); the "!" is text on top.
pub static WARN: Shape = Shape {
    view: 16.0,
    parts: &[
        Part { d: "M 8 1.5 L 15 14 L 1 14 Z", color: None, stroke: None },
        Part { d: "M 8 1.5 L 15 14 L 1 14 Z", color: None, stroke: Some((1.5 * 16.0 / 18.0, true)) },
    ],
};

/// Fluent's scroll arrows (up / down), 8 x 6.
pub static ARROW_UP: Shape = Shape { view: 8.0, parts: &[Part { d: "M 0 6 L 4 1 L 8 6 Z", color: None, stroke: None }] };
pub static ARROW_DOWN: Shape = Shape { view: 8.0, parts: &[Part { d: "M 0 1 L 8 1 L 4 6 Z", color: None, stroke: None }] };
