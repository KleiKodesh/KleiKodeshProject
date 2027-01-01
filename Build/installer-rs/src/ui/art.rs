//! The pictures: product logos and icons (SVG paths, drawn by `gfx::rasterize`).

use super::gfx::{rgb, Part, Shape};

pub const KLEIKODESH_LOGO: &[u8] = include_bytes!("../../images/kleikodesh-logo.png");
pub const TUTOR_LOGO: &[u8] = include_bytes!("../../images/tutor.png");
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

/// An arrow at a row's end: it opens a page.
pub static OPENS_LEFT: Shape = Shape { view: 12.0, parts: &[Part { d: "M 8 1.5 L 3.5 6 L 8 10.5", color: None, stroke: Some((1.0, false)) }] };
pub static OPENS_RIGHT: Shape = Shape { view: 12.0, parts: &[Part { d: "M 4 1.5 L 8.5 6 L 4 10.5", color: None, stroke: Some((1.0, false)) }] };

/// Fluent's scroll arrows (up / down), 8 x 6.
pub static ARROW_UP: Shape = Shape { view: 8.0, parts: &[Part { d: "M 0 6 L 4 1 L 8 6 Z", color: None, stroke: None }] };
pub static ARROW_DOWN: Shape = Shape { view: 8.0, parts: &[Part { d: "M 0 1 L 8 1 L 4 6 Z", color: None, stroke: None }] };
