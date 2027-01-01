//! `--shot`: every page in each look, as the GitHub check takes them (shot.rs lists the scenes).

use std::path::PathBuf;

use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::InvalidateRect;
use windows::Win32::UI::WindowsAndMessaging::DestroyWindow;

use super::{with_app, App, Choices, Download, DownloadSize, Outcome, Page, Question};
use crate::i18n::Text;
use crate::install::addin_settings::AddinSettings;
use crate::install::prereqs::Component;
use crate::install::seforim_db::Owner;
use crate::install::{state, Action};
use crate::products::Product;

/// Where the pictures go, the next one's number, and the file of the one on screen now.
pub struct Shots {
    pub dir: PathBuf,
    next: usize,
    shown: Option<PathBuf>,
}

impl Shots {
    pub fn new(dir: PathBuf) -> Self {
        Shots { dir, next: 0, shown: None }
    }
}

/// Puts the window in one scene's state: nothing is run, and nothing on this computer is read.
fn show(app: &mut App, scene: &str, english: bool, dark: bool) {
    app.en = english;
    app.set_title();
    app.set_dark(dark);
    app.show_notes();
    let is = |start: &str| scene.starts_with(start);
    app.updating = is("update") || scene == "whats-new" || scene == "clean-indexes";
    app.first = !(app.updating || is("manage") || is("parts") || is("remove"));
    for row in app.products.iter_mut() {
        row.installed = !app.first || is("done");
        row.available = !(scene == "no-word" && row.product == Product::WordAddin);
        row.selected = row.available && !(scene == "parts" && row.product == Product::KitveiApp);
    }
    let addin = AddinSettings::load(&app.ctx.layout);
    app.choices = Choices { desktop_shortcut: false, open_with: true, addin, seforim_db: String::new() };
    app.saved = app.choices.clone();
    app.update_kind = match scene {
        "update-minor" => 1,
        "update-major" => 2,
        _ => 0,
    };
    app.clean_install = scene == "update-major";
    app.clean_indexes = state::sample_folder_indexes();
    app.external = if scene == "remove-data" { state::sample_external_data() } else { Vec::new() };
    app.only_remove = scene == "remove-old-windows";
    app.libraries =
        if scene == "library-found" { [Owner::Otzaria, Owner::Zayit, Owner::Pardes].into_iter().map(|o| (o, format!("{o:?}"))).collect() } else { Vec::new() };
    app.download = if scene == "library-started" { Download::Started } else { Download::No };
    app.download_size = if scene == "library-offline" { DownloadSize::Unreachable } else { DownloadSize::Bytes(2_168_657_753) };
    app.action = Action::Apply;
    app.from_manage = false;
    app.bar = 0.42;
    app.progress = 0.42;
    app.step = Text::new("מעתיק קבצים", "Copying files");
    app.question = match scene {
        "progress-close" => Some(Question::Close { he: "וורד".into(), en: "Word".into(), word: true }),
        "progress-hidden-word" => Some(Question::HiddenWord),
        "progress-dotnet" => Some(Question::Component(Component::DotNet48)),
        "progress-vsto" => Some(Question::Component(Component::VstoRuntime)),
        _ => None,
    };
    app.outcome =
        if scene == "done-failed" { Outcome::Failed(Text::new("העתקת הקבצים נכשלה.", "Copying the files failed.")) } else { Outcome::Well };
    app.webview2_old = scene == "done-webview2";
    app.scroll.clear();
    app.mouse = (-1.0, -1.0);
    app.set_page(match scene {
        "clean-indexes" => Page::CleanIndexes,
        "options" => Page::Options,
        "sites" => Page::Sites,
        "whats-new" => Page::WhatsNew,
        "parts" => Page::Parts,
        "manage" => Page::Manage,
        _ if is("progress") => Page::Progress,
        _ if is("library") => Page::Library,
        _ if is("done") => Page::Done,
        _ if is("remove") => Page::Remove,
        _ if is("update") => Page::Update,
        _ => Page::Welcome,
    });
}

/// Keeps the scene shown last time (painted since), then shows the next one.
pub fn step(hwnd: HWND) {
    let Some(file) = with_app(|app| app.shot.as_mut().and_then(|s| s.shown.take())) else { return };
    if let Some(file) = file {
        crate::shot::capture(hwnd.0 as isize, &file);
    }
    let more = with_app(|app| {
        let shots = app.shot.as_mut()?;
        let (scene, english, dark) = crate::shot::variant(shots.next)?;
        shots.next += 1;
        shots.shown = Some(crate::shot::file(&shots.dir, scene, english, dark));
        show(app, scene, english, dark);
        Some(())
    });
    unsafe {
        if more.flatten().is_none() {
            let _ = DestroyWindow(hwnd);
        } else {
            let _ = InvalidateRect(hwnd, None, false);
        }
    }
}
