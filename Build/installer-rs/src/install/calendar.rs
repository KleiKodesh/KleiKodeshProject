//! The calendar option: the calendar program (`Calendar\kleikodesh-calendar.exe`, from
//! KitveiHakodesh/calendar-rs/app: the month, the day's zmanim, daily learning and reminders,
//! sharing Kitvei Hakodesh's learning log) and its shortcut. The shortcut's icon file also marks
//! the option as installed (an install from before the program had only that icon and a
//! shortcut to the app run with `--calendar`).

use std::path::PathBuf;

use crate::i18n::Text;
use crate::layout::{Layout, CALENDAR_DIR, CALENDAR_DLL, CALENDAR_EXE, VSTO_MANIFEST};
use crate::system::shortcut;

/// The Start-menu name, in the install language.
const SHORTCUT: Text = Text::new("לוח שנה כתבי הקודש", "Kitvei Hakodesh Calendar");
const SHORTCUT_NAMES: [&str; 2] = [SHORTCUT.he, SHORTCUT.en];
const ICON: &str = "calendar.ico";
/// A purple calendar (the typing tutor icon's purple), so the shortcut is told apart from
/// the app's own.
const ICON_BYTES: &[u8] = include_bytes!("../../assets/calendar.ico");

fn icon(layout: &Layout) -> PathBuf {
    layout.install_dir.join(CALENDAR_DIR).join(ICON)
}

pub fn program(layout: &Layout) -> PathBuf {
    layout.install_dir.join(CALENDAR_DIR).join(CALENDAR_EXE)
}

pub fn is_installed(layout: &Layout) -> bool {
    icon(layout).exists()
}

/// The program is there with its library (the payload brought them).
pub fn has_program(layout: &Layout) -> bool {
    program(layout).exists() && layout.install_dir.join(CALENDAR_DLL).exists()
}

pub fn has_desktop_shortcut(layout: &Layout) -> bool {
    layout.has_shortcut(&SHORTCUT_NAMES, true)
}

pub fn register(layout: &Layout, desktop_shortcut: bool, english: bool) -> std::io::Result<()> {
    let dir = layout.install_dir.join(CALENDAR_DIR);
    // An install from before the calendar became a widget left its offline page here.
    let _ = std::fs::remove_file(dir.join("calendar.html"));
    std::fs::create_dir_all(&dir)?;
    let icon = icon(layout);
    std::fs::write(&icon, ICON_BYTES)?;
    let exe = program(layout);
    let link = shortcut::Shortcut {
        target: &exe,
        arguments: "",
        working_dir: &dir,
        icon: &icon,
        description: Text::new("לוח שנה, זמני היום, לימוד יומי ותזכורות", "Calendar, zmanim, daily learning and reminders").get(english),
    };
    layout.place_shortcut(&SHORTCUT_NAMES, SHORTCUT.get(english), english, desktop_shortcut, &link)
}

pub fn unregister(layout: &Layout) {
    layout.remove_shortcuts(&SHORTCUT_NAMES);
    let _ = std::fs::remove_dir_all(layout.install_dir.join(CALENDAR_DIR));
    // The library stays while the core (the service) is installed.
    if !layout.service_exe().exists() && !layout.file(VSTO_MANIFEST).exists() {
        let _ = std::fs::remove_file(layout.install_dir.join(CALENDAR_DLL));
    }
}
