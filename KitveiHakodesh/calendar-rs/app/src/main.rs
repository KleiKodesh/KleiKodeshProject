//! The Klei Kodesh calendar: a program of its own (plain Win32, no WebView), sharing Kitvei
//! Hakodesh's daily-learning log and Windows reminders. A click on a learning line opens it in
//! Kitvei Hakodesh.

#![cfg_attr(windows, windows_subsystem = "windows")]

// Off Windows only the tests use these.
#[rustfmt::skip]
#[cfg_attr(not(windows), allow(dead_code))]
mod countries;
#[cfg_attr(not(windows), allow(dead_code))]
mod model;
#[cfg_attr(not(windows), allow(dead_code))]
mod system;
#[rustfmt::skip]
#[cfg_attr(not(windows), allow(dead_code))]
mod zman_labels;
#[cfg(windows)]
mod ui;

#[cfg(windows)]
fn main() {
    ui::run();
}

/// The window is Windows-only; elsewhere this builds for the model's tests.
#[cfg(not(windows))]
fn main() {
    eprintln!("The calendar runs on Windows.");
}
