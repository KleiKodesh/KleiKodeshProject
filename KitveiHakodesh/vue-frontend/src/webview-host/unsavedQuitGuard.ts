import { watch } from 'vue'
import { useBookViewStore } from '@/stores/bookViewStore'

/**
 * The desktop host's window close (the X of the last window, Alt+F4, the taskbar) never reaches
 * the tab store's close guard: the host calls this first (AppViewer.CloseAfterPersistenceFlush).
 * Unsaved PDF or .docx edits: the same Save / Close without saving / Cancel dialog as closing a tab opens,
 * 'asked' is returned and the host keeps the window open; the host closes it again once
 * 'unsavedQuitConfirmed' is posted (Save done, or Close without saving). Nothing unsaved: 'clean'.
 */
export function installUnsavedQuitGuard(): void {
  /** A quit waits for a replace: pressed again, it is the same one. */
  let isQuitWaiting = false
  /** A close that waited for the same replace asks about its file first; the quit goes on after its answer (and its save), unless that was Cancel. */
  function afterCloseQuestion(quit: () => void): void {
    const bookView = useBookViewStore(), about = bookView.pdfClosePending?.tabId
    if (!bookView.pdfClosePending) return quit()
    const stop = watch(() => bookView.pdfClosePending, (pending) => {
      if (pending) return
      stop()
      const unsaved = bookView.unsavedTabIds(), saves = bookView.pendingSaves(unsaved)
      if (saves.length === 0 && about && unsaved.includes(about)) return
      void Promise.allSettled(saves).then(quit)
    })
  }
  // The host keeps the page's unsaved state (AppViewer 'unsavedPdfState'): pushed on every change, also
  // when a tab closes, so a close never depends on this page answering in time.
  const bookViewStore = useBookViewStore()
  watch(
    () => bookViewStore.unsavedTabIds().length > 0 || bookViewStore.replacingTabIds().length > 0,
    (dirty) => window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedPdfState', dirty }),
    { immediate: true, flush: 'sync' },
  )
  window.__khsAskUnsavedBeforeQuit = () => {
    const bookView = useBookViewStore()
    // A dialog is already up (a second X press): it is the answer.
    if (bookView.pdfClosePending) return 'asked'
    // a replace is waited for, then the rest is asked; nothing unsaved after it: the host may close
    if (isQuitWaiting) return 'asked'
    if (bookView.afterReplaces(bookView.replacingTabIds(), () => {
      isQuitWaiting = false
      afterCloseQuestion(() => {
        if (window.__khsAskUnsavedBeforeQuit!() === 'clean') window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedQuitConfirmed' })
      })
    })) {
      isQuitWaiting = true
      return 'asked'
    }
    // The same list the host's flag came from (every live PDF viewer), not only the tabs of the tab list: a
    // viewer without a tab there (a widget's stand-in tab) must still be asked about, or the host would think
    // "unsaved", the page would answer 'clean' and the window would close over the edits.
    const dirtyIds = bookView.unsavedTabIds()
    if (dirtyIds.length === 0) return 'clean'
    bookView.requestPdfCloseConfirm(
      [...new Set(dirtyIds.flatMap((id) => bookView.unsavedTitles(id)))],
      () => {
        // Closing without saving gives the edits up: their recovery drafts go too (a Save already cleared its own).
        void Promise.all(dirtyIds.map((id) => bookView.discardUnsaved(id)))
          .catch((error) => console.error('[quit] dropping the unsaved edits failed', error))
          .finally(() => window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedQuitConfirmed' }))
      },
      dirtyIds.length === 1 ? dirtyIds[0]! : null,
    )
    return 'asked'
  }
}

declare global {
  interface Window {
    /** Called by the desktop host before it closes a window (AppViewer.PageAskedAboutUnsavedPdfAsync). */
    __khsAskUnsavedBeforeQuit?: () => 'asked' | 'clean'
  }
}
