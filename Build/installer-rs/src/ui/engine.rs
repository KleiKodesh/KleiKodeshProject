//! Running the install engine on a worker thread. It talks back through `UiReporter`, which posts
//! each change to the window's thread.

use std::collections::HashSet;
use std::sync::mpsc;
use std::thread::JoinHandle;

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_APP};

use super::actions::finish_before_exit;
use super::{App, Download, Outcome, Page, Question};
use crate::i18n::Text;
use crate::install::{self, apps::RunningApp, prereqs::Component, Action, Options, Request};
use crate::products::Product;
use crate::system::taskbar;

pub const WM_ENGINE: u32 = WM_APP + 1;

/// Something to do on the window's thread, sent there by `post`.
pub type Job = Box<dyn FnOnce(&mut App) + Send>;

fn post(hwnd: isize, f: impl FnOnce(&mut App) + Send + 'static) {
    let job: Box<Job> = Box::new(Box::new(f));
    let p = Box::into_raw(job);
    unsafe {
        if PostMessageW(HWND(hwnd as *mut _), WM_ENGINE, WPARAM(0), LPARAM(p as isize)).is_err() {
            drop(Box::from_raw(p));
        }
    }
}

/// Runs `work` on a thread of its own, then `done` with what it found on the window's thread.
pub fn in_background<T: Send + 'static>(
    hwnd: isize,
    work: impl FnOnce() -> T + Send + 'static,
    done: impl FnOnce(&mut App, T) + Send + 'static,
) -> JoinHandle<()> {
    std::thread::spawn(move || {
        let found = work();
        post(hwnd, move |app| {
            done(app, found);
            app.invalidate();
        });
    })
}

pub fn start_engine(app: &mut App, action: Action) {
    if app.running {
        return;
    }
    let request = request(app, action);
    // Try again keeps where the first run started from.
    if app.page != Page::Done {
        app.from_manage = app.page == Page::Manage || app.trail.contains(&Page::Manage);
    }
    app.running = true;
    app.action = action;
    app.show_may_close();
    app.question = None;
    app.trail.clear();
    // Saving the options takes a moment: the page stays until it is done.
    if action != Action::SaveOptions {
        app.progress = 0.0;
        app.bar = 0.0;
        app.step = Text::new("", "");
        app.set_page(Page::Progress);
        taskbar::indeterminate(app.handle());
    }
    let reporter = UiReporter { hwnd: app.handle() };
    let (layout, payload) = (app.ctx.layout.clone(), app.ctx.payload.clone());
    let work = std::thread::spawn(move || {
        let result = install::run(&layout, payload.as_deref(), &request, &reporter);
        post(reporter.hwnd, move |app| finish(app, &request, result));
    });
    // It asks nothing, so closing the window at once lets it end.
    if action == Action::SaveOptions {
        finish_before_exit(work);
    }
}

fn request(app: &App, action: Action) -> Request {
    let products: HashSet<Product> =
        app.products.iter().filter(|r| if action == Action::Repair { r.installed } else { r.selected }).map(|r| r.product).collect();
    // A first install sets no options yet, and Repair restores what is installed as it is.
    let options = match action {
        Action::Repair => Options::current(&app.ctx.layout, app.en),
        Action::Apply if app.first => Options::none(app.en),
        _ => app.options(),
    };
    let chosen = action == Action::SaveOptions || (action == Action::Apply && !app.first);
    Request {
        action,
        products,
        options,
        stop_download: app.stop_download && matches!(action, Action::Apply | Action::SaveOptions),
        clean: action == Action::Apply && app.clean_install,
        clean_deletes: app.clean_indexes.iter().filter(|(_, on)| *on).map(|(k, _)| k.section).collect(),
        addin_settings: chosen.then(|| app.choices.addin.clone()),
        // Only the tick the user saw (its row shows while an installed Kitvei Hakodesh is unticked).
        delete_kitvei_files: app.delete_kitvei_files && app.installed(Product::KitveiApp) && !app.selected(Product::KitveiApp),
        delete_outside: Some(app.external.iter().filter(|(_, on)| *on).flat_map(|(d, _)| d.delete.clone()).collect()),
    }
}

fn finish(app: &mut App, request: &Request, result: Result<(), install::Failure>) {
    app.running = false;
    app.show_may_close();
    app.outcome = match result {
        Ok(()) => Outcome::Well,
        Err(f) if f.cancelled => Outcome::Cancelled,
        Err(f) => Outcome::Failed(f.text),
    };
    let well = matches!(app.outcome, Outcome::Well);
    taskbar::finish(app.handle(), !well);
    if well && request.stop_download {
        app.stop_download = false;
    }
    if well && request.action == Action::SaveOptions {
        app.keep_choices(request);
        app.set_page(Page::Done);
        return;
    }
    if well && request.action == Action::Apply {
        for row in app.products.iter_mut() {
            row.installed = request.products.contains(&row.product);
        }
        if !app.first {
            app.keep_choices(request);
        }
    }
    if well && request.action == Action::Uninstall {
        app.products.iter_mut().for_each(|row| row.installed = false);
        app.download = Download::No;
    }
    // The installation stopped the service, and a clean one forgets what it was asked to do.
    if app.download != Download::No && (well || app.download == Download::Started) && app.installed(Product::KitveiApp) {
        app.start_download();
    }
    // Saving the options failed or not: what the installation found stays true.
    if request.action != Action::SaveOptions {
        app.webview2_old = well
            && request.action != Action::Uninstall
            && request.products.iter().any(|p| p.needs_core_files())
            && !install::prereqs::webview2_ready(request.products.contains(&Product::KitveiApp));
    }
    taskbar::flash_until_seen(app.handle());
    // After a first install its library and options come before the last page.
    let steps = well && app.first && request.action == Action::Apply;
    app.set_page(if steps { app.steps()[0] } else { Page::Done });
}

struct UiReporter {
    hwnd: isize,
}

impl UiReporter {
    /// Shows a question on the progress page and waits for the answer.
    fn ask(&self, question: Question) -> bool {
        let (tx, rx) = mpsc::channel();
        post(self.hwnd, move |app| {
            // No button has the focus: an Enter meant for an earlier question must not answer this one.
            app.focus = None;
            app.question = Some(question);
            app.answer = Some(tx);
            taskbar::flash_until_seen(app.handle());
            app.invalidate();
        });
        let ok = rx.recv().unwrap_or(false);
        post(self.hwnd, move |app| {
            app.question = None;
            app.focus = None;
            app.invalidate();
        });
        ok
    }
}

impl install::Reporter for UiReporter {
    fn step(&self, text: Text) {
        crate::log::line(text.en);
        post(self.hwnd, move |app| {
            app.step = text;
            app.invalidate();
        });
    }

    fn progress(&self, fraction: f32) {
        post(self.hwnd, move |app| {
            app.progress = fraction;
            app.start_anim();
            taskbar::progress(app.handle(), fraction);
            app.invalidate();
        });
    }

    fn confirm_close(&self, apps: &[RunningApp]) -> bool {
        let names = |english: bool| apps.iter().map(|a| a.name().get(english)).collect::<Vec<_>>().join(", ");
        self.ask(Question::Close { he: names(false), en: names(true), word: apps.contains(&RunningApp::Word) })
    }

    fn confirm_end_hidden_word(&self) -> bool {
        let ok = self.ask(Question::HiddenWord);
        crate::log::line(if ok { "the user agreed to end the hidden Word" } else { "the user did not agree to end the hidden Word" });
        ok
    }

    fn confirm_component(&self, component: Component) -> bool {
        self.ask(Question::Component(component))
    }
}
