import { watch } from 'vue'
import { useBookViewStore } from '@/stores/bookViewStore'

/**
 * The desktop host's window close (the X of the last window, Alt+F4, the taskbar) never reaches
 * the tab store's close guard: the host calls this first (AppViewer.CloseAfterPersistenceFlush).
 * Unsaved PDF or .docx edits: the same Save / Close without saving / Cancel dialog as closing a tab opens,
 * 'asked' is returned and the host keeps the window open; the host closes it again once
 * 'unsavedQuitConfirmed' is posted (nothing unsaved any more, or Close without saving). Nothing unsaved: 'clean'.
 *
 * VS Code (electron-browser/workingCopyBackupTracker.ts): `onBeforeShutdownWithModified` saves what AutoSave would save, and asks about what is left;
 * `confirmBeforeShutdown` keeps the app open when "Save" did not save everything. Here "Save" asks once more instead, about what is left
 * (a letter typed while it saved); a save that failed keeps the app open.
 */
export function installUnsavedQuitGuard(): void {
  // The host keeps the page's unsaved state (AppViewer 'unsavedPdfState'): pushed on every change, also
  // when a tab closes, so a close never depends on this page answering in time.
  const bookViewStore = useBookViewStore()
  watch(
    () => bookViewStore.unsavedTabIds().length > 0,
    (dirty) => window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedPdfState', dirty }),
    { immediate: true, flush: 'sync' },
  )
  const quit = () => window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedQuitConfirmed' })
  const ask = () => {
    const bookView = useBookViewStore()
    // The same list the host's flag came from (every live PDF viewer), not only the tabs of the tab list: a
    // viewer without a tab there (a widget's stand-in tab) must still be asked about, or the host would think
    // "unsaved", the page would answer 'clean' and the window would close over the edits.
    const dirtyIds = bookView.unsavedTabIds()
    if (dirtyIds.length === 0) return quit()
    // A dialog came up meanwhile: it is the answer.
    if (bookView.pdfClosePending) return
    bookView.requestPdfCloseConfirm(
      [...new Set(dirtyIds.flatMap((id) => bookView.unsavedTitles(id)))],
      () => {
        // Closing without saving gives the edits up: their recovery drafts go too (a Save already cleared its own).
        void Promise.all(dirtyIds.map((id) => bookView.discardUnsaved(id)))
          .catch((error) => console.error('[quit] dropping the unsaved edits failed', error))
          .finally(quit)
      },
      dirtyIds.length === 1 ? dirtyIds[0]! : null,
      undefined,
      ask,
    )
  }
  /** What saves itself is being saved, before anything is asked. */
  let isSaving = false
  window.__khsAskUnsavedBeforeQuit = () => {
    const bookView = useBookViewStore()
    if (bookView.unsavedTabIds().length === 0) return 'clean'
    // A dialog is already up, or the first X press still saves: that is the answer to a second one too.
    if (bookView.pdfClosePending || isSaving) return 'asked'
    const saving = bookView.saveWhatSavesItself()
    if (saving) {
      isSaving = true
      void saving.finally(() => { isSaving = false }).then(ask)
    } else ask()
    return 'asked'
  }
}

declare global {
  interface Window {
    /** Called by the desktop host before it closes a window (AppViewer.PageAskedAboutUnsavedPdfAsync). */
    __khsAskUnsavedBeforeQuit?: () => 'asked' | 'clean'
  }
}
