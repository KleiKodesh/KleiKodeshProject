//! The window: fills the screens from the engine's view of the machine and turns button
//! presses into engine requests. The engine runs on a worker thread; it talks back
//! through `UiReporter`, which hops onto the UI thread for every change.

use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use crate::i18n::Text;
use crate::install::addin_settings::{AddinSettings, TOOLS};
use crate::install::{self, apps::RunningApp, Action, Options, Request};
use crate::layout::{Layout, KITVEI_EXE};
use crate::payload::Payload;
use crate::products::{Product, ALL};
use crate::system::{launch, registry, taskbar};
use crate::{AppWindow, Choice, Installer, Lang, Page};

const MACROS_TITLE: Text = Text::new("התקן פקודות מאקרו (VBA)", "Install VBA macros");

type Products = Rc<VecModel<crate::ProductRow>>;

/// The Word add-in options: what is saved, and the copy being edited on screen.
struct AddinOptions {
    saved: RefCell<AddinSettings>,
    tools: Rc<VecModel<Choice>>,
    websites: Rc<VecModel<Choice>>,
    /// One row: install the VBA macros template.
    macros: Rc<VecModel<Choice>>,
}

impl AddinOptions {
    fn new(saved: AddinSettings) -> Rc<Self> {
        let options = Rc::new(Self { saved: RefCell::new(saved), tools: Rc::default(), websites: Rc::default(), macros: Rc::default() });
        options.show_saved(false);
        options
    }

    /// Puts the saved options back on screen (open, Cancel, language change keeps edits).
    fn show_saved(&self, english: bool) {
        let saved = self.saved.borrow();
        self.tools
            .set_vec(TOOLS.iter().zip(&saved.tools_visible).map(|((_, name), on)| Choice { title: name.get(english).into(), on: *on }).collect::<Vec<_>>());
        self.macros.set_vec(vec![Choice { title: MACROS_TITLE.get(english).into(), on: saved.macros }]);
        self.websites.set_vec(saved.sites.iter().map(|s| Choice { title: s.name.as_str().into(), on: s.visible }).collect::<Vec<_>>());
    }

    fn retitle(&self, english: bool) {
        if let Some(mut row) = self.macros.row_data(0) {
            row.title = MACROS_TITLE.get(english).into();
            self.macros.set_row_data(0, row);
        }
        for (i, (_, name)) in TOOLS.iter().enumerate() {
            if let Some(mut row) = self.tools.row_data(i) {
                row.title = name.get(english).into();
                self.tools.set_row_data(i, row);
            }
        }
    }

    /// The options as currently on screen.
    fn edited(&self) -> AddinSettings {
        let mut settings = self.saved.borrow().clone();
        settings.tools_visible = self.tools.iter().map(|c| c.on).collect();
        settings.macros = self.macros.row_data(0).is_some_and(|c| c.on);
        for (site, choice) in settings.sites.iter_mut().zip(self.websites.iter()) {
            site.visible = choice.on;
        }
        settings
    }
}

fn show_notes(ui: &AppWindow, english: bool) {
    use crate::release_notes::LineKind;
    let lines: Vec<crate::NoteLine> = crate::release_notes::lines(english)
        .into_iter()
        .map(|l| crate::NoteLine {
            kind: match l.kind {
                LineKind::Section => 0,
                LineKind::Area => 1,
                LineKind::Change => 2,
            },
            text: l.text.into(),
        })
        .collect();
    ui.global::<Installer>().set_notes(ModelRc::new(VecModel::from(lines)));
}

/// The site list is only offered while the Websites tool is on the ribbon.
fn show_websites_if_tool_on(ui: &AppWindow, addin: &AddinOptions) {
    let index = TOOLS.iter().position(|(id, _)| *id == "WebSites").unwrap_or(usize::MAX);
    let on = addin.tools.row_data(index).is_some_and(|row| row.on);
    ui.global::<Installer>().set_websites_tool_on(on);
}

fn flip(model: &VecModel<Choice>, i: i32) {
    if let Some(mut row) = model.row_data(i as usize) {
        row.on = !row.on;
        model.set_row_data(i as usize, row);
    }
}

pub struct Context {
    pub layout: Layout,
    pub payload: Option<Arc<Payload>>,
    pub installed: HashSet<Product>,
    pub start_in_manage: bool,
}

pub fn run(ctx: Context, english: bool) -> Result<(), slint::PlatformError> {
    // Create the native window light: otherwise winit opens it with the Windows theme
    // and the title bar starts dark until the first `set_theme`.
    slint::BackendSelector::new().with_winit_window_attributes_hook(|attrs| attrs.with_theme(Some(slint::winit_030::winit::window::Theme::Light))).select()?;
    let ui = AppWindow::new()?;
    ui.global::<Lang>().set_en(english);
    let st = ui.global::<Installer>();

    let word_installed = registry::hklm_exists(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Winword.exe");
    let fresh = ctx.installed.is_empty();
    // A fresh install offers every program ticked. An update and Modify tick what is installed:
    // a product the user left out (Kitvei Hakodesh, say) never comes back by itself.
    let landing = !(!fresh && (ctx.start_in_manage || ctx.payload.is_none()));
    let products: Products = Rc::new(VecModel::from(
        ALL.iter()
            .filter(|p| p.in_main_list())
            .map(|&p| {
                let available = p != Product::WordAddin || word_installed;
                crate::ProductRow {
                    id: p.id().into(),
                    selected: available && (fresh || ctx.installed.contains(&p)),
                    installed: ctx.installed.contains(&p),
                    available,
                    ..Default::default()
                }
            })
            .collect::<Vec<_>>(),
    ));
    st.set_products(ModelRc::from(products.clone()));
    // The calendar app: a Kitvei Hakodesh option, off on a fresh install; an update keeps it as it is.
    let calendar_installed = ctx.installed.contains(&Product::CalendarApp);
    st.set_calendar_installed(calendar_installed);
    st.set_calendar_selected(calendar_installed);
    st.set_version(install::VERSION.into());
    st.set_updating(!fresh && ctx.payload.is_some());
    // Dev builds only: KK_FAKE_UPDATE=patch|minor|major previews that update screen.
    #[cfg(debug_assertions)]
    let fake = std::env::var("KK_FAKE_UPDATE").ok();
    #[cfg(debug_assertions)]
    if fake.is_some() {
        st.set_updating(true);
    }
    #[cfg(debug_assertions)]
    let fake_kind = fake.as_deref().map(|f| match f {
        "major" => 2,
        "minor" => 1,
        _ => 0,
    });
    #[cfg(not(debug_assertions))]
    let fake_kind: Option<i32> = None;
    let kind = if let Some(k) = fake_kind {
        k
    } else if st.get_updating() {
        install::state::installed_version(&ctx.layout).map_or(0, |old| install::state::update_kind(&old, install::VERSION))
    } else {
        0
    };
    st.set_update_kind(kind);
    st.set_clean_install(kind == 2);
    st.set_page(if landing { Page::Welcome } else { Page::Manage });
    let current = Options::current(&ctx.layout, english);
    st.set_desktop_shortcut(current.desktop_shortcut);
    st.set_file_associations(current.open_with);
    st.set_installed_desktop_shortcut(current.desktop_shortcut);
    st.set_installed_file_associations(current.open_with);
    st.set_pdf_preview(current.pdf_preview);
    st.set_installed_pdf_preview(current.pdf_preview);
    st.set_seforim_db(current.seforim_db.as_str().into());
    st.set_installed_seforim_db(current.seforim_db.as_str().into());

    let addin = AddinOptions::new(AddinSettings::load(&ctx.layout));
    addin.show_saved(english);
    st.set_ribbon_tools(ModelRc::from(addin.tools.clone()));
    st.set_websites(ModelRc::from(addin.websites.clone()));
    st.set_macros(ModelRc::from(addin.macros.clone()));
    show_websites_if_tool_on(&ui, &addin);
    retranslate(&ui, &products);
    st.set_has_notes(crate::release_notes::any());
    show_notes(&ui, english);

    let ctx = Rc::new(ctx);
    let answer: Arc<Mutex<Option<mpsc::Sender<bool>>>> = Arc::default();
    wire(&ui, &products, &ctx, &answer, &addin);

    ui.show()?;
    // `--shot <folder>`: every screen in each look, then exit (GitHub Actions).
    let shot_timer = slint::Timer::default();
    if let Some(dir) = crate::shot::folder() {
        let _ = std::fs::create_dir_all(&dir);
        ui.global::<Installer>().set_animate(false);
        let (w, p, a) = (ui.as_weak(), products.clone(), addin.clone());
        let step = std::cell::Cell::new(0usize);
        let mut last: Option<std::path::PathBuf> = None;
        shot_timer.start(slint::TimerMode::Repeated, std::time::Duration::from_millis(700), move || {
            let Some(ui) = w.upgrade() else { return };
            if let (Some(file), Some(h)) = (last.take(), native_handle(&ui)) {
                crate::shot::capture(h, &file);
            }
            let i = step.get();
            step.set(i + 1);
            match crate::shot::variant(i) {
                Some((scene, english, dark)) => {
                    shot_scene(&ui, &p, &a, scene, english, dark);
                    last = Some(crate::shot::file(&dir, scene, english, dark));
                }
                None => {
                    let _ = slint::quit_event_loop();
                }
            }
        });
    }
    {
        let w = ui.as_weak();
        slint::Timer::single_shot(std::time::Duration::ZERO, move || {
            if let Some(ui) = w.upgrade() {
                set_title_bar_dark(&ui, false);
            }
        });
    }
    slint::run_event_loop()
}

/// Puts the window in one screenshot's state (`--shot`): every product offered, nothing run.
fn shot_scene(ui: &AppWindow, products: &Products, addin: &AddinOptions, scene: &str, english: bool, dark: bool) {
    let st = ui.global::<Installer>();
    ui.global::<Lang>().set_en(english);
    let theme = ui.global::<crate::Theme>();
    if theme.get_dark() != dark {
        theme.invoke_toggle();
        set_title_bar_dark(ui, dark);
    }
    addin.show_saved(english);
    show_websites_if_tool_on(ui, addin);
    show_notes(ui, english);
    let installed = scene.starts_with("welcome-") || scene.starts_with("manage") || scene == "whats-new";
    for i in 0..products.row_count() {
        let mut row = products.row_data(i).unwrap();
        row.available = true;
        row.selected = !(scene == "manage-remove" && row.id == Product::KitveiApp.id());
        row.installed = installed;
        products.set_row_data(i, row);
    }
    st.set_calendar_installed(installed);
    st.set_calendar_selected(installed);
    st.set_updating(scene.starts_with("welcome-") || scene == "whats-new");
    st.set_update_kind(match scene {
        "welcome-update" => 1,
        "welcome-major" => 2,
        _ => 0,
    });
    st.set_clean_install(scene == "welcome-major");
    st.set_confirm_uninstall(scene == "manage-remove");
    st.set_delete_kitvei_files(true);
    st.set_desktop_shortcut(false);
    st.set_file_associations(true);
    st.set_pdf_preview(false);
    st.set_seforim_db(SharedString::new());
    st.set_installed_desktop_shortcut(false);
    st.set_installed_file_associations(true);
    st.set_installed_pdf_preview(false);
    st.set_installed_seforim_db(SharedString::new());
    retranslate(ui, products);
    st.set_progress(0.42);
    st.set_progress_title(progress_title(Action::Apply, false).get(english).into());
    st.set_step_text(Text::new("מעתיק קבצים", "Copying files").get(english).into());
    st.set_apps_to_close(if scene == "progress-close" { RunningApp::Word.name().get(english).into() } else { SharedString::new() });
    let failed = scene == "done-failed";
    st.set_failed(failed);
    st.set_back_to_manage(false);
    let mut rows: Vec<crate::ProductRow> = if failed { vec![] } else { products.iter().collect() };
    if !failed {
        let p = Product::CalendarApp;
        rows.push(crate::ProductRow {
            id: p.id().into(),
            title: p.title().get(english).into(),
            selected: true,
            installed: true,
            available: true,
            ..Default::default()
        });
    }
    st.set_launchables(ModelRc::new(VecModel::from(rows)));
    let (title, text) = if failed {
        (Text::new("ההתקנה לא הושלמה", "Setup did not finish"), Text::new("העתקת הקבצים נכשלה.", "Copying the files failed."))
    } else {
        (Text::new("הכל מוכן", "You're all set"), Text::new("כתבי הקודש מופיע גם בתפריט ההתחלה.", "Kitvei Hakodesh is also in the Start menu."))
    };
    st.set_done_title(title.get(english).into());
    st.set_done_text(text.get(english).into());
    st.set_options_back(Page::Welcome);
    st.set_addin_options_back(Page::Welcome);
    st.set_whats_new_back(Page::Welcome);
    st.set_page(match scene {
        "options" => Page::Options,
        "addin-options" => Page::AddinOptions,
        "whats-new" => Page::WhatsNew,
        "progress" | "progress-close" => Page::Progress,
        "done" | "done-failed" => Page::Done,
        "manage" | "manage-remove" => Page::Manage,
        _ => Page::Welcome,
    });
}

fn wire(ui: &AppWindow, products: &Products, ctx: &Rc<Context>, answer: &Arc<Mutex<Option<mpsc::Sender<bool>>>>, addin: &Rc<AddinOptions>) {
    let st = ui.global::<Installer>();
    {
        let (a, w) = (addin.clone(), ui.as_weak());
        st.on_toggle_tool(move |i| {
            flip(&a.tools, i);
            if let Some(ui) = w.upgrade() {
                show_websites_if_tool_on(&ui, &a);
            }
        });
        let a = addin.clone();
        st.on_toggle_website(move |i| flip(&a.websites, i));
        let a = addin.clone();
        st.on_toggle_macros(move || flip(&a.macros, 0));
        let (a, w) = (addin.clone(), ui.as_weak());
        st.on_discard_addin_options(move || {
            if let Some(ui) = w.upgrade() {
                a.show_saved(ui.global::<Lang>().get_en());
                show_websites_if_tool_on(&ui, &a);
            }
        });
        let (a, layout) = (addin.clone(), ctx.layout.clone());
        st.on_save_addin_options(move || {
            let edited = a.edited();
            match edited.save(&layout) {
                Ok(()) => *a.saved.borrow_mut() = edited,
                Err(e) => crate::log::line(&format!("saving add-in options failed: {e}")),
            }
        });
    }
    {
        let (w, p) = (ui.as_weak(), products.clone());
        st.on_toggle_product(move |i| {
            let i = i as usize;
            if let Some(mut row) = p.row_data(i) {
                if row.available {
                    row.selected = !row.selected;
                    p.set_row_data(i, row);
                }
            }
            if let Some(ui) = w.upgrade() {
                refresh(&ui, &p);
            }
        });
    }
    {
        let w = ui.as_weak();
        st.on_pick_seforim_db(move || {
            if let Some(ui) = w.upgrade() {
                let st = ui.global::<Installer>();
                let title = crate::i18n::Text::new("בחר מאגר ספרים (seforim.db)", "Choose the seforim library (seforim.db)");
                let english = ui.global::<Lang>().get_en();
                if let Some(path) = crate::system::file_picker::pick_file(native_handle(&ui), title.get(english), ("seforim.db", "*.db")) {
                    st.set_seforim_db(path.into());
                }
            }
        });
    }
    {
        let (w, p) = (ui.as_weak(), products.clone());
        st.on_toggle_calendar(move || {
            if let Some(ui) = w.upgrade() {
                let st = ui.global::<Installer>();
                st.set_calendar_selected(!st.get_calendar_selected());
                refresh(&ui, &p);
            }
        });
    }
    {
        let (w, p, a) = (ui.as_weak(), products.clone(), addin.clone());
        st.on_language_changed(move |english| {
            if let Some(ui) = w.upgrade() {
                retranslate(&ui, &p);
                a.retitle(english);
                show_notes(&ui, english);
            }
        });
    }
    let start = |action: Action| {
        let (w, p, ctx, answer, a) = (ui.as_weak(), products.clone(), ctx.clone(), answer.clone(), addin.clone());
        move || {
            if let Some(ui) = w.upgrade() {
                start_engine(&ui, &p, &ctx, &answer, action, a.edited());
            }
        }
    };
    st.on_install(start(Action::Apply));
    st.on_apply_changes(start(Action::Apply));
    st.on_repair(start(Action::Repair));
    st.on_uninstall(start(Action::Uninstall));
    {
        let answer = answer.clone();
        st.on_close_apps(move |ok| {
            if let Some(tx) = answer.lock().unwrap().take() {
                let _ = tx.send(ok);
            }
        });
    }
    {
        let layout = ctx.layout.clone();
        st.on_launch(move |id| launch_product(&layout, id.as_str()));
    }
    st.on_quit(|| {
        let _ = slint::quit_event_loop();
    });
    {
        let w = ui.as_weak();
        st.on_theme_changed(move |dark| {
            if let Some(ui) = w.upgrade() {
                set_title_bar_dark(&ui, dark);
            }
        });
    }
}

fn start_engine(
    ui: &AppWindow,
    products: &Products,
    ctx: &Rc<Context>,
    answer: &Arc<Mutex<Option<mpsc::Sender<bool>>>>,
    action: Action,
    addin_settings: AddinSettings,
) {
    let st = ui.global::<Installer>();
    let english = ui.global::<Lang>().get_en();
    let mut wanted: HashSet<Product> = products.iter().filter(|p| p.selected).filter_map(|p| Product::from_id(&p.id)).collect();
    if st.get_calendar_selected() {
        wanted.insert(Product::CalendarApp);
    }
    let repair = action == Action::Repair;
    // Repair restores what is installed, as it is: unsaved ticks and options on the
    // Manage screen must not add, remove or delete anything.
    let request = if repair {
        Request {
            action,
            products: ctx.installed.iter().copied().collect(),
            options: Options::current(&ctx.layout, english),
            clean: false,
            addin_settings: None,
            delete_kitvei_files: false,
        }
    } else {
        Request {
            action,
            products: wanted,
            options: Options {
                desktop_shortcut: st.get_desktop_shortcut(),
                open_with: st.get_file_associations(),
                pdf_preview: st.get_pdf_preview(),
                seforim_db: st.get_seforim_db().to_string(),
                english,
            },
            clean: action == Action::Apply && st.get_clean_install(),
            addin_settings: Some(addin_settings),
            delete_kitvei_files: st.get_delete_kitvei_files(),
        }
    };
    let files_restored = ctx.payload.is_some();
    let from_manage = st.get_page() == Page::Manage;
    st.set_confirm_uninstall(false);
    st.set_apps_to_close(SharedString::new());
    st.set_progress(0.0);
    st.set_step_text(SharedString::new());
    st.set_progress_title(progress_title(action, st.get_updating()).get(english).into());
    st.set_page(Page::Progress);
    if let Some(h) = native_handle(ui) {
        taskbar::indeterminate(h);
    }

    let reporter = UiReporter { ui: ui.as_weak(), english, answer: answer.clone() };
    let (layout, payload) = (ctx.layout.clone(), ctx.payload.clone());
    let w = ui.as_weak();
    std::thread::spawn(move || {
        let result = install::run(&layout, payload.as_deref(), &request, &reporter);
        let _ = w.upgrade_in_event_loop(move |ui| finish(&ui, &request, result, english, from_manage, files_restored));
    });
}

fn progress_title(action: Action, updating: bool) -> Text {
    match action {
        Action::Apply if updating => Text::new("מעדכן את כלי קודש", "Updating Klei Kodesh"),
        Action::Apply => Text::new("מתקין את כלי קודש", "Installing Klei Kodesh"),
        Action::Repair => Text::new("מתקן את ההתקנה", "Repairing"),
        Action::Uninstall => Text::new("מסיר את כלי קודש", "Removing Klei Kodesh"),
    }
}

fn finish(ui: &AppWindow, request: &Request, result: Result<(), install::Failure>, english: bool, from_manage: bool, files_restored: bool) {
    let st = ui.global::<Installer>();
    let products = st.get_products();
    // The Modify screen must show the new state when the user goes back to it.
    if result.is_ok() && request.action != Action::Uninstall {
        for i in 0..products.row_count() {
            let mut row = products.row_data(i).unwrap();
            row.installed = Product::from_id(&row.id).is_some_and(|p| request.products.contains(&p));
            products.set_row_data(i, row);
        }
        st.set_calendar_installed(request.products.contains(&Product::CalendarApp));
        st.set_installed_desktop_shortcut(request.options.desktop_shortcut);
        st.set_installed_file_associations(request.options.open_with);
        st.set_installed_pdf_preview(request.options.pdf_preview);
        st.set_installed_seforim_db(request.options.seforim_db.as_str().into());
        st.set_has_changes(false);
    }
    st.set_back_to_manage(from_manage && request.action != Action::Uninstall);
    let launch: Vec<crate::ProductRow> = match (&result, request.action) {
        (Ok(()), Action::Apply | Action::Repair) => {
            let mut rows: Vec<crate::ProductRow> =
                products.iter().filter(|p| Product::from_id(&p.id).is_some_and(|prod| request.products.contains(&prod))).collect();
            // Not in the products list (a Kitvei Hakodesh option), but launchable like the others.
            if request.products.contains(&Product::CalendarApp) {
                let p = Product::CalendarApp;
                rows.push(crate::ProductRow {
                    id: p.id().into(),
                    title: p.title().get(english).into(),
                    description: p.description().get(english).into(),
                    size: p.size().get(english).into(),
                    selected: true,
                    installed: true,
                    available: true,
                    ..Default::default()
                });
            }
            rows
        }
        _ => vec![],
    };
    st.set_launchables(ModelRc::new(VecModel::from(launch)));
    let (title, text) = match (&result, request.action) {
        (Err(failure), _) => (Text::new("ההתקנה לא הושלמה", "Setup did not finish"), failure.text),
        (Ok(()), Action::Uninstall) => {
            (Text::new("כלי קודש הוסר", "Klei Kodesh was removed"), Text::new("תודה שהשתמשתם בכלי קודש.", "Thank you for using Klei Kodesh."))
        }
        (Ok(()), Action::Repair) if files_restored => (
            Text::new("התיקון הושלם", "Repair complete"),
            Text::new("כל הקבצים הועתקו מחדש והרכיבים נרשמו מחדש.", "All files were copied again and everything was registered again."),
        ),
        (Ok(()), Action::Repair) => (
            Text::new("התיקון הושלם", "Repair complete"),
            Text::new(
                "הרכיבים נרשמו מחדש. כדי לשחזר גם קבצים הריצו את קובץ ההתקנה המלא של כלי קודש.",
                "Everything was registered again. To restore files too, run the full Klei Kodesh setup file.",
            ),
        ),
        // Only Kitvei Hakodesh gets a Start-menu entry worth pointing at.
        (Ok(()), Action::Apply) => (
            Text::new("הכל מוכן", "You're all set"),
            if request.products.contains(&Product::KitveiApp) {
                Text::new("כתבי הקודש מופיע גם בתפריט ההתחלה.", "Kitvei Hakodesh is also in the Start menu.")
            } else {
                Text::new("", "")
            },
        ),
    };
    if let Some(h) = native_handle(ui) {
        taskbar::finish(h, result.is_err());
        taskbar::flash_until_seen(h);
    }
    st.set_failed(result.is_err());
    st.set_done_title(title.get(english).into());
    st.set_done_text(text.get(english).into());
    st.set_page(Page::Done);
}

struct UiReporter {
    ui: slint::Weak<AppWindow>,
    english: bool,
    answer: Arc<Mutex<Option<mpsc::Sender<bool>>>>,
}

impl install::Reporter for UiReporter {
    fn step(&self, text: Text) {
        crate::log::line(text.en);
        let text = text.get(self.english);
        let _ = self.ui.upgrade_in_event_loop(move |ui| ui.global::<Installer>().set_step_text(text.into()));
    }

    fn progress(&self, fraction: f32) {
        let _ = self.ui.upgrade_in_event_loop(move |ui| {
            ui.global::<Installer>().set_progress(fraction);
            if let Some(h) = native_handle(&ui) {
                taskbar::progress(h, fraction);
            }
        });
    }

    fn confirm_close(&self, apps: &[RunningApp]) -> bool {
        let (tx, rx) = mpsc::channel();
        *self.answer.lock().unwrap() = Some(tx);
        let names: Vec<&str> = apps.iter().map(|a| a.name().get(self.english)).collect();
        let joined = names.join(", ");
        let _ = self.ui.upgrade_in_event_loop(move |ui| ui.global::<Installer>().set_apps_to_close(joined.into()));
        let ok = rx.recv().unwrap_or(false);
        let _ = self.ui.upgrade_in_event_loop(|ui| ui.global::<Installer>().set_apps_to_close(SharedString::new()));
        ok
    }
}

/// Refill every language-dependent text, keeping the selection.
fn retranslate(ui: &AppWindow, products: &Products) {
    let en = ui.global::<Lang>().get_en();
    for i in 0..products.row_count() {
        let mut row = products.row_data(i).unwrap();
        if let Some(p) = Product::from_id(&row.id) {
            row.title = p.title().get(en).into();
            row.description = p.description().get(en).into();
            row.size = p.size().get(en).into();
            row.note = p.unavailable_note().get(en).into();
            products.set_row_data(i, row);
        }
    }
    refresh(ui, products);
}

/// Recompute everything derived from the selection.
fn refresh(ui: &AppWindow, products: &Products) {
    let st = ui.global::<Installer>();
    let en = ui.global::<Lang>().get_en();
    let chosen: Vec<crate::ProductRow> = products.iter().filter(|p| p.selected).collect();
    let summary = if chosen.is_empty() {
        Text::new("לא נבחר דבר להתקנה", "Nothing selected").get(en).to_string()
    } else {
        let names: Vec<&str> = chosen.iter().map(|p| p.title.as_str()).collect();
        format!("{}{}", Text::new("יותקנו: ", "Will install: ").get(en), names.join(" · "))
    };
    st.set_summary(summary.into());
    st.set_any_selected(!chosen.is_empty());
    st.set_kitvei_selected(chosen.iter().any(|p| p.id == Product::KitveiApp.id()));
    st.set_kitvei_installed(products.iter().any(|p| p.id == Product::KitveiApp.id() && p.installed));
    st.set_apps_selected(chosen.iter().any(|p| p.id != Product::WordAddin.id()));
    st.set_addin_selected(chosen.iter().any(|p| p.id == Product::WordAddin.id()));
    st.set_has_changes(products.iter().any(|p| p.selected != p.installed) || st.get_calendar_selected() != st.get_calendar_installed());
}

fn launch_product(layout: &Layout, id: &str) {
    match Product::from_id(id) {
        Some(Product::WordAddin) => {
            let _ = launch::detached_cmd("start \"\" winword.exe");
        }
        Some(Product::KitveiApp) => {
            let _ = launch::open(&layout.file(KITVEI_EXE), &[]);
        }
        Some(Product::TypingTutor) => launch_edge_app(&install::tutor::page(layout)),
        Some(Product::CalendarApp) => {
            let _ = launch::open(&layout.file(KITVEI_EXE), &["--calendar"]);
        }
        None => {}
    }
}

/// Opens an installed offline page as an Edge app window.
fn launch_edge_app(page: &std::path::Path) {
    if let Some(edge) = install::edge_app::edge_exe() {
        let _ = launch::open(&edge, &[&format!("--app={}", install::edge_app::page_url(page))]);
    }
}

/// Title bar follows the installer's own theme, not Windows'.
fn set_title_bar_dark(ui: &AppWindow, dark: bool) {
    use slint::winit_030::{winit::window::Theme, WinitWindowAccessor};
    ui.window().with_winit_window(|w| w.set_theme(Some(if dark { Theme::Dark } else { Theme::Light })));
}

/// The native window handle for taskbar calls; `None` if the backend cannot give one.
fn native_handle(ui: &AppWindow) -> Option<isize> {
    use slint::winit_030::{
        winit::raw_window_handle::{HasWindowHandle, RawWindowHandle},
        WinitWindowAccessor,
    };
    ui.window()
        .with_winit_window(|w| match w.window_handle().ok()?.as_raw() {
            RawWindowHandle::Win32(h) => Some(h.hwnd.get()),
            _ => None,
        })
        .flatten()
}
