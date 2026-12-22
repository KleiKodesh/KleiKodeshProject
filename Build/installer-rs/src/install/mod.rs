//! The install engine. A `Request` (what to do, which products, which options) runs as an
//! ordered list of steps on a worker thread; a `Reporter` carries progress to the UI (or
//! nowhere, in silent mode) and answers the one question the engine may ask: whether
//! running programs may be closed.

pub mod addin;
pub mod addin_settings;
pub mod apps;
pub mod calendar;
pub mod edge_app;
pub mod kitvei;
pub mod pdf_shell;
pub mod prereqs;
pub mod seforim_db;
pub mod service;
pub mod state;
pub mod tutor;

use std::collections::HashSet;

use crate::i18n::Text;
use crate::layout::{Layout, CALENDAR_DIR, CALENDAR_DLL, LOG_FILE, SETUP_EXE, TUTOR_DIR};
use crate::payload::{self, Payload, Selection};
use crate::products::Product;
use apps::RunningApp;

/// Every program of ours an install may have to close.
const ALL_APPS: [RunningApp; 3] = [RunningApp::Word, RunningApp::Kitvei, RunningApp::Calendar];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// Install or update the chosen products (new install, upgrade, Modify).
    Apply,
    /// Re-apply what is installed: files from the payload if we have one, all registrations.
    Repair,
    Uninstall,
}

#[derive(Clone, Debug)]
pub struct Options {
    pub desktop_shortcut: bool,
    pub open_with: bool,
    /// Explorer's PDF thumbnail and preview pane (while Kitvei Hakodesh is the default PDF program).
    pub pdf_preview: bool,
    /// The seforim.db Kitvei Hakodesh reads; empty = let the app find one.
    pub seforim_db: String,
    pub english: bool,
}

impl Options {
    /// What a fresh install offers, or, when already installed, what is set now - so an
    /// update keeps the user's choices.
    pub fn current(layout: &Layout, english: bool) -> Self {
        if state::installed(layout).is_empty() {
            return Self { desktop_shortcut: false, open_with: true, pdf_preview: true, seforim_db: seforim_db::current(layout), english };
        }
        Self {
            desktop_shortcut: kitvei::has_desktop_shortcut(layout),
            open_with: kitvei::has_open_with(layout),
            pdf_preview: pdf_shell::is_registered(layout),
            seforim_db: seforim_db::current(layout),
            english,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Request {
    pub action: Action,
    /// The products that should be installed when done (ignored for Uninstall).
    pub products: HashSet<Product>,
    pub options: Options,
    /// Remove the previous install first (files, caches, indexes, settings), then install.
    pub clean: bool,
    /// Word add-in options chosen in the installer; None = leave as they are.
    pub addin_settings: Option<addin_settings::AddinSettings>,
    /// Kitvei Hakodesh was installed and is now unticked: also delete its files and indexes
    /// (the user's choice). Otherwise they stay on disk, unused.
    pub delete_kitvei_files: bool,
    /// Uninstall: the data folders outside the install folder to delete (the user's ticks,
    /// see `state::external_data`); None = the defaults (silent uninstall).
    pub delete_outside: Option<Vec<std::path::PathBuf>>,
}

pub trait Reporter: Send {
    fn step(&self, text: Text);
    fn progress(&self, fraction: f32);
    /// Programs that must close. True = close them and continue; false = stop.
    fn confirm_close(&self, apps: &[RunningApp]) -> bool;
    /// May the service steps show the admin (UAC) prompt? Silent mode says no: nobody may be
    /// there to answer it (first sign-in, a user without the admin password), and the prompt
    /// waits forever. Without the registration the app offers it once at first launch (one
    /// prompt per user, never blocking; declined = it runs its own copy of the service).
    fn may_elevate(&self) -> bool {
        true
    }
}

/// Why an install stopped. `Text` is shown to the user as-is.
#[derive(Debug)]
pub struct Failure {
    pub text: Text,
    pub detail: String,
    /// Stopped because Word or the app stayed open (silent mode exits with 2).
    pub apps_open: bool,
}

impl Failure {
    fn new(text: Text, detail: impl Into<String>) -> Self {
        Self { text, detail: detail.into(), apps_open: false }
    }

    fn apps_open(text: Text, detail: impl Into<String>) -> Self {
        Self { apps_open: true, ..Self::new(text, detail) }
    }
}

/// The release version, stamped by build.ps1 (KK_VERSION); a dev build reports the crate version.
pub const VERSION: &str = match option_env!("KK_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

pub fn run(layout: &Layout, payload: Option<&Payload>, request: &Request, reporter: &dyn Reporter) -> Result<(), Failure> {
    crate::log::line(&format!("{:?} {:?}", request.action, request.products));
    let result = match request.action {
        Action::Uninstall => {
            let outside = request.delete_outside.clone().unwrap_or_else(|| state::default_external_deletes(layout));
            uninstall(layout, &outside, reporter)
        }
        Action::Apply | Action::Repair => apply(layout, payload, request, reporter),
    };
    match &result {
        Ok(()) => crate::log::line("done"),
        Err(f) => crate::log::line(&format!("failed: {} ({})", f.text.en, f.detail)),
    }
    result
}

fn apply(layout: &Layout, payload: Option<&Payload>, request: &Request, reporter: &dyn Reporter) -> Result<(), Failure> {
    let wanted = &request.products;
    // Before anything changes on disk (a clean install removes the previous one first): Windows 10 or later only.
    // Removing products still works on any Windows: a Modify that only removes goes its own way (no new files),
    // and a full uninstall never comes here.
    if !prereqs::windows10_or_later() {
        let before = state::installed(layout);
        if request.action == Action::Apply && !request.clean && wanted.is_subset(&before) && wanted.len() < before.len() {
            return remove_only(layout, request, &before, reporter);
        }
        return Err(windows_too_old());
    }
    // A cleanup an earlier uninstall left for the next sign-in must not touch this install.
    // Cancelled first: the clean step and the leftover sweep below schedule their own.
    crate::system::cleanup::cancel(layout);
    if request.clean {
        if payload.is_none() {
            return Err(Failure::new(
                Text::new("התקנה נקייה דורשת את קובץ ההתקנה המלא.", "A clean install needs the full setup file."),
                "clean install without payload",
            ));
        }
        remove_previous_install(layout, reporter)?;
    }
    sweep_leftovers(layout);
    let before = state::installed(layout);
    let core = wanted.iter().any(|p| p.needs_core_files());
    let core_before = before.iter().any(|p| p.needs_core_files());
    // Without Kitvei Hakodesh the add-in is installed alone: no service, no library files,
    // so nothing ever builds indexes. The add-in updates itself.
    let kitvei = wanted.contains(&Product::KitveiApp);
    let kitvei_before = before.contains(&Product::KitveiApp);
    let repair = request.action == Action::Repair;

    reporter.step(Text::new("בודק רכיבים נדרשים", "Checking requirements"));
    check_prerequisites(layout, wanted, reporter)?;

    // The calendar program is written or removed: it must be closed too.
    let calendar = wanted.contains(&Product::CalendarApp) || before.contains(&Product::CalendarApp);
    if calendar && !(core || core_before) {
        close_apps(layout, &[RunningApp::Calendar], reporter)?;
    }
    // Files are written (core) or the add-in changes: Word and the app must be closed.
    if core || core_before {
        let open: &[RunningApp] = if calendar { &ALL_APPS } else { &[RunningApp::Word, RunningApp::Kitvei] };
        close_apps(layout, open, reporter)?;
        reporter.step(Text::new("עוצר את שירות כתבי הקודש", "Stopping the Kitvei Hakodesh service"));
        service::stop(layout);
    }

    reporter.step(Text::new("מעתיק קבצים", "Copying files"));
    let selection = Selection { core, kitvei, tutor: wanted.contains(&Product::TypingTutor), calendar: wanted.contains(&Product::CalendarApp) };
    copy_files(layout, payload, selection, repair, reporter)?;
    reporter.progress(0.75);

    reporter.step(Text::new("רושם את הרכיבים", "Registering"));
    register_products(layout, wanted, &request.options)?;
    if wanted.contains(&Product::WordAddin) {
        addin_settings::migrate_sites_file(layout); // also on silent updates, which carry no settings
    }
    if let (true, Some(settings)) = (wanted.contains(&Product::WordAddin), &request.addin_settings) {
        settings.save(layout).map_err(|e| Failure::new(Text::new("שמירת אפשרויות התוסף נכשלה.", "Saving the add-in options failed."), e.to_string()))?;
    }
    if core_before && !core {
        pdf_shell::move_aside(layout); // Explorer may hold the PDF DLL; gone at next sign-in then
        remove_core_files(layout);
    }
    reporter.progress(0.85);

    if core && kitvei && !reporter.may_elevate() {
        crate::log::line("silent: service registration skipped (no admin prompt); the apps will start it themselves");
    } else if core && kitvei {
        reporter.step(Text::new("מתקין את שירות כתבי הקודש", "Installing the Kitvei Hakodesh service"));
        if !service::ensure_registered(layout, repair) {
            crate::log::line("service registration declined or failed; the apps will start it themselves");
        }
    } else if kitvei_before && !kitvei {
        // Also when the add-in goes too (no core files left): the service must not stay registered to deleted files.
        reporter.step(Text::new("מסיר את כתבי הקודש", "Removing Kitvei Hakodesh"));
        remove_service(layout, reporter);
        if core && request.delete_kitvei_files {
            pdf_shell::move_aside(layout); // Explorer may hold the PDF DLL; gone at next sign-in then
            payload::delete_kitvei_files(&layout.install_dir);
        }
    }

    reporter.step(Text::new("מסיים", "Finishing"));
    finish(layout, payload, wanted, request.options.english)?;
    reporter.progress(1.0);
    Ok(())
}

/// The message for Windows older than 10 (setup's window, and `main` before it writes anything).
pub fn windows_too_old() -> Failure {
    Failure::new(Text::new("התוכנה דורשת Windows 10 ומעלה.", "This software requires Windows 10 or later."), "windows older than 10")
}

/// Windows older than 10: a Modify that only removes products. The products kept stay exactly as installed
/// (no files of this setup are written, the installed version is kept); the ones dropped are unregistered and,
/// as in `apply`, the shared files go when neither the add-in nor the app is left. Nothing left = as `apply`:
/// the install folder (setup copy, log) and the uninstall entry stay; data outside is never touched here.
fn remove_only(layout: &Layout, request: &Request, before: &HashSet<Product>, reporter: &dyn Reporter) -> Result<(), Failure> {
    let wanted = &request.products;
    // Options or add-in settings changed in the same Modify cannot be applied without writing this setup's
    // files: refuse the whole request rather than report success with those changes lost.
    if options_changed(layout, request) {
        return Err(Failure::new(
            Text::new(
                "ב-Windows ישן מ-10 אפשר רק להסיר רכיבים. החזר את האפשרויות למצבן הקודם ונסה שוב.",
                "On Windows older than 10 setup can only remove components. Put the options back as they were and try again.",
            ),
            "windows older than 10: options changed together with a removal",
        ));
    }
    crate::log::line("Windows older than 10: removing products only, nothing new is written");
    let core = wanted.iter().any(|p| p.needs_core_files());
    let core_before = before.iter().any(|p| p.needs_core_files());
    let calendar_before = before.contains(&Product::CalendarApp);
    if core_before {
        let open: &[RunningApp] = if calendar_before { &ALL_APPS } else { &[RunningApp::Word, RunningApp::Kitvei] };
        close_apps(layout, open, reporter)?;
        service::stop(layout);
    } else if calendar_before {
        close_apps(layout, &[RunningApp::Calendar], reporter)?;
    }
    reporter.step(Text::new("מסיר רכיבים", "Removing components"));
    for product in before.difference(wanted) {
        match product {
            Product::WordAddin => addin::unregister(layout),
            Product::KitveiApp => {
                kitvei::unregister(layout);
                remove_service(layout, reporter);
                if request.delete_kitvei_files {
                    pdf_shell::move_aside(layout);
                    payload::delete_kitvei_files(&layout.install_dir);
                }
            }
            Product::TypingTutor => tutor::unregister(layout),
            Product::CalendarApp => calendar::unregister(layout),
        }
    }
    if core_before && !core {
        pdf_shell::move_aside(layout); // Explorer may hold the PDF DLL; gone at next sign-in then
        remove_core_files(layout);
    }
    let failed = |e: std::io::Error| Failure::new(Text::new("שמירת פרטי ההתקנה נכשלה.", "Saving the install details failed."), e.to_string());
    let version = state::installed_version(layout).unwrap_or_else(|| VERSION.to_string());
    state::save(layout, wanted, &version).map_err(failed)?;
    state::write_uninstall_entry(layout, &version, folder_size_kb(&layout.install_dir), request.options.english).map_err(failed)?;
    reporter.progress(1.0);
    Ok(())
}

/// A kept product's options or the add-in's settings differ from what is installed now (what Modify shows
/// at start: `Options::current`, `AddinSettings::load`).
fn options_changed(layout: &Layout, request: &Request) -> bool {
    let kept = &request.products;
    let now = Options::current(layout, request.options.english);
    let o = &request.options;
    let shortcuts = [Product::KitveiApp, Product::TypingTutor, Product::CalendarApp].iter().any(|p| kept.contains(p));
    let kitvei = kept.contains(&Product::KitveiApp);
    let addin =
        kept.contains(&Product::WordAddin) && request.addin_settings.as_ref().is_some_and(|edited| *edited != addin_settings::AddinSettings::load(layout));
    (shortcuts && o.desktop_shortcut != now.desktop_shortcut)
        || (kitvei && (o.open_with != now.open_with || o.pdf_preview != now.pdf_preview || o.seforim_db != now.seforim_db))
        || addin
}

/// Clean install, first half: everything the previous install left goes - registrations,
/// settings, files, caches and indexes. The service registration stays; it is pointed at
/// the fresh files again right after.
fn remove_previous_install(layout: &Layout, reporter: &dyn Reporter) -> Result<(), Failure> {
    close_apps(layout, &ALL_APPS, reporter)?;
    reporter.step(Text::new("מסיר את ההתקנה הקודמת", "Removing the previous install"));
    service::stop(layout);
    addin::unregister(layout);
    kitvei::unregister(layout);
    tutor::unregister(layout);
    calendar::unregister(layout);
    // As before: only the library index outside the install folder goes; the user-space and
    // HebrewBooks data stay (updates and Modify never delete them).
    let library_index: Vec<_> = state::external_data(layout).into_iter().filter(|d| d.section == "FtsIndex").flat_map(|d| d.delete).collect();
    state::forget_everything(layout, &library_index);
    // Never stop here: something still holding a file (our own program that did not exit, a
    // folder in use) is ended or waited out, and what is still locked after that is left for
    // the fresh files to overwrite (extraction keeps a locked file as it is).
    for round in 1..=3 {
        if !layout.install_dir.exists() {
            break;
        }
        let left = clear_install_folder(layout);
        if left == 0 {
            break;
        }
        crate::log::line(&format!("clean: {left} item(s) still in use after round {round}"));
        if round < 3 && !layout.sandboxed {
            for exe in [crate::layout::KITVEI_EXE, crate::layout::CALENDAR_EXE, crate::layout::SERVICE_EXE] {
                crate::system::processes::kill_all_except_build_output(exe);
            }
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
    }
    crate::log::init(layout.install_dir.join(crate::layout::LOG_FILE));
    reporter.progress(0.1);
    Ok(())
}

/// Empties the install folder. A file still held open (a DLL Explorer or Word loaded, the
/// running setup.exe the app or the add-in started from its updates folder) cannot be
/// deleted but can be renamed: such files move into a side folder that is deleted at the
/// next sign-in, so they never block the fresh install. A folder holding an open file
/// cannot be renamed, so folders are emptied file by file.
/// Best effort: returns how many items could be neither deleted nor moved aside.
fn clear_install_folder(layout: &Layout) -> usize {
    let aside = layout.install_dir.join(ASIDE_DIR);
    let mut left = 0;
    clear_folder(&layout.install_dir, &aside, &mut left);
    if aside.exists() {
        crate::system::cleanup::delete_folder_at_sign_in(layout, &aside);
    }
    left
}

/// Locked files a clean install moved aside.
const ASIDE_DIR: &str = ".removed";

/// Deletes what earlier runs could not: the `.removed` folder and the PDF DLL uninstall
/// renamed. Runs on every install, since `cleanup::cancel` drops their sign-in delete. The
/// sign-in cleanup holds one command only, so a still-locked DLL joins `.removed` and that
/// one folder is scheduled.
fn sweep_leftovers(layout: &Layout) {
    let aside = layout.install_dir.join(ASIDE_DIR);
    let old_dll = pdf_shell::old_dll(layout);
    if old_dll.exists() && std::fs::remove_file(&old_dll).is_err() {
        let _ = std::fs::create_dir_all(&aside);
        if let Err(e) = std::fs::rename(&old_dll, aside.join(pdf_shell::OLD_DLL)) {
            crate::log::line(&format!("could not move the old PDF DLL aside: {e}"));
        }
    }
    if aside.exists() {
        let _ = std::fs::remove_dir_all(&aside);
        if aside.exists() {
            crate::system::cleanup::delete_folder_at_sign_in(layout, &aside);
        }
    }
}

/// Deletes what it can under `dir`; a locked file is moved into `aside`. Counts in `left`
/// what could be neither (a folder still in use stays, emptied as far as possible).
fn clear_folder(dir: &std::path::Path, aside: &std::path::Path, left: &mut usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        *left += 1;
        return;
    };
    for path in entries.flatten().map(|e| e.path()) {
        if path == aside {
            continue;
        }
        if path.is_dir() {
            if std::fs::remove_dir_all(&path).is_err() {
                clear_folder(&path, aside, left);
                if let Err(e) = std::fs::remove_dir(&path) {
                    crate::log::line(&format!("folder in use, kept: {} ({e})", path.display()));
                    *left += 1;
                }
            }
        } else if let Err(e) = std::fs::remove_file(&path) {
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let moved = std::fs::create_dir_all(aside).and_then(|()| std::fs::rename(&path, aside.join(format!("{stamp}-{name}"))));
            match moved {
                Ok(()) => crate::log::line(&format!("in use, moved aside: {} ({e})", path.display())),
                Err(e2) => {
                    crate::log::line(&format!("in use, kept: {} ({e}; move: {e2})", path.display()));
                    *left += 1;
                }
            }
        }
    }
}

fn uninstall(layout: &Layout, delete_outside: &[std::path::PathBuf], reporter: &dyn Reporter) -> Result<(), Failure> {
    close_apps(layout, &ALL_APPS, reporter)?;
    reporter.step(Text::new("עוצר את שירות כתבי הקודש", "Stopping the Kitvei Hakodesh service"));
    service::stop(layout);
    remove_service(layout, reporter);
    reporter.progress(0.3);

    reporter.step(Text::new("מסיר את הרישומים", "Removing registrations"));
    addin::unregister(layout);
    kitvei::unregister(layout);
    tutor::unregister(layout);
    calendar::unregister(layout);
    state::forget_everything(layout, delete_outside);
    for dir in layout.start_menu_dirs() {
        let _ = std::fs::remove_dir(dir);
    }
    reporter.progress(0.6);

    reporter.step(Text::new("מוחק קבצים", "Deleting files"));
    delete_shadow_copies(layout);
    delete_install_folder(layout);
    reporter.progress(1.0);
    Ok(())
}

/// Deleting the service registration needs admin; silent mode leaves it (see `may_elevate`).
fn remove_service(layout: &Layout, reporter: &dyn Reporter) {
    if reporter.may_elevate() {
        service::remove(layout);
    } else {
        crate::log::line("silent: service registration left in place (no admin prompt)");
    }
}

fn check_prerequisites(layout: &Layout, wanted: &HashSet<Product>, reporter: &dyn Reporter) -> Result<(), Failure> {
    let core = wanted.iter().any(|p| p.needs_core_files());
    if core && !prereqs::dotnet48_installed() {
        prereqs::open_page(prereqs::DOTNET_PAGE);
        return Err(Failure::new(
            Text::new(
                "נדרש ‎.NET Framework 4.8. דף ההורדה נפתח; התקינו ונסו שוב.",
                ".NET Framework 4.8 is required. The download page is open; install it and try again.",
            ),
            "dotnet48 missing",
        ));
    }
    if wanted.contains(&Product::WordAddin) && !prereqs::vsto_runtime_installed() {
        prereqs::open_page(prereqs::VSTO_PAGE);
        return Err(Failure::new(
            Text::new(
                "נדרש רכיב VSTO של Office. דף ההורדה נפתח; התקינו ונסו שוב.",
                "The Office VSTO runtime is required. The download page is open; install it and try again.",
            ),
            "vsto runtime missing",
        ));
    }
    if core && !prereqs::webview2_installed() {
        reporter.step(Text::new("מתקין את רכיב התצוגה של Microsoft Edge", "Installing the Microsoft Edge WebView2 runtime"));
        prereqs::install_webview2(&layout.install_dir.join("setup-downloads"))
            .map_err(|e| Failure::new(Text::new("התקנת WebView2 נכשלה.", "Installing WebView2 failed."), e))?;
    }
    if wanted.contains(&Product::TypingTutor) && edge_app::edge_exe().is_none() {
        return Err(Failure::new(Text::new("ההקלדה העיוורת דורשת את Microsoft Edge.", "Touch Typing needs Microsoft Edge."), "edge missing"));
    }
    Ok(())
}

fn close_apps(layout: &Layout, candidates: &[RunningApp], reporter: &dyn Reporter) -> Result<(), Failure> {
    // The sandbox writes nothing the real Word or app could be holding.
    if layout.sandboxed {
        return Ok(());
    }
    let open = apps::running(candidates);
    if open.is_empty() {
        return Ok(());
    }
    if !reporter.confirm_close(&open) {
        return Err(Failure::apps_open(Text::new("ההתקנה בוטלה.", "Setup was cancelled."), "user kept apps open"));
    }
    reporter.step(Text::new("סוגר תוכנות פתוחות", "Closing open programs"));
    let stuck = apps::close(&open);
    if !stuck.is_empty() {
        // Named: "Word could not be closed", "Word, the calendar could not be closed". One message
        // per failed install, so leaking it for the 'static Text is harmless.
        let names = |english: bool| stuck.iter().map(|a| a.name().get(english)).collect::<Vec<_>>().join(", ");
        let leak = |s: String| -> &'static str { Box::leak(s.into_boxed_str()) };
        let text = Text::new(
            leak(format!("לא ניתן היה לסגור את: {}. סגרו ונסו שוב.", names(false))),
            leak(format!("Could not close: {}. Close {} and try again.", names(true), if stuck.len() > 1 { "them" } else { "it" })),
        );
        let exes = stuck.iter().map(|a| a.exe_name()).collect::<Vec<_>>().join(", ");
        return Err(Failure::apps_open(text, format!("did not exit: {exes}")));
    }
    Ok(())
}

fn copy_files(layout: &Layout, payload: Option<&Payload>, selection: Selection, repair: bool, reporter: &dyn Reporter) -> Result<(), Failure> {
    let missing_core = selection.core && (!layout.file(crate::layout::VSTO_MANIFEST).exists() || (selection.kitvei && !layout.service_exe().exists()));
    let missing_tutor = selection.tutor && !tutor::is_installed(layout);
    let missing_calendar = selection.calendar && !calendar::has_program(layout);
    let Some(payload) = payload else {
        // The setup copy kept in the install folder carries no files: fine for changing
        // registrations, not for adding files that are not there.
        if missing_core || missing_tutor || missing_calendar {
            let text = if repair {
                Text::new("חסרים קבצים. כדי לתקן הריצו את קובץ ההתקנה המלא של כלי קודש.", "Files are missing. To repair, run the full Klei Kodesh setup file.")
            } else {
                Text::new("כדי להוסיף רכיב זה הריצו את קובץ ההתקנה המלא של כלי קודש.", "To add this part, run the full Klei Kodesh setup file.")
            };
            return Err(Failure::new(text, "no payload"));
        }
        return Ok(());
    };
    // Explorer may still hold the PDF shell DLL: it is renamed so the new one can be written.
    pdf_shell::move_aside(layout);
    payload
        .extract(&layout.install_dir, selection, |f| reporter.progress(0.1 + f * 0.6))
        .map_err(|e| Failure::new(Text::new("העתקת הקבצים נכשלה.", "Copying the files failed."), e.to_string()))?;
    if selection.core {
        payload::purge_stale_files(&layout.install_dir);
        payload::purge_lucene_indexes(&layout.install_dir);
    }
    Ok(())
}

fn register_products(layout: &Layout, wanted: &HashSet<Product>, options: &Options) -> Result<(), Failure> {
    let failed = |e: std::io::Error| Failure::new(Text::new("הרישום נכשל.", "Registration failed."), e.to_string());
    if wanted.contains(&Product::WordAddin) {
        addin::register(layout, options.english).map_err(failed)?;
    } else {
        addin::unregister(layout);
    }
    if wanted.contains(&Product::KitveiApp) {
        kitvei::register(layout, options.desktop_shortcut, options.open_with, options.pdf_preview, options.english).map_err(failed)?;
        seforim_db::save(layout, &options.seforim_db).map_err(failed)?;
    } else {
        kitvei::unregister(layout);
    }
    if wanted.contains(&Product::TypingTutor) {
        tutor::register(layout, options.desktop_shortcut, options.english).map_err(failed)?;
    } else {
        tutor::unregister(layout);
    }
    if wanted.contains(&Product::CalendarApp) {
        calendar::register(layout, options.desktop_shortcut, options.english).map_err(failed)?;
    } else {
        calendar::unregister(layout);
    }
    Ok(())
}

fn finish(layout: &Layout, payload: Option<&Payload>, wanted: &HashSet<Product>, english: bool) -> Result<(), Failure> {
    let failed = |e: std::io::Error| Failure::new(Text::new("שמירת פרטי ההתקנה נכשלה.", "Saving the install details failed."), e.to_string());
    // Keep a payload-free copy of this setup in the install folder for Modify / Uninstall.
    // The installed copy itself runs without a payload and is already in place.
    if let Some(payload) = payload {
        payload.write_bare_exe(&layout.installed_setup_exe()).map_err(failed)?;
    }
    state::save(layout, wanted, VERSION).map_err(failed)?;
    state::write_uninstall_entry(layout, VERSION, folder_size_kb(&layout.install_dir), english).map_err(failed)?;
    state::set_addin_language(layout, english);
    let _ = std::fs::remove_dir_all(layout.install_dir.join("setup-downloads"));
    Ok(())
}

/// Neither the add-in nor the app is wanted any more: remove their files, keep the
/// tutor, the calendar (with its library), the setup copy and the log.
fn remove_core_files(layout: &Layout) {
    let Ok(entries) = std::fs::read_dir(&layout.install_dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let calendar = layout.install_dir.join(CALENDAR_DIR).exists();
        if [TUTOR_DIR, CALENDAR_DIR, SETUP_EXE, LOG_FILE].iter().any(|keep| name.eq_ignore_ascii_case(keep))
            || (calendar && name.eq_ignore_ascii_case(CALENDAR_DLL))
        {
            continue;
        }
        let path = entry.path();
        let _ = if path.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
    }
}

/// Word loads the add-in's DLLs through .NET shadow copies in `%LOCALAPPDATA%\assembly\dl3`
/// (`<x>\<y>\<name hash>\<version>\Name.DLL` + `__AssemblyInfo__.ini`), which outlive the
/// install folder. A version folder is ours when its `__AssemblyInfo__.ini` (UTF-16) names a
/// `file:///` URL inside the install folder; other programs' copies are left alone. Word is closed by now.
fn delete_shadow_copies(layout: &Layout) {
    if layout.sandboxed {
        return;
    }
    let Some(local) = std::env::var_os("LOCALAPPDATA") else { return };
    let prefix = format!("file:///{}/", layout.install_dir.display().to_string().replace('\\', "/").trim_end_matches('/')).to_lowercase();
    let is_ours = |version_dir: &std::path::Path| -> bool {
        let Ok(bytes) = std::fs::read(version_dir.join("__AssemblyInfo__.ini")) else { return false };
        let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes(*c)).collect();
        String::from_utf16_lossy(&units).to_lowercase().contains(&prefix)
    };
    let dirs = |p: &std::path::Path| -> Vec<std::path::PathBuf> {
        std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()
    };
    let root = std::path::Path::new(&local).join(r"assembly\dl3");
    for a in dirs(&root) {
        for b in dirs(&a) {
            for name_dir in dirs(&b) {
                for version_dir in dirs(&name_dir) {
                    if is_ours(&version_dir) {
                        if let Err(e) = std::fs::remove_dir_all(&version_dir) {
                            crate::log::line(&format!("shadow copy left: {} ({e})", version_dir.display()));
                        }
                    }
                }
                let _ = std::fs::remove_dir(&name_dir); // only when now empty
            }
        }
    }
}

/// The running uninstaller lives in the folder it removes, so the last delete is left to
/// a detached cmd.exe that waits for this process to exit.
fn delete_install_folder(layout: &Layout) {
    let dir = layout.install_dir.display().to_string();
    let running_from_inside = std::env::current_exe().is_ok_and(|exe| exe.starts_with(&layout.install_dir));
    if running_from_inside {
        let _ = crate::system::launch::detached_cmd(&format!("ping -n 4 127.0.0.1 >nul & rmdir /s /q \"{dir}\""));
    } else {
        let _ = std::fs::remove_dir_all(&layout.install_dir);
    }
    // Explorer's helpers may still hold the PDF shell DLL: the folder goes at the next sign-in.
    // (Removed by an install first, so it can never delete a newer one.)
    // Only when that DLL was installed: otherwise nothing can hold the folder and no entry is left behind.
    if pdf_shell::was_installed(layout) {
        crate::system::cleanup::delete_folder_at_sign_in(layout, &layout.install_dir);
    }
}

fn folder_size_kb(dir: &std::path::Path) -> u32 {
    fn size(dir: &std::path::Path) -> u64 {
        std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .flatten()
                    .map(|e| {
                        let p = e.path();
                        if p.is_dir() {
                            size(&p)
                        } else {
                            e.metadata().map(|m| m.len()).unwrap_or(0)
                        }
                    })
                    .sum()
            })
            .unwrap_or(0)
    }
    (size(dir) / 1024).min(u32::MAX as u64) as u32
}
