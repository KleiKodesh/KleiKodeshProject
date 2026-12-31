//! The screens, element for element as the Slint files had them (ui/*.slint in the history):
//! the same layouts, paddings, spacings, fonts and colours. Hebrew rows list their children in
//! reverse, as the Slint files did.

use super::art::{self, Slide};
use super::gfx::{darker, mix, rgb, Canvas, Color, Font, HAlign, TextStyle, Theme, BLACK, R, WHITE};
use super::layout::{draw, Align, Ctx, Frame, Node, ScrollState};
use super::{Act, App, Page, EMAIL, SIZE};
use crate::i18n::Text;
use crate::release_notes::LineKind;

const NONE: [f32; 4] = [0.0; 4];

/// Text: size, weight, colour; aligned left at the top, one line, unless changed.
struct T {
    text: String,
    style: TextStyle,
}

fn t(text: impl Into<String>, size: f32, color: Color) -> T {
    T { text: text.into(), style: TextStyle { font: Font::px(size, 400), color, align: HAlign::Left, vcenter: false, wrap: false, elide: false } }
}

impl T {
    fn weight(mut self, w: i32) -> Self {
        self.style.font = Font::px(self.style.font.size(), w);
        self
    }
    fn align(mut self, a: HAlign) -> Self {
        self.style.align = a;
        self
    }
    fn vcenter(mut self) -> Self {
        self.style.vcenter = true;
        self
    }
    fn wrap(mut self) -> Self {
        self.style.wrap = true;
        self
    }
    fn elide(mut self) -> Self {
        self.style.elide = true;
        self
    }
    fn node<'a>(self) -> Node<'a> {
        Node::text(self.text, self.style)
    }
}

/// What every builder reads: the state, theme, language and the mouse.
struct P<'a> {
    app: &'a App,
    t: Theme,
    en: bool,
    mouse: (f32, f32),
}

impl<'a> P<'a> {
    fn tr(&self, he: &'static str, en: &'static str) -> &'static str {
        Text::new(he, en).get(self.en)
    }

    /// `Lang.start`: left in English, right in Hebrew.
    fn start(&self) -> HAlign {
        if self.en {
            HAlign::Left
        } else {
            HAlign::Right
        }
    }

    /// Children in reading order: as given in English, reversed in Hebrew.
    fn row(&self, mut v: Vec<Node<'a>>) -> Vec<Node<'a>> {
        if !self.en {
            v.reverse();
        }
        v
    }

    // ── controls.slint ──────────────────────────────────────────────────────────────────

    fn button(&self, text: &str, primary: bool, enabled: bool, min_w: f32, act: Act) -> Node<'a> {
        let t = self.t;
        let mouse = self.mouse;
        let pressed = self.app.pressed == Some(act) && enabled;
        let focused = self.app.focus == Some(act);
        let color = if primary {
            if t.dark {
                BLACK
            } else {
                WHITE
            }
        } else {
            t.text
        };
        let label = t_(text, 13.0, color).align(HAlign::Center).vcenter().node();
        Node::hbox(0.0, [14.0, 0.0, 14.0, 0.0], Align::Stretch, vec![label])
            .min_width(min_w)
            .height(32.0)
            .paint(move |c, r| {
                let hover = enabled && r.contains(mouse.0, mouse.1);
                let bg = if primary {
                    if pressed {
                        darker(t.accent, 0.25)
                    } else if hover {
                        darker(t.accent, 0.12)
                    } else {
                        t.accent
                    }
                } else if pressed {
                    t.border
                } else if hover {
                    t.header
                } else {
                    t.bg
                };
                c.rrect(r, 4.0, Some(bg), if primary { None } else { Some((t.border, 1.0)) });
            })
            .overlay(move |c, r| {
                if focused {
                    c.rrect(r, 4.0, None, Some((t.accent, 2.0)));
                }
            })
            .hit(enabled.then_some(act))
            .opacity(if enabled { 1.0 } else { 0.45 })
    }

    fn checkbox(&self, checked: bool, enabled: bool, act: Act) -> Node<'a> {
        let t = self.t;
        let mouse = self.mouse;
        let focused = self.app.focus == Some(act);
        Node::sized(22.0, 22.0)
            .paint(move |c, r| {
                let hover = enabled && r.contains(mouse.0, mouse.1);
                let inner = R::new(r.x + 2.0, r.y + 2.0, 18.0, 18.0);
                if checked {
                    c.rrect(inner, 4.0, Some(if hover { darker(t.accent, 0.1) } else { t.accent }), None);
                    c.shape(inner.x + 3.0, inner.y + 3.0, 12.0, &art::TICK, if t.dark { BLACK } else { WHITE });
                } else {
                    c.rrect(inner, 4.0, None, Some((if hover { t.accent } else { t.muted }, 1.0)));
                }
            })
            .overlay(move |c, r| {
                if focused {
                    c.rrect(r, 4.0, None, Some((t.accent, 2.0)));
                }
            })
            .hit(enabled.then_some(act))
            .opacity(if enabled { 1.0 } else { 0.45 })
    }

    // ── widgets.slint ───────────────────────────────────────────────────────────────────

    /// The real logos and the add-in badge (ProductIcon).
    fn icon(&self, id: &'static str, size: f32) -> Node<'a> {
        Node::sized(size, size).paint(move |c, r| draw_icon(c, r, id))
    }

    /// A fixed-size cell centred in a layout's height (`VerticalLayout { alignment: center; ... }`).
    fn vcenter(&self, n: Node<'a>) -> Node<'a> {
        Node::vbox(0.0, NONE, Align::Center, vec![n])
    }

    fn vstart(&self, n: Node<'a>) -> Node<'a> {
        Node::vbox(0.0, NONE, Align::Start, vec![n])
    }

    fn bar_button(&self, act: Act, content: impl Fn(&mut Canvas, R) + 'a) -> Node<'a> {
        let t = self.t;
        let mouse = self.mouse;
        Node::sized(30.0, 30.0)
            .paint(move |c, r| {
                if r.contains(mouse.0, mouse.1) {
                    c.rrect(r, 4.0, Some(t.header), None);
                }
                content(c, r);
            })
            .hit(Some(act))
    }

    fn theme_toggle(&self) -> Node<'a> {
        let t = self.t;
        self.bar_button(Act::ToggleTheme, move |c, r| {
            c.shape(r.x + 7.0, r.y + 7.0, 16.0, if t.dark { &art::SUN } else { &art::MOON }, t.muted);
        })
    }

    fn language_toggle(&self) -> Node<'a> {
        let t = self.t;
        let label = if self.en { "עב" } else { "EN" };
        self.bar_button(Act::ToggleLang, move |c, r| {
            let st = TextStyle { font: Font::px(12.0, 600), color: t.muted, align: HAlign::Center, vcenter: true, wrap: false, elide: false };
            c.text(r, label, &st);
        })
    }

    fn email_label(&self) -> Node<'a> {
        t_(self.tr("דוא״ל:", "Email:"), 12.0, self.t.muted).vcenter().node()
    }

    fn copied_chip(&self) -> Node<'a> {
        let accent = self.t.accent;
        let chip = Node::hbox(0.0, [6.0, 0.0, 6.0, 0.0], Align::Stretch, vec![t_(self.tr("הועתק ✓", "Copied ✓"), 11.0, WHITE).vcenter().node()])
            .height(18.0)
            .paint(move |c, r| c.rrect(r, 4.0, Some(accent), None));
        Node::vbox(0.0, NONE, Align::Center, vec![chip])
    }

    fn contact_email(&self) -> Node<'a> {
        let t = self.t;
        let mut v = Vec::new();
        if !self.en && self.app.copied {
            v.push(self.copied_chip());
        }
        if self.en {
            v.push(self.email_label());
        }
        // One click copies the address (it reads left to right in both languages).
        v.push(t_(EMAIL, 12.0, t.muted).vcenter().node().hit(Some(Act::CopyEmail)).hover_color(t.accent));
        if !self.en {
            v.push(self.email_label());
        }
        if self.en && self.app.copied {
            v.push(self.copied_chip());
        }
        Node::hbox(6.0, NONE, Align::Center, v).hstretch(1.0)
    }

    fn top_bar(&self) -> Node<'a> {
        let title = |s: &'static str| t_(s, 13.0, self.t.text).weight(600).vcenter().node();
        let v = if self.en {
            vec![
                self.vcenter(self.icon("kleikodesh", 22.0)),
                title("Klei Kodesh"),
                self.contact_email(),
                self.vcenter(self.language_toggle()),
                self.vcenter(self.theme_toggle()),
            ]
        } else {
            vec![
                self.vcenter(self.theme_toggle()),
                self.vcenter(self.language_toggle()),
                self.contact_email(),
                title("כלי קודש"),
                self.vcenter(self.icon("kleikodesh", 22.0)),
            ]
        };
        Node::hbox(8.0, [16.0, 8.0, 16.0, 0.0], Align::Stretch, v).height(42.0)
    }

    fn divider(&self) -> Node<'a> {
        let c = self.t.border;
        Node::rect().height(1.0).paint(move |cv, r| cv.rrect(r, 0.0, Some(c), None))
    }

    /// Page title: large and light, like Office setup.
    fn page_title(&self, title: &str, subtitle: &str, centered: bool) -> Node<'a> {
        let align = if centered { HAlign::Center } else { self.start() };
        let mut v = vec![t_(title, 21.0, self.t.text).weight(300).align(align).node()];
        if !subtitle.is_empty() {
            v.push(t_(subtitle, 12.0, self.t.muted).align(align).wrap().node());
        }
        Node::vbox(4.0, NONE, Align::Stretch, v)
    }

    /// Checkbox row: box at the start, then icon, text, and a side note at the end.
    #[allow(clippy::too_many_arguments)]
    fn check_row(&self, text: &str, detail: &str, side_note: &str, icon: Option<&'static str>, enabled: bool, checked: bool, act: Act) -> Node<'a> {
        let t = self.t;
        let mut caption = vec![t_(text, 13.0, if enabled { t.text } else { t.muted }).align(self.start()).node()];
        if !detail.is_empty() {
            caption.push(t_(detail, 12.0, t.muted).align(self.start()).wrap().node());
        }
        // The caption toggles too, like a native checkbox label.
        let caption = Node::vbox(2.0, NONE, Align::Stretch, caption).hstretch(1.0).hit(enabled.then_some(act));
        let side = t_(side_note, 12.0, t.muted).node();
        let mut v = vec![self.vstart(self.checkbox(checked, enabled, act))];
        if let Some(id) = icon {
            v.push(self.vstart(self.icon(id, 32.0).opacity(if enabled { 1.0 } else { 0.5 })));
        }
        v.push(caption);
        v.push(side);
        Node::hbox(10.0, NONE, Align::Stretch, self.row(v))
    }

    fn link(&self, text: String, act: Act) -> Node<'a> {
        t_(text, 12.5, self.t.accent).node().hit(Some(act)).hover_color(darker(self.t.accent, 0.15))
    }

    /// Shown while an installed Kitvei Hakodesh is unticked.
    fn kitvei_removal_notice(&self, pad_top: f32) -> Node<'a> {
        let text = self.tr(
            "כתבי הקודש יוסר: הספרייה, החיפוש בה והכפתור שלה בוורד לא יהיו זמינים. אפשר להחזיר אותו רק דרך תוכנת ההתקנה.",
            "Kitvei Hakodesh will be removed: the library, its search and its button in Word will be gone. Only this installer can bring it back.",
        );
        let row = self.check_row(
            self.tr("מחק גם את הקבצים ואת אינדקסי החיפוש שלו (מפנה עד כ־1 GB)", "Also delete its files and search indexes (frees up to about 1 GB)"),
            "",
            "",
            None,
            true,
            self.app.delete_kitvei_files,
            Act::DeleteKitveiFiles,
        );
        Node::vbox(6.0, [0.0, pad_top, 0.0, 0.0], Align::Stretch, vec![t_(text, 12.5, self.t.danger).align(self.start()).wrap().node(), row])
    }

    // ── pages/welcome.slint ─────────────────────────────────────────────────────────────

    #[allow(clippy::too_many_arguments)]
    fn product_card(&self, index: usize, id: &'static str, title: &str, blurb: &str, slides: &'static [Slide], gallery: usize) -> Node<'a> {
        let t = self.t;
        let app = self.app;
        let row = &app.products[index];
        let (selected, available) = (row.selected, if id == "addin" { row.available } else { true });
        let at = app.gallery[gallery] % slides.len();
        let caption = if slides.len() > 1 { slides[at].title.get(self.en).to_string() } else { blurb.to_string() };
        let header = Node::hbox(
            8.0,
            NONE,
            Align::Stretch,
            self.row(vec![
                self.checkbox(selected, available, Act::Product(index)),
                self.vcenter(self.icon(id, 20.0)),
                t_(title, 12.5, t.text).weight(600).vcenter().node(),
                Node::rect().hstretch(1.0),
            ]),
        );
        let (w, h) = if app.updating { (140.0, 158.0) } else { (160.0, 181.0) };
        let png = art::pick(&slides[at].shot, self.en, t.dark);
        let shot = Node::sized(w, h)
            .paint(move |c, r| {
                c.rrect(r, 6.0, Some(WHITE), Some((t.border, 1.0)));
                c.image(R::new(r.x + 1.0, r.y + 1.0, r.w - 2.0, r.h - 2.0), png, 255, Some((r, 6.0)));
            })
            .opacity(if selected { 1.0 } else { 0.45 });
        // Kitvei Hakodesh's first caption says it is by Otzaria: their logo goes beside it, and the
        // text is a little smaller so the whole sentence fits the card.
        let by_otzaria = id == "kitvei" && at == 0;
        let caption_size = match (by_otzaria, app.updating) {
            (true, true) => 10.0,
            (true, false) => 11.5,
            _ => 12.0,
        };
        let caption = t_(caption, caption_size, t.muted).align(self.start()).elide();
        let caption = if by_otzaria {
            let logo = Node::sized(16.0, 16.0).paint(|c, r| c.image(r, art::OTZARIA_LOGO, 255, None));
            Node::hbox(3.0, NONE, Align::Stretch, self.row(vec![self.vcenter(logo), caption.vcenter().node().hstretch(1.0)]))
        } else {
            caption.node()
        };
        // Gallery position: the current dot is long (its width animates in 150 ms).
        let progress = if app.animate { (app.gallery_moved.elapsed().as_secs_f32() / 0.15).min(1.0) } else { 1.0 };
        let prev = (at + slides.len() - 1) % slides.len();
        let dots: Vec<Node> = if slides.len() > 1 {
            (0..slides.len())
                .map(|i| {
                    let width = if i == at {
                        5.0 + 7.0 * progress
                    } else if i == prev && app.animate {
                        12.0 - 7.0 * progress
                    } else {
                        5.0
                    };
                    let color = if i == at { t.accent } else { t.border };
                    Node::sized(width, 5.0).paint(move |c, r| c.rrect(r, 2.5, Some(color), None))
                })
                .collect()
        } else {
            Vec::new()
        };
        let dots = Node::hbox(4.0, NONE, Align::Center, dots).height(6.0);
        Node::vbox(6.0, [10.0; 4], Align::Stretch, vec![header, shot, caption, dots])
            .vstretch(0.0)
            .paint(move |c, r| c.rrect(r, 8.0, Some(t.bg), Some((if selected { t.accent } else { t.border }, 1.0))))
            .hit(available.then_some(Act::Product(index)))
    }

    fn warn_icon(&self, tint: Color) -> Node<'a> {
        Node::sized(18.0, 18.0).paint(move |c, r| {
            c.shape(r.x, r.y, 18.0, &art::WARN, tint);
            let st = TextStyle { font: Font::px(11.0, 800), color: WHITE, align: HAlign::Center, vcenter: true, wrap: false, elide: false };
            c.text(R::new(r.x, r.y + 4.0, 18.0, 14.0), "!", &st);
        })
    }

    /// The clean-install row above the buttons, with its warning on minor and major updates.
    fn clean_choice(&self) -> Node<'a> {
        let app = self.app;
        let caption = self.tr("התקנה נקייה (מסיר קודם הגדרות, מטמון ואינדקס הספרייה)", "Clean install (removes settings, caches and the library index first)");
        let mut v = vec![self.check_row(caption, "", "", None, true, app.clean_install, Act::CleanInstall)];
        if app.update_kind > 0 {
            let warn = if app.update_kind == 2 { rgb(0xd92d20) } else { rgb(0xe8820c) };
            let text = if app.update_kind == 2 {
                self.tr(
                    "מומלץ להתקין התקנה נקייה: בגרסה החדשה יש שינויים גדולים, כדי שהכל יעבוד בצורה חלקה",
                    "Clean install recommended: this version has big changes, and a fresh start keeps everything running smoothly",
                )
            } else {
                self.tr(
                    "מומלץ להתקין התקנה נקייה: בלעדיה ייתכן שחלק מהתכונות החדשות לא יעבדו",
                    "Clean install recommended: some new features may not work without it",
                )
            };
            let label = t_(text, 12.0, warn).vcenter().align(self.start()).wrap().node().hstretch(1.0);
            v.push(Node::hbox(6.0, NONE, Align::Stretch, self.row(vec![self.vcenter(self.warn_icon(warn)), label])));
        }
        Node::vbox(2.0, NONE, Align::Center, v).hstretch(1.0)
    }

    fn welcome(&self) -> Node<'a> {
        let app = self.app;
        let t = self.t;
        let mut v = vec![self.page_title(
            if app.updating {
                self.tr("עדכון כלי קודש", "Update Klei Kodesh")
            } else {
                self.tr("התקנת כלי קודש", "Install Klei Kodesh")
            },
            self.tr("סמנו מה להתקין. אפשר להוסיף או להסיר רכיבים בכל זמן.", "Choose what to install. You can add or remove parts at any time."),
            false,
        )];
        // Release notes are for people updating; a first install has nothing to compare with.
        if app.has_notes && app.updating {
            let link = self.link(format!("{}{}", self.tr("מה חדש בגרסה ", "What's new in version "), app.version), Act::WhatsNew(Page::Welcome));
            v.push(Node::hbox(0.0, NONE, if self.en { Align::Start } else { Align::End }, vec![link]));
        }
        v.push(Node::rect().height(if app.updating { 6.0 } else { 12.0 }));
        let blurb_kitvei = self.tr("הספרייה כתוכנה עצמאית, בלי וורד", "The library as its own app, no Word needed");
        let blurb_tutor = self.tr("שיעורים, מקלדת וידיים על המסך", "Lessons, on-screen keyboard and hands");
        let cards = vec![
            self.product_card(0, "addin", &app.products[0].title, "", &art::ADDIN_SLIDES, 0),
            self.product_card(1, "kitvei", &app.products[1].title, blurb_kitvei, &art::KITVEI_SLIDES, 1),
            self.product_card(2, "tutor", &app.products[2].title, blurb_tutor, &art::TUTOR_SLIDES, 2),
        ];
        v.push(Node::hbox(12.0, NONE, Align::Center, self.row(cards)).vstretch(0.0));
        if app.kitvei_installed && !app.kitvei_selected {
            v.push(self.kitvei_removal_notice(10.0));
        }
        v.push(Node::rect().vstretch(1.0).min_height(10.0));
        if app.updating {
            v.push(self.divider());
        }
        v.push(Node::rect().height(if app.updating { 6.0 } else { 10.0 }));
        if app.updating {
            v.push(self.clean_choice());
            v.push(Node::rect().height(6.0));
        }
        let mut row = Vec::new();
        if app.updating {
            row.push(Node::rect().hstretch(1.0));
        }
        let summary = |align: HAlign| t_(app.summary.clone(), 12.0, t.muted).align(align).vcenter().wrap().node().hstretch(1.0);
        let install = if app.updating { self.tr("עדכן", "Update") } else { self.tr("התקן", "Install") };
        if self.en {
            if !app.updating {
                row.push(summary(HAlign::Left));
            }
            if app.addin_selected {
                row.push(self.button("Add-in options", false, true, 100.0, Act::AddinOptions(Page::Welcome)));
            }
            if app.apps_selected {
                row.push(self.button("Options", false, true, 100.0, Act::Options(Page::Welcome)));
            }
            row.push(self.button(install, true, app.any_selected, 100.0, Act::Install));
        } else {
            row.push(self.button(install, true, app.any_selected, 100.0, Act::Install));
            if app.apps_selected {
                row.push(self.button("אפשרויות", false, true, 100.0, Act::Options(Page::Welcome)));
            }
            if app.addin_selected {
                row.push(self.button("אפשרויות התוסף", false, true, 100.0, Act::AddinOptions(Page::Welcome)));
            }
            if !app.updating {
                row.push(summary(HAlign::Right));
            }
        }
        v.push(Node::hbox(8.0, NONE, Align::Stretch, row));
        Node::vbox(0.0, [24.0, 0.0, 24.0, 14.0], Align::Stretch, v)
    }

    // ── pages/options.slint ─────────────────────────────────────────────────────────────

    /// OK / Cancel (and the like) at the bottom: Hebrew [Cancel] ... [OK]; English [OK] ... [Cancel].
    fn ok_cancel(&self, ok: &str, cancel: &str, ok_act: Act, cancel_act: Act, pad_top: f32, height: f32) -> Node<'a> {
        let v = if self.en {
            vec![self.button(ok, true, true, 80.0, ok_act), Node::rect().hstretch(1.0), self.button(cancel, false, true, 80.0, cancel_act)]
        } else {
            vec![self.button(cancel, false, true, 80.0, cancel_act), Node::rect().hstretch(1.0), self.button(ok, true, true, 80.0, ok_act)]
        };
        Node::hbox(8.0, [16.0, pad_top, 16.0, 12.0], Align::Stretch, v).height(height)
    }

    /// Before a clean install: the indexes that take long to build again, kept unless ticked.
    fn clean_indexes(&self) -> Node<'a> {
        let mut v = vec![self.page_title(
            self.tr("מה למחוק בהתקנה הנקייה?", "What should the clean install delete?"),
            self.tr(
                "בנייה מחדש של האינדקסים האלה עשויה להימשך זמן רב, לכן הם נשמרים. סמנו כדי למחוק גם אותם.",
                "These indexes can take a long time to build again, so they are kept. Tick the ones to delete too.",
            ),
            false,
        )];
        for (i, (kind, on)) in self.app.clean_indexes.iter().enumerate() {
            let paths = kind.paths.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join("\n");
            let mb = kind.bytes as f64 / (1024.0 * 1024.0);
            let size = if mb >= 1024.0 { format!("{:.1} GB", mb / 1024.0) } else { format!("{:.0} MB", mb.max(1.0)) };
            let size = format!("{}{size}", self.tr("כ־", "about "));
            v.push(self.check_row(kind.title.get(self.en), &paths, &size, None, true, *on, Act::CleanIndex(i)));
        }
        v.push(Node::rect().vstretch(1.0));
        let body = Node::vbox(14.0, [24.0, 8.0, 24.0, 0.0], Align::Stretch, v).vstretch(1.0);
        let buttons = self.ok_cancel(self.tr("המשך", "Continue"), self.tr("ביטול", "Cancel"), Act::CleanContinue, Act::CleanCancel, 0.0, 42.0);
        Node::vbox(0.0, NONE, Align::Stretch, vec![body, buttons])
    }

    fn options(&self) -> Node<'a> {
        let app = self.app;
        let t = self.t;
        let mut v = vec![
            self.page_title(
                if app.options_back == Page::Manage {
                    self.tr("אפשרויות", "Options")
                } else {
                    self.tr("אפשרויות התקנה", "Install options")
                },
                self.tr("ההתקנה למשתמש הנוכחי בלבד ואינה דורשת הרשאות מנהל.", "Installs for the current user only. No administrator rights needed."),
                false,
            ),
            Node::rect().height(4.0),
            self.check_row(self.tr("צור קיצורי דרך בשולחן העבודה", "Create desktop shortcuts"), "", "", None, true, app.desktop_shortcut, Act::DesktopShortcut),
        ];
        if app.kitvei_selected {
            v.push(self.check_row(
                self.tr("הוסף את כתבי הקודש ל\"פתח באמצעות\" עבור קבצי PDF", "Add Kitvei Hakodesh to \"Open with\" for PDF files"),
                self.tr("לא משנה את תוכנת ברירת המחדל.", "Does not change your default programs."),
                "",
                None,
                true,
                app.file_associations,
                Act::FileAssociations,
            ));
            v.push(self.check_row(
                self.tr("הצג תצוגה מקדימה ותמונה ממוזערת של קבצי PDF בסייר הקבצים", "Show PDF thumbnails and a preview pane in File Explorer"),
                self.tr(
                    "העמוד הראשון מוצג כתמונה של הקובץ, ובחלונית התצוגה המקדימה כל העמודים הראשונים. פועל כאשר כתבי הקודש היא תוכנת ברירת המחדל לקבצי PDF (הגדרות ווינדוס, אפליקציות ברירת מחדל).",
                    "The first page shows as the file's picture, and the preview pane shows the first pages. Works while Kitvei Hakodesh is your default PDF program (Windows Settings, Default apps).",
                ),
                "",
                None,
                true,
                app.pdf_preview,
                Act::PdfPreview,
            ));
            v.push(self.check_row(
                self.tr("התקן גם את לוח השנה כתוכנה נפרדת", "Also install the calendar as its own app"),
                self.tr(
                    "לוח שנה עם זמני היום ולימוד יומי בחלון משלו, בלי לפתוח את כתבי הקודש. לחיצה על לימוד פותחת אותו בכתבי הקודש.",
                    "The calendar with zmanim and daily learning in its own window, without opening Kitvei Hakodesh. A click on a learning opens it in Kitvei Hakodesh.",
                ),
                "",
                None,
                true,
                app.calendar_selected,
                Act::Calendar,
            ));
            let path = if app.seforim_db.is_empty() {
                self.tr(
                    "ייבחר אוטומטית (אוצריא אם מותקנת, אחרת יורד בהפעלה הראשונה)",
                    "Chosen automatically (Otzaria if installed, otherwise downloaded on first run)",
                )
                .to_string()
            } else {
                app.seforim_db.clone()
            };
            let browse = self.button(self.tr("עיון...", "Browse..."), false, true, 80.0, Act::PickDb);
            let path = t_(path, 12.0, t.muted).vcenter().align(self.start()).elide().node().hstretch(1.0);
            let picker = Node::hbox(8.0, NONE, Align::Stretch, if self.en { vec![path, browse] } else { vec![browse, path] });
            v.push(Node::vbox(
                4.0,
                NONE,
                Align::Stretch,
                vec![t_(self.tr("מאגר הספרים (seforim.db)", "Seforim library (seforim.db)"), 12.0, t.text).align(self.start()).node(), picker],
            ));
        }
        v.push(Node::rect().vstretch(1.0));
        let body = Node::vbox(14.0, [24.0, 8.0, 24.0, 0.0], Align::Stretch, v).vstretch(1.0);
        let buttons = self.ok_cancel(self.tr("אישור", "OK"), self.tr("ביטול", "Cancel"), Act::OptionsOk, Act::OptionsCancel, 0.0, 42.0);
        Node::vbox(0.0, NONE, Align::Stretch, vec![body, buttons])
    }

    // ── pages/addin-options.slint ───────────────────────────────────────────────────────

    fn section_title(&self, text: &str) -> Node<'a> {
        t_(text, 13.0, self.t.text).weight(600).align(self.start()).node()
    }

    fn tools_column(&self) -> Node<'a> {
        let app = self.app;
        let heading = self.tr("בסרגל של וורד", "On the ribbon");
        // Row 0 is Kitvei Hakodesh: not offered when it is not being installed (the add-in alone).
        let rows: Vec<Node> = app
            .tools
            .iter()
            .enumerate()
            .map(|(i, tool)| {
                let shown = i != 0 || app.kitvei_selected;
                if !shown {
                    return Node::rect().height(0.0).hstretch(0.0);
                }
                let mut row = self.check_row(&tool.title, "", "", None, true, tool.on, Act::Tool(i));
                if let super::layout::Kind::Layout { pad, .. } = &mut row.kind {
                    pad[3] = 8.0;
                }
                row.fixed_to_preferred_height()
            })
            .collect();
        // The scroll bar sits on the right in both languages; Hebrew content keeps clear of it.
        let content = Node::vbox(
            8.0,
            [0.0, 0.0, if self.en { 0.0 } else { 14.0 }, 0.0],
            Align::Stretch,
            vec![self.section_title(heading), Node::vbox(0.0, NONE, Align::Stretch, rows)],
        );
        Node::scroll(0, content).width(200.0)
    }

    fn addin_options(&self) -> Node<'a> {
        let app = self.app;
        let t = self.t;
        let mut cols = Vec::new();
        if self.en {
            cols.push(self.tools_column());
        }
        if !app.websites_tool_on {
            cols.push(Node::rect().hstretch(1.0));
        } else {
            let sites: Vec<Node> = app.websites.iter().enumerate().map(|(i, w)| self.check_row(&w.title, "", "", None, true, w.on, Act::Site(i))).collect();
            let list = Node::vbox(6.0, [10.0, 10.0, if self.en { 10.0 } else { 24.0 }, 10.0], Align::Stretch, sites);
            let border = t.border;
            let frame = Node::scroll(1, list).paint(move |c, r| c.rrect(r, 6.0, None, Some((border, 1.0))));
            cols.push(
                Node::vbox(
                    8.0,
                    NONE,
                    Align::Stretch,
                    vec![self.section_title(self.tr("אתרים מורשים ב\"דרך האתרים\"", "Allowed sites in \"Websites\"")), frame],
                )
                .hstretch(1.0),
            );
        }
        if !self.en {
            cols.push(self.tools_column());
        }
        let macros = Node::vbox(
            4.0,
            [0.0, 0.0, if self.en { 0.0 } else { 14.0 }, 0.0],
            Align::Stretch,
            vec![
                self.check_row(&app.macros.title, "", "", None, true, app.macros.on, Act::Macros),
                t_(
                    self.tr(
                        "פקודות התוסף כמאקרו, לסרגל הגישה המהירה ולקיצורי מקשים.",
                        "The add-in's commands as macros, for the Quick Access Toolbar and keyboard shortcuts.",
                    ),
                    12.0,
                    t.muted,
                )
                .wrap()
                .align(self.start())
                .node(),
            ],
        );
        let body = Node::vbox(
            12.0,
            [24.0, 8.0, 24.0, 0.0],
            Align::Stretch,
            vec![
                self.page_title(
                    self.tr("אפשרויות התוסף לוורד", "Word add-in options"),
                    self.tr("מה יופיע בסרגל של וורד, ואילו אתרים יופיעו ב\"דרך האתרים\".", "What shows on Word's ribbon, and which sites \"Websites\" lists."),
                    false,
                ),
                Node::hbox(24.0, NONE, Align::Stretch, cols).vstretch(1.0),
                macros,
            ],
        )
        .vstretch(1.0);
        let buttons = self.ok_cancel(self.tr("אישור", "OK"), self.tr("ביטול", "Cancel"), Act::AddinOk, Act::AddinCancel, 10.0, 52.0);
        Node::vbox(0.0, NONE, Align::Stretch, vec![body, buttons])
    }

    // ── pages/whats-new.slint ───────────────────────────────────────────────────────────

    fn whats_new(&self) -> Node<'a> {
        let app = self.app;
        let t = self.t;
        let lines: Vec<Node> = app
            .notes
            .iter()
            .map(|(kind, text)| {
                let (text, color, size, weight) = match kind {
                    LineKind::Section => (text.clone(), t.text, 16.0, 600),
                    LineKind::Area => (text.clone(), t.text, 13.0, 600),
                    LineKind::Change => (format!("•  {text}"), t.muted, 13.0, 400),
                };
                t_(text, size, color).weight(weight).align(self.start()).wrap().node()
            })
            .collect();
        // The scroll bar (always on the right) lies in the page's margin, so the text keeps clear of it
        // and stays in line with the title.
        const BAR: f32 = 14.0;
        let title = self.page_title(&format!("{}{}", self.tr("מה חדש בגרסה ", "What's new in version "), app.version), "", false);
        let body = Node::vbox(
            12.0,
            [24.0, 8.0, 24.0 - BAR, 0.0],
            Align::Stretch,
            vec![
                Node::vbox(0.0, [0.0, 0.0, BAR, 0.0], Align::Stretch, vec![title]),
                Node::scroll(0, Node::vbox(4.0, [0.0, 0.0, BAR, 0.0], Align::Stretch, lines)).vstretch(1.0),
            ],
        )
        .vstretch(1.0);
        let back = self.button(self.tr("חזרה", "Back"), false, true, 80.0, Act::WhatsNewBack);
        let row = if self.en { vec![back, Node::rect().hstretch(1.0)] } else { vec![Node::rect().hstretch(1.0), back] };
        let buttons = Node::hbox(0.0, [16.0, 10.0, 16.0, 12.0], Align::Stretch, row).height(52.0);
        Node::vbox(0.0, NONE, Align::Stretch, vec![body, buttons])
    }

    // ── pages/progress.slint ────────────────────────────────────────────────────────────

    fn progress(&self) -> Node<'a> {
        let app = self.app;
        let t = self.t;
        let mut icons: Vec<Node> = app.products.iter().map(|p| self.icon(p.id, 40.0).opacity(if p.selected || p.installed { 1.0 } else { 0.25 })).collect();
        // The standalone calendar is a Kitvei Hakodesh option, not a product row: shown when chosen.
        if app.calendar_selected {
            icons.push(self.icon(crate::products::Product::CalendarApp.id(), 40.0));
        }
        let (bar, en) = (app.bar, self.en);
        let track = Node::rect().height(4.0).paint(move |c, r| {
            c.rrect(r, 2.0, Some(t.border), None);
            let w = r.w * bar.clamp(0.0, 1.0);
            if w > 0.0 {
                // Fills from the start side: right in Hebrew, left in English.
                let x = if en { r.x } else { r.right() - w };
                let token = c.push_clip(r);
                c.rrect(R::new(x, r.y, w, r.h), 2.0, Some(t.accent), None);
                c.pop_clip(token);
            }
        });
        let mut v = vec![
            Node::hbox(22.0, NONE, Align::Center, icons),
            Node::rect().height(24.0),
            self.page_title(&app.progress_title, &app.step_text, true),
            Node::rect().height(20.0),
            track,
            Node::rect().height(16.0),
        ];
        // The engine is waiting: these programs hold our files and must close first.
        let question = if app.hidden_word {
            let text = self.tr(
                "וורד פועל ברקע, בלי חלון שאפשר לסגור. לסיים אותו ולהמשיך? אם יש בו מסמך שלא נשמר, השינויים בו יאבדו.",
                "Word is running in the background, with no window to close. End it and continue? Unsaved changes in it will be lost.",
            );
            Some((text.to_string(), self.tr("סיים את וורד והמשך", "End Word and continue")))
        } else if !app.apps_to_close.is_empty() {
            let text = format!(
                "{}{}{}",
                self.tr("כדי להמשיך יש לסגור את: ", "To continue, setup needs to close: "),
                app.apps_to_close,
                self.tr(". תתבקשו לשמור מסמכים פתוחים.", ". You will be asked to save open documents.")
            );
            Some((text, self.tr("סגור והמשך", "Close and continue")))
        } else {
            None
        };
        if let Some((text, go_on)) = question {
            let close = self.button(go_on, true, true, 70.0, Act::CloseApps(true));
            let cancel = self.button(self.tr("ביטול", "Cancel"), false, true, 70.0, Act::CloseApps(false));
            let buttons = if self.en { vec![close, cancel] } else { vec![cancel, close] };
            v.push(Node::vbox(
                10.0,
                NONE,
                Align::Stretch,
                vec![t_(text, 12.5, t.text).align(HAlign::Center).wrap().node(), Node::hbox(8.0, NONE, Align::Center, buttons)],
            ));
        }
        Node::vbox(0.0, [40.0, 0.0, 40.0, 32.0], Align::Center, v)
    }

    // ── pages/done.slint ────────────────────────────────────────────────────────────────

    fn launch_tile(&self, i: usize, row: &super::Row) -> Node<'a> {
        let t = self.t;
        let mouse = self.mouse;
        let caption = if row.id == "addin" {
            self.tr("פתח את וורד", "Open Word").to_string()
        } else {
            format!("{}{}", self.tr("פתח את ", "Open "), row.title)
        };
        Node::vbox(
            10.0,
            [12.0; 4],
            Align::Center,
            vec![Node::hbox(0.0, NONE, Align::Center, vec![self.icon(row.id, 36.0)]), t_(caption, 12.5, t.text).align(HAlign::Center).wrap().node()],
        )
        .width(132.0)
        .height(104.0)
        .paint(move |c, r| {
            let hover = r.contains(mouse.0, mouse.1);
            c.rrect(r, 8.0, Some(if hover { t.header } else { t.bg }), Some((if hover { t.accent } else { t.border }, 1.0)));
        })
        .hit(Some(Act::Launch(i)))
    }

    /// The red "!" circle of a failed run.
    fn failure_mark(&self, size: f32) -> Node<'a> {
        let t = self.t;
        Node::sized(size, size).paint(move |c, r| {
            c.rrect(r, size / 2.0, Some(t.danger), None);
            let st = TextStyle { font: Font::px(size * 0.54, 700), color: WHITE, align: HAlign::Center, vcenter: true, wrap: false, elide: false };
            c.text(r, "!", &st);
        })
    }

    /// One numbered step of the failure screen: a small tinted circle, then the text.
    fn failure_step(&self, n: usize, text: &str) -> Node<'a> {
        let t = self.t;
        let tint = mix(t.bg, t.accent, if t.dark { 0.3 } else { 0.14 });
        let number = format!("{n}");
        let circle = Node::sized(24.0, 24.0).paint(move |c, r| {
            c.rrect(r, 12.0, Some(tint), None);
            let st = TextStyle { font: Font::px(12.0, 600), color: t.accent, align: HAlign::Center, vcenter: true, wrap: false, elide: false };
            c.text(r, &number, &st);
        });
        let text = t_(text, 14.0, t.text).align(self.start()).wrap().node().hstretch(1.0);
        Node::hbox(12.0, NONE, Align::Center, self.row(vec![circle, text]))
    }

    /// The failure screen: a status band, what to do next, and Try again / Open log / Close.
    fn done_failed(&self) -> Node<'a> {
        let app = self.app;
        let t = self.t;
        let band_bg = mix(t.bg, t.danger, if t.dark { 0.22 } else { 0.08 });
        let band_text = Node::vbox(
            6.0,
            NONE,
            Align::Stretch,
            vec![t_(&app.done_title, 28.0, t.text).weight(600).align(self.start()).node(), t_(&app.done_text, 15.0, t.text).align(self.start()).wrap().node()],
        )
        .hstretch(1.0);
        let band = Node::hbox(16.0, [20.0, 18.0, 20.0, 18.0], Align::Start, self.row(vec![self.failure_mark(44.0), band_text]))
            .paint(move |c, r| c.rrect(r, 8.0, Some(band_bg), None));
        let steps = vec![
            self.tr("סגרו את כתבי הקודש, וורד ולוח השנה, ולחצו \"נסה שוב\".", "Close Kitvei Hakodesh, Word and the calendar, then click \"Try again\"."),
            self.tr("אם זה חוזר: הפעילו את המחשב מחדש והריצו את ההתקנה שוב.", "If it happens again: restart the computer and run setup again."),
            self.tr("עדיין לא? שלחו לנו את יומן ההתקנה בדוא\"ל.", "Still not working? Email us the setup log."),
        ];
        let mut v = vec![
            band,
            Node::rect().height(24.0),
            t_(self.tr("מה אפשר לעשות", "What you can do"), 16.0, t.text).weight(600).align(self.start()).node(),
            Node::rect().height(12.0),
        ];
        let step_nodes: Vec<Node> = steps.into_iter().enumerate().map(|(i, s)| self.failure_step(i + 1, s)).collect();
        v.push(Node::vbox(12.0, NONE, Align::Stretch, step_nodes));
        // Anchored from the top, not centred in the window.
        let body = Node::vbox(0.0, [32.0, 24.0, 32.0, 0.0], Align::Start, v).vstretch(1.0);
        let retry = self.button(self.tr("נסה שוב", "Try again"), true, app.last_run.is_some(), 90.0, Act::Retry);
        let log = self.button(
            self.tr("פתח את יומן ההתקנה", "Open setup log"),
            false,
            app.ctx.layout.install_dir.join(crate::layout::LOG_FILE).exists(),
            90.0,
            Act::OpenLog,
        );
        let close = self.button(self.tr("סגור", "Close"), false, true, 80.0, Act::Quit);
        let row = self.row(vec![retry, log, Node::rect().hstretch(1.0), close]);
        let border = t.border;
        let buttons = Node::hbox(8.0, [16.0, 10.0, 16.0, 10.0], Align::Stretch, row)
            .height(52.0)
            .paint(move |c, r| c.rrect(R::new(r.x, r.y, r.w, 1.0), 0.0, Some(border), None));
        Node::vbox(0.0, NONE, Align::Stretch, vec![body, buttons])
    }

    /// Installed, but WebView2 is missing or too old and could not be updated.
    fn webview2_notice(&self) -> Node<'a> {
        let t = self.t;
        let line = |text: &str| t_(text, 13.0, t.text).align(self.start()).wrap().node();
        let link = |text: &str, act: Act| Node::hbox(0.0, NONE, if self.en { Align::Start } else { Align::End }, vec![self.link(text.into(), act)]);
        let bg = mix(t.bg, t.danger, if t.dark { 0.22 } else { 0.08 });
        let v = vec![
            line(self.tr(
                "התוכנה הותקנה, ונשאר עוד צעד אחד: הרכיב WebView2 של מיקרוסופט חסר או ישן מדי, ולא היה אפשר לעדכן אותו. בלעדיו התוכנה לא תעבוד.",
                "The program is installed, with one more step: Microsoft WebView2 is missing or too old, and it could not be updated. The program won't work without it.",
            )),
            link(self.tr("לחצו כאן להורדת העדכון, והריצו אותו", "Click here to download the update, then run it"), Act::WebView2(false)),
            line(self.tr(
                "אין אינטרנט במחשב הזה? הורידו במחשב אחר את הקובץ מהכתובת הזו, העתיקו אותו לכאן והריצו:",
                "No internet on this computer? On another one, download the file from this address, copy it here and run it:",
            )),
            link(crate::install::prereqs::WEBVIEW2_OFFLINE, Act::WebView2(true)),
        ];
        let card = Node::vbox(6.0, [16.0, 12.0, 16.0, 12.0], Align::Stretch, v).paint(move |c, r| c.rrect(r, 8.0, Some(bg), None));
        Node::vbox(0.0, [0.0, 16.0, 0.0, 0.0], Align::Stretch, vec![card])
    }

    fn done(&self) -> Node<'a> {
        let app = self.app;
        if app.failed {
            return self.done_failed();
        }
        let mark = Node::sized(52.0, 52.0).paint(|c, r| c.shape(r.x, r.y, 52.0, &art::DONE, 0));
        // One step is left: not "all set", and nothing to open yet.
        let (title, text) =
            if app.webview2_old { (self.tr("כמעט סיימנו", "Almost done"), "") } else { (app.done_title.as_str(), app.done_text.as_str()) };
        let mut v = vec![Node::hbox(0.0, NONE, Align::Center, vec![mark]), Node::rect().height(16.0), self.page_title(title, text, true)];
        if app.webview2_old {
            v.push(self.webview2_notice());
        } else if !app.launchables.is_empty() {
            let tiles: Vec<Node> = app.launchables.iter().enumerate().map(|(i, r)| self.launch_tile(i, r)).collect();
            v.push(Node::vbox(0.0, [0.0, 28.0, 0.0, 0.0], Align::Stretch, vec![Node::hbox(12.0, NONE, Align::Center, tiles)]));
        }
        let body = Node::vbox(0.0, [32.0, 0.0, 32.0, 0.0], Align::Center, v).vstretch(1.0);
        // Close sits where a wizard's last button sits: bottom, at the end side.
        let mut row = Vec::new();
        if !self.en {
            row.push(self.button("סגור", true, true, 80.0, Act::Quit));
        }
        row.push(Node::rect().hstretch(1.0));
        if app.has_notes && app.updating && !app.failed {
            row.push(self.button(self.tr("מה חדש", "What's new"), false, true, 80.0, Act::WhatsNew(Page::Done)));
        }
        if app.back_to_manage {
            row.push(self.button(self.tr("חזרה", "Back"), false, true, 80.0, Act::BackToManage));
        }
        if self.en {
            row.push(self.button("Close", true, true, 80.0, Act::Quit));
        }
        let buttons = Node::hbox(8.0, [16.0, 0.0, 16.0, 12.0], Align::Stretch, row).height(42.0);
        Node::vbox(0.0, NONE, Align::Stretch, vec![body, buttons])
    }

    // ── pages/manage.slint ──────────────────────────────────────────────────────────────

    fn manage(&self) -> Node<'a> {
        let app = self.app;
        let t = self.t;
        // Windows older than 10: only Remove works (install::apply refuses Change and Repair there).
        let only_remove = app.only_remove;
        let (title, subtitle) = if only_remove {
            let why = crate::install::windows_too_old().text;
            let only = if self.en {
                format!("{} Only removal is possible here.", why.en)
            } else {
                format!("{} כאן אפשר רק להסיר את ההתקנה.", why.he)
            };
            (self.tr("הסרת כלי קודש", "Remove Klei Kodesh"), only)
        } else {
            let what =
                self.tr("הוסיפו או הסירו רכיבים, תקנו את ההתקנה או הסירו את כלי קודש.", "Add or remove parts, repair the installation, or remove Klei Kodesh.");
            (self.tr("שינוי ההתקנה", "Change your installation"), what.to_string())
        };
        let mut v = vec![self.page_title(title, &subtitle, false)];
        // Confirming an uninstall that found data outside the install folder: the data list takes the products' place (the page
        // has no scrolling, and nothing is being chosen among the products now).
        let asking_external = app.confirm_uninstall && !app.external.is_empty();
        // Uninstall only: just what is installed, greyed (nothing can be ticked or unticked).
        for (i, p) in app.products.iter().enumerate().filter(|(_, p)| !asking_external && (!only_remove || p.installed)) {
            let title = if p.installed { format!("{}{}", p.title, self.tr(" (מותקן)", " (installed)")) } else { p.title.clone() };
            let detail = if p.available { &p.description } else { &p.note };
            v.push(self.check_row(&title, detail, &p.size, Some(p.id), p.available && !only_remove, p.selected, Act::Product(i)));
        }
        // The calendar app is a Kitvei Hakodesh option; once installed (or ticked) it is listed too.
        if !asking_external && (app.calendar_installed || (app.calendar_selected && !only_remove)) {
            v.push(self.check_row(
                if app.calendar_installed { self.tr("לוח שנה (מותקן)", "Calendar (installed)") } else { self.tr("לוח שנה", "Calendar") },
                self.tr(
                    "לוח שנה עם זמני היום ולימוד יומי, כתוכנה קטנה בחלון משלה.",
                    "The calendar with zmanim and daily learning as a small app in its own window.",
                ),
                self.tr("כ־1 MB", "about 1 MB"),
                Some("calendar"),
                !only_remove,
                if only_remove { app.calendar_installed } else { app.calendar_selected },
                Act::Calendar,
            ));
        }
        let mut opts = Vec::new();
        if self.en && app.addin_selected && !only_remove {
            opts.push(self.button("Add-in options", false, true, 70.0, Act::AddinOptions(Page::Manage)));
        }
        if app.apps_selected && !only_remove {
            opts.push(self.button(self.tr("אפשרויות", "Options"), false, true, 70.0, Act::Options(Page::Manage)));
        }
        if !self.en && app.addin_selected && !only_remove {
            opts.push(self.button("אפשרויות התוסף", false, true, 70.0, Act::AddinOptions(Page::Manage)));
        }
        if !asking_external {
            v.push(Node::hbox(8.0, NONE, if self.en { Align::Start } else { Align::End }, opts));
            if app.kitvei_installed && !app.kitvei_selected && !only_remove {
                v.push(self.kitvei_removal_notice(0.0));
            }
            v.push(Node::rect().vstretch(1.0));
        }
        if asking_external {
            v.push(
                t_(self.tr("נתונים שנשמרו מחוץ לתיקיית ההתקנה - לסמן כדי למחוק:", "Data saved outside the install folder - tick to delete:"), 12.5, t.text)
                    .align(self.start())
                    .wrap()
                    .node(),
            );
            for (i, (d, on)) in app.external.iter().enumerate() {
                let paths = d.paths.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join("\n");
                v.push(self.check_row(d.title.get(self.en), &paths, "", None, true, *on, Act::External(i)));
            }
            v.push(Node::rect().vstretch(1.0));
        }
        if app.confirm_uninstall {
            v.push(
                t_(
                    self.tr("להסיר את כל רכיבי כלי קודש? לחצו שוב על \"הסר\" לאישור.", "Remove all of Klei Kodesh? Click \"Remove\" again to confirm."),
                    12.5,
                    t.danger,
                )
                .align(self.start())
                .wrap()
                .node(),
            );
        }
        let body = Node::vbox(14.0, [24.0, 8.0, 24.0, 0.0], Align::Stretch, v).vstretch(1.0);
        let can = app.can_change() && !only_remove;
        let row = if self.en {
            vec![
                self.button("Change", true, can, 80.0, Act::Change),
                self.button("Repair", false, !only_remove, 80.0, Act::Repair),
                self.button("Remove", false, true, 80.0, Act::Remove),
                Node::rect().hstretch(1.0),
                self.button("Cancel", false, true, 80.0, Act::Quit),
            ]
        } else {
            vec![
                self.button("ביטול", false, true, 80.0, Act::Quit),
                Node::rect().hstretch(1.0),
                self.button("הסר", false, true, 80.0, Act::Remove),
                self.button("תיקון", false, !only_remove, 80.0, Act::Repair),
                self.button("שינוי", true, can, 80.0, Act::Change),
            ]
        };
        let buttons = Node::hbox(8.0, [16.0, 0.0, 16.0, 12.0], Align::Stretch, row).height(42.0);
        Node::vbox(0.0, NONE, Align::Stretch, vec![body, buttons])
    }
}

fn t_(text: impl Into<String>, size: f32, color: Color) -> T {
    t(text, size, color)
}

/// Draws a product's logo (ProductIcon), the add-in's with its badge.
fn draw_icon(c: &mut Canvas, r: R, id: &str) {
    let size = r.w;
    match id {
        "addin" | "kleikodesh" => c.image(r, art::KLEIKODESH_LOGO, 255, None),
        "kitvei" => c.shape(r.x, r.y, size, &art::KITVEI_LOGO, 0),
        "calendar" => c.shape(r.x, r.y, size, &art::CALENDAR, 0),
        _ => c.image(r, art::TUTOR_LOGO, 255, None),
    }
    if id == "addin" {
        // "Add-in" badge: Office's add-in glyph on a white disc in the bottom corner.
        let bw = size * 0.5;
        let b = R::new(r.x + size - bw + size * 0.08, r.y + size - bw + size * 0.08, bw, bw);
        c.rrect(b, bw / 2.0, Some(WHITE), Some((rgb(0xd0d0d0), 1.0)));
        let g = bw * 0.66;
        c.shape(b.x + (bw - g) / 2.0, b.y + (bw - g) / 2.0, g, &art::ADDIN, rgb(0x185abd));
    }
}

/// Draws the whole window.
pub fn paint(app: &App, c: &mut Canvas, frame: &mut Frame) {
    let t = app.theme;
    let p = P { app, t, en: app.en, mouse: app.mouse };
    let full = R::new(0.0, 0.0, SIZE.0, SIZE.1);
    c.rrect(R::new(0.0, 0.0, c.clip.w.max(SIZE.0), c.clip.h.max(SIZE.1)), 0.0, Some(t.bg), None);
    let page = match app.page {
        Page::Welcome => p.welcome(),
        Page::Options => p.options(),
        Page::AddinOptions => p.addin_options(),
        Page::WhatsNew => p.whats_new(),
        Page::Progress => p.progress(),
        Page::Done => p.done(),
        Page::Manage => p.manage(),
        Page::CleanIndexes => p.clean_indexes(),
    };
    let root = Node::vbox(0.0, NONE, Align::Stretch, vec![p.top_bar(), page.vstretch(1.0)]);
    let mouse = app.mouse;
    let dragging = app.drag.map(|d| d.0);
    let scrollbar = move |c: &mut Canvas, bar: R, st: &ScrollState| {
        let hover = bar.contains(mouse.0, mouse.1) || dragging.is_some();
        let size = if hover { 6.0 } else { 2.0 };
        if hover {
            c.rrect(bar, 7.0, Some(t.track), None);
            c.shape(bar.x + 3.0, bar.y + 3.0, 8.0, &art::ARROW_UP, t.thumb);
            c.shape(bar.x + 3.0, bar.bottom() - 10.0 - 1.0, 8.0, &art::ARROW_DOWN, t.thumb);
        }
        let track = bar.h - 32.0;
        let th = 16f32.min(bar.h).max(track * st.view.h / (st.maximum + st.view.h));
        let y = bar.y + 16.0 + (track - th) * (st.offset / st.maximum);
        c.rrect(R::new(bar.x + 14.0 - 4.0 - size, y, size, th), size / 2.0, Some(t.thumb), None);
    };
    {
        let mut ctx = Ctx { frame, mouse, offsets: &app.scroll, scrollbar: &scrollbar };
        draw(&root, c, full, &mut ctx);
    }
    let bars: Vec<(R, Act)> = frame
        .scrolls
        .iter()
        .enumerate()
        .filter(|(_, s)| s.maximum > 0.0)
        .map(|(i, s)| (R::new(s.view.right() - 14.0, s.view.y, 14.0, s.view.h), Act::ScrollBar(i)))
        .collect();
    frame.hits.extend(bars);
}
