//! An offline page opened as an Edge app window (`msedge --app=...`): its own window, no
//! browser bar. Edge ships with every supported Windows, so there is nothing to install.
//! The typing tutor and the calendar app both run this way.

use std::path::{Path, PathBuf};

use crate::system::registry;

const EDGE_APP_PATH: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe";

pub fn edge_exe() -> Option<PathBuf> {
    let found = registry::hklm_str(EDGE_APP_PATH, "").or_else(|| registry::hkcu_real_str(EDGE_APP_PATH, "")).map(PathBuf::from)?;
    found.exists().then_some(found)
}

/// The page's file URL, as Edge's `--app=` takes it. Every byte outside plain ASCII
/// path characters is percent-encoded (UTF-8): a raw Hebrew or spaced user name in the
/// path made Edge open an empty window.
pub fn page_url(page: &Path) -> String {
    let path = page.display().to_string().replace('\\', "/");
    let mut url = String::from("file:///");
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || b"/:-._~".contains(&b) {
            url.push(b as char);
        } else {
            url.push_str(&format!("%{b:02X}"));
        }
    }
    url
}

#[cfg(test)]
mod tests {
    #[test]
    fn page_url_encodes_hebrew_and_spaces() {
        let url = super::page_url(std::path::Path::new(r"C:\Users\משה כהן\a#b\index.html"));
        assert_eq!(url, "file:///C:/Users/%D7%9E%D7%A9%D7%94%20%D7%9B%D7%94%D7%9F/a%23b/index.html");
    }
}

/// The arguments that open the page as an app window (quoted, for a shortcut).
pub fn arguments(page: &Path) -> String {
    format!("--app=\"{}\"", page_url(page))
}
