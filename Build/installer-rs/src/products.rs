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
    /// `Calendar\`.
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
}
