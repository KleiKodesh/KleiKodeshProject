//! Which seforim.db Kitvei Hakodesh reads. The installer offers the choice; the app keeps
//! it in the same registry value its own settings use (Core SeforimDbPathResolver) -
//! change key, value name and the probe order together with that file.

use std::path::{Path, PathBuf};

use crate::layout::Layout;
use crate::system::registry::{self, Hkcu};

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

/// Whose library it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    Otzaria,
    Zayit,
    Pardes,
    /// The copy Kitvei Hakodesh downloaded.
    Own,
}

/// The libraries on this computer, one of each program (Core's SeforimDbFoundLibraries).
pub fn found(layout: &Layout) -> Vec<(Owner, String)> {
    let roaming = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_default();
    let places = [
        (Owner::Otzaria, otzaria_places()),
        (Owner::Zayit, vec![zayit_db(&roaming)]),
        (Owner::Pardes, pardes_places(&roaming)),
        (Owner::Own, vec![own_db(layout)]),
    ];
    let first = |(owner, paths): (Owner, Vec<PathBuf>)| paths.into_iter().find(|p| p.is_file()).map(|p| (owner, p.display().to_string()));
    places.into_iter().filter_map(first).collect()
}

/// The library the app reads when none was chosen (Core's SeforimDbPathResolver.DefaultLocations, in its order).
pub fn read_without_choice(layout: &Layout) -> Option<String> {
    let roaming = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_default();
    let mut places = otzaria_db().into_iter().chain([zayit_db(&roaming)]).chain(pardes_places(&roaming)).chain([own_db(layout)]).chain(otzaria_places());
    places.find(|p| p.is_file()).map(|p| p.display().to_string())
}

fn zayit_db(roaming: &Path) -> PathBuf {
    roaming.join(r"io.github.kdroidfilter.seforimapp\databases\seforim.db")
}

/// Core's SeforimLibraryDownloadLocations.DatabasePath.
fn own_db(layout: &Layout) -> PathBuf {
    layout.file(r"books\seforim.db")
}

/// Pardes's own order (Core's PardesDbLocation): the environment variable, its saved Java preference, its default folder.
fn pardes_places(roaming: &Path) -> Vec<PathBuf> {
    let variable = std::env::var_os("SEFORIMAPP_DATABASE_PATH").map(PathBuf::from);
    let preference = registry::hkcu_real_str(r"Software\JavaSoft\Prefs\io\github\efrul\pardes", "database_path").map(|raw| java_preference(&raw).into());
    variable.into_iter().chain(preference).chain([roaming.join(r"io.github.efrul.pardes\databases\seforim.db")]).collect()
}

/// Undoes java.util.prefs.WindowsPreferences' escaping: "//" is a backslash, a backslash is "/", "/u" and 4 hex
/// digits are that character, "/" and a letter are the upper-case letter.
fn java_preference(raw: &str) -> String {
    let chars: Vec<u16> = raw.encode_utf16().collect();
    let (mut out, mut i) = (Vec::new(), 0);
    let hex = |at: usize| chars.get(at..at + 4).and_then(|h| u16::from_str_radix(&String::from_utf16_lossy(h), 16).ok());
    while i < chars.len() {
        let next = chars.get(i + 1).copied();
        let (unit, used) = match (char::from_u32(chars[i] as u32), next.and_then(|n| char::from_u32(n as u32))) {
            (Some('\\'), _) => ('/' as u16, 1),
            (Some('/'), Some('/')) => ('\\' as u16, 2),
            (Some('/'), Some('u')) if hex(i + 2).is_some() => (hex(i + 2).unwrap_or_default(), 6),
            (Some('/'), Some(letter)) => (letter as u16, 2),
            _ => (chars[i], 1),
        };
        out.push(unit);
        i += used;
    }
    String::from_utf16_lossy(&out)
}

/// The same file, by Windows' rules (letter case and the kind of slash do not count).
pub fn same_path(a: &str, b: &str) -> bool {
    let plain = |p: &str| p.trim().replace('/', r"\").to_lowercase();
    plain(a) == plain(b)
}

fn saved(layout: &Layout) -> Option<String> {
    Hkcu::new(layout).get_str(KEY, VALUE).filter(|path| exists(path) || is_away(path)).map(|path| path.trim().to_string())
}

/// The drive it is on is not connected now (Core's SeforimDbPathResolver.IsChoiceAway): still the user's choice,
/// and not to be replaced by another library meanwhile.
fn is_away(path: &str) -> bool {
    let path = Path::new(path.trim());
    path.is_absolute() && path.ancestors().last().is_some_and(|root| !root.is_dir())
}

/// For a new install: the saved choice, else Otzaria's library wherever it is. An update uses
/// `current`, which does not look that far, so it never moves someone to another library.
pub fn for_new_install(layout: &Layout) -> String {
    if let Some(path) = saved(layout) {
        return path;
    }
    otzaria_places().into_iter().find(|p| p.is_file()).map(|p| p.display().to_string()).unwrap_or_default()
}

/// What the options screen starts with: the saved choice while its file is still there (or its drive is unplugged),
/// else Otzaria's library when installed, else empty (the app finds or downloads one).
pub fn current(layout: &Layout) -> String {
    if let Some(path) = saved(layout) {
        return path;
    }
    otzaria_db().filter(|p| p.is_file()).map(|p| p.display().to_string()).unwrap_or_default()
}

/// Saves the choice. An empty path or a missing file leaves the setting as it is (one on an unplugged drive is saved).
pub fn save(layout: &Layout, path: &str) -> std::io::Result<()> {
    if !exists(path) && !is_away(path) {
        return Ok(());
    }
    Hkcu::new(layout).set_str(KEY, VALUE, path.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_java_preference() {
        assert_eq!(java_preference("/C:///Users///me///seforim.db"), r"C:\Users\me\seforim.db");
        assert_eq!(java_preference("/D:///u05d0/u05d1///x"), r"D:\אב\x");
        assert_eq!(java_preference("a/"), "a/");
    }

    #[test]
    fn a_choice_on_an_unplugged_drive_stays() {
        let free = (b'D'..=b'Z').rev().map(char::from).find(|d| !Path::new(&format!("{d}:\\")).is_dir());
        if let Some(drive) = free {
            assert!(is_away(&format!(r"{drive}:\books\seforim.db")));
        }
        assert!(!is_away(r"C:\no such folder\seforim.db"));
        assert!(!is_away(""));
    }

    #[test]
    fn reads_the_folder_otzaria_recorded() {
        assert_eq!(recorded_db("\u{feff}D:\\ספרים\\books\r\n"), Some(PathBuf::from("D:\\ספרים\\books\\seforim.db")));
        assert_eq!(recorded_db("\u{feff}"), None);
        assert_eq!(recorded_db("books"), None);
    }
}
