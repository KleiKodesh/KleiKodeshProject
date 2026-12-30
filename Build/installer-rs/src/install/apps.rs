//! Programs that hold our files open and must close first: Word (loads the add-in) and
//! the Kitvei Hakodesh app. They are closed like clicking X, so they can ask to save.

use std::time::{Duration, Instant};

use crate::i18n::Text;
use crate::system::processes::{self, Presence};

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

/// What `close` left running.
#[derive(Default)]
pub struct Stuck {
    pub apps: Vec<RunningApp>,
    /// Word's processes, when none of them has a window the user could close.
    pub hidden_word: Vec<u32>,
}

/// Closes them and waits (generously: the user may be saving a document). Returns the ones still open.
/// Our own programs that do not exit are ended: Kitvei Hakodesh keeps a hidden page-host window
/// (no visible window gets WM_CLOSE), and while it lives it keeps the service running too.
pub fn close(apps: &[RunningApp]) -> Stuck {
    let mut stuck = Stuck::default();
    for app in apps.iter().copied() {
        if app == RunningApp::Word {
            if let Err(hidden) = close_word() {
                stuck.apps.push(app);
                stuck.hidden_word = hidden;
            }
        } else if !close_ours(app) {
            stuck.apps.push(app);
        }
    }
    stuck
}

/// True = it is gone.
fn close_ours(app: RunningApp) -> bool {
    // Its visible windows may ask to save: wait for them, then give it a moment to exit.
    processes::close_gracefully(app.exe(), Duration::ZERO);
    if !processes::wait_until_no_visible_window(app.exe(), Duration::from_secs(90)) {
        return false; // a window is still up: never end it with unsaved work
    }
    if processes::wait_until_gone(app.exe(), Duration::from_secs(3)) {
        return true;
    }
    crate::log::line(&format!("{} did not exit; ending it", app.exe()));
    processes::kill_all_except_build_output(app.exe());
    processes::wait_until_gone(app.exe(), Duration::from_secs(5))
}

/// Never ends Word. Still running: its processes if none has had a window for 45 seconds (it may be finishing a
/// save after its last window closed), or none if a window is still up after 90 (it may be asking to save).
fn close_word() -> Result<(), Vec<u32>> {
    const WINDOW_WAIT: Duration = Duration::from_secs(90);
    const HIDDEN_WAIT: Duration = Duration::from_secs(45);
    let word = RunningApp::Word.exe();
    processes::close_gracefully(word, Duration::ZERO);
    let start = Instant::now();
    let mut hidden_since = None;
    loop {
        let pids = processes::find(word);
        if pids.is_empty() {
            return Ok(());
        }
        if pids.iter().all(|&pid| processes::presence(pid) == Presence::Hidden) {
            if hidden_since.get_or_insert_with(Instant::now).elapsed() >= HIDDEN_WAIT {
                log_word("still running");
                return Err(pids);
            }
        } else {
            hidden_since = None;
            if start.elapsed() >= WINDOW_WAIT {
                log_word("still running");
                return Err(Vec::new());
            }
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Ends the Word processes the user agreed to end. True = no Word is left.
pub fn end_hidden_word(pids: &[u32]) -> bool {
    let word = RunningApp::Word.exe();
    processes::end_hidden(word, pids);
    let gone = processes::wait_until_gone(word, Duration::from_secs(5));
    log_word(if gone { "ended" } else { "could not be ended" });
    gone
}

/// The log tells a hidden Word from one with a window or another user's.
pub fn log_word(when: &str) {
    let copies: Vec<String> = processes::find(RunningApp::Word.exe()).into_iter().map(|pid| format!("{pid} {:?}", processes::presence(pid))).collect();
    crate::log::line(&format!("Word {when}: [{}]", copies.join(", ")));
}
