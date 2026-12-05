//! Explorer's PDF thumbnail (the first page, with the app's small icon at the corner) and
//! preview pane, drawn by `KitveiPdfShell.dll` (Build\pdf-shell). Optional.
//!
//! Everything is registered per user and hangs on the app's own `Applications\<exe>` key, so
//! Windows uses it only while Kitvei Hakodesh is the default PDF program. Other programs'
//! PDF thumbnails are never touched.

use std::io;

use crate::layout::Layout;
use crate::system::registry::Hkcu;

pub const DLL: &str = "KitveiPdfShell.dll";
/// A copy still held by Explorer's helper processes is renamed to this, then deleted later.
pub const OLD_DLL: &str = "KitveiPdfShell.dll.old";

/// The same ids as Build\pdf-shell\src\lib.rs.
const THUMBNAIL_CLSID: &str = "{6F3C1A52-7D84-4B0E-9A21-5E8D0C4B7A11}";
const PREVIEW_CLSID: &str = "{6F3C1A52-7D84-4B0E-9A21-5E8D0C4B7A12}";
/// Windows' own names for "the thumbnail handler" / "the preview handler" of a file type.
const THUMBNAIL_HANDLER: &str = "{e357fccd-a995-4576-b01f-234630154e96}";
const PREVIEW_HANDLER: &str = "{8895b1c6-b41f-4c1c-a562-0d564250836f}";
/// The 64-bit preview host process (prevhost.exe).
const PREVIEW_HOST: &str = "{6d2b5079-2f0b-48dd-ab7f-97cec514d30b}";
const PREVIEW_LIST: &str = r"Software\Microsoft\Windows\CurrentVersion\PreviewHandlers";
const NAME: &str = "Kitvei Hakodesh PDF";

pub fn is_registered(layout: &Layout) -> bool {
    Hkcu::new(layout).exists(&format!(r"Software\Classes\CLSID\{THUMBNAIL_CLSID}"))
}

/// The DLL (or a renamed old copy) is in the install folder: Explorer's helpers may be holding it.
pub fn was_installed(layout: &Layout) -> bool {
    layout.file(DLL).exists() || layout.file(OLD_DLL).exists()
}

/// Before the new files are written: a DLL Explorer still holds cannot be overwritten, but it
/// can be renamed, and the new one takes its place.
pub fn old_dll(layout: &Layout) -> std::path::PathBuf {
    layout.file(OLD_DLL)
}

pub fn move_aside(layout: &Layout) {
    let old = layout.file(OLD_DLL);
    let _ = std::fs::remove_file(&old);
    let current = layout.file(DLL);
    if current.exists() && std::fs::rename(&current, &old).is_ok() {
        // The next install deletes it too; this covers the user who does not install again.
        crate::system::cleanup::delete_file_at_sign_in(layout, &old);
    }
}

/// `app_key`: the app's `Software\Classes\Applications\<exe>` key.
pub fn register(layout: &Layout, app_key: &str) -> io::Result<()> {
    let dll = layout.file(DLL);
    if !dll.exists() {
        return Err(io::Error::new(io::ErrorKind::NotFound, format!("{DLL} is not in the install folder")));
    }
    let reg = Hkcu::new(layout);
    for clsid in [THUMBNAIL_CLSID, PREVIEW_CLSID] {
        let class = format!(r"Software\Classes\CLSID\{clsid}");
        reg.set_str(&class, "", NAME)?;
        reg.set_str(&format!(r"{class}\InprocServer32"), "", &dll.display().to_string())?;
        reg.set_str(&format!(r"{class}\InprocServer32"), "ThreadingModel", "Apartment")?;
    }
    let preview = format!(r"Software\Classes\CLSID\{PREVIEW_CLSID}");
    reg.set_str(&preview, "AppID", PREVIEW_HOST)?;
    reg.set_str(&preview, "DisplayName", NAME)?;
    reg.set_str(PREVIEW_LIST, PREVIEW_CLSID, NAME)?;

    reg.set_str(&format!(r"{app_key}\shellex\{THUMBNAIL_HANDLER}"), "", THUMBNAIL_CLSID)?;
    reg.set_str(&format!(r"{app_key}\shellex\{PREVIEW_HANDLER}"), "", PREVIEW_CLSID)?;
    Ok(())
}

pub fn unregister(layout: &Layout, app_key: &str) {
    let reg = Hkcu::new(layout);
    reg.delete_tree(&format!(r"{app_key}\shellex"));
    reg.delete_value(PREVIEW_LIST, PREVIEW_CLSID);
    for clsid in [THUMBNAIL_CLSID, PREVIEW_CLSID] {
        reg.delete_tree(&format!(r"Software\Classes\CLSID\{clsid}"));
    }
}
