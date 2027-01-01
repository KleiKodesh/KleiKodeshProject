//! The pages: what each one says and which buttons it has. The design is the one agreed in
//! Build/installer-mockup (screens.js, fluent.css); the blocks are in `parts.rs`.

use super::gfx::{Canvas, R};
use super::layout::{draw, Align, Ctx, Frame, Node, ScrollState};
use super::parts::{ltr, scroll_bar, Card, Look, Tick, INNER, NONE, P};
use super::{Act, App, Download, DownloadSize, Outcome, Page, Question, Row, SIZE};
use crate::i18n::Text;
use crate::install::prereqs::WEBVIEW2_OFFLINE;
use crate::install::seforim_db::{same_path, Owner};
use crate::install::Action;
use crate::products::Product;
use crate::release_notes::LineKind;

const OPTIONS: Text = Text::new("אפשרויות התוכנה", "Program options");
const PARTS: Text = Text::new("הוספה או הסרה של רכיבים", "Add or remove parts");
const REMOVE: Text = Text::new("הסרת פרוייקט כלי קודש", "Remove the Klei Kodesh Project");
const CHOOSE_LIBRARY: Text = Text::new("בחר את מאגר הספרים", "Choose the book library");
const ALLOWED_SITES: Text = Text::new("בחר אתרים מורשים בתוסף לוורד", "Choose the allowed sites in the Word add-in");

/// The add-in's panes, as its card lists them. The library is in Word only with Kitvei Hakodesh.
const LIBRARY_PANE: Text = Text::new("ספרייה תורנית", "Torah library");
const PANES: [Text; 6] = [
    Text::new("עיצוב תורני", "Torah formatting"),
    Text::new("ניקוד", "Nakdan"),
    Text::new("חיפוש מתקדם", "Advanced search"),
    LIBRARY_PANE,
    Text::new("קיוויקס", "Kiwix"),
    Text::new("אתרים תורניים", "Torah websites"),
];

impl<'a> P<'a> {
    fn cancel(&self, act: Act) -> Node<'a> {
        self.plain(self.tr("ביטול", "Cancel"), act)
    }

    fn ok(&self) -> Vec<Node<'a>> {
        vec![self.primary(self.tr("אישור", "OK"), Act::Back)]
    }

    /// The buttons of a page that is a step after a first install, or was opened from another page.
    fn step_buttons(&self) -> Vec<Node<'a>> {
        if !self.app.first {
            return self.ok();
        }
        let steps = self.app.steps();
        let at = steps.iter().position(|p| *p == self.app.page).unwrap_or(0);
        let next = if at + 1 == steps.len() { self.tr("סיום", "Finish") } else { self.tr("הבא", "Next") };
        let back = (at > 0).then(|| self.plain(self.tr("הקודם", "Back"), Act::Step(false)));
        back.into_iter().chain([self.primary(next, Act::Step(true))]).collect()
    }

    // ── What to install ──

    fn part_card(&self, i: usize, row: &Row) -> Node<'a> {
        let leaves = row.installed && !row.selected;
        let caption = match row.product {
            _ if !row.available => self.tr("אי אפשר להתקין: וורד לא נמצא במחשב הזה.", "Cannot be installed: Word was not found on this computer.").to_string(),
            Product::KitveiApp if leaves => self.tr("יוסר מהמחשב ומהתוסף לוורד", "Will be removed from this computer and from the Word add-in").into(),
            _ if leaves => self.tr("יוסר מהמחשב", "Will be removed from this computer").into(),
            Product::WordAddin => self.panes(),
            Product::KitveiApp => self
                .tr(
                    "ספריה תורנית מבית אוצריא במחשב ובוורד, חיפוש והצגת קבצים אישיים",
                    "A Torah library by Otzaria, on your computer and in Word; search and view your own files",
                )
                .into(),
            Product::TypingTutor => self.tr("תוכנה ללימוד הקלדה עיוורת בצורה בוגרת וחכמה", "Learn touch typing in a smart, grown-up way").into(),
            Product::CalendarApp => self
                .tr("לוח שנה בחלון משלו, עם זמני היום, לימוד יומי ותזכורות", "A calendar in its own window, with zmanim, daily learning and reminders")
                .into(),
        };
        let card = Card::new(row.product.title().get(self.en)).caption(caption).icon(row.product);
        self.tick_card(row.available.then_some(Act::Product(i)), row.selected, card)
    }

    fn panes(&self) -> String {
        let kitvei = self.app.selected(Product::KitveiApp);
        let names: Vec<&str> = PANES.iter().filter(|p| kitvei || p.en != LIBRARY_PANE.en).map(|p| p.get(self.en)).collect();
        names.join(", ") + self.tr(" ועוד...", " and more...")
    }

    fn part_cards(&self) -> Vec<Node<'a>> {
        self.app.products.iter().enumerate().map(|(i, row)| self.part_card(i, row)).collect()
    }

    fn welcome(&self) -> Node<'a> {
        let install = self.button(self.tr("התקן", "Install"), Act::Install, true, self.app.any_selected());
        let title = self.tr("סמן את הרכיבים שברצונך להתקין", "Select the parts you want to install");
        self.page(title, vec![self.cards(self.part_cards())], vec![install, self.cancel(Act::Quit)])
    }

    /// The same cards, opened from an update or from Manage.
    fn parts(&self) -> Node<'a> {
        let mut cards = self.part_cards();
        if self.app.installed(Product::KitveiApp) && !self.app.selected(Product::KitveiApp) {
            let title = self.tr(
                "מחק גם את הקבצים ואינדקסי החיפוש של כתבי הקודש, ואת מאגר הספרים שהורד",
                "Also delete the files and search indexes of Kitvei Hakodesh, and the downloaded library",
            );
            cards.push(self.tick_card(Some(Act::DeleteKitveiFiles), self.app.delete_kitvei_files, Card::new(title)));
        }
        self.page(self.tr("סמן את הרכיבים הרצויים", "Select the parts you want"), vec![self.cards(cards)], self.ok())
    }

    fn update(&self) -> Node<'a> {
        let app = self.app;
        let clean = if app.update_kind > 0 {
            self.tr("התקנה נקייה (מומלץ)", "Clean install (recommended)")
        } else {
            self.tr("התקנה נקייה", "Clean install")
        };
        let clean = Card::new(clean).caption(self.tr("מוחקת קודם הגדרות, מטמון ואינדקס הספרייה", "Deletes settings, caches and the library index first"));
        let news = (!app.notes.is_empty()).then(|| self.open_card(Act::Open(Page::WhatsNew), self.tr("מה חדש בגרסה זו", "What's new in this version")));
        let cards = news.into_iter().chain([
            self.open_card(Act::Open(Page::Parts), PARTS.get(self.en)),
            self.open_card(Act::Open(Page::Options), OPTIONS.get(self.en)),
            self.tick_card(Some(Act::CleanInstall), app.clean_install, clean),
        ]);
        let update = self.button(self.tr("עדכן", "Update"), Act::Install, true, app.any_selected());
        let title = format!("{}{}", self.tr("עדכון לגרסה ", "Update to version "), crate::install::VERSION);
        self.page(&title, vec![self.cards(cards.collect())], vec![update, self.cancel(Act::Quit)])
    }

    fn whats_new(&self) -> Node<'a> {
        let (t, mut last) = (self.t, None);
        let mut lines = Vec::new();
        for (kind, text) in &self.app.notes {
            let space = match (kind, last) {
                (_, None) => 0.0,
                (LineKind::Section, _) => 16.0,
                (LineKind::Area, Some(LineKind::Section)) => 4.0,
                (LineKind::Area, _) => 8.0,
                (LineKind::Change, _) => 0.0,
            };
            let (text, look) = match kind {
                LineKind::Section => (text.clone(), Look(18.0, 600, t.text)),
                LineKind::Area => (text.clone(), self.strong_text()),
                LineKind::Change => (format!("•  {text}"), Look(14.0, 400, t.muted)),
            };
            lines.push(Node::vbox(0.0, [0.0, space, 0.0, 0.0], Align::Start, vec![self.text(text, look)]));
            last = Some(*kind);
        }
        let title = format!("{}{}", self.tr("מה חדש בגרסה ", "What's new in version "), crate::install::VERSION);
        self.listing(&title, Vec::new(), lines, [16.0, 12.0, 16.0, 12.0], self.ok())
    }

    fn clean_indexes(&self) -> Node<'a> {
        let card = |(i, (k, on)): (usize, &(crate::install::state::FolderIndexes, bool))| {
            let size = ltr(&size_text(k.bytes));
            let caption = if self.en {
                format!("Takes {size}. Building it again can take a long time")
            } else {
                format!("תופס {size}. בנייה מחדש עשויה להימשך זמן רב")
            };
            self.tick_card(Some(Act::CleanIndex(i)), *on, Card::new(k.title.get(self.en)).caption(caption))
        };
        let cards = self.app.clean_indexes.iter().enumerate().map(card).collect();
        let go_on = if self.app.updating { self.tr("עדכן", "Update") } else { self.tr("התקן", "Install") };
        let buttons = vec![self.plain(self.tr("הקודם", "Back"), Act::Back), self.primary(go_on, Act::CleanContinue)];
        self.page(self.tr("סמן מה עוד למחוק בהתקנה הנקייה", "Select what else the clean install should delete"), vec![self.cards(cards)], buttons)
    }

    // ── The library and the options ──

    /// Every row does its work as soon as it is pressed.
    fn library(&self) -> Node<'a> {
        let app = self.app;
        // None chosen: the one the app finds by itself. A first install marks none.
        let in_use = match &app.library_read {
            Some(read) if app.choices.seforim_db.is_empty() && !app.first => read,
            _ => &app.choices.seforim_db,
        };
        let chosen = |path: &str| app.download == Download::No && same_path(path, in_use);
        let mut cards = Vec::new();
        for (i, (owner, path)) in app.libraries.iter().enumerate() {
            let name = match owner {
                Owner::Otzaria => self.tr("המאגר של אוצריא", "Otzaria's library"),
                Owner::Zayit => self.tr("המאגר של זית", "Zayit's library"),
                Owner::Pardes => self.tr("המאגר של פרדס", "Pardes's library"),
                Owner::Own => self.tr("המאגר שהורד לכתבי הקודש", "The library Kitvei Hakodesh downloaded"),
            };
            let caption = if chosen(path) {
                self.tr("המאגר שנבחר", "The chosen library")
            } else {
                self.tr("נמצא במחשב, אין צורך להוריד", "Found on this computer, nothing to download")
            };
            cards.push(self.press_card(Act::Library(i), Card::new(name).caption(caption)));
        }
        let (caption, on) = match (app.download, app.download_size) {
            (Download::Started, _) => (self.tr("ההורדה התחילה ותימשך ברקע", "The download has started and continues in the background").into(), true),
            (Download::AfterInstall, _) => {
                (self.tr("ההורדה תתחיל אחרי ההתקנה ותימשך ברקע", "The download starts after the installation and continues in the background").into(), true)
            }
            (_, DownloadSize::Bytes(size)) => (format!("{}{}", self.tr("הורדה של ", "A download of "), ltr(&size_text(size))), true),
            (_, DownloadSize::Unreachable) => {
                (self.tr("אי אפשר להוריד כרגע: אין גישה לשרת ההורדות", "Cannot be downloaded now: the download server cannot be reached").to_string(), false)
            }
            _ => (self.tr("בודק את גודל ההורדה...", "Checking the size of the download...").into(), false),
        };
        let download = Card::new(self.tr("הורדת מאגר הספרים", "Download the library")).caption(caption);
        // With our own copy here there is nothing to download: its row above reads it, and the app keeps it up to date.
        if app.download != Download::No || !app.libraries.iter().any(|(owner, _)| *owner == Owner::Own) {
            cards.push(if on { self.press_card(Act::DownloadLibrary, download) } else { self.off_card(download) });
        }
        // The library in use, when it is none of those above.
        let db = &app.choices.seforim_db;
        let other = app.download == Download::No && !db.is_empty() && !app.libraries.iter().any(|(_, p)| same_path(p, db));
        let caption = if other {
            ltr(db)
        } else {
            self.tr("בחירת קובץ seforim.db במיקום אחר במחשב", "Choose a seforim.db file elsewhere on this computer").into()
        };
        cards.push(self.press_card(Act::PickLibrary, Card::new(self.tr("בחירת מאגר מהמחשב", "Choose a library from this computer")).caption(caption)));

        let again = (app.download == Download::No && app.download_size == DownloadSize::Unreachable)
            .then(|| self.link(self.tr("בדיקה חוזרת", "Check again"), Act::CheckDownload));
        let content = again.into_iter().chain([self.cards(cards)]).collect();
        self.page(CHOOSE_LIBRARY.get(self.en), content, self.step_buttons())
    }

    fn options(&self) -> Node<'a> {
        let (app, choices) = (self.app, &self.app.choices);
        let (addin, kitvei) = (app.selected(Product::WordAddin), app.selected(Product::KitveiApp));
        let tick = |act, on, title: &str| self.tick_card(Some(act), on, Card::new(title));
        let mut cards = Vec::new();
        if kitvei || app.selected(Product::TypingTutor) || app.selected(Product::CalendarApp) {
            cards.push(tick(Act::DesktopShortcut, choices.desktop_shortcut, self.tr("צור קיצורי דרך בשולחן העבודה", "Create desktop shortcuts")));
        }
        if kitvei {
            let title = self.tr("הוסף את כתבי הקודש ל\"פתח באמצעות\" עבור קבצי PDF", "Add Kitvei Hakodesh to \"Open with\" for PDF files");
            cards.push(tick(Act::OpenWith, choices.open_with, title));
        }
        if addin {
            let title = self.tr("התקן פקודות מאקרו (VBA) עבור התוסף לוורד", "Install VBA macros for the Word add-in");
            cards.push(tick(Act::Macros, choices.addin.macros, title));
            cards.push(self.open_card(Act::Open(Page::Sites), ALLOWED_SITES.get(self.en)));
        }
        if kitvei && !app.first {
            cards.push(self.open_card(Act::Open(Page::Library), CHOOSE_LIBRARY.get(self.en)));
        }
        self.page(OPTIONS.get(self.en), vec![self.cards(cards)], self.step_buttons())
    }

    fn sites(&self) -> Node<'a> {
        let sites = &self.app.choices.addin.sites;
        let on = sites.iter().filter(|s| s.visible).count();
        let all = match on {
            0 => Tick::Off,
            n if n == sites.len() => Tick::On,
            _ => Tick::Some,
        };
        let width = (INNER - 8.0 - super::layout::BAR) / 2.0;
        let line = |i: usize| self.tick_line(Act::Site(i), sites[i].visible, &sites[i].name, width);
        let empty = || Node::sized(width, 32.0);
        let rows = (0..sites.len()).step_by(2).map(|i| {
            let second = if i + 1 < sites.len() { line(i + 1) } else { empty() };
            Node::hbox(0.0, NONE, Align::Start, self.row(vec![line(i), second]))
        });
        let above = self.all_row(Act::AllSites, all, self.tr("בחר הכל", "Select all"));
        self.listing(ALLOWED_SITES.get(self.en), vec![above], rows.collect(), [4.0; 4], self.ok())
    }

    // ── The work, and how it ended ──

    fn question(&self, question: &Question) -> Node<'a> {
        let close = self.tr("סגור והמשך", "Close and continue");
        let (title, card, go_on) = match question {
            Question::Close { he, en, word } => {
                let title =
                    if self.en { format!("{} must be closed to continue", capital(en)) } else { format!("כדי להמשיך יש לסגור את {he}") };
                let card =
                    word.then(|| self.info_card(self.tr("אם יש מסמכים פתוחים, תופיע שאלה אם לשמור אותם", "You will be asked to save any open documents"), ""));
                (title, card, close)
            }
            Question::HiddenWord => {
                let text = self.tr(
                    "אין לו חלון פתוח. אם יש בו מסמך שלא נשמר, השינויים בו יאבדו",
                    "It has no open window. If it holds an unsaved document, the changes in it will be lost",
                );
                let title = self.tr("וורד פועל ברקע ויש לסגור אותו", "Word is running in the background and must be closed");
                (title.to_string(), Some(self.info_card(text, "")), close)
            }
            Question::Component(component) => {
                let card = Card::new(format!("{}{}", self.tr("הורדת ", "Download "), ltr(component.name())))
                    .caption(self.tr("התקן את הרכיב ולאחר מכן לחץ על המשך", "Install it, then press Continue"));
                let title = self.tr("חסר במחשב רכיב של מיקרוסופט", "A Microsoft component is missing");
                (title.to_string(), Some(self.press_card(Act::Component(*component), card)), self.tr("המשך", "Continue"))
            }
        };
        self.page(&title, vec![self.cards(card.into_iter().collect())], vec![self.primary(go_on, Act::Answer(true)), self.cancel(Act::Answer(false))])
    }

    fn progress(&self) -> Node<'a> {
        let app = self.app;
        if let Some(question) = &app.question {
            return self.question(question);
        }
        let title = match app.action {
            Action::Apply if app.from_manage => self.tr("שומר את השינויים", "Saving the changes"),
            Action::Apply if app.updating => self.tr("מעדכן את פרוייקט כלי קודש", "Updating the Klei Kodesh Project"),
            Action::Apply | Action::SaveOptions => self.tr("מתקין את פרוייקט כלי קודש", "Installing the Klei Kodesh Project"),
            Action::Repair => self.tr("מתקן את פרוייקט כלי קודש", "Repairing the Klei Kodesh Project"),
            Action::Uninstall => self.tr("מסיר את פרוייקט כלי קודש", "Removing the Klei Kodesh Project"),
        };
        let step = app.step.get(self.en);
        let status = if step.is_empty() { String::new() } else { format!("{step}...") };
        self.page(title, vec![self.cards(vec![self.track_card(status, app.bar)])], Vec::new())
    }

    fn done(&self) -> Node<'a> {
        let app = self.app;
        let close = self.tr("סגור", "Close");
        let again = || vec![self.primary(self.tr("נסה שוב", "Try again"), Act::Retry), self.plain(close, Act::Quit)];
        match app.outcome {
            Outcome::Well if app.webview2_old => self.webview2(),
            Outcome::Well => self.done_well(),
            Outcome::Cancelled => self.page(self.tr("ההתקנה בוטלה", "Setup was cancelled"), Vec::new(), again()),
            Outcome::Failed(why) => {
                let title = match app.action {
                    Action::Apply if app.from_manage => self.tr("השינויים לא נשמרו", "The changes were not saved"),
                    Action::SaveOptions => self.tr("האפשרויות לא נשמרו", "The options were not saved"),
                    Action::Apply if app.updating => self.tr("העדכון לא הושלם", "The update did not finish"),
                    Action::Apply => self.tr("ההתקנה לא הושלמה", "Setup did not finish"),
                    Action::Repair => self.tr("התיקון לא הושלם", "The repair did not finish"),
                    Action::Uninstall => self.tr("ההסרה לא הושלמה", "The removal did not finish"),
                };
                let advice = self.tr(
                    "סגור את כתבי הקודש, וורד ולוח השנה ונסה שוב. אם זה חוזר, הפעל מחדש את המחשב",
                    "Close Kitvei Hakodesh, Word and the calendar and try again. If it happens again, restart the computer",
                );
                let mut cards = vec![self.info_card(why.get(self.en).trim_end_matches('.'), advice)];
                if app.ctx.layout.install_dir.join(crate::layout::LOG_FILE).exists() || app.shot.is_some() {
                    let log = Card::new(self.tr("פתח את יומן ההתקנה", "Open the setup log"));
                    cards.push(self.press_card(Act::OpenLog, log.caption(self.tr("אפשר לשלוח אותו אלינו בדוא״ל", "You can send it to us by email"))));
                }
                self.page(title, vec![self.cards(cards)], again())
            }
        }
    }

    fn done_well(&self) -> Node<'a> {
        let app = self.app;
        let title = match app.action {
            Action::Apply if app.from_manage => self.tr("השינויים נשמרו", "The changes were saved"),
            Action::Apply if app.updating => self.tr("העדכון הושלם", "The update is complete"),
            Action::Apply | Action::SaveOptions => self.tr("ההתקנה הושלמה", "Setup is complete"),
            Action::Repair => self.tr("התיקון הושלם", "The repair is complete"),
            Action::Uninstall => self.tr("פרוייקט כלי קודש הוסר", "The Klei Kodesh Project was removed"),
        };
        let removed = app.action == Action::Uninstall;
        let launch = app.products.iter().filter(|r| r.installed && !removed).map(|r| {
            let title = match r.product {
                Product::WordAddin => self.tr("פתח את וורד", "Open Word"),
                Product::KitveiApp => self.tr("פתח את כתבי הקודש", "Open Kitvei Hakodesh"),
                Product::TypingTutor => self.tr("פתח את הקלדה עיוורת", "Open Touch Typing"),
                Product::CalendarApp => self.tr("פתח את לוח השנה", "Open the calendar"),
            };
            self.press_card(Act::Launch(r.product), Card::new(title).icon(r.product))
        });
        let mut cards: Vec<Node> = launch.collect();
        // The setup kept with the program has no files of its own to copy.
        if app.action == Action::Repair && app.ctx.payload.is_none() && app.shot.is_none() {
            let text = self.tr("כדי לשחזר גם קבצים, הפעל את קובץ ההתקנה המלא של כלי קודש", "To restore files too, run the full Klei Kodesh setup file");
            cards.insert(0, self.info_card(self.tr("הרכיבים נרשמו מחדש", "Everything was registered again"), text));
        }
        let mut buttons = Vec::new();
        if app.from_manage && !removed {
            buttons.push(self.plain(self.tr("הקודם", "Back"), Act::ToManage));
        } else if app.updating && !removed && !app.notes.is_empty() {
            buttons.push(self.plain(self.tr("מה חדש", "What's new"), Act::Open(Page::WhatsNew)));
        }
        buttons.push(self.primary(self.tr("סגור", "Close"), Act::Quit));
        self.page(title, vec![self.cards(cards)], buttons)
    }

    /// Installed, but WebView2 is missing or too old and could not be updated.
    fn webview2(&self) -> Node<'a> {
        let download = Card::new(self.tr("הורדת WebView2 של מיקרוסופט", "Download Microsoft WebView2"))
            .caption(self.tr("בלי הרכיב הזה התוכנה לא תעבוד. הפעל את הקובץ אחרי ההורדה", "The program won't work without it. Run the file after the download"));
        let offline = format!("{}{}", self.tr("הורד את הקובץ במחשב אחר מהכתובת ", "Download the file on another computer from "), ltr(WEBVIEW2_OFFLINE));
        let cards = vec![self.press_card(Act::WebView2, download), self.info_card(self.tr("אין אינטרנט במחשב הזה?", "No internet on this computer?"), offline)];
        self.page(self.tr("נשאר עוד צעד אחד", "One more step"), vec![self.cards(cards)], vec![self.primary(self.tr("סגור", "Close"), Act::Quit)])
    }

    // ── Changing and removing what is installed ──

    fn manage(&self) -> Node<'a> {
        let cards = vec![
            self.open_card(Act::Open(Page::Parts), PARTS.get(self.en)),
            self.open_card(Act::Open(Page::Options), OPTIONS.get(self.en)),
            self.press_card(Act::Repair, Card::new(self.tr("תיקון ההתקנה", "Repair the installation"))),
            self.open_card(Act::Open(Page::Remove), REMOVE.get(self.en)),
        ];
        let save = self.button(self.tr("שמור שינויים", "Save changes"), Act::Install, true, self.app.changed());
        self.page(self.tr("שינוי ההתקנה", "Change the installation"), vec![self.cards(cards)], vec![save, self.cancel(Act::Quit)])
    }

    fn remove(&self) -> Node<'a> {
        let app = self.app;
        let why = if app.only_remove {
            self.tr("התוכנה דורשת Windows 10 ומעלה, ולכן אפשר רק להסיר אותה", "The program requires Windows 10 or later, so it can only be removed")
        } else {
            ""
        };
        let mut cards = vec![self.info_card(self.tr("כל הרכיבים יוסרו מהמחשב", "All the parts will be removed from this computer"), why)];
        for (i, (data, on)) in app.external.iter().enumerate() {
            let paths: Vec<String> = data.paths.iter().map(|p| ltr(&p.display().to_string())).collect();
            let title = format!("{}{}", self.tr("מחק גם את ", "Also delete: "), data.title.get(self.en));
            cards.push(self.tick_card(Some(Act::External(i)), *on, Card::new(title).caption(paths.join("\n"))));
        }
        let cancel = self.cancel(if app.only_remove { Act::Quit } else { Act::Back });
        self.page(REMOVE.get(self.en), vec![self.cards(cards)], vec![self.primary(self.tr("הסר", "Remove"), Act::Remove), cancel])
    }
}

/// "2.02 GB", "229 MB".
fn size_text(bytes: u64) -> String {
    const MB: f64 = 1024.0 * 1024.0;
    let mb = bytes as f64 / MB;
    if mb >= 1024.0 {
        format!("{:.2} GB", mb / 1024.0)
    } else {
        format!("{} MB", mb.ceil().max(1.0))
    }
}

fn capital(text: &str) -> String {
    let mut letters = text.chars();
    letters.next().map_or(String::new(), |first| first.to_uppercase().chain(letters).collect())
}

/// Draws the whole window.
pub fn paint(app: &App, c: &mut Canvas, frame: &mut Frame) {
    let t = app.theme;
    let p = P { app, t, en: app.en };
    c.rrect(R::new(0.0, 0.0, c.clip.w.max(SIZE.0), c.clip.h.max(SIZE.1)), 0.0, Some(t.page), None);
    let page = match app.page {
        Page::Welcome => p.welcome(),
        Page::Update => p.update(),
        Page::WhatsNew => p.whats_new(),
        Page::Parts => p.parts(),
        Page::CleanIndexes => p.clean_indexes(),
        Page::Progress => p.progress(),
        Page::Library => p.library(),
        Page::Options => p.options(),
        Page::Sites => p.sites(),
        Page::Done => p.done(),
        Page::Manage => p.manage(),
        Page::Remove => p.remove(),
    };
    let (mouse, dragging) = (app.mouse, app.drag.is_some());
    let bar = move |c: &mut Canvas, bar: R, st: &ScrollState| scroll_bar(c, bar, st, &t, dragging || bar.contains(mouse.0, mouse.1));
    draw(&page, c, R::new(0.0, 0.0, SIZE.0, SIZE.1), &mut Ctx { frame, view: None, bars_left: !app.en, offsets: &app.scroll, scrollbar: &bar });
    // The line under the title bar.
    c.rrect(R::new(0.0, 0.0, c.clip.w.max(SIZE.0), 1.0), 0.0, Some(t.border), None);
    let bars = frame.scrolls.iter().enumerate().filter(|(_, s)| s.maximum > 0.0).map(|(i, s)| (s.bar(!app.en), Act::ScrollBar(i)));
    frame.hits.extend(bars.collect::<Vec<_>>());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_read_as_people_write_them() {
        assert_eq!(size_text(2_168_657_753), "2.02 GB");
        assert_eq!(size_text(240_000_000), "229 MB");
        assert_eq!(size_text(5), "1 MB");
        assert_eq!(capital("the calendar"), "The calendar");
    }
}
