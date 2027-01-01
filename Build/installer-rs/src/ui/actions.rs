//! What the buttons do.

use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HWND};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{DestroyWindow, SetTimer, SW_SHOWNORMAL};

use super::engine::{in_background, start_engine};
use super::{window, with_app, Act, App, Download, DownloadSize, Page, EMAIL};
use crate::i18n::Text;
use crate::install::{self, library_download, prereqs, seforim_db, Action};
use crate::layout::{Layout, KITVEI_EXE};
use crate::products::Product;

/// A click (or Space / Enter on the focused control).
pub fn act(a: Act) {
    // The file dialog runs its own message loop: the state must not be borrowed meanwhile.
    if a == Act::PickLibrary {
        let Some((hwnd, en)) = with_app(|app| (app.handle(), app.en)) else { return };
        let title = Text::new("בחר מאגר ספרים (seforim.db)", "Choose the seforim library (seforim.db)");
        if let Some(path) = crate::system::file_picker::pick_file(Some(hwnd), title.get(en), ("seforim.db", "*.db")) {
            with_app(|app| app.use_library(path));
        }
        return;
    }
    with_app(|app| {
        app_act(app, a);
        app.invalidate();
    });
}

fn app_act(app: &mut App, a: Act) {
    match a {
        Act::ToggleTheme => {
            app.theme_chosen = true;
            app.set_dark(!app.theme.dark);
        }
        Act::ToggleLang => {
            app.en = !app.en;
            app.show_notes();
            app.set_title();
        }
        Act::CopyEmail => {
            copy_to_clipboard(app.hwnd, EMAIL);
            app.copied = true;
            unsafe {
                SetTimer(app.hwnd, window::TIMER_COPIED, 1500, None);
            }
        }
        Act::Open(page) => {
            if page == Page::Remove {
                app.find_external_data();
            }
            app.open(page);
        }
        Act::Back => app.back(),
        Act::Step(forward) => app.step_to(forward),
        Act::Product(i) => toggle(app.products.get_mut(i).filter(|r| r.available).map(|r| &mut r.selected)),
        Act::DeleteKitveiFiles => toggle(Some(&mut app.delete_kitvei_files)),
        Act::CleanInstall => toggle(Some(&mut app.clean_install)),
        Act::CleanIndex(i) => toggle(app.clean_indexes.get_mut(i).map(|k| &mut k.1)),
        Act::External(i) => toggle(app.external.get_mut(i).map(|d| &mut d.1)),
        Act::DesktopShortcut => toggle(Some(&mut app.choices.desktop_shortcut)),
        Act::OpenWith => toggle(Some(&mut app.choices.open_with)),
        Act::Macros => toggle(Some(&mut app.choices.addin.macros)),
        Act::Site(i) => toggle(app.choices.addin.sites.get_mut(i).map(|s| &mut s.visible)),
        Act::AllSites => {
            let all = app.choices.addin.sites.iter().all(|s| s.visible);
            app.choices.addin.sites.iter_mut().for_each(|s| s.visible = !all);
        }
        Act::Library(i) => {
            if let Some((_, path)) = app.libraries.get(i).cloned() {
                app.use_library(path);
            }
        }
        Act::DownloadLibrary => app.download_library(),
        Act::CheckDownload => app.ask_download_size(),
        Act::Install => {
            // A clean install asks first about indexes that take long to build again.
            app.clean_indexes = if app.clean_install && app.selected(Product::KitveiApp) {
                install::state::folder_indexes(&app.ctx.layout).into_iter().map(|k| (k, false)).collect()
            } else {
                Vec::new()
            };
            if app.clean_indexes.is_empty() {
                start_engine(app, Action::Apply);
            } else {
                app.open(Page::CleanIndexes);
            }
        }
        Act::CleanContinue => start_engine(app, Action::Apply),
        Act::Repair => start_engine(app, Action::Repair),
        Act::Remove => start_engine(app, Action::Uninstall),
        // The selections are still in the state: the same request is built again.
        Act::Retry => start_engine(app, app.action),
        Act::Answer(yes) => {
            if let Some(tx) = app.answer.take() {
                let _ = tx.send(yes);
            }
        }
        Act::Component(component) => shell_open(component.page(), ""),
        Act::WebView2 => shell_open(prereqs::WEBVIEW2_BOOTSTRAPPER, ""),
        Act::Launch(product) => launch_product(&app.ctx.layout, product),
        Act::OpenLog => shell_open(&app.ctx.layout.install_dir.join(crate::layout::LOG_FILE).to_string_lossy(), ""),
        Act::ToManage => {
            app.trail.clear();
            app.set_page(Page::Manage);
        }
        Act::Quit => unsafe {
            let _ = DestroyWindow(app.hwnd);
        },
        Act::PickLibrary | Act::ScrollBar(_) => {}
    }
}

fn toggle(on: Option<&mut bool>) {
    if let Some(on) = on {
        *on = !*on;
    }
}

impl App {
    /// The page after this one (or before it); the last one's button sets everything that was chosen.
    fn step_to(&mut self, forward: bool) {
        let steps = self.steps();
        let at = steps.iter().position(|p| *p == self.page).unwrap_or(0);
        match if forward { steps.get(at + 1) } else { at.checked_sub(1).and_then(|i| steps.get(i)) } {
            Some(page) => self.set_page(*page),
            None if forward => start_engine(self, Action::SaveOptions),
            None => {}
        }
    }

    pub(super) fn find_external_data(&mut self) {
        let found = install::state::external_data(&self.ctx.layout);
        self.external = found.into_iter().map(|d| (d.delete_by_default, d)).map(|(on, d)| (d, on)).collect();
    }

    /// The library page opens: what is on this computer, and how big the download is.
    pub(super) fn look_for_libraries(&mut self) {
        if self.shot.is_some() {
            return;
        }
        // Not on the window's thread: one of them may be on a network drive that is away.
        let layout = self.ctx.layout.clone();
        in_background(
            self.handle(),
            move || (seforim_db::found(&layout), seforim_db::read_without_choice(&layout)),
            |app, (found, read)| {
                (app.libraries, app.library_read) = (found, read);
            },
        );
        if matches!(self.download_size, DownloadSize::NotAsked | DownloadSize::Unreachable) {
            self.ask_download_size();
        }
    }

    fn ask_download_size(&mut self) {
        if self.download_size == DownloadSize::Asking {
            return;
        }
        self.download_size = DownloadSize::Asking;
        in_background(self.handle(), library_download::size, |app, size| {
            app.download_size = size.map_or(DownloadSize::Unreachable, DownloadSize::Bytes);
        });
    }

    /// Reads this library from now on, and goes on.
    fn use_library(&mut self, path: String) {
        // The download goes on until the choice is saved: closing setup now changes nothing.
        self.stop_download |= self.download == Download::Started;
        self.download = Download::No;
        self.choices.seforim_db = path;
        if self.first {
            self.step_to(true);
        } else {
            self.back();
        }
    }

    fn download_library(&mut self) {
        if self.download != Download::No {
            return;
        }
        self.choices.seforim_db = self.saved.seforim_db.clone();
        self.stop_download = false;
        self.download = Download::AfterInstall;
        if self.installed(Product::KitveiApp) {
            self.start_download();
        }
    }

    /// Kitvei Hakodesh's service downloads it from now on, in the background.
    pub(super) fn start_download(&mut self) {
        self.download = Download::Started;
        let layout = self.ctx.layout.clone();
        let start = in_background(
            self.handle(),
            move || library_download::start(&layout),
            |app, started| {
                if let Err(e) = started {
                    crate::log::line(&format!("could not ask for the library download: {e}"));
                    app.download = Download::No;
                }
            },
        );
        finish_before_exit(start);
    }
}

/// Opens a program or page through the shell, as Explorer would (never as our own child: an
/// antivirus once quarantined a program the calendar started directly).
/// Runs on its own thread: an antivirus scanning the program can hold ShellExecute for
/// minutes, and on the window's thread that froze the installer so it could not even close.
fn shell_open(file: &str, args: &str) {
    let (file, args) = (HSTRING::from(file), HSTRING::from(args));
    let launch = std::thread::spawn(move || unsafe {
        let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_APARTMENTTHREADED);
        ShellExecuteW(None, w!("open"), &file, &args, PCWSTR::null(), SW_SHOWNORMAL);
    });
    finish_before_exit(launch);
}

/// Work still in progress: the process must not exit under it (Open, then Close at once).
static PENDING: std::sync::Mutex<Vec<std::thread::JoinHandle<()>>> = std::sync::Mutex::new(Vec::new());

pub(super) fn finish_before_exit(work: std::thread::JoinHandle<()>) {
    PENDING.lock().unwrap().push(work);
}

/// Waits for what the user started; the window is already gone by then.
pub fn wait_for_launches() {
    let pending = std::mem::take(&mut *PENDING.lock().unwrap());
    for work in pending {
        let _ = work.join();
    }
}

fn launch_product(layout: &Layout, product: Product) {
    match product {
        Product::WordAddin => shell_open("winword.exe", ""),
        Product::KitveiApp => shell_open(&layout.file(KITVEI_EXE).to_string_lossy(), ""),
        Product::TypingTutor => {
            if let Some(edge) = install::edge_app::edge_exe() {
                let page = install::tutor::page(layout);
                shell_open(&edge.to_string_lossy(), &format!("--app={}", install::edge_app::page_url(&page)));
            }
        }
        Product::CalendarApp => shell_open(&install::calendar::program(layout).to_string_lossy(), ""),
    }
}

fn copy_to_clipboard(hwnd: HWND, text: &str) {
    let data: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        if OpenClipboard(hwnd).is_err() {
            return;
        }
        let _ = EmptyClipboard();
        if let Ok(mem) = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2) {
            let p = GlobalLock(mem) as *mut u16;
            if !p.is_null() {
                std::ptr::copy_nonoverlapping(data.as_ptr(), p, data.len());
                let _ = GlobalUnlock(mem);
                const CF_UNICODETEXT: u32 = 13;
                let _ = SetClipboardData(CF_UNICODETEXT, HANDLE(mem.0));
            }
        }
        let _ = CloseClipboard();
    }
}
