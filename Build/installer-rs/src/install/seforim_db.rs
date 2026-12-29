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

/// Where an installed Otzaria's library can be (Core's OtzariaDbLocation): the folder Otzaria
/// recorded (it wins over a file left in the default place), the default, an all-users install.
fn otzaria_places() -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Some(roaming) = std::env::var_os("APPDATA") {
        let record = Path::new(&roaming).join(r"otzaria\library_database_path.txt");
        found.extend(std::fs::read_to_string(record).ok().and_then(|text| recorded_db(&text)));
    }
    found.extend(otzaria_db());
    if let Some(shared) = std::env::var_os("ProgramData") {
        found.push(Path::new(&shared).join(r"otzaria\books\seforim.db"));
    }
    found
}

/// The database in the folder Otzaria's record names (one path, written with a BOM).
fn recorded_db(text: &str) -> Option<PathBuf> {
    let folder = Path::new(text.trim_start_matches('\u{feff}').trim());
    folder.is_absolute().then(|| folder.join("seforim.db"))
}

fn saved(layout: &Layout) -> Option<String> {
    Hkcu::new(layout).get_str(KEY, VALUE).filter(|path| exists(path)).map(|path| path.trim().to_string())
}

/// For a new install: the saved choice, else Otzaria's library wherever it is. An update uses
/// `current`, which does not look that far, so it never moves someone to another library.
pub fn for_new_install(layout: &Layout) -> String {
    if let Some(path) = saved(layout) {
        return path;
    }
    otzaria_places().into_iter().find(|p| p.is_file()).map(|p| p.display().to_string()).unwrap_or_default()
}

/// What the options screen starts with: the saved choice while its file is still there,
/// else Otzaria's library when installed, else empty (the app finds or downloads one).
pub fn current(layout: &Layout) -> String {
    if let Some(path) = saved(layout) {
        return path;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_folder_otzaria_recorded() {
        assert_eq!(recorded_db("\u{feff}D:\\ספרים\\books\r\n"), Some(PathBuf::from("D:\\ספרים\\books\\seforim.db")));
        assert_eq!(recorded_db("\u{feff}"), None);
        assert_eq!(recorded_db("books"), None);
    }
}
