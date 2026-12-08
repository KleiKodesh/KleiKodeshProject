//! The calendar's library: Hebrew dates, Torah holidays, zmanim, places and daily learning.
//! Linked into kleikodesh_calendar.dll (calendar-rs/dll), whose C API calls [`api::call`].

pub mod api;
#[rustfmt::skip]
mod countries;
pub mod model;
#[rustfmt::skip]
mod zman_labels;
