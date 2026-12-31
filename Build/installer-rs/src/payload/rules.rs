//! Which files an update must leave alone, and which leftovers it must remove.

use std::path::Path;

use crate::layout::{CALENDAR_DIR, CALENDAR_DLL, TUTOR_DIR};

/// User data and runtime-built indexes/caches. Never shipped as real content, expensive
/// or impossible to rebuild, so an existing copy always wins over the payload.
const KEEP_FILES: &[&str] = &["WebSitesWhitelist.json", "excluded_folders.json", r"KitveiHakodeshService\excluded_folders.json"];

const KEEP_FOLDERS: &[&str] = &[
    r"KitveiHakodesh\cache\",
    r"KitveiHakodesh\webcache\",
    r"BloomFilters\",
    r"filesystemindex\",
    r"KitveiHakodeshService\FtsIndex\",
    r"KitveiHakodeshService\CatalogTocIndex\",
    r"KitveiHakodeshService\filesystemindex\",
    r"KitveiHakodeshService\hb-cache\",
    r"KitveiHakodeshService\convert-cache\",
];

/// Files older versions shipped and newer ones do not, named one by one. Deleting by
/// pattern ("every dll the payload did not bring") was flagged by Defender as dropper
/// behaviour, and silently removes anything a newer feature writes into the folder.
const STALE_FILES: &[&str] = &[
    "DocumentLocator.Service.exe",
    "DocumentLocator.Service.pdb",
    r"x64\SQLite.Interop.dll",
    r"x86\SQLite.Interop.dll",
    "SQLite.Interop.dll",
    "System.Data.SQLite.dll",
    // one DLL a patch, before WordPatches32.dll and WordPatches64.dll
    "hebnum.dll",
    "centerlast.dll",
    "ftnlay.dll",
    "hangwin.dll",
    "vjfix.dll",
    r"x86\hebnum.dll",
    r"x86\centerlast.dll",
    r"x86\ftnlay.dll",
    r"x86\hangwin.dll",
    r"x86\vjfix.dll",
];

pub fn keep_existing(relative: &Path) -> bool {
    let path = normalize(relative);
    KEEP_FILES.iter().any(|f| path.eq_ignore_ascii_case(f)) || KEEP_FOLDERS.iter().any(|dir| starts_with_ignore_case(&path, dir))
}

/// Files only Kitvei Hakodesh uses: the service (search, library data, indexes), the
/// library screens, and the app's own exe. Left out when the add-in is installed alone; the
/// add-in's other tools never touch them, and the add-in updates itself without the service.
const KITVEI_FOLDERS: &[&str] = &[r"KitveiHakodeshService\", r"KitveiHakodesh\"];
const KITVEI_ROOT_FILE_PREFIX: &str = "כתבי הקודש.";

/// Explorer's PDF thumbnail / preview DLL (and its renamed old copy while Explorer holds it).
const PDF_SHELL_FILE_PREFIX: &str = "KitveiPdfShell.dll";

pub fn is_kitvei_file(relative: &Path) -> bool {
    let path = normalize(relative);
    KITVEI_FOLDERS.iter().any(|dir| starts_with_ignore_case(&path, dir))
        || (!path.contains('\\') && (path.starts_with(KITVEI_ROOT_FILE_PREFIX) || path.starts_with(PDF_SHELL_FILE_PREFIX)))
}

/// Deletes Kitvei Hakodesh's files and its indexes (the user chose to, when unticking it).
/// The service folder's `updates` stays: the add-in downloads its own updates there.
pub fn delete_kitvei_files(install_dir: &Path) {
    fn remove(path: &Path) {
        let _ = if path.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) };
    }
    let Ok(entries) = std::fs::read_dir(install_dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        if name.eq_ignore_ascii_case(crate::layout::SERVICE_DIR) {
            let Ok(inner) = std::fs::read_dir(&path) else { continue };
            for item in inner.flatten().filter(|i| !i.file_name().to_string_lossy().eq_ignore_ascii_case("updates")) {
                remove(&item.path());
            }
        } else if name.eq_ignore_ascii_case("KitveiHakodesh") || name.starts_with(KITVEI_ROOT_FILE_PREFIX) || name.starts_with(PDF_SHELL_FILE_PREFIX) {
            remove(&path);
        }
    }
    crate::log::line("deleted the Kitvei Hakodesh files");
}

pub fn is_tutor_file(relative: &Path) -> bool {
    starts_with_ignore_case(&normalize(relative), &format!("{TUTOR_DIR}\\"))
}

pub fn is_calendar_file(relative: &Path) -> bool {
    starts_with_ignore_case(&normalize(relative), &format!("{CALENDAR_DIR}\\"))
}

/// The calendar library in the root: wanted by the calendar and by the core (the service).
pub fn is_shared_calendar_file(relative: &Path) -> bool {
    normalize(relative).eq_ignore_ascii_case(CALENDAR_DLL)
}

/// Folders older versions wrote and newer ones no longer use, named one by one.
/// KitveiHakodesh\webcache-standalone: the desktop app's own browser profile, before it shared the Word pane's
/// (KitveiHakodesh\webcache).
const STALE_FOLDERS: &[&str] = &[r"KitveiHakodesh\webcache-standalone"];

pub fn purge_stale_files(install_dir: &Path) {
    for relative in STALE_FILES {
        let path = install_dir.join(relative);
        if path.exists() && std::fs::remove_file(&path).is_ok() {
            crate::log::line(&format!("removed leftover {relative}"));
        }
    }
    for relative in STALE_FOLDERS {
        let path = install_dir.join(relative);
        if path.is_dir() && std::fs::remove_dir_all(&path).is_ok() {
            crate::log::line(&format!("removed leftover {relative}"));
        }
    }
}

fn normalize(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\")
}

/// Byte-wise, so a Hebrew file name never gets sliced mid-character.
fn starts_with_ignore_case(text: &str, prefix: &str) -> bool {
    text.as_bytes().get(..prefix.len()).is_some_and(|head| head.eq_ignore_ascii_case(prefix.as_bytes()))
}

/// The catalog/TOC index and the local files index moved from Lucene.Net to the search
/// engine. Deletes the old Lucene files only (never the engine's files, its `engine\`
/// subfolder or `excluded_folders.json`, which the app migrates). Where Lucene files were
/// found in a files index, its USN cursors go too, as the app does: a re-crawl follows.
pub fn purge_lucene_indexes(install_dir: &Path) {
    let service = install_dir.join(crate::layout::SERVICE_DIR);
    for files_index in [service.join("filesystemindex"), install_dir.join("filesystemindex")] {
        if delete_lucene_files(&files_index) {
            delete_matching(&files_index, |name| name.starts_with("usn_cursor_") && name.ends_with(".bin"));
            crate::log::line(&format!("removed the old Lucene files index in {}", files_index.display()));
        }
    }
    let catalog = service.join("CatalogTocIndex");
    let mut removed = delete_lucene_files(&catalog);
    removed |= delete_matching(&catalog, |name| name == "catalogtoc.ver");
    // Pre-v9 two-slot layout (CatalogTocIndex\a, \b): removed only when it holds Lucene files.
    for slot in ["a", "b"] {
        let dir = catalog.join(slot);
        if has_lucene_files(&dir) {
            removed |= std::fs::remove_dir_all(&dir).is_ok();
        }
    }
    if removed {
        crate::log::line("removed the old Lucene catalog index");
    }
}

/// The app's rule (Core `LocalFileIndex.DeleteLuceneFiles`): segments files, the write lock,
/// the format file and codec files `_N.ext`.
fn is_lucene_file(name: &str) -> bool {
    name.starts_with("segments") || name == "write.lock" || name == "format-version.txt" || (name.starts_with('_') && name.find('.').is_some_and(|dot| dot > 1))
}

fn has_lucene_files(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|entries| entries.flatten().any(|e| e.path().is_file() && is_lucene_file(&e.file_name().to_string_lossy())))
}

fn delete_lucene_files(dir: &Path) -> bool {
    delete_matching(dir, is_lucene_file)
}

/// Deletes the files directly in `dir` whose name matches; true when any was deleted.
fn delete_matching(dir: &Path, matches: impl Fn(&str) -> bool) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    let mut any = false;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && matches(&entry.file_name().to_string_lossy()) && std::fs::remove_file(&path).is_ok() {
            any = true;
        }
    }
    any
}

#[cfg(test)]
mod lucene_tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("khs-lucene-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: PathBuf) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"x").unwrap();
    }

    #[test]
    fn lucene_files_and_cursors_go_engine_and_settings_stay() {
        let root = temp("files");
        let idx = root.join(crate::layout::SERVICE_DIR).join("filesystemindex");
        for f in ["segments_3", "segments.gen", "write.lock", "format-version.txt", "_0.cfs", "_12.si", "usn_cursor_C.bin"] {
            touch(idx.join(f));
        }
        for f in ["excluded_folders.json", "engine/meta.json", "engine/_0.cfs", "notes.txt", "_x"] {
            touch(idx.join(f));
        }
        touch(root.join("filesystemindex/_1.cfe"));
        touch(root.join("filesystemindex/usn_cursor_D.bin"));
        purge_lucene_indexes(&root);
        let left: Vec<_> = fs::read_dir(&idx).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        let mut left = left;
        left.sort();
        assert_eq!(left, ["_x", "engine", "excluded_folders.json", "notes.txt"]);
        assert!(idx.join("engine/meta.json").exists() && idx.join("engine/_0.cfs").exists());
        assert!(!root.join("filesystemindex/usn_cursor_D.bin").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cursors_stay_without_lucene_files() {
        let root = temp("cursors");
        let idx = root.join(crate::layout::SERVICE_DIR).join("filesystemindex");
        touch(idx.join("usn_cursor_C.bin"));
        touch(idx.join("engine/meta.json"));
        purge_lucene_indexes(&root);
        assert!(idx.join("usn_cursor_C.bin").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn catalog_lucene_ver_and_lucene_slots_go_engine_stays() {
        let root = temp("catalog");
        let cat = root.join(crate::layout::SERVICE_DIR).join("CatalogTocIndex");
        for f in ["segments_9", "write.lock", "_4.cfs", "catalogtoc.ver", "a/segments_1", "a/_0.cfs", "b/other.txt"] {
            touch(cat.join(f));
        }
        for f in ["meta.json", ".managed.json", "schema_spec.json", "0f3a9c.idx"] {
            touch(cat.join(f));
        }
        purge_lucene_indexes(&root);
        let mut left: Vec<_> = fs::read_dir(&cat).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        left.sort();
        assert_eq!(left, [".managed.json", "0f3a9c.idx", "b", "meta.json", "schema_spec.json"]);
        let _ = fs::remove_dir_all(&root);
    }
}
