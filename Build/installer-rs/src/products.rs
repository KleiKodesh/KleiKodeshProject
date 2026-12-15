//! The things the user can install, in display order.

use crate::i18n::Text;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Product {
    /// The Klei Kodesh VSTO add-in for Word (includes Kitvei Hakodesh inside Word).
    WordAddin,
    /// Kitvei Hakodesh as its own app: Start-menu entry, "Open with", URL scheme.
    KitveiApp,
    /// The Hebrew typing tutor: a single offline page opened as an Edge app window.
    TypingTutor,
    /// The calendar program (month, zmanim, daily learning, reminders; calendar-rs/app) in
    /// `Calendar\`. Offered among Kitvei Hakodesh's options, not in the main list.
    CalendarApp,
}

pub const ALL: [Product; 4] = [Product::WordAddin, Product::KitveiApp, Product::TypingTutor, Product::CalendarApp];

impl Product {
    /// Stable id shared with the UI (`Row.id` in ui/mod.rs).
    pub fn id(self) -> &'static str {
        match self {
            Product::WordAddin => "addin",
            Product::KitveiApp => "kitvei",
            Product::TypingTutor => "tutor",
            Product::CalendarApp => "calendar",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        ALL.into_iter().find(|p| p.id() == id)
    }

    /// In the home page's product list. The calendar is a Kitvei Hakodesh option instead.
    pub fn in_main_list(self) -> bool {
        self != Product::CalendarApp
    }

    /// The add-in and the app share one set of files (the add-in's build output, which
    /// already contains `כתבי הקודש.exe` and the service). The tutor has its own folder.
    pub fn needs_core_files(self) -> bool {
        matches!(self, Product::WordAddin | Product::KitveiApp)
    }

    pub fn title(self) -> Text {
        match self {
            Product::WordAddin => Text::new("תוסף לוורד", "Word add-in"),
            Product::KitveiApp => Text::new("כתבי הקודש", "Kitvei Hakodesh"),
            Product::TypingTutor => Text::new("הקלדה עיוורת", "Touch Typing"),
            Product::CalendarApp => Text::new("לוח שנה", "Calendar"),
        }
    }

    pub fn description(self) -> Text {
        match self {
            Product::WordAddin => Text::new(
                "כתבי הקודש, עיצוב תורני, ניקוד, חיפוש רגקס ועוד — בחלוניות בתוך וורד.",
                "Kitvei Hakodesh, Torah formatting, Nakdan, regex search and more, in panes inside Word.",
            ),
            Product::KitveiApp => Text::new(
                "מבית אוצריא. הספרייה כתוכנה עצמאית בחלון משלה — גם בלי וורד.",
                "By Otzaria. The library as its own app in its own window, no Word needed.",
            ),
            Product::TypingTutor => Text::new(
                "לימוד הקלדה עיוורת בעברית. נפתח בחלון משלו ועובד גם בלי אינטרנט.",
                "Learn Hebrew touch typing. Opens in its own window and works offline.",
            ),
            Product::CalendarApp => Text::new(
                "תוכנת לוח שנה קטנה, עם זמני היום, לימוד יומי ותזכורות. נפתחת מהר, גם בלי כתבי הקודש.",
                "A small calendar program with zmanim, daily learning and reminders. Opens fast, even without Kitvei Hakodesh.",
            ),
        }
    }

    pub fn size(self) -> Text {
        match self {
            Product::WordAddin => Text::new("כ־120 MB", "about 120 MB"),
            Product::KitveiApp => Text::new("כ־180 MB", "about 180 MB"),
            Product::TypingTutor => Text::new("פחות מ־1 MB", "under 1 MB"),
            Product::CalendarApp => Text::new("כ־3 MB", "about 3 MB"),
        }
    }

    /// Shown instead of the size when the product cannot be installed here.
    pub fn unavailable_note(self) -> Text {
        match self {
            Product::WordAddin => Text::new("וורד לא נמצא במחשב", "Word was not found on this computer"),
            _ => Text::new("", ""),
        }
    }
}
