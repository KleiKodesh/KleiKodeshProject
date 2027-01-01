//! What the products need from Windows, and getting it where we can.
//!
//!  * Windows 10 or later - everything (user, 2026-12-22): the native parts and their shipped Visual C++
//!    runtime need Windows 10's Universal CRT and API sets; Windows 7 / 8.1 are refused.
//!  * .NET Framework 4.8  - the add-in and the app. Built into Windows 10 1903+ / 11;
//!    on older systems the user is asked to install it (`Component`).
//!  * VSTO runtime        - the add-in. Ships with current Office; otherwise the same, from
//!    Microsoft's download page (it has no stable direct link).
//!  * WebView2 runtime    - the add-in (any version) and Kitvei Hakodesh (`WEBVIEW2_MINIMUM`). Missing or too
//!    old: the Evergreen bootstrapper runs silently, per user. When that does not help (no internet) the
//!    install still finishes, and its last screen says how to update.
//!
//! The Visual C++ runtime is not checked: the app ships the DLLs its native files import beside them
//! (root CLAUDE.md, "Native DLLs ship beside the app"), so on Windows 10 and later the installed
//! redistributable is never needed.

use std::path::Path;

use crate::system::{download, launch, registry};

/// Microsoft's parts that only the user can install; nothing can be installed without them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Component {
    DotNet48,
    VstoRuntime,
}

impl Component {
    pub fn name(self) -> &'static str {
        match self {
            Component::DotNet48 => ".NET Framework 4.8",
            Component::VstoRuntime => "VSTO Runtime",
        }
    }

    pub fn page(self) -> &'static str {
        match self {
            Component::DotNet48 => "https://dotnet.microsoft.com/download/dotnet-framework/net48",
            Component::VstoRuntime => "https://www.microsoft.com/download/details.aspx?id=105890",
        }
    }
}

/// The first of them that is missing. `core`: the add-in or the app is wanted; `addin`: the add-in is.
pub fn missing_component(core: bool, addin: bool) -> Option<Component> {
    if core && !dotnet48_installed() {
        Some(Component::DotNet48)
    } else if addin && !vsto_runtime_installed() {
        Some(Component::VstoRuntime)
    } else {
        None
    }
}

/// Microsoft's small online setup: run here, and the "download the update" link when that did not help.
pub const WEBVIEW2_BOOTSTRAPPER: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
/// The full setup, for a computer without internet: shown as text too, so it can be copied by hand.
#[cfg(target_pointer_width = "64")]
pub const WEBVIEW2_OFFLINE: &str = "go.microsoft.com/fwlink/?linkid=2124701";
#[cfg(target_pointer_width = "32")]
pub const WEBVIEW2_OFFLINE: &str = "go.microsoft.com/fwlink/?linkid=2099617";
/// The oldest WebView2 Kitvei Hakodesh runs on; the same number as WebView2Requirement.cs (MinimumMajor), which says why.
const WEBVIEW2_MINIMUM: u32 = 125;
const WEBVIEW2_CLIENT: &str = r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
const DOTNET_48_RELEASE: u32 = 528_040;

/// Windows 10 or later. `CurrentMajorVersionNumber` exists only from Windows 10 on, and unlike
/// GetVersionEx it does not depend on the exe's manifest.
pub fn windows10_or_later() -> bool {
    registry::hklm_dword(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "CurrentMajorVersionNumber").is_some_and(|major| major >= 10)
}

/// Setup behaves as on Windows older than 10: it only uninstalls. Test hook (installer-ui.yml): in a
/// `--sandbox` run only, where every file and registry value is redirected, `KK_FAKE_OLD_WINDOWS` pretends
/// so; a real (non-sandbox) run never reads it.
pub fn older_than_windows10(layout: &crate::layout::Layout) -> bool {
    (layout.sandboxed && std::env::var_os("KK_FAKE_OLD_WINDOWS").is_some()) || !windows10_or_later()
}

fn dotnet48_installed() -> bool {
    registry::hklm_dword(r"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full", "Release").is_some_and(|release| release >= DOTNET_48_RELEASE)
}

fn vsto_runtime_installed() -> bool {
    let by_registry = [r"SOFTWARE\Microsoft\VSTO Runtime Setup\v4R", r"SOFTWARE\Microsoft\VSTO Runtime Setup\v4"]
        .iter()
        .any(|key| registry::hklm_str(key, "Version").is_some_and(|v| !v.is_empty()));
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
    by_registry || Path::new(&windir).join(r"Microsoft.NET\assembly\GAC_MSIL\Microsoft.Office.Tools.v4.0.Framework").exists()
}

/// A new enough WebView2 is installed (for all users or for this one). `kitvei`: Kitvei Hakodesh is among the
/// products; the add-in's own panes have no minimum version.
pub fn webview2_ready(kitvei: bool) -> bool {
    let minimum = if kitvei { WEBVIEW2_MINIMUM } else { 1 };
    let new_enough = |v: Option<String>| v.is_some_and(|v| webview2_new_enough(&v, minimum));
    new_enough(registry::hklm_str(WEBVIEW2_CLIENT, "pv")) || new_enough(registry::hkcu_real_str(WEBVIEW2_CLIENT, "pv"))
}

/// "125.0.2535.51"; an uninstalled one leaves "" or "0.0.0.0".
fn webview2_new_enough(version: &str, minimum: u32) -> bool {
    version.split('.').next().and_then(|major| major.parse::<u32>().ok()).is_some_and(|major| major >= minimum)
}

/// Downloads and runs the WebView2 bootstrapper silently (per user, no prompt). The caller checks
/// `webview2_ready` afterwards: the exit code alone does not say which version is there now.
pub fn install_webview2(download_dir: &Path) -> Result<(), String> {
    let setup = download_dir.join("MicrosoftEdgeWebview2Setup.exe");
    download::to_file(WEBVIEW2_BOOTSTRAPPER, &setup).map_err(|e| e.to_string())?;
    let code = launch::run_hidden(&setup, &["/silent", "/install"]).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&setup);
    if code == 0 {
        Ok(())
    } else {
        Err(format!("WebView2 setup exit code {code}"))
    }
}

#[cfg(test)]
mod tests {
    use super::{webview2_new_enough, WEBVIEW2_MINIMUM};

    #[test]
    fn webview2_versions() {
        for ok in ["125.0.2535.51", "159.0.4402.78"] {
            assert!(webview2_new_enough(ok, WEBVIEW2_MINIMUM), "{ok}");
        }
        for old in ["", "0.0.0.0", "99.0.1150.30", "124.0.2478.109", "x"] {
            assert!(!webview2_new_enough(old, WEBVIEW2_MINIMUM), "{old}");
        }
        // The add-in alone: any installed version, but not the leftovers of an uninstalled one.
        assert!(webview2_new_enough("99.0.1150.30", 1));
        assert!(!webview2_new_enough("", 1) && !webview2_new_enough("0.0.0.0", 1));
    }
}
