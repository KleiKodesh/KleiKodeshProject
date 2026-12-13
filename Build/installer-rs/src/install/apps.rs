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
/// Our own programs that do not exit are ended: Kitvei Hakodesh keeps a hidden page-host window
/// (no visible window gets WM_CLOSE), and while it lives it keeps the service running too.
pub fn close(apps: &[RunningApp]) -> Vec<RunningApp> {
    apps.iter()
        .copied()
        .filter(|app| {
            if *app == RunningApp::Word {
                return !processes::close_gracefully(app.exe(), Duration::from_secs(90));
            }
            // Its visible windows may ask to save: wait for them, then give it a moment to exit.
            processes::close_gracefully(app.exe(), Duration::ZERO);
            if !processes::wait_until_no_visible_window(app.exe(), Duration::from_secs(90)) {
                return true; // a window is still up: never end it with unsaved work
            }
            if processes::wait_until_gone(app.exe(), Duration::from_secs(3)) {
                return false;
            }
            crate::log::line(&format!("{} did not exit; ending it", app.exe()));
            processes::kill_all_except_build_output(app.exe());
            !processes::wait_until_gone(app.exe(), Duration::from_secs(5))
        })
        .collect()
}
