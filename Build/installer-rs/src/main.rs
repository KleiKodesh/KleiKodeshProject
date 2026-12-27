//! Klei Kodesh setup: one native exe, no runtime.
//!
//!   KleiKodeshSetup.exe                 install / update (window)
//!   KleiKodeshSetup.exe --manage        modify, repair or remove (window)
//!   KleiKodeshSetup.exe --uninstall     remove (window, opens on the modify screen)
//!   KleiKodeshSetup.exe --silent        install / update the installed products, no window
//!   KleiKodeshSetup.exe --silent --uninstall
//!   --lang he|en                        UI language (default: installed language, else Windows display language)
//!   --sandbox <dir>                     everything under <dir> + a test registry key
//!   --close-apps                        silent mode may close Word / the app
//!
//! The typing tutor's own releases carry this same program with the tutor's files alone (`pack-payload
//! --tutor-only`): it offers the tutor, and beside other installed products it changes nothing of theirs.
//!
//! Silent mode never shows the admin prompt: the service is not registered (or removed);
//! the app offers it once at first launch, or runs its own copy.
//! Silent exit codes: 0 done, 1 failed, 2 programs open (pass --close-apps to close them).
#![windows_subsystem = "windows"]

mod i18n;
mod install;
mod layout;
mod log;
mod payload;
mod products;
mod release_notes;
mod shot;
mod system;
mod ui;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use install::{apps::RunningApp, Action, Options, Request};
use layout::Layout;
use payload::Payload;
use products::Product;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let flag = |name: &str| args.iter().any(|a| a == name);
    let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();

    let layout = match value("--sandbox") {
        Some(dir) => Layout::sandbox(&PathBuf::from(dir)),
        None => Layout::real(),
    };
    // Windows older than 10: setup only uninstalls. With no install at all it says so and stops before anything
    // is written (no install folder, no setup.log); a silent uninstall then has nothing to do (exit 0). With any
    // install (products, saved state, uninstall entry or setup copy) it opens on the Manage screen so Uninstall
    // works; install::apply refuses everything else. On Windows 7 setup.exe itself most likely does not start
    // (the Rust standard library targets Windows 10; not checked on a Windows 7 machine).
    let old_windows = install::prereqs::older_than_windows10(&layout);
    if old_windows && !install::state::anything_installed(&layout) {
        if flag("--silent") && flag("--uninstall") {
            std::process::exit(0);
        }
        if !flag("--silent") {
            use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK, MB_RIGHT, MB_RTLREADING};
            let english = i18n::start_in_english(&args, None);
            let text = install::windows_too_old().text;
            let message = windows::core::HSTRING::from(if english { text.en } else { text.he });
            let style = if english { MB_OK | MB_ICONERROR } else { MB_OK | MB_ICONERROR | MB_RTLREADING | MB_RIGHT };
            unsafe { MessageBoxW(None, &message, windows::core::w!("Klei Kodesh Setup"), style) };
        }
        std::process::exit(1);
    }
    // The app starts setup from its updates folder, which then becomes setup's working
    // directory: a clean install could not delete that folder (os error 32). Work from
    // outside the install folder. Screenshot runs (--shot <relative folder>) keep theirs.
    if let Some(parent) = layout.install_dir.parent().filter(|_| layout.install_dir.is_absolute() && !flag("--shot")) {
        let _ = std::fs::create_dir_all(parent);
        let _ = std::env::set_current_dir(parent);
    }
    log::init(layout.install_dir.join(layout::LOG_FILE));
    // Release builds abort on panic with no window to show it: keep the reason in the log.
    std::panic::set_hook(Box::new(|info| log::line(&format!("panic: {info}"))));
    let english = i18n::start_in_english(&args, install::state::installed_language_is_english(&layout));
    let payload = Payload::of_current_exe().map(Arc::new);
    let installed = install::state::installed(&layout);
    // Modify / Uninstall in the tutor's own setup works as from the installed copy, which carries no files:
    // adding or repairing the other parts asks for the full setup.
    let manage = flag("--manage") || flag("--uninstall");
    let no_files = manage && !installed.is_empty() && (flag("--uninstall") || !flag("--silent"));
    let payload = payload.filter(|p| !(p.tutor_only() && no_files));

    if flag("--silent") {
        let code = run_silent(&layout, payload.as_deref(), &installed, flag("--uninstall"), flag("--clean"), flag("--close-apps"), english);
        std::process::exit(code);
    }

    let result = ui::run(ui::Context { layout, payload, installed, start_in_manage: manage, uninstall_only: old_windows }, english);
    if let Err(e) = result {
        log::line(&format!("ui error: {e}"));
    }
    ui::wait_for_launches();
}

/// No window: updates exactly what is installed (or installs everything on a fresh machine).
fn run_silent(layout: &Layout, payload: Option<&Payload>, installed: &HashSet<Product>, uninstall: bool, clean: bool, close_apps: bool, english: bool) -> i32 {
    // A fresh silent install brings everything but the opt-in standalone calendar.
    let products = if payload.is_some_and(Payload::tutor_only) {
        installed.iter().copied().chain([Product::TypingTutor]).collect()
    } else if installed.is_empty() {
        products::ALL.into_iter().filter(|p| *p != Product::CalendarApp).collect()
    } else {
        installed.clone()
    };
    let request = Request {
        action: if uninstall { Action::Uninstall } else { Action::Apply },
        products,
        options: Options::current(layout, payload, english),
        // --clean: the clean install the window offers (CI tests it without the window).
        clean: clean && !uninstall,
        addin_settings: None,
        delete_kitvei_files: false,
        delete_outside: None,
    };
    let reporter = SilentReporter { close_apps };
    match install::run(layout, payload, &request, &reporter) {
        Ok(()) => 0,
        Err(failure) if failure.apps_open => 2,
        Err(_) => 1,
    }
}

struct SilentReporter {
    close_apps: bool,
}

impl install::Reporter for SilentReporter {
    fn step(&self, text: i18n::Text) {
        log::line(text.en);
    }
    fn progress(&self, _: f32) {}
    fn confirm_close(&self, _: &[RunningApp]) -> bool {
        self.close_apps
    }
    fn may_elevate(&self) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A reporter that keeps the trait default, as the window's reporter does.
    struct Interactive;

    impl install::Reporter for Interactive {
        fn step(&self, _: i18n::Text) {}
        fn progress(&self, _: f32) {}
        fn confirm_close(&self, _: &[RunningApp]) -> bool {
            true
        }
    }

    #[test]
    fn silent_mode_never_elevates() {
        use install::Reporter;
        assert!(!SilentReporter { close_apps: false }.may_elevate());
        assert!(!SilentReporter { close_apps: true }.may_elevate());
    }

    #[test]
    fn interactive_mode_may_elevate() {
        use install::Reporter;
        assert!(Interactive.may_elevate());
    }
}
