//! The window: plain Win32 with GDI drawing (no UI toolkit), so the setup exe stays small and
//! opens fast.
//!
//! This file is what the window knows (`App`) and where it is (`Page`). `pages.rs` draws each page out of
//! the blocks in `parts.rs`; `actions.rs` is what the buttons do; `engine.rs` runs the install engine on a
//! worker thread and shows what it reports; `window.rs` is the Win32 window; `scenes.rs` the screenshots.

mod actions;
mod art;
mod engine;
mod gfx;
mod layout;
mod pages;
mod parts;
mod scenes;
mod window;

pub use actions::wait_for_launches;
pub use window::run;

use std::cell::RefCell;
use std::collections::HashSet;
use std::sync::mpsc;
use std::sync::Arc;

use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::InvalidateRect;

use crate::i18n::Text;
use crate::install::addin_settings::AddinSettings;
use crate::install::prereqs::Component;
use crate::install::seforim_db::Owner;
use crate::install::state::{ExternalData, FolderIndexes};
use crate::install::{Action, Options};
use crate::layout::Layout;
use crate::payload::Payload;
use crate::products::Product;
use crate::release_notes::LineKind;
use gfx::{Fonts, Theme};
use layout::Frame;

/// The window's client size in logical pixels.
const SIZE: (f32, f32) = (640.0, 460.0);
const EMAIL: &str = "kleikodeshproject@gmail.com";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Page {
    /// A first install: what to install.
    Welcome,
    Update,
    WhatsNew,
    /// The same parts as `Welcome`, opened from an update or from Manage.
    Parts,
    /// Before a clean install: which folder indexes to delete too.
    CleanIndexes,
    Progress,
    /// Kitvei Hakodesh's library of books.
    Library,
    Options,
    /// The sites of the add-in's Websites pane, opened from the options.
    Sites,
    Done,
    /// Opened from Windows's list of installed programs.
    Manage,
    Remove,
}

/// Everything clickable.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Act {
    ToggleTheme,
    ToggleLang,
    CopyEmail,
    /// Opens a page; `Back` returns from it.
    Open(Page),
    Back,
    /// After a first install: the next of its pages (false: the one before).
    Step(bool),
    Product(usize),
    DeleteKitveiFiles,
    CleanInstall,
    /// Clean install: delete this kind of folder index too (index in `clean_indexes`).
    CleanIndex(usize),
    /// Uninstall: delete this data folder outside the install folder (index in `external`).
    External(usize),
    /// Reads one of the libraries found on this computer (index in `libraries`).
    Library(usize),
    DownloadLibrary,
    PickLibrary,
    /// Asks again how big the library's download is.
    CheckDownload,
    DesktopShortcut,
    OpenWith,
    Macros,
    Site(usize),
    AllSites,
    Install,
    /// Installs, after the question which indexes a clean install deletes.
    CleanContinue,
    Repair,
    Remove,
    /// Answers the engine's question.
    Answer(bool),
    /// The download page of Microsoft's part that is missing.
    Component(Component),
    WebView2,
    Launch(Product),
    /// Runs the last request again.
    Retry,
    OpenLog,
    ToManage,
    Quit,
    /// A scroll bar (by scroll view id): dragging its thumb.
    ScrollBar(usize),
}

/// One thing that can be installed.
#[derive(Clone, Copy, Debug)]
pub struct Row {
    pub product: Product,
    pub selected: bool,
    pub installed: bool,
    pub available: bool,
}

/// What the library and options pages set.
#[derive(Clone, PartialEq, Debug)]
pub struct Choices {
    pub desktop_shortcut: bool,
    /// "Open with" for PDF files, and with it Explorer's PDF thumbnails and preview.
    pub open_with: bool,
    pub addin: AddinSettings,
    /// The chosen seforim.db; empty = none was chosen.
    pub seforim_db: String,
}

/// Downloading the library, chosen on the library page.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Download {
    No,
    Started,
    /// Kitvei Hakodesh, which downloads it, is not installed yet.
    AfterInstall,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum DownloadSize {
    NotAsked,
    Asking,
    Bytes(u64),
    Unreachable,
}

/// What the engine waits for an answer to.
#[derive(Clone, PartialEq, Debug)]
pub enum Question {
    /// These programs hold our files; `word`: Word is one of them.
    Close {
        he: String,
        en: String,
        word: bool,
    },
    /// Word runs with no window.
    HiddenWord,
    Component(Component),
}

#[derive(Clone, Copy, Debug)]
pub enum Outcome {
    Well,
    Cancelled,
    Failed(Text),
}

pub struct Context {
    pub layout: Layout,
    pub payload: Option<Arc<Payload>>,
    pub installed: HashSet<Product>,
    pub start_in_manage: bool,
    /// Windows older than 10: only removing works there.
    pub uninstall_only: bool,
}

/// The window's state, with the mouse, focus and scroll positions.
pub struct App {
    hwnd: HWND,
    s: f32,
    fonts: Fonts,
    pub theme: Theme,
    /// The user chose light or dark here: Windows's own setting is not followed any more.
    theme_chosen: bool,
    pub en: bool,
    pub page: Page,
    /// The pages behind this one, for the button that goes back.
    trail: Vec<Page>,
    /// Nothing was installed when setup opened: the library and the options are steps after the installation.
    pub first: bool,
    pub updating: bool,
    /// 0: an ordinary update; 1 and 2 (a minor, a major version): a clean install is recommended.
    pub update_kind: i32,
    pub products: Vec<Row>,
    pub delete_kitvei_files: bool,
    pub clean_install: bool,
    /// The folder indexes found when a clean install starts, and whether it deletes them.
    pub clean_indexes: Vec<(FolderIndexes, bool)>,
    /// Data outside the install folder, and whether uninstall deletes it.
    pub external: Vec<(ExternalData, bool)>,
    pub choices: Choices,
    /// The choices as they are set on this computer.
    saved: Choices,
    /// Explorer's PDF preview, as it is set on this computer.
    pdf_preview: bool,
    pub libraries: Vec<(Owner, String)>,
    /// The library the app reads although none was chosen.
    pub library_read: Option<String>,
    pub download: Download,
    /// Another library was picked while it was being downloaded: the download stops when the choices are saved.
    stop_download: bool,
    pub download_size: DownloadSize,
    /// The engine is at work: no other request starts.
    running: bool,
    /// The last run, and whether it started from the Manage page.
    pub action: Action,
    pub from_manage: bool,
    pub outcome: Outcome,
    /// The engine's progress (0..1), and the bar as drawn (it follows).
    progress: f32,
    pub bar: f32,
    pub step: Text,
    pub question: Option<Question>,
    /// Installed, but WebView2 is missing or too old and could not be updated (no internet).
    pub webview2_old: bool,
    pub only_remove: bool,
    pub notes: Vec<(LineKind, String)>,
    pub copied: bool,
    pub mouse: (f32, f32),
    /// What the mouse is over.
    pub hot: Option<Act>,
    pub pressed: Option<Act>,
    pub focus: Option<Act>,
    scroll: Vec<f32>,
    frame: Frame,
    /// Dragging a scroll thumb: (view id, mouse y, offset) at the press.
    drag: Option<(usize, f32, f32)>,
    pub ctx: std::rc::Rc<Context>,
    answer: Option<mpsc::Sender<bool>>,
    shot: Option<scenes::Shots>,
}

thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
}

/// Runs `f` on the window's state; `None` while it is borrowed (a nested message).
fn with_app<T>(f: impl FnOnce(&mut App) -> T) -> Option<T> {
    APP.with(|a| a.try_borrow_mut().ok().and_then(|mut a| a.as_mut().map(f)))
}

impl App {
    fn invalidate(&self) {
        unsafe {
            let _ = InvalidateRect(self.hwnd, None, false);
        }
    }

    fn handle(&self) -> isize {
        self.hwnd.0 as isize
    }

    fn set_page(&mut self, page: Page) {
        if page != self.page {
            self.scroll.clear();
            self.pressed = None;
            self.focus = None;
        }
        self.page = page;
        if page == Page::Library {
            self.look_for_libraries();
        }
        self.invalidate();
    }

    fn open(&mut self, page: Page) {
        self.trail.push(self.page);
        self.set_page(page);
    }

    fn back(&mut self) {
        if let Some(page) = self.trail.pop() {
            self.set_page(page);
        }
    }

    pub fn selected(&self, product: Product) -> bool {
        self.products.iter().any(|r| r.product == product && r.selected)
    }

    pub fn installed(&self, product: Product) -> bool {
        self.products.iter().any(|r| r.product == product && r.installed)
    }

    pub fn any_selected(&self) -> bool {
        self.products.iter().any(|r| r.selected)
    }

    /// The pages after a first install.
    pub fn steps(&self) -> Vec<Page> {
        let library = self.selected(Product::KitveiApp).then_some(Page::Library);
        library.into_iter().chain([Page::Options]).collect()
    }

    /// Manage: something differs from what is installed.
    pub fn changed(&self) -> bool {
        self.products.iter().any(|r| r.selected != r.installed)
            || self.choices != self.saved
            || self.stop_download
            || (self.download == Download::AfterInstall && self.selected(Product::KitveiApp))
    }

    fn show_notes(&mut self) {
        self.notes = crate::release_notes::lines(self.en).into_iter().map(|l| (l.kind, l.text)).collect();
    }

    /// The engine has set the choices.
    fn keep_choices(&mut self, request: &crate::install::Request) {
        self.saved = self.choices.clone();
        self.pdf_preview = request.options.pdf_preview;
    }

    /// The choices as the engine takes them.
    fn options(&self) -> Options {
        let db = match self.download {
            // The service moves to the downloaded library when it is whole.
            // Until then the one in use stays, also after a clean install, which forgets the choice.
            Download::Started | Download::AfterInstall if self.clean_install => self.saved.seforim_db.clone(),
            Download::Started | Download::AfterInstall => String::new(),
            Download::No if self.first && self.choices.seforim_db.is_empty() => crate::install::seforim_db::for_new_install(&self.ctx.layout),
            Download::No => self.choices.seforim_db.clone(),
        };
        Options {
            desktop_shortcut: self.choices.desktop_shortcut,
            open_with: self.choices.open_with,
            // It goes with "Open with", once the user changes that.
            pdf_preview: if self.first || self.choices.open_with != self.saved.open_with { self.choices.open_with } else { self.pdf_preview },
            seforim_db: db,
            english: self.en,
        }
    }
}
