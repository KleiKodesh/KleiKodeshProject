//! KitveiPdfShell.dll - what Explorer shows for a PDF while Kitvei Hakodesh is the default
//! PDF program: the first page as the file's thumbnail, and a scrollable preview pane.
//! Both draw with the PDF engine built into Windows (Windows.Data.Pdf): nothing is
//! shipped, nothing is written to disk.
//!
//! The installer registers the two classes under the user's own HKCU keys.

#![allow(non_snake_case)] // the DLL's file name, KitveiPdfShell.dll, is the crate name

mod factory;
mod pages;
mod preview;
mod preview_window;
mod thumbnail;
mod worker;

use std::ffi::c_void;

use windows::core::{GUID, HRESULT};
use windows::Win32::Foundation::{CLASS_E_CLASSNOTAVAILABLE, S_FALSE, S_OK};

/// The same two ids the installer registers (`Build/installer-rs/src/install/pdf_shell.rs`).
pub const CLSID_THUMBNAIL: GUID = GUID::from_u128(0x6f3c1a52_7d84_4b0e_9a21_5e8d0c4b7a11);
pub const CLSID_PREVIEW: GUID = GUID::from_u128(0x6f3c1a52_7d84_4b0e_9a21_5e8d0c4b7a12);

#[no_mangle]
extern "system" fn DllGetClassObject(class: *const GUID, interface: *const GUID, object: *mut *mut c_void) -> HRESULT {
    let class = unsafe { *class };
    let kind = if class == CLSID_THUMBNAIL {
        factory::Kind::Thumbnail
    } else if class == CLSID_PREVIEW {
        factory::Kind::Preview
    } else {
        return CLASS_E_CLASSNOTAVAILABLE;
    };
    factory::create(kind, interface, object)
}

#[no_mangle]
extern "system" fn DllCanUnloadNow() -> HRESULT {
    if factory::in_use() { S_FALSE } else { S_OK }
}
