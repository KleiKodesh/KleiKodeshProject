import { watch } from 'vue'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useTabStore } from '@/stores/tabStore'

/**
 * The desktop host's window close (the X of the last window, Alt+F4, the taskbar) never reaches
 * the tab store's close guard: the host calls this first (AppViewer.CloseAfterPersistenceFlush).
 * Unsaved PDF edits: the same Save / Close without saving / Cancel dialog as closing a tab opens,
 * 'asked' is returned and the host keeps the window open; the host closes it again once
 * 'unsavedQuitConfirmed' is posted (Save done, or Close without saving). Nothing unsaved: 'clean'.
 */
export function installUnsavedQuitGuard(): void {
  // The host keeps the page's unsaved state (AppViewer 'unsavedPdfState'): pushed on every change, also
  // when a tab closes, so a close never depends on this page answering in time.
  const bookViewStore = useBookViewStore()
  watch(
    () => bookViewStore.hasAnyUnsavedPdfChanges(),
    (dirty) => window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedPdfState', dirty }),
    { immediate: true, flush: 'sync' },
  )
  window.__khsAskUnsavedBeforeQuit = () => {
    const bookView = useBookViewStore()
    // The same list the host's flag came from (every live PDF viewer), not only the tabs of the tab list: a
    // viewer without a tab there (a widget's stand-in tab) must still be asked about, or the host would think
    // "unsaved", the page would answer 'clean' and the window would close over the edits.
    const dirtyIds = bookView.unsavedPdfTabIds()
    if (dirtyIds.length === 0) return 'clean'
    // A dialog is already up (a second X press): it is the answer.
    if (bookView.pdfClosePending) return 'asked'
    const tabs = useTabStore().tabs
    bookView.requestPdfCloseConfirm(
      dirtyIds.map((id) => {
        const tab = tabs.find((t) => t.id === id)
        return tab?.title || tab?.localFileName || id
      }),
      () => {
        // Closing without saving gives the edits up: their recovery drafts go too (a Save already cleared its own).
        for (const id of dirtyIds) bookView.getPdfBridge(id)?.discardDraft?.()
        window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedQuitConfirmed' })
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
