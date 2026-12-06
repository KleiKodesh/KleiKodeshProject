//! Which seforim.db Kitvei Hakodesh reads. The installer offers the choice; the app keeps
//! it in the same registry value its own settings use (Core SeforimDbPathResolver) -
//! change key, value name and the probe order together with that file.

use std::path::{Path, PathBuf};

use crate::layout::Layout;
use crate::system::registry::Hkcu;

const KEY: &str = r"Software\VB and VBA Program Settings\KitveiHakodesh\Database";
const VALUE: &str = "Path";

/// Otzaria's library, the app's first choice when nothing was picked.
fn otzaria_db() -> Option<PathBuf> {
    let roaming = std::env::var_os("APPDATA")?;
    Some(Path::new(&roaming).join(r"otzaria\books\seforim.db"))
}

fn exists(path: &str) -> bool {
    !path.trim().is_empty() && Path::new(path.trim()).is_file()
}

/// What the options screen starts with: the saved choice while its file is still there,
/// else Otzaria's library when installed, else empty (the app finds or downloads one).
pub fn current(layout: &Layout) -> String {
    if let Some(saved) = Hkcu::new(layout).get_str(KEY, VALUE) {
        if exists(&saved) {
            return saved.trim().to_string();
        }
    }
    otzaria_db().filter(|p| p.is_file()).map(|p| p.display().to_string()).unwrap_or_default()
}

/// Saves the choice. An empty or missing file leaves the setting as it is.
pub fn save(layout: &Layout, path: &str) -> std::io::Result<()> {
    if !exists(path) {
        return Ok(());
    }
    Hkcu::new(layout).set_str(KEY, VALUE, path.trim())
}
