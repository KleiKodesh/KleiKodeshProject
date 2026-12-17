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

/// The version recorded by the last install, if any.
pub fn installed_version(layout: &Layout) -> Option<String> {
    Hkcu::new(layout).get_str(STATE_KEY, "Version")
}

/// How big a step this update is, from the installed version to the one in this setup.
/// 0 = patch or not newer (usual choice), 1 = minor (orange warning), 2 = major (red warning, ticked).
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
    reg.set_str(UNINSTALL_KEY, "DisplayName", if english { DISPLAY_NAME_EN } else { DISPLAY_NAME_HE })?;
    reg.set_str(UNINSTALL_KEY, "DisplayVersion", version)?;
    reg.set_str(UNINSTALL_KEY, "Publisher", if english { PUBLISHER_EN } else { PUBLISHER_HE })?;
    reg.set_str(UNINSTALL_KEY, "DisplayIcon", &format!("{setup},0"))?;
    reg.set_str(UNINSTALL_KEY, "InstallLocation", &layout.install_dir.display().to_string())?;
    reg.set_str(UNINSTALL_KEY, "UninstallString", &format!("\"{setup}\" --uninstall"))?;
    reg.set_str(UNINSTALL_KEY, "ModifyPath", &format!("\"{setup}\" --manage"))?;
    reg.set_dword(UNINSTALL_KEY, "EstimatedSize", size_kb)?;
    reg.set_dword(UNINSTALL_KEY, "NoRepair", 1) // Repair lives in our own Modify screen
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

/// Data the app keeps OUTSIDE the install folder, in a folder the user chose, where deleting
/// the install folder never reaches it. Uninstall asks per item whether to delete it.
#[derive(Clone, Debug)]
pub struct ExternalData {
    /// The app's registry section that names the folder.
    pub section: &'static str,
    pub title: crate::i18n::Text,
    /// Shown to the user.
    pub path: PathBuf,
    /// What "delete" removes (each only if it is there).
    pub delete: Vec<PathBuf>,
    /// Ticked at first, and what silent uninstall does.
    pub delete_by_default: bool,
}

/// The items that exist on disk and lie outside the install folder. Read before the
/// registry is wiped. Indexes: only the app's own subfolder inside the chosen folder (and the
/// ".moving" one a killed cross-drive move leaves) - never the chosen folder itself, which may
/// hold other files. Section / value / folder names are the app's (Core) - change them together.
pub fn external_data(layout: &Layout) -> Vec<ExternalData> {
    use crate::i18n::Text;
    let reg = Hkcu::new(layout);
    let chosen = |section: &str, value: &str| {
        let folder = reg.get_str(&format!(r"{APP_SETTINGS}\{section}"), value)?;
        let folder = PathBuf::from(folder.trim());
        folder.is_absolute().then_some(folder)
    };
    let outside = |p: &Path| !p.starts_with(&layout.install_dir);
    let mut items = Vec::new();
    for (section, sub, title) in [
        ("FtsIndex", "FtsIndex", Text::new("אינדקס החיפוש בספרייה", "Library search index")),
        ("UserSpaceIndex", "UserSpaceIndexes", Text::new("אינדקסי החיפוש בקבצים שלי", "Search indexes of my files")),
        ("HebrewBooksIndex", "HebrewBooksIndexes", Text::new("אינדקס החיפוש בהיברובוקס", "HebrewBooks search index")),
    ] {
        let Some(folder) = chosen(section, "Folder") else { continue };
        let index = folder.join(sub);
        let moving = folder.join(format!("{sub}.moving"));
        if outside(&index) && (index.is_dir() || moving.is_dir()) {
            items.push(ExternalData { section, title, path: index, delete: vec![folder.join(sub), moving], delete_by_default: true });
        }
    }
    // The user's own books folder: whole folder or nothing, and kept unless asked.
    if let Some(books) = chosen("HebrewBooks", "LocalFolder") {
        if outside(&books) && books.is_dir() {
            items.push(ExternalData {
                section: "HebrewBooks",
                title: Text::new("ספרי היברובוקס שהורדו (מחק את התיקייה וכל מה שבה)", "Downloaded HebrewBooks books (delete the folder and everything in it)"),
                delete: vec![books.clone()],
                path: books,
                delete_by_default: false,
            });
        }
    }
    items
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
/// `keep_data_locations`: a clean install keeps where the folder indexes and the HebrewBooks books are (their folders are kept
/// on disk), so the new install still finds them and a later uninstall can still offer to delete them.
pub fn forget_everything(layout: &Layout, delete_outside: &[PathBuf], keep_data_locations: bool) {
    let reg = Hkcu::new(layout);
    delete_external(delete_outside);
    const SETTINGS: &str = r"Software\VB and VBA Program Settings\KitveiHakodesh";
    // (section, value) pairs the app (Core UserSpaceFolderIndexLocations, AppSettingsRegistry) reads - change them together.
    const KEPT: [(&str, &str); 3] = [("UserSpaceIndex", "Folder"), ("HebrewBooksIndex", "Folder"), ("HebrewBooks", "LocalFolder")];
    let kept: Vec<(&str, &str, String)> = if keep_data_locations {
        KEPT.iter()
            .filter_map(|(section, name)| reg.get_str(&format!(r"{SETTINGS}\{section}"), name).filter(|v| !v.is_empty()).map(|v| (*section, *name, v)))
            .collect()
    } else {
        Vec::new()
    };
    reg.delete_tree(UNINSTALL_KEY);
    reg.delete_tree(STATE_KEY);
    for app in [PRODUCT_KEY, "ZayitApp", "KitveiHakodesh"] {
        reg.delete_tree(&format!(r"Software\VB and VBA Program Settings\{app}"));
    }
    for (section, name, value) in kept {
        let _ = reg.set_str(&format!(r"{SETTINGS}\{section}"), name, &value);
    }
}
