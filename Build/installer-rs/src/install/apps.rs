//! Programs that hold our files open and must close first: Word (loads the add-in) and
//! the Kitvei Hakodesh app. They are closed like clicking X, so they can ask to save.

use std::time::Duration;

use crate::i18n::Text;
use crate::system::processes;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunningApp {
    Word,
    Kitvei,
    /// The calendar program (the calendar option).
    Calendar,
}

impl RunningApp {
    fn exe(self) -> &'static str {
        match self {
            RunningApp::Word => "WINWORD.EXE",
            RunningApp::Kitvei => crate::layout::KITVEI_EXE,
            RunningApp::Calendar => crate::layout::CALENDAR_EXE,
        }
    }

    pub fn exe_name(self) -> &'static str {
        self.exe()
    }

    pub fn name(self) -> Text {
        match self {
            RunningApp::Word => Text::new("וורד", "Word"),
            RunningApp::Kitvei => Text::new("כתבי הקודש", "Kitvei Hakodesh"),
            RunningApp::Calendar => Text::new("לוח השנה", "the calendar"),
        }
    }
}

pub fn running(candidates: &[RunningApp]) -> Vec<RunningApp> {
    candidates.iter().copied().filter(|app| processes::is_running(app.exe())).collect()
}

/// Closes them and waits (generously: the user may be saving a document). Returns the ones still open.
pub fn close(apps: &[RunningApp]) -> Vec<RunningApp> {
    apps.iter().copied().filter(|app| !processes::close_gracefully(app.exe(), Duration::from_secs(90))).collect()
}
