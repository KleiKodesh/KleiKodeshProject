//! What is installed, and how Windows lists it.
//!
//!  * `HKCU\Software\KleiKodesh`: Version + Products (the product ids, comma separated).
//!  * `...\Uninstall\KleiKodesh`: the "Apps & features" entry. Taken over in place from
//!    older installers (same key), pointing at the setup copy in the install folder.
//!  * The add-in's UI language lives in the add-in's own settings
//!    (`VB and VBA Program Settings\KleiKodesh\General\UiLanguage`); the installer
//!    writes the language it ran in, so a new install opens in the same language.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::install::{addin, calendar, kitvei, tutor};
use crate::layout::{Layout, DISPLAY_NAME_EN, DISPLAY_NAME_HE, PRODUCT_KEY, PUBLISHER_EN, PUBLISHER_HE};
use crate::products::{Product, ALL};
use crate::system::registry::Hkcu;

const STATE_KEY: &str = r"Software\KleiKodesh";
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\KleiKodesh";
const ADDIN_SETTINGS: &str = r"Software\VB and VBA Program Settings\KleiKodesh";

/// What is installed now. The saved list wins; without one (an install made by the old
/// installer) each product is detected from what it registers.
pub fn installed(layout: &Layout) -> HashSet<Product> {
    let saved = Hkcu::new(layout).get_str(STATE_KEY, "Products");
    match saved {
        Some(list) => list.split(',').filter_map(Product::from_id).collect(),
        None => ALL
            .into_iter()
            .filter(|p| match p {
                Product::WordAddin => addin::is_registered(layout),
                Product::KitveiApp => kitvei::is_registered(layout),
                Product::TypingTutor => tutor::is_installed(layout),
                Product::CalendarApp => calendar::is_installed(layout),
            })
            .collect(),
    }
}

/// Anything of an install is here: products (saved or detected), a saved state (even an empty product list),
/// the Control Panel uninstall entry, or the installed setup copy - unless an uninstall left that copy for
/// the next sign-in cleanup (then it is already uninstalled). Nothing = a fresh machine.
pub fn anything_installed(layout: &Layout) -> bool {
    let reg = Hkcu::new(layout);
    !installed(layout).is_empty()
        || reg.get_str(STATE_KEY, "Products").is_some()
        || reg.get_str(UNINSTALL_KEY, "UninstallString").is_some()
        || (layout.installed_setup_exe().exists() && !crate::system::cleanup::deletes_folder(layout, &layout.install_dir))
}

/// The version recorded by the last install, if any.
pub fn installed_version(layout: &Layout) -> Option<String> {
    Hkcu::new(layout).get_str(STATE_KEY, "Version")
}

/// How big a step this update is, from the installed version to the one in this setup.
/// 0 = patch or not newer (usual choice), 1 = minor (a clean install is recommended), 2 = major (recommended and ticked).
pub fn update_kind(installed: &str, new: &str) -> i32 {
    fn parts(v: &str) -> [u32; 3] {
        let mut out = [0u32; 3];
        for (i, p) in v.trim().trim_start_matches('v').split('.').take(3).enumerate() {
            let digits: String = p.chars().take_while(|c| c.is_ascii_digit()).collect();
            out[i] = digits.parse().unwrap_or(0);
        }
        out
    }
    let (old, new) = (parts(installed), parts(new));
    if new[0] > old[0] {
        2
    } else if new[0] == old[0] && new[1] > old[1] {
        1
    } else {
        0
    }
}

pub fn save(layout: &Layout, products: &HashSet<Product>, version: &str) -> std::io::Result<()> {
    let reg = Hkcu::new(layout);
    let ids: Vec<&str> = ALL.into_iter().filter(|p| products.contains(p)).map(Product::id).collect();
    reg.set_str(STATE_KEY, "Products", &ids.join(","))?;
    reg.set_str(STATE_KEY, "Version", version)?;
    reg.set_str(STATE_KEY, "InstallerVariant", "AnyCPU")
}

/// Names follow the install language.
pub fn write_uninstall_entry(layout: &Layout, version: &str, size_kb: u32, english: bool) -> std::io::Result<()> {
    let reg = Hkcu::new(layout);
    let setup = layout.installed_setup_exe();
    let setup = setup.display();
    reg.delete_tree(UNINSTALL_KEY); // drop values only the old NSIS entry had (NoModify...)
    reg.set_str(UNINSTALL_KEY, "DisplayVersion", version)?;
    name_uninstall_entry(layout, english)?;
    reg.set_str(UNINSTALL_KEY, "DisplayIcon", &format!("{setup},0"))?;
    reg.set_str(UNINSTALL_KEY, "InstallLocation", &layout.install_dir.display().to_string())?;
    reg.set_str(UNINSTALL_KEY, "UninstallString", &format!("\"{setup}\" --uninstall"))?;
    reg.set_str(UNINSTALL_KEY, "ModifyPath", &format!("\"{setup}\" --manage"))?;
    reg.set_dword(UNINSTALL_KEY, "EstimatedSize", size_kb)?;
    reg.set_dword(UNINSTALL_KEY, "NoRepair", 1) // Repair lives in our own Modify screen
}

/// The names in Windows's list of installed programs, in setup's language.
pub fn name_uninstall_entry(layout: &Layout, english: bool) -> std::io::Result<()> {
    let reg = Hkcu::new(layout);
    reg.set_str(UNINSTALL_KEY, "DisplayName", if english { DISPLAY_NAME_EN } else { DISPLAY_NAME_HE })?;
    reg.set_str(UNINSTALL_KEY, "Publisher", if english { PUBLISHER_EN } else { PUBLISHER_HE })
}

pub fn set_addin_language(layout: &Layout, english: bool) {
    let _ = Hkcu::new(layout).set_str(&format!(r"{ADDIN_SETTINGS}\General"), "UiLanguage", if english { "en" } else { "he" });
}

/// The language the last install ran in (`Some(true)` = English); None when never installed.
pub fn installed_language_is_english(layout: &Layout) -> Option<bool> {
    let value = Hkcu::new(layout).get_str(&format!(r"{ADDIN_SETTINGS}\General"), "UiLanguage")?;
    match value.trim() {
        "en" => Some(true),
        "he" => Some(false),
        _ => None,
    }
}

/// The app's own settings key (Core AppSettingsRegistry).
const APP_SETTINGS: &str = r"Software\VB and VBA Program Settings\KitveiHakodesh";

const USER_SPACE_INDEX: &str = "UserSpaceIndex";
const HEBREW_BOOKS_INDEX: &str = "HebrewBooksIndex";
const USER_SPACE_TITLE: crate::i18n::Text = crate::i18n::Text::new("אינדקסי החיפוש בקבצים אישיים", "Search indexes of personal files");
const HEBREW_BOOKS_TITLE: crate::i18n::Text = crate::i18n::Text::new("אינדקס החיפוש בהיברו-בוקס", "HebrewBooks search index");
const HEBREW_BOOKS_FOLDER_TITLE: crate::i18n::Text =
    crate::i18n::Text::new("תיקיית ספרי היברו-בוקס שהורדו וכל מה שבה", "The folder of downloaded HebrewBooks books and everything in it");
const FOLDER_INDEX_KINDS: [(&str, &str, crate::i18n::Text); 2] =
    [(HEBREW_BOOKS_INDEX, "HebrewBooksIndexes", HEBREW_BOOKS_TITLE), (USER_SPACE_INDEX, "UserSpaceIndexes", USER_SPACE_TITLE)];

/// Data the app keeps OUTSIDE the install folder, in a folder the user chose, where deleting
/// the install folder never reaches it. Uninstall asks per item whether to delete it.
#[derive(Clone, Debug)]
pub struct ExternalData {
    /// The app's registry section that names the folder.
    pub section: &'static str,
    pub title: crate::i18n::Text,
    /// Shown to the user: where the data is (an index may be in the folder chosen now and in
    /// folders chosen before that a move could not empty).
    pub paths: Vec<PathBuf>,
    /// What "delete" removes (each only if it is there).
    pub delete: Vec<PathBuf>,
    /// Ticked at first, and what silent uninstall does.
    pub delete_by_default: bool,
}

/// The items that exist on disk and lie outside the install folder. Read before the
/// registry is wiped. Indexes: only the app's own subfolder inside the chosen folder (and the
/// ".moving" one a killed cross-drive move leaves) - never the chosen folder itself, which may
/// hold other files. The folder indexes also look in the folders chosen before (value
/// "Previous", '|'-separated, Core UserSpaceFolderIndexLocations): a move that could not take
/// an index along leaves it there. Section / value / folder names are the app's (Core) -
/// change them together.
pub fn external_data(layout: &Layout) -> Vec<ExternalData> {
    use crate::i18n::Text;
    let reg = Hkcu::new(layout);
    let read = |section: &str, value: &str| reg.get_str(&format!(r"{APP_SETTINGS}\{section}"), value).unwrap_or_default();
    let outside = |p: &Path| !super::is_under(p, &layout.install_dir);
    let mut items = Vec::new();
    for (section, sub, title) in [
        ("FtsIndex", "FtsIndex", Text::new("אינדקס החיפוש בספרייה", "Library search index")),
        (USER_SPACE_INDEX, "UserSpaceIndexes", USER_SPACE_TITLE),
        (HEBREW_BOOKS_INDEX, "HebrewBooksIndexes", HEBREW_BOOKS_TITLE),
    ] {
        let (mut paths, mut delete) = (Vec::new(), Vec::new());
        for (index, moving) in chosen_indexes(layout, section, sub) {
            if outside(&index) && !paths.contains(&index) {
                paths.push(index.clone());
                delete.push(index);
                delete.push(moving);
            }
        }
        if !paths.is_empty() {
            items.push(ExternalData { section, title, paths, delete, delete_by_default: true });
        }
    }
    // The user's own books folder: whole folder or nothing, and kept unless asked.
    if let Some(books) = absolute(&read("HebrewBooks", "LocalFolder")) {
        if outside(&books) && books.is_dir() && !holds_more_than_books(&books, &layout.install_dir, std::env::var_os("USERPROFILE").as_deref().map(Path::new)) {
            items.push(ExternalData {
                section: "HebrewBooks",
                title: HEBREW_BOOKS_FOLDER_TITLE,
                delete: vec![books.clone()],
                paths: vec![books],
                delete_by_default: false,
            });
        }
    }
    items
}

/// A whole drive, a folder the app or the user's profile is in, or one of the profile's own (Documents,
/// Downloads): never offered for deletion, whatever the user chose as the books folder.
fn holds_more_than_books(books: &Path, install_dir: &Path, profile: Option<&Path>) -> bool {
    let of_profile = |p: &Path| super::is_under(p, books) || books.parent().is_some_and(|parent| super::is_under(parent, p) && super::is_under(p, parent));
    books.parent().is_none() || super::is_under(install_dir, books) || profile.is_some_and(of_profile)
}

fn absolute(folder: &str) -> Option<PathBuf> {
    let folder = PathBuf::from(folder.trim());
    folder.is_absolute().then_some(folder)
}

/// The app's own subfolder (and its ".moving" one) in each folder the user chose for a kind of index,
/// now or before, where either is on disk.
fn chosen_indexes(layout: &Layout, section: &str, sub: &str) -> Vec<(PathBuf, PathBuf)> {
    let reg = Hkcu::new(layout);
    let read = |value: &str| reg.get_str(&format!(r"{APP_SETTINGS}\{section}"), value).unwrap_or_default();
    let mut folders: Vec<PathBuf> = absolute(&read("Folder")).into_iter().collect();
    folders.extend(read("Previous").split('|').filter_map(absolute));
    let places = folders.into_iter().map(|folder| (folder.join(sub), folder.join(format!("{sub}.moving"))));
    places.filter(|(index, moving)| index.is_dir() || moving.is_dir()).collect()
}

/// The indexes of one kind (HebrewBooks, or the user's own folders), wherever they are: a clean
/// install keeps them unless the user ticks them, since building them again can take hours.
#[derive(Clone, Debug)]
pub struct FolderIndexes {
    /// The app's registry section of the kind (as in `external_data`).
    pub section: &'static str,
    pub title: crate::i18n::Text,
    /// The search data's size (without the small per-document files kept beside it).
    pub bytes: u64,
    /// The index folders inside the install folder: what a clean install must step around.
    pub inside: Vec<PathBuf>,
    /// The folders outside it (what "delete" removes there).
    pub outside: Vec<PathBuf>,
}

/// Every folder index on disk, by kind; a kind with none is left out. Beside the app all of them
/// share one folder (Core UserSpaceFolderIndexPaths.IndexesRoot), one subfolder each, whose
/// folder-index.json says which kind it is (Core UserSpaceFolderIndexMeta) - change them together.
/// A subfolder without that file is a crashed add, which the app deletes too: it is not listed, so it goes.
pub fn folder_indexes(layout: &Layout) -> Vec<FolderIndexes> {
    let root = layout.install_dir.join(crate::layout::SERVICE_DIR).join("UserSpaceIndexes");
    let books = Hkcu::new(layout).get_str(&format!(r"{APP_SETTINGS}\HebrewBooks"), "LocalFolder").unwrap_or_default();
    let beside: Vec<(PathBuf, &str)> = subfolders(&root).into_iter().filter_map(|dir| index_section(&dir, &books).map(|section| (dir, section))).collect();
    let external = external_data(layout);
    let mut found = Vec::new();
    for (section, sub, title) in FOLDER_INDEX_KINDS {
        let mut inside: Vec<PathBuf> = beside.iter().filter(|(_, s)| *s == section).map(|(dir, _)| dir.clone()).collect();
        let (mut paths, outside) = external.iter().find(|d| d.section == section).map(|d| (d.paths.clone(), d.delete.clone())).unwrap_or_default();
        // A folder the user chose inside the install folder.
        for (index, moving) in chosen_indexes(layout, section, sub) {
            if super::is_under(&index, &layout.install_dir) && !super::is_under(&root, &index) && !paths.contains(&index) {
                paths.push(index.clone());
                inside.extend([index, moving]);
            }
        }
        let bytes = beside.iter().filter(|(_, s)| *s == section).map(|(dir, _)| dir.clone()).chain(paths.iter().flat_map(|p| subfolders(p)));
        let bytes = bytes.map(|dir| files_size(&dir.join("engine"))).sum();
        if !inside.is_empty() || !paths.is_empty() {
            found.push(FolderIndexes { section, title, bytes, inside, outside });
        }
    }
    found
}

/// The screenshot run's: nothing on disk is read.
pub fn sample_folder_indexes() -> Vec<(FolderIndexes, bool)> {
    let sample =
        |(section, _, title): (&'static str, &str, crate::i18n::Text), bytes| FolderIndexes { section, title, bytes, inside: Vec::new(), outside: Vec::new() };
    vec![(sample(FOLDER_INDEX_KINDS[0], 3_650_722_202), false), (sample(FOLDER_INDEX_KINDS[1], 240_000_000), false)]
}

/// The same for `external_data`, with the ticks as they open.
pub fn sample_external_data() -> Vec<(ExternalData, bool)> {
    use crate::i18n::Text;
    let sample =
        |section, title, path: &str, on| (ExternalData { section, title, paths: vec![PathBuf::from(path)], delete: Vec::new(), delete_by_default: on }, on);
    vec![
        sample("FtsIndex", Text::new("אינדקס החיפוש בספרייה", "Library search index"), r"D:\Indexes\FtsIndex", true),
        sample(USER_SPACE_INDEX, USER_SPACE_TITLE, r"D:\Indexes\UserSpaceIndexes", true),
        sample(HEBREW_BOOKS_INDEX, HEBREW_BOOKS_TITLE, r"D:\Indexes\HebrewBooksIndexes", true),
        sample("HebrewBooks", HEBREW_BOOKS_FOLDER_TITLE, r"D:\HebrewBooks", false),
    ]
}

fn subfolders(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()
}

fn files_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum()
}

/// The kind of one index folder, as the app decides it (Core UserSpaceFolderIndexLocations.Of):
/// what its file says, else (an index made before kinds existed) HebrewBooks when it indexes the
/// HebrewBooks folder. One that is there but cannot be read counts as the user's own (the app keeps
/// it too, and shows it as failed). None = no file.
fn index_section(dir: &Path, hebrew_books_folder: &str) -> Option<&'static str> {
    let file = dir.join("folder-index.json");
    if !file.exists() {
        return None;
    }
    let meta: serde_json::Value = std::fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    let value = |name: &str| meta.get(name).and_then(|v| v.as_str()).unwrap_or_default();
    let plain = |path: &str| path.replace('/', r"\").trim_end_matches('\\').to_lowercase();
    let folder = if value("LastMountPath").is_empty() { value("Folder") } else { value("LastMountPath") };
    let hebrew_books = match value("Location") {
        "hebrewBooks" => true,
        "userSpace" => false,
        _ => !hebrew_books_folder.is_empty() && plain(folder) == plain(hebrew_books_folder),
    };
    Some(if hebrew_books { HEBREW_BOOKS_INDEX } else { USER_SPACE_INDEX })
}

/// The defaults: what silent uninstall deletes.
pub fn default_external_deletes(layout: &Layout) -> Vec<PathBuf> {
    external_data(layout).into_iter().filter(|d| d.delete_by_default).flat_map(|d| d.delete).collect()
}

/// Best effort: an unreachable drive or a locked file is skipped.
fn delete_external(paths: &[PathBuf]) {
    for p in paths {
        if p.is_dir() {
            if let Err(e) = std::fs::remove_dir_all(p) {
                crate::log::line(&format!("could not delete {}: {e}", p.display()));
            }
        }
    }
}

/// Everything the product and its older versions kept in HKCU, for a full uninstall.
/// `delete_outside`: the chosen folders outside the install folder to delete (see `external_data`).
/// Where data that is still on disk afterwards lives (data the user kept, or a clean install
/// left: `keep`, the index folders it steps around) stays saved, so the next install finds it and a later uninstall can still offer it.
pub fn forget_everything(layout: &Layout, delete_outside: &[PathBuf], keep: &[PathBuf]) {
    let reg = Hkcu::new(layout);
    let data = external_data(layout);
    delete_external(delete_outside);
    // (section, values) the app (Core SeforimDbFtsIndexFolder, UserSpaceFolderIndexLocations,
    // AppSettingsRegistry) reads - change them together.
    let values: &[(&str, &[&str])] = &[
        ("FtsIndex", &["Folder"]),
        ("UserSpaceIndex", &["Folder", "Previous"]),
        ("HebrewBooksIndex", &["Folder", "Previous"]),
        ("HebrewBooks", &["LocalFolder"]),
    ];
    let mut kept: Vec<(String, &str, String)> = Vec::new();
    let left_outside = data.iter().filter(|d| d.delete.iter().any(|p| p.exists())).map(|d| d.section);
    let kept_inside = FOLDER_INDEX_KINDS.iter().filter(|(section, sub, _)| chosen_indexes(layout, section, sub).iter().any(|(index, _)| keep.contains(index)));
    // A folder on a drive that is not connected now: the app opens what is there once it is back.
    let not_connected = |folder: &str| absolute(folder).is_some_and(|f| f.ancestors().last().is_some_and(|drive| !drive.exists()));
    let away = values.iter().filter(|(section, names)| {
        let saved = names.iter().filter_map(|name| reg.get_str(&format!(r"{APP_SETTINGS}\{section}"), name));
        saved.collect::<Vec<_>>().iter().any(|value| value.split('|').any(not_connected))
    });
    let sections: std::collections::BTreeSet<&str> =
        left_outside.chain(kept_inside.map(|(section, ..)| *section)).chain(away.map(|(section, _)| *section)).collect();
    for item in sections {
        let key = format!(r"{APP_SETTINGS}\{item}");
        for (_, names) in values.iter().filter(|(section, _)| *section == item) {
            for name in names.iter() {
                if let Some(value) = reg.get_str(&key, name).filter(|v| !v.is_empty()) {
                    kept.push((key.clone(), name, value));
                }
            }
        }
    }
    reg.delete_tree(UNINSTALL_KEY);
    reg.delete_tree(STATE_KEY);
    for app in [PRODUCT_KEY, "ZayitApp", "KitveiHakodesh"] {
        reg.delete_tree(&format!(r"Software\VB and VBA Program Settings\{app}"));
    }
    for (key, name, value) in kept {
        let _ = reg.set_str(&key, name, &value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_books_folder_that_holds_more_is_not_offered_for_deletion() {
        let more = |books: &str| holds_more_than_books(Path::new(books), Path::new(r"C:\Users\me\AppData\Local\KleiKodesh"), Some(Path::new(r"C:\Users\me")));
        for books in [r"D:\", r"C:\Users", r"c:\users\ME", r"C:\Users\me\Documents", r"C:\Users\me\AppData\Local"] {
            assert!(more(books), "{books}");
        }
        for books in [r"D:\HebrewBooks", r"C:\Users\me\Documents\HebrewBooks"] {
            assert!(!more(books), "{books}");
        }
    }

    #[test]
    fn folder_indexes_are_told_apart_and_survive_a_clean_install() {
        let base = std::env::temp_dir().join(format!("kks-state-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let layout = Layout::sandbox(&base);
        let root = layout.install_dir.join(crate::layout::SERVICE_DIR).join("UserSpaceIndexes");
        let index = |name: &str, meta: &str| {
            std::fs::create_dir_all(root.join(name).join("engine")).unwrap();
            std::fs::write(root.join(name).join("engine").join("data"), "12345").unwrap();
            if !meta.is_empty() {
                std::fs::write(root.join(name).join("folder-index.json"), meta).unwrap();
            }
        };
        index("books", r#"{"Folder":"D:\\Books","Location":"hebrewBooks"}"#);
        index("mine", r#"{"Folder":"D:\\Mine","Location":"userSpace"}"#);
        index("old", r#"{"Folder":"D:\\Old"}"#);
        index("broken", "");
        index("unreadable", "{");
        std::fs::write(layout.install_dir.join("app.dll"), "x").unwrap();

        // An index made before kinds existed is known by its folder.
        assert_eq!(index_section(&root.join("old"), "d:/old/"), Some(HEBREW_BOOKS_INDEX));
        assert_eq!(index_section(&root.join("old"), ""), Some(USER_SPACE_INDEX));

        let found = folder_indexes(&layout);
        assert_eq!(found.iter().map(|k| (k.section, k.inside.len(), k.bytes)).collect::<Vec<_>>(), [(HEBREW_BOOKS_INDEX, 1, 5), (USER_SPACE_INDEX, 3, 15)]);

        // The user ticked the personal ones: only the HebrewBooks index is stepped around.
        let keep = vec![PathBuf::from(found[0].inside[0].to_string_lossy().replace("KitveiHakodeshService", "kitveihakodeshservice"))]; // case does not matter
        assert_eq!(crate::install::clear_install_folder(&layout, &keep), 0);
        assert!(root.join("books").join("engine").join("data").exists());
        for gone in [root.join("mine"), root.join("old"), root.join("broken"), root.join("unreadable"), layout.install_dir.join("app.dll")] {
            assert!(!gone.exists(), "{} should be gone", gone.display());
        }
        // Nothing kept: the folder is empty.
        assert_eq!(crate::install::clear_install_folder(&layout, &[]), 0);
        assert_eq!(std::fs::read_dir(&layout.install_dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&base);
    }
}
