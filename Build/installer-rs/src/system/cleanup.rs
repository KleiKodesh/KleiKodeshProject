//! Deleting what is still locked now (a DLL Explorer's helper holds, the install folder
//! after an uninstall) at the user's next sign-in, through the per-user RunOnce key.
//! No administrator rights; Windows removes the entry itself once it has run.
//!
//! One entry only. An install cancels it first, so a stale entry can never delete a newer install.

use crate::layout::Layout;
use crate::system::registry::Hkcu;

const RUN_ONCE: &str = r"Software\Microsoft\Windows\CurrentVersion\RunOnce";
const NAME: &str = "KleiKodeshCleanup";

pub fn delete_file_at_sign_in(layout: &Layout, file: &std::path::Path) {
    schedule(layout, &format!("cmd.exe /c del /f /q \"{}\"", file.display()));
}

pub fn delete_folder_at_sign_in(layout: &Layout, folder: &std::path::Path) {
    schedule(layout, &format!("cmd.exe /c rmdir /s /q \"{}\"", folder.display()));
}

/// The cleanup scheduled for the next sign-in deletes this folder (an uninstall left it behind).
/// Windows paths: compared without regard to case.
pub fn deletes_folder(layout: &Layout, folder: &std::path::Path) -> bool {
    let quoted = format!("\"{}\"", folder.display()).to_lowercase();
    Hkcu::new(layout).get_str(RUN_ONCE, NAME).is_some_and(|command| command.to_lowercase().contains(&quoted))
}

pub fn cancel(layout: &Layout) {
    Hkcu::new(layout).delete_value(RUN_ONCE, NAME);
}

fn schedule(layout: &Layout, command: &str) {
    if let Err(e) = Hkcu::new(layout).set_str(RUN_ONCE, NAME, command) {
        crate::log::line(&format!("could not schedule the cleanup: {e}"));
    }
}
