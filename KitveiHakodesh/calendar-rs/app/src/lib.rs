//! The Klei Kodesh calendar's window (plain Win32, no WebView), sharing Kitvei Hakodesh's
//! daily-learning log and Windows reminders. It is linked into kleikodesh_calendar.dll; the tiny
//! kleikodesh-calendar.exe (calendar-rs/launcher) calls [`run`] through `kk_calendar_run`.

// Off Windows only the tests use these.
#[cfg_attr(not(windows), allow(dead_code))]
mod model;
#[cfg_attr(not(windows), allow(dead_code))]
mod system;
#[cfg(windows)]
mod ui;

/// Opens the calendar window and returns when it closes.
#[cfg(windows)]
pub fn run() {
    ui::run();
}
