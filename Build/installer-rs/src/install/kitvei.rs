//! Kitvei Hakodesh as its own app: Start-menu (and optional desktop) shortcut, the
//! `kitveihakodeshapp://` link scheme, and an optional "Open with" entry for documents.
//!
//! "Open with" uses only `Applications\<exe>` + SupportedTypes. A ProgId with an open
//! command made Windows pick the app as the DEFAULT for .docx on some machines.

use crate::install::pdf_shell;
use crate::layout::{Layout, KITVEI_EXE};
use crate::system::{self, registry::Hkcu, shortcut};

use crate::i18n::Text;

const SHORTCUT: Text = Text::new("כתבי הקודש", "Kitvei Hakodesh");
/// Every name the shortcut may have now or had before.
const SHORTCUT_NAMES: [&str; 2] = [SHORTCUT.he, SHORTCUT.en];
const URL_SCHEME: &str = r"Software\Classes\kitveihakodeshapp";
const OPEN_WITH: &str = r"Software\Classes\Applications\כתבי הקודש.exe";
/// The app's id in Windows notifications (Core WindowsReminders.AppId): the calendar's
/// reminders show under this name and icon. The app registers it too, on first use.
const NOTIFICATION_APP_ID: &str = r"Software\Classes\AppUserModelId\KleiKodesh.KitveiHakodesh";
const APP_ICON: &str = "KitveiHakodesh.ico";
/// Written by old versions; removed whenever we touch associations.
const LEGACY_PROG_ID: &str = "KitveiHakodesh.Document.1";
/// Offered in "Open with": PDF only.
const OPEN_WITH_TYPES: [&str; 1] = [".pdf"];
/// Every type older versions registered, cleaned up whenever we touch associations.
const LEGACY_TYPES: [&str; 7] = [".pdf", ".doc", ".docx", ".rtf", ".txt", ".htm", ".html"];
/// WinSnap (window docking) registers a per-user type library for Windows' private snap
/// interface on Windows 10 / 11 21H2. Same ids as WinSnap's TypeLib.cs.
const WINSNAP_INTERFACE: &str = r"Software\Classes\Interface\{f5bca281-598d-4411-a252-74a25d86fc95}";
const WINSNAP_TYPELIB: &str = r"Software\Classes\TypeLib\{07df6997-9d4b-4a7a-a032-0c9b96abcb18}";
const WINSNAP_LIBID: &str = "{07df6997-9d4b-4a7a-a032-0c9b96abcb18}";

pub fn is_registered(layout: &Layout) -> bool {
    layout.has_shortcut(&SHORTCUT_NAMES, false)
}

pub fn has_open_with(layout: &Layout) -> bool {
    Hkcu::new(layout).exists(&format!(r"{OPEN_WITH}\SupportedTypes"))
}

pub fn has_desktop_shortcut(layout: &Layout) -> bool {
    layout.has_shortcut(&SHORTCUT_NAMES, true)
}

pub fn register(layout: &Layout, desktop_shortcut: bool, open_with: bool, pdf_preview: bool, english: bool) -> std::io::Result<()> {
    let exe = layout.file(KITVEI_EXE);
    let link = shortcut::Shortcut {
        target: &exe,
        arguments: "",
        working_dir: &layout.install_dir,
        icon: &exe,
        description: Text::new("כתבי הקודש — מאגר ספרי קודש מבית אוצריא", "Kitvei Hakodesh - a library of Torah texts by Otzaria").get(english),
    };
    layout.place_shortcut(&SHORTCUT_NAMES, SHORTCUT.get(english), english, desktop_shortcut, &link)?;

    let reg = Hkcu::new(layout);
    let command = format!("\"{}\" \"%1\"", exe.display());
    reg.set_str(URL_SCHEME, "", &format!("URL:{}", SHORTCUT.get(english)))?;
    reg.set_str(URL_SCHEME, "URL Protocol", "")?;
    reg.set_str(&format!(r"{URL_SCHEME}\DefaultIcon"), "", &format!("{},0", exe.display()))?;
    reg.set_str(&format!(r"{URL_SCHEME}\shell\open\command"), "", &command)?;

    reg.set_str(NOTIFICATION_APP_ID, "DisplayName", SHORTCUT.get(english))?;
    let icon = layout.file(APP_ICON);
    if icon.exists() {
        reg.set_str(NOTIFICATION_APP_ID, "IconUri", &icon.display().to_string())?;
    }

    remove_legacy_prog_id(&reg);
    // The key also carries the PDF thumbnail / preview handlers, so it stays when only
    // those are wanted; without "Open with" it just has no SupportedTypes.
    if open_with || pdf_preview {
        reg.set_str(OPEN_WITH, "FriendlyAppName", SHORTCUT.get(english))?;
        reg.delete_tree(&format!(r"{OPEN_WITH}\SupportedTypes"));
        if open_with {
            for ext in OPEN_WITH_TYPES {
                reg.set_str(&format!(r"{OPEN_WITH}\SupportedTypes"), ext, "")?;
            }
        }
        reg.set_str(&format!(r"{OPEN_WITH}\shell\open\command"), "", &command)?;
    } else {
        reg.delete_tree(OPEN_WITH);
    }
    if pdf_preview {
        pdf_shell::register(layout, OPEN_WITH)?;
    } else {
        pdf_shell::unregister(layout, OPEN_WITH);
    }
    system::notify_associations_changed();
    Ok(())
}

pub fn unregister(layout: &Layout) {
    layout.remove_shortcuts(&SHORTCUT_NAMES);
    let reg = Hkcu::new(layout);
    reg.delete_tree(URL_SCHEME);
    pdf_shell::unregister(layout, OPEN_WITH);
    reg.delete_tree(OPEN_WITH);
    reg.delete_tree(NOTIFICATION_APP_ID);
    remove_legacy_prog_id(&reg);
    remove_winsnap_typelib(&reg);
    system::notify_associations_changed();
}

/// Like WinSnap's `Snap.Unregister`: the interface key goes only when its TypeLib is ours.
fn remove_winsnap_typelib(reg: &Hkcu) {
    let typelib = reg.get_str(&format!(r"{WINSNAP_INTERFACE}\TypeLib"), "");
    if typelib.is_some_and(|id| id.eq_ignore_ascii_case(WINSNAP_LIBID)) {
        reg.delete_tree(WINSNAP_INTERFACE);
    }
    reg.delete_tree(WINSNAP_TYPELIB);
}

fn remove_legacy_prog_id(reg: &Hkcu) {
    reg.delete_tree(&format!(r"Software\Classes\{LEGACY_PROG_ID}"));
    for ext in LEGACY_TYPES {
        reg.delete_value(&format!(r"Software\Classes\{ext}\OpenWithProgids"), LEGACY_PROG_ID);
        reg.delete_value(&format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\{ext}\OpenWithProgids"), LEGACY_PROG_ID);
    }
}
