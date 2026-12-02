//! The class factory, and the count of live objects that tells Windows when the DLL may unload.

use std::ffi::c_void;
use std::sync::atomic::{AtomicI32, Ordering};

use windows::core::{implement, IUnknown, Interface, Result, GUID, HRESULT};
use windows::Win32::Foundation::{BOOL, CLASS_E_NOAGGREGATION};
use windows::Win32::System::Com::{IClassFactory, IClassFactory_Impl};

use crate::preview::PreviewHandler;
use crate::thumbnail::ThumbnailProvider;

static LIVE: AtomicI32 = AtomicI32::new(0);

pub fn in_use() -> bool {
    LIVE.load(Ordering::SeqCst) > 0
}

/// Held by every object this DLL hands out, for as long as it lives.
pub struct LiveCount;

impl LiveCount {
    pub fn new() -> Self {
        LIVE.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for LiveCount {
    fn drop(&mut self) {
        LIVE.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Clone, Copy)]
pub enum Kind {
    Thumbnail,
    Preview,
}

pub fn create(kind: Kind, interface: *const GUID, object: *mut *mut c_void) -> HRESULT {
    let factory: IClassFactory = Factory { kind, _live: LiveCount::new() }.into();
    unsafe { factory.query(interface, object) }
}

#[implement(IClassFactory)]
struct Factory {
    kind: Kind,
    _live: LiveCount,
}

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(&self, outer: Option<&IUnknown>, interface: *const GUID, object: *mut *mut c_void) -> Result<()> {
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let instance: IUnknown = match self.kind {
            Kind::Thumbnail => ThumbnailProvider::new().into(),
            Kind::Preview => PreviewHandler::new().into(),
        };
        unsafe { instance.query(interface, object).ok() }
    }

    fn LockServer(&self, _lock: BOOL) -> Result<()> {
        Ok(())
    }
}
