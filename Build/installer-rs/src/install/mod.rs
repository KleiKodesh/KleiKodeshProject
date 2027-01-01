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
pub mod library_download;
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
use prereqs::Component;

/// Every program of ours an install may have to close.
const ALL_APPS: [RunningApp; 3] = [RunningApp::Word, RunningApp::Kitvei, RunningApp::Calendar];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// Install or update the chosen products (new install, upgrade, Modify).
    Apply,
    /// Re-apply what is installed: files from the payload if we have one, all registrations.
    Repair,
    /// Save only the options: they are chosen after a first install, and set when its last page is done.
    SaveOptions,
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
    /// Nothing extra: what a first install from the window starts with, until the user has chosen.
    pub fn none(english: bool) -> Self {
        Self { desktop_shortcut: false, open_with: false, pdf_preview: false, seforim_db: String::new(), english }
    }

    /// What a fresh install offers, or, when already installed, what is set now - so an
    /// update keeps the user's choices.
    pub fn current(layout: &Layout, english: bool) -> Self {
        let installed = state::installed(layout);
        // The Word add-in reads the same library as the app: with either one here this is no new install.
        let reads_library = installed.contains(&Product::KitveiApp) || installed.contains(&Product::WordAddin);
        let seforim_db = if reads_library { seforim_db::current(layout) } else { seforim_db::for_new_install(layout) };
        if installed.is_empty() {
            return Self { desktop_shortcut: false, open_with: true, pdf_preview: true, seforim_db, english };
        }
        Self {
            desktop_shortcut: match () {
                _ if installed.contains(&Product::KitveiApp) => kitvei::has_desktop_shortcut(layout),
                _ if installed.contains(&Product::TypingTutor) => tutor::has_desktop_shortcut(layout),
                _ => calendar::has_desktop_shortcut(layout),
            },
            open_with: kitvei::has_open_with(layout),
            pdf_preview: pdf_shell::is_registered(layout),
            seforim_db,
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
    /// Another library was chosen while one is being downloaded: the download stops when the choice is saved.
    pub stop_download: bool,
    /// Remove the previous install first (files, caches, the library index, settings; see `clean_deletes`), then install.
    pub clean: bool,
    /// Clean install: the folder indexes to delete too, by section (the user's ticks, see
    /// `state::folder_indexes`). The others are kept, so silent mode keeps them all.
    pub clean_deletes: Vec<&'static str>,
    /// Word add-in options chosen in the installer; None = leave as they are.
    pub addin_settings: Option<addin_settings::AddinSettings>,
    /// Kitvei Hakodesh was installed and is now unticked: also delete its files, indexes and
    /// downloaded library (the user's choice). Otherwise they stay on disk, unused.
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
    /// Word runs with no window, so the user cannot close it. True = end it (unsaved work in it is lost).
    /// Silent mode says no: only the user may decide that.
    fn confirm_end_hidden_word(&self) -> bool {
        false
    }
    /// Something of Microsoft's is missing that only the user can install. True = look again; false = stop.
    /// Nothing was changed yet. Silent mode says no.
    fn confirm_component(&self, _: Component) -> bool {
        false
    }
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
    /// The user chose to stop, when asked.
    pub cancelled: bool,
}

impl Failure {
    fn new(text: Text, detail: impl Into<String>) -> Self {
        Self { text, detail: detail.into(), apps_open: false, cancelled: false }
    }

    fn apps_open(text: Text, detail: impl Into<String>) -> Self {
        Self { apps_open: true, ..Self::new(text, detail) }
    }

    fn cancelled(self) -> Self {
        Self { cancelled: true, ..self }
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
        Action::SaveOptions => save_options(layout, request),
    };
    match &result {
        Ok(()) => crate::log::line("done"),
        Err(f) => crate::log::line(&format!("failed: {} ({})", f.text.en, f.detail)),
    }
    result
}

/// The options after a first install, and the language, which may have been changed since.
fn save_options(layout: &Layout, request: &Request) -> Result<(), Failure> {
    register_products(layout, &request.products, request)?;
    state::set_addin_language(layout, request.options.english);
    let named = state::name_uninstall_entry(layout, request.options.english);
    named.map_err(|e| Failure::new(Text::new("שמירת פרטי ההתקנה נכשלה.", "Saving the install details failed."), e.to_string()))
}

fn apply(layout: &Layout, payload: Option<&Payload>, request: &Request, reporter: &dyn Reporter) -> Result<(), Failure> {
    let wanted = &request.products;
    // Before anything changes on disk (a clean install removes the previous one first): Windows 10 or later only.
    // On older Windows setup only uninstalls (Action::Uninstall never comes here); install, update, Modify and
    // Repair all stop here.
    if prereqs::older_than_windows10(layout) {
        return Err(windows_too_old());
    }
    reporter.step(Text::new("בודק רכיבים נדרשים", "Checking requirements"));
    check_prerequisites(layout, wanted, reporter)?;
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
        remove_previous_install(layout, request, reporter)?;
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
    register_products(layout, wanted, request)?;
    if core_before && !core {
        pdf_shell::move_aside(layout); // Explorer may hold the PDF DLL; gone at next sign-in then
        remove_core_files(layout, request.delete_kitvei_files);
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
        library_download::forget(layout);
        if core && request.delete_kitvei_files {
            pdf_shell::move_aside(layout); // Explorer may hold the PDF DLL; gone at next sign-in then
            payload::delete_kitvei_files(&layout.install_dir);
            delete_downloaded_library(layout);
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

/// Clean install, first half: everything the previous install left goes - registrations,
/// settings, files, caches and the library index. The folder indexes (HebrewBooks, the user's own
/// folders) stay unless the user ticked them, beside the app and in a chosen folder alike; so do the library
/// the app downloaded and the buttons the user took off Word's ribbon. The service registration stays; it is pointed at
/// the fresh files again right after.
fn remove_previous_install(layout: &Layout, request: &Request, reporter: &dyn Reporter) -> Result<(), Failure> {
    close_apps(layout, &ALL_APPS, reporter)?;
    reporter.step(Text::new("מסיר את ההתקנה הקודמת", "Removing the previous install"));
    service::stop(layout);
    addin::unregister(layout);
    kitvei::unregister(layout);
    tutor::unregister(layout);
    calendar::unregister(layout);
    // Read before the registry is wiped, and after the service stopped writing.
    let (delete, keep): (Vec<_>, Vec<_>) = state::folder_indexes(layout).into_iter().partition(|k| request.clean_deletes.contains(&k.section));
    // Without Kitvei Hakodesh nothing reads them: its own "also delete its indexes" tick decides.
    let keep_inside = request.products.contains(&Product::KitveiApp) || !request.delete_kitvei_files;
    let mut keep: Vec<_> = if keep_inside { keep.into_iter().flat_map(|k| k.inside).collect() } else { Vec::new() };
    let library = layout.install_dir.join(DOWNLOADED_LIBRARY_DIR);
    let kept = if keep_inside { library } else { library.join(NOTES_DIR) };
    if kept.is_dir() {
        keep.push(kept);
    }
    for dir in &keep {
        crate::log::line(&format!("clean: kept {}", dir.display()));
    }
    let mut outside: Vec<_> = state::external_data(layout).into_iter().filter(|d| d.section == "FtsIndex").flat_map(|d| d.delete).collect();
    outside.extend(delete.into_iter().flat_map(|k| k.outside));
    let ribbon = addin_settings::ribbon_choices(layout);
    state::forget_everything(layout, &outside, &keep);
    addin_settings::restore_ribbon_choices(layout, &ribbon);
    // Never stop here: something still holding a file (our own program that did not exit, a
    // folder in use) is ended or waited out, and what is still locked after that is left for
    // the fresh files to overwrite (extraction keeps a locked file as it is).
    for round in 1..=3 {
        if !layout.install_dir.exists() {
            break;
        }
        let left = clear_install_folder(layout, &keep);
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
/// The folders in `keep` (and those on the way to them) stay.
/// Best effort: returns how many items could be neither deleted nor moved aside.
fn clear_install_folder(layout: &Layout, keep: &[std::path::PathBuf]) -> usize {
    let aside = layout.install_dir.join(ASIDE_DIR);
    let mut left = 0;
    clear_folder(&layout.install_dir, &aside, keep, &mut left);
    if aside.exists() {
        crate::system::cleanup::delete_folder_at_sign_in(layout, &aside);
    }
    left
}

/// The library the app downloaded, gigabytes of it, with the user's notes (Core SeforimLibraryDownloadLocations.Folder).
const DOWNLOADED_LIBRARY_DIR: &str = "books";
/// In it: the user's notes, highlights and bookmarks (Core's user_settings.db).
const NOTES_DIR: &str = "Settings";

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

/// `path` is `folder` or under it, by Windows' rules (letter case does not count).
fn is_under(path: &std::path::Path, folder: &std::path::Path) -> bool {
    let lower = |p: &std::path::Path| std::path::PathBuf::from(p.to_string_lossy().to_lowercase());
    lower(path).starts_with(lower(folder))
}

/// Deletes what it can under `dir`; a locked file is moved into `aside`. Counts in `left`
/// what could be neither (a folder still in use stays, emptied as far as possible).
fn clear_folder(dir: &std::path::Path, aside: &std::path::Path, keep: &[std::path::PathBuf], left: &mut usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        *left += 1;
        return;
    };
    for path in entries.flatten().map(|e| e.path()) {
        if path == aside || keep.iter().any(|k| is_under(&path, k)) {
            continue;
        }
        if keep.iter().any(|k| is_under(k, &path)) {
            clear_folder(&path, aside, keep, left);
        } else if path.is_dir() {
            if std::fs::remove_dir_all(&path).is_err() {
                clear_folder(&path, aside, keep, left);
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
    state::forget_everything(layout, delete_outside, &[]);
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
    while let Some(component) = prereqs::missing_component(core, wanted.contains(&Product::WordAddin)) {
        if !reporter.confirm_component(component) {
            let text = Text::new("חסר במחשב רכיב של מיקרוסופט.", "A Microsoft component is missing.");
            return Err(Failure::new(text, format!("{} missing", component.name())).cancelled());
        }
    }
    // Missing or too old. Without internet this can't work: the install goes on, and the last screen (and the app,
    // each time it opens) tells the user how to update it.
    let kitvei = wanted.contains(&Product::KitveiApp);
    if core && !prereqs::webview2_ready(kitvei) {
        reporter.step(Text::new("מעדכן את הרכיב WebView2 של מיקרוסופט", "Updating Microsoft WebView2"));
        if let Err(e) = prereqs::install_webview2(&layout.install_dir.join("setup-downloads")) {
            crate::log::line(&format!("webview2 setup failed: {e}"));
        }
    }
    if core && !prereqs::webview2_ready(kitvei) {
        crate::log::line("webview2 is still missing or too old; the user is told");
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
    if open.contains(&RunningApp::Word) {
        apps::log_word("open");
    }
    if !reporter.confirm_close(&open) {
        return Err(Failure::apps_open(Text::new("ההתקנה בוטלה.", "Setup was cancelled."), "user kept apps open").cancelled());
    }
    reporter.step(Text::new("סוגר תוכנות פתוחות", "Closing open programs"));
    let mut stuck = apps::close(&open);
    if !stuck.hidden_word.is_empty() {
        if !reporter.confirm_end_hidden_word() {
            return Err(Failure::apps_open(Text::new("ההתקנה בוטלה.", "Setup was cancelled."), "Word runs with no window and was not ended").cancelled());
        }
        if apps::end_hidden_word(&stuck.hidden_word) {
            stuck.apps.retain(|app| *app != RunningApp::Word);
        }
    }
    if !stuck.apps.is_empty() {
        // Named: "Word could not be closed", "Word, the calendar could not be closed". One message
        // per failed install, so leaking it for the 'static Text is harmless.
        let names = |english: bool| stuck.apps.iter().map(|a| a.name().get(english)).collect::<Vec<_>>().join(", ");
        let leak = |s: String| -> &'static str { Box::leak(s.into_boxed_str()) };
        let text = Text::new(
            leak(format!("לא ניתן היה לסגור את: {}. סגור ונסה שוב.", names(false))),
            leak(format!("Could not close: {}. Close {} and try again.", names(true), if stuck.apps.len() > 1 { "them" } else { "it" })),
        );
        let exes = stuck.apps.iter().map(|a| a.exe_name()).collect::<Vec<_>>().join(", ");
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
                Text::new("חסרים קבצים. כדי לתקן הפעל את קובץ ההתקנה המלא של כלי קודש.", "Files are missing. To repair, run the full Klei Kodesh setup file.")
            } else {
                Text::new("כדי להוסיף רכיב זה הפעל את קובץ ההתקנה המלא של כלי קודש.", "To add this part, run the full Klei Kodesh setup file.")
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

/// Registers what is wanted, with its options, and unregisters the rest. The files are in place.
fn register_products(layout: &Layout, wanted: &HashSet<Product>, request: &Request) -> Result<(), Failure> {
    let options = &request.options;
    let failed = |e: std::io::Error| Failure::new(Text::new("הרישום נכשל.", "Registration failed."), e.to_string());
    if wanted.contains(&Product::WordAddin) {
        addin::register(layout, options.english).map_err(failed)?;
    } else {
        addin::unregister(layout);
    }
    if wanted.contains(&Product::KitveiApp) {
        kitvei::register(layout, options.desktop_shortcut, options.open_with, options.pdf_preview, options.english).map_err(failed)?;
    } else {
        kitvei::unregister(layout);
    }
    if wanted.contains(&Product::KitveiApp) || wanted.contains(&Product::WordAddin) {
        if request.stop_download {
            library_download::cancel(layout);
        }
        seforim_db::save(layout, &options.seforim_db).map_err(failed)?;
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
    if wanted.contains(&Product::WordAddin) {
        addin_settings::migrate_sites_file(layout); // also on silent updates, which carry no settings
        if let Some(settings) = &request.addin_settings {
            settings.save(layout).map_err(|e| Failure::new(Text::new("שמירת אפשרויות התוסף נכשלה.", "Saving the add-in options failed."), e.to_string()))?;
        }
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
/// tutor, the calendar (with its library), the setup copy and the log. Kitvei Hakodesh's files, indexes and
/// downloaded library go only when the user ticked that.
fn remove_core_files(layout: &Layout, delete_kitvei_files: bool) {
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
        let library = name.eq_ignore_ascii_case(DOWNLOADED_LIBRARY_DIR);
        // A folder's own files are told by what is under it.
        let relative = if path.is_dir() { std::path::Path::new(&name).join("x") } else { std::path::PathBuf::from(&name) };
        let kitveis = library || payload::is_kitvei_file(&relative);
        if kitveis && !delete_kitvei_files {
            continue;
        }
        if library {
            delete_downloaded_library(layout);
            continue;
        }
        let _ = if path.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
    }
}

/// Deletes the library the app downloaded. The user's notes, highlights and bookmarks beside it stay, as when
/// it is deleted in the app's settings: they come back with the next download.
fn delete_downloaded_library(layout: &Layout) {
    let folder = layout.install_dir.join(DOWNLOADED_LIBRARY_DIR);
    for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
        let path = entry.path();
        if !entry.file_name().eq_ignore_ascii_case(NOTES_DIR) {
            let _ = if path.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
        }
    }
    let _ = std::fs::remove_dir(&folder); // only when now empty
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::system::registry::Hkcu;

    struct Quiet;
    impl Reporter for Quiet {
        fn step(&self, _: Text) {}
        fn progress(&self, _: f32) {}
        fn confirm_close(&self, _: &[RunningApp]) -> bool {
            true
        }
    }

    /// The real clean step, with a HebrewBooks index and a personal one both beside the app and in chosen folders.
    /// Returns which are left: books beside, books chosen, personal beside, personal chosen; and whether
    /// the chosen HebrewBooks place is still saved.
    fn clean(chosen_inside: bool, clean_deletes: Vec<&'static str>, products: &[Product], delete_kitvei_files: bool) -> ([bool; 4], bool) {
        let base = std::env::temp_dir().join(format!("kks-clean-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let mut layout = Layout::sandbox(&base);
        layout.hkcu_prefix = r"Software\KleiKodeshSetupSandboxClean\".to_string(); // not the other tests' key
        let beside = layout.install_dir.join(crate::layout::SERVICE_DIR).join("UserSpaceIndexes");
        let settings = r"Software\VB and VBA Program Settings\KitveiHakodesh";
        let mut dirs = Vec::new();
        for (section, sub, location) in [("HebrewBooksIndex", "HebrewBooksIndexes", "hebrewBooks"), ("UserSpaceIndex", "UserSpaceIndexes", "userSpace")] {
            let chosen = if chosen_inside { layout.install_dir.join("Mine") } else { base.join("chosen") };
            Hkcu::new(&layout).set_str(&format!(r"{settings}\{section}"), "Folder", &chosen.to_string_lossy()).unwrap();
            for dir in [beside.join(location), chosen.join(sub).join(location)] {
                std::fs::create_dir_all(dir.join("engine")).unwrap();
                std::fs::write(dir.join("folder-index.json"), format!(r#"{{"Folder":"D:\\x","Location":"{location}"}}"#)).unwrap();
                dirs.push(dir);
            }
        }
        let request = Request {
            action: Action::Apply,
            products: products.iter().copied().collect(),
            options: Options { desktop_shortcut: false, open_with: false, pdf_preview: false, seforim_db: String::new(), english: true },
            stop_download: false,
            clean: true,
            clean_deletes,
            addin_settings: None,
            delete_kitvei_files,
            delete_outside: None,
        };
        let library = layout.install_dir.join(DOWNLOADED_LIBRARY_DIR).join("seforim.db");
        std::fs::create_dir_all(library.parent().unwrap()).unwrap();
        std::fs::write(&library, "x").unwrap();
        let ribbon = r"Software\VB and VBA Program Settings\KleiKodesh\Ribbon";
        Hkcu::new(&layout).set_str(ribbon, "Nakdan_Visible", "False").unwrap();
        Hkcu::new(&layout).set_str(ribbon, "Other", "1").unwrap();
        remove_previous_install(&layout, &request, &Quiet).unwrap();
        // The downloaded library stays as long as something can read it; the hidden ribbon buttons stay hidden.
        assert_eq!(library.exists(), products.contains(&Product::KitveiApp) || !delete_kitvei_files);
        assert_eq!(Hkcu::new(&layout).get_str(ribbon, "Nakdan_Visible").as_deref(), Some("False"));
        assert_eq!(Hkcu::new(&layout).get_str(ribbon, "Other"), None);
        Hkcu::new(&layout).delete_tree(r"Software\VB and VBA Program Settings\KleiKodesh");
        let left = [0, 1, 2, 3].map(|i: usize| dirs[i].join("folder-index.json").exists());
        let saved = Hkcu::new(&layout).get_str(&format!(r"{settings}\HebrewBooksIndex"), "Folder").is_some_and(|f| !f.is_empty());
        Hkcu::new(&layout).delete_tree(settings);
        let _ = std::fs::remove_dir_all(&base);
        (left, saved)
    }

    /// The app and the add-in both go: what is left of the app is as the user ticked.
    #[test]
    fn removing_the_core_keeps_what_the_user_did_not_tick() {
        for delete in [false, true] {
            let base = std::env::temp_dir().join(format!("kks-core-{}-{delete}", std::process::id()));
            let _ = std::fs::remove_dir_all(&base);
            let layout = Layout::sandbox(&base);
            let paths = [
                r"books\seforim.db",
                r"books\Settings\user_settings.db",
                r"KitveiHakodeshService\FtsIndex\x",
                "כתבי הקודש.exe",
                "KleiKodesh.dll",
                "TypingTutor\\x",
            ];
            for path in paths {
                let file = layout.install_dir.join(path);
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(file, "x").unwrap();
            }
            remove_core_files(&layout, delete);
            let left = paths.map(|path| layout.install_dir.join(path).exists());
            // The notes stay either way; the add-in's own files go either way.
            assert_eq!(left, [!delete, true, !delete, !delete, false, true]);
            let _ = std::fs::remove_dir_all(&base);
        }
    }

    #[test]
    fn a_clean_install_deletes_only_the_ticked_folder_indexes() {
        let app = [Product::KitveiApp];
        assert_eq!(clean(false, vec![], &app, false), ([true; 4], true));
        assert_eq!(clean(false, vec!["HebrewBooksIndex"], &app, false), ([false, false, true, true], false));
        assert_eq!(clean(false, vec!["UserSpaceIndex"], &app, false), ([true, true, false, false], true));
        // Without Kitvei Hakodesh, its own tick decides about what is beside the app.
        assert_eq!(clean(false, vec![], &[Product::WordAddin], false), ([true; 4], true));
        assert_eq!(clean(false, vec![], &[Product::WordAddin], true), ([false, true, false, true], true));
        // The chosen folder is inside the install folder.
        assert_eq!(clean(true, vec![], &app, false), ([true; 4], true));
        assert_eq!(clean(true, vec!["HebrewBooksIndex"], &app, false), ([false, false, true, true], false));
        assert_eq!(clean(true, vec!["UserSpaceIndex"], &app, false), ([true, true, false, false], true));
        assert_eq!(clean(true, vec![], &[Product::WordAddin], true), ([false; 4], false));
    }

    /// Chosen folders that are easy to miss: on a drive not connected now, and the shared index folder itself.
    #[test]
    fn a_clean_install_remembers_an_unplugged_drive_and_steps_around_a_place_among_the_indexes() {
        let base = std::env::temp_dir().join(format!("kks-clean-away-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let mut layout = Layout::sandbox(&base);
        layout.hkcu_prefix = r"Software\KleiKodeshSetupSandboxAway\".to_string();
        let root = layout.install_dir.join(crate::layout::SERVICE_DIR).join("UserSpaceIndexes");
        let index = root.join("HebrewBooksIndexes").join("books");
        std::fs::create_dir_all(index.join("engine")).unwrap();
        std::fs::write(index.join("folder-index.json"), "{}").unwrap();
        let away = ('D'..='Z').map(|c| format!(r"{c}:\")).find(|d| !std::path::Path::new(d).exists()).unwrap() + "Indexes";
        let settings = r"Software\VB and VBA Program Settings\KitveiHakodesh";
        let (books, own) = (format!(r"{settings}\HebrewBooksIndex"), format!(r"{settings}\UserSpaceIndex"));
        let chosen = root.to_string_lossy().to_uppercase(); // case does not matter
        Hkcu::new(&layout).set_str(&books, "Folder", &chosen).unwrap();
        Hkcu::new(&layout).set_str(&own, "Previous", &away).unwrap();

        let found = state::folder_indexes(&layout);
        assert_eq!(found.iter().map(|k| k.section).collect::<Vec<_>>(), ["HebrewBooksIndex"]);
        let keep = found[0].inside.clone();
        state::forget_everything(&layout, &[], &keep);
        assert_eq!(clear_install_folder(&layout, &keep), 0);
        assert!(index.join("folder-index.json").exists());
        assert_eq!(Hkcu::new(&layout).get_str(&books, "Folder"), Some(chosen));
        assert_eq!(Hkcu::new(&layout).get_str(&own, "Previous"), Some(away));
        Hkcu::new(&layout).delete_tree(settings);
        let _ = std::fs::remove_dir_all(&base);
    }
}
