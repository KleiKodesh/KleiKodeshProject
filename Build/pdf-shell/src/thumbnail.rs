//! The file's thumbnail: its first page.

use std::cell::RefCell;
use std::ffi::c_void;

use windows::core::{implement, Error, Result};
use windows::Win32::Foundation::{E_FAIL, E_INVALIDARG, E_UNEXPECTED};
use windows::Win32::Graphics::Gdi::{
    CreateDIBSection, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
};
use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
use windows::Win32::UI::Shell::PropertiesSystem::{IInitializeWithStream, IInitializeWithStream_Impl};
use windows::Win32::UI::Shell::{IThumbnailProvider, IThumbnailProvider_Impl, WTSAT_ARGB, WTS_ALPHATYPE};

use crate::factory::LiveCount;
use crate::pages::{self, Bitmap};
use crate::worker;

/// A PDF bigger than this gets no thumbnail: reading it all would stall Explorer's helper.
pub const MAX_PDF_BYTES: usize = 512 * 1024 * 1024;

#[implement(IThumbnailProvider, IInitializeWithStream)]
pub struct ThumbnailProvider {
    bytes: RefCell<Vec<u8>>,
    _live: LiveCount,
}

impl ThumbnailProvider {
    pub fn new() -> Self {
        Self { bytes: RefCell::new(Vec::new()), _live: LiveCount::new() }
    }
}

impl IInitializeWithStream_Impl for ThumbnailProvider_Impl {
    fn Initialize(&self, stream: Option<&IStream>, _mode: u32) -> Result<()> {
        let stream = stream.ok_or_else(|| Error::from(E_INVALIDARG))?;
        *self.bytes.borrow_mut() = read_all(stream)?;
        Ok(())
    }
}

impl IThumbnailProvider_Impl for ThumbnailProvider_Impl {
    fn GetThumbnail(&self, cx: u32, bitmap: *mut HBITMAP, alpha: *mut WTS_ALPHATYPE) -> Result<()> {
        let bytes = std::mem::take(&mut *self.bytes.borrow_mut());
        if bytes.is_empty() {
            return Err(E_UNEXPECTED.into());
        }
        let first_page = worker::run(move || {
            let page = pages::open(&bytes)?.GetPage(0)?;
            pages::render_fitting(&page, cx.max(16))
        })?;
        unsafe {
            *bitmap = to_hbitmap(&first_page)?;
            *alpha = WTSAT_ARGB;
        }
        Ok(())
    }
}

/// The whole stream, from its start.
pub fn read_all(stream: &IStream) -> Result<Vec<u8>> {
    let mut all = Vec::new();
    let mut chunk = vec![0u8; 1 << 16];
    unsafe { stream.Seek(0, STREAM_SEEK_SET, None)? };
    loop {
        let mut read = 0u32;
        unsafe { stream.Read(chunk.as_mut_ptr() as *mut c_void, chunk.len() as u32, Some(&mut read)).ok()? };
        if read == 0 {
            return Ok(all);
        }
        all.extend_from_slice(&chunk[..read as usize]);
        if all.len() > MAX_PDF_BYTES {
            return Err(E_FAIL.into());
        }
    }
}

/// A 32-bit DIB Explorer takes over and frees.
pub fn to_hbitmap(bitmap: &Bitmap) -> Result<HBITMAP> {
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: bitmap.width as i32,
            biHeight: -(bitmap.height as i32), // negative: top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    let handle = unsafe { CreateDIBSection(HDC::default(), &info, DIB_RGB_COLORS, &mut bits, None, 0)? };
    unsafe { std::ptr::copy_nonoverlapping(bitmap.bgra.as_ptr(), bits as *mut u8, bitmap.bgra.len()) };
    Ok(handle)
}
