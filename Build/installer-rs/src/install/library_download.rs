//! Downloading Otzaria's library: its size now, and asking Kitvei Hakodesh's service for it. The service
//! downloads it, in the background; the app shows how far it is.

use serde_json::Value;

use crate::install::service;
use crate::layout::Layout;
use crate::system::{download, registry::Hkcu};

/// "The user asked for the library and it is not here yet" (Core SeforimLibraryDownloadPendingFlag): the service
/// watches it, and looks at it whenever it starts.
const KEY: &str = r"Software\VB and VBA Program Settings\KitveiHakodesh\Database";
const PENDING: &str = "DownloadPending";

const RELEASES: &str = "https://github.com/Otzaria/SeforimLibrary/releases/latest/download";
const API: &str = "https://api.github.com/repos/Otzaria/SeforimLibrary/releases?per_page=30";
/// The newest schema known today (Core SeforimLibraryReleasePages.KnownSchema).
const KNOWN_SCHEMA: u32 = 7;

/// The download's size in bytes, or None when it cannot be reached. Read as the service does: the newest
/// release's own file list, then the GitHub API (which allows few questions an hour).
pub fn size() -> Option<u64> {
    let (mut found, mut misses, mut schema) = (None, 0, KNOWN_SCHEMA);
    while misses < 2 {
        let manifest = download::text(&format!("{RELEASES}/seforim-schema{schema}.db.zst.manifest.json"));
        match manifest.and_then(|text| manifest_size(&text)) {
            Some(size) => (found, misses) = (Some(size), 0),
            None => misses += 1,
        }
        schema += 1;
    }
    found.or_else(|| api_size(&download::text(API)?))
}

fn manifest_size(text: &str) -> Option<u64> {
    serde_json::from_str::<Value>(text).ok()?["size"].as_u64().filter(|size| *size > 0)
}

/// The newest stable release that has a library: the sizes of its highest schema's files together.
fn api_size(text: &str) -> Option<u64> {
    let releases: Value = serde_json::from_str(text).ok()?;
    let stable = releases.as_array()?.iter().filter(|r| r["prerelease"] == false && r["draft"] == false);
    stable.into_iter().find_map(|release| {
        let files = release["assets"].as_array()?.iter().filter_map(|a| Some((library_schema(a["name"].as_str()?)?, a["size"].as_u64()?)));
        let files: Vec<(u32, u64)> = files.collect();
        let schema = files.iter().map(|f| f.0).max()?;
        Some(files.iter().filter(|f| f.0 == schema).map(|f| f.1).sum())
    })
}

/// "seforim-schema7.db.zst" and its parts ("....part-000"): 7. Any other file: None.
fn library_schema(name: &str) -> Option<u32> {
    let (schema, rest) = name.strip_prefix("seforim-schema")?.split_once(".db.zst")?;
    let part = rest.strip_prefix(".part-").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    (rest.is_empty() || part).then(|| schema.parse().ok()).flatten()
}

/// Asks for it: the service starts downloading now, and goes on after a restart.
pub fn start(layout: &Layout) -> std::io::Result<()> {
    Hkcu::new(layout).set_str(KEY, PENDING, "1")?;
    service::start(layout);
    Ok(())
}

/// The user chose another library instead.
pub fn cancel(layout: &Layout) {
    if is_pending(layout) {
        forget(layout);
        service::cancel_library_download(layout);
    }
}

/// Kitvei Hakodesh is removed: a later install must not start it by itself.
pub fn forget(layout: &Layout) {
    if is_pending(layout) {
        let _ = Hkcu::new(layout).set_str(KEY, PENDING, "");
    }
}

pub fn is_pending(layout: &Layout) -> bool {
    Hkcu::new(layout).get_str(KEY, PENDING).is_some_and(|v| v == "1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn size_from_the_release_files() {
        assert_eq!(manifest_size(r#"{"archive":"seforim-schema7.db.zst","size":2168657753,"parts":[]}"#), Some(2_168_657_753));
        assert_eq!(manifest_size("Not Found"), None);
        let api = r#"[
            {"prerelease":true,"draft":false,"assets":[{"name":"seforim-schema9.db.zst","size":9}]},
            {"prerelease":false,"draft":false,"assets":[{"name":"vectors.zst","size":5}]},
            {"prerelease":false,"draft":false,"assets":[
                {"name":"seforim-schema6.db.zst","size":1},{"name":"seforim-schema7.db.zst.part-000","size":20},
                {"name":"seforim-schema7.db.zst.part-001","size":3},{"name":"seforim-schema7.db.zst.manifest.json","size":4}]}]"#;
        assert_eq!(api_size(api), Some(23));
        assert_eq!(api_size(r#"{"message":"rate limit"}"#), None);
    }
}
