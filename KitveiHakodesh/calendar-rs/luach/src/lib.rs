//! The Hebrew calendar of the Kitvei Hakodesh calendar app.
//!
//! A port of the parts of hebcal (<https://github.com/hebcal>: `@hebcal/hdate`, `@hebcal/core`,
//! GPL-2.0-or-later, Danny Sadinoff, Michael J. Radwin and others) that the app's calendar widget
//! uses, the daily-learning cycles of `@hebcal/learning` (BSD-2-Clause), and the widget's own choices
//! of what to show ([`day`], [`learning`]). `tests/parity.rs` checks every
//! string against hebcal itself (the versions in `vue-frontend/package-lock.json`).

pub mod calendar;
pub mod day;
pub mod event;
pub mod hdate;
mod he_po;
pub mod holidays;
pub mod home_learning;
pub mod learning;
#[rustfmt::skip]
mod learning_data;
pub mod molad;
pub mod sedra;
pub mod text;

pub use day::{
    Candles, Fast, FastEdge, MonthCell, Shown, WeekDay, holy_day_edges, is_holy, month_cell, month_cell_of, week_day,
    week_day_of,
};
pub use hdate::HDate;
pub use home_learning::{LearningItem, learning_items};
pub use learning::{DailyLearning, daily_learning};
