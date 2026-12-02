//! Windows.Data.Pdf is asynchronous. Its calls are waited for on a worker thread of their own
//! (multi-threaded WinRT), never on Explorer's apartment thread, which could deadlock.

use windows::core::{Error, Result};
use windows::Win32::Foundation::E_FAIL;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

/// Runs `job` on a new thread set up for WinRT and waits for its result.
pub fn run<T: Send + 'static>(job: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    // Same here: the DLL stays loaded until the worker is finished.
    let live = crate::factory::LiveCount::new();
    std::thread::spawn(move || {
        let _live = live;
        start_winrt();
        job()
    })
    .join()
    .unwrap_or_else(|_| Err(Error::from(E_FAIL)))
}

/// For a thread that keeps working after it was started (the preview's page loop).
pub fn start_winrt() {
    // Already initialised differently on this thread is fine: the calls below still work.
    let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
}
