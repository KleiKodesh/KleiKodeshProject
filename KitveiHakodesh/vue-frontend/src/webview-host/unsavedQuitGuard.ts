import { watch } from 'vue'
import { useBookViewStore, type UnsavedFile } from '@/stores/bookViewStore'

/** The user waits this long before the wait is shown (VS Code: withProgressAndCancellation, `delay`). */
const WAIT_SHOWN_AFTER_MS = 800

/**
 * The desktop host's window close (the X of the last window, Alt+F4, the taskbar) never reaches
 * the tab store's close guard: the host calls this first (AppViewer.CloseAfterPersistenceFlush).
 * Unsaved PDF or .docx edits: the same Save / Close without saving / Cancel dialog as closing a tab opens,
 * 'asked' is returned and the host keeps the window open; the host closes it again once
 * 'unsavedQuitConfirmed' is posted (nothing unsaved any more, or Close without saving). Nothing unsaved: 'clean'.
 *
 * VS Code (electron-browser/workingCopyBackupTracker.ts): `onBeforeShutdownWithModified` saves what AutoSave would save, and asks about what is left;
 * `confirmBeforeShutdown` keeps the app open when "Save" did not save everything (a letter typed
 * while it saved, a save that failed). One quit runs at a time, from the first press to the last save, and a press meanwhile is part of it
 * (electron-main/lifecycleMainService.ts `unload`, mapWindowIdToPendingUnload).
 */
export function installUnsavedQuitGuard(): void {
  /** A quit waits for a replace: pressed again, it is the same one. */
  let isQuitWaiting = false
  // The host keeps the page's unsaved state (AppViewer 'unsavedPdfState'): pushed on every change, also
  // when a tab closes, so a close never depends on this page answering in time.
  const bookView = useBookViewStore()
  /** Something is unsaved, or a replace still runs. */
  const isHeld = () => bookView.unsavedTabIds().length > 0 || bookView.replacingTabIds().length > 0
  watch(
    isHeld,
    (dirty) => window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedPdfState', dirty }),
    { immediate: true, flush: 'sync' },
  )
  let quitting: Promise<void> | null = null
  window.__khsAskUnsavedBeforeQuit = () => {
    if (quitting) return 'asked'
    if (!isHeld()) return 'clean'
    const over: Promise<void> = mayQuit(() => over)
      .then((isQuitting) => { if (isQuitting) window.chrome?.webview?.postMessage({ id: '0', action: 'unsavedQuitConfirmed' }) })
      .catch((error) => console.error('[quit] the app stays open', error))      // (what was typed was lost, and the user told)
      .finally(() => { quitting = null })
    quitting = over
    return 'asked'
  }

  /** False: the app stays open. `quit`: this quit, till it is over. */
  async function mayQuit(quit: () => Promise<void>): Promise<boolean> {
    if (isAnyUp() && !(await othersOver())) return false
    const own = bookView.filesSavedByThemselves()
    let running: Promise<void>[] = own.length > 0 ? [bookView.saveFiles(own)] : []
    // then what the answers save, and any save that runs, is waited for, as for an editor that closes (editorGroupView.ts handleCloseConfirmation, joinPendingSave)
    running.push(...bookView.answeredSaves, ...bookView.runningSaves())
    while (running.length > 0 && await waitedFor(Promise.all(running), 'saving', bookView.unsavedFiles())) {
      if (isAnyUp() && !(await othersOver())) return false      // (a tab was closed meanwhile)
      running = [...bookView.answeredSaves]
    }
    // The same list the host's flag came from (every live PDF viewer), not only the tabs of the tab list: a
    // viewer without a tab there (a widget's stand-in tab) must still be asked about, or the host would think
    // "unsaved", the page would answer 'clean' and the window would close over the edits.
    const files = bookView.unsavedFiles()
    if (files.length === 0) return true
    const answer = await new Promise<{ saving: Promise<void> } | 'discard' | 'cancel'>((answered) => bookView.requestPdfCloseConfirm(files, {
      proceed: () => answered('discard'), cancelled: () => answered('cancel'), save: () => { answered({ saving: bookView.saveFiles(files) }); return quit() },
    }))
    if (answer === 'cancel') return false
    if (answer !== 'discard') return await waitedFor(answer.saving, 'saving', files) && bookView.unsavedFiles().length === 0
    // Closing without saving gives the edits up: their recovery drafts go too. One that cannot, or that the user does not wait for, does not hold the app
    // (confirmBeforeShutdown, ConfirmResult.DONT_SAVE).
    await waitedFor(Promise.all(files.map((file) => file.discard())).catch((error) => console.error('[quit] dropping the unsaved edits failed', error)), 'reverting', files)
    return true
  }
  const isAnyUp = () => bookView.replacingTabIds().length > 0 || !!bookView.pdfClosePending
  /**
   * The replaces that run are over, and the questions of tabs that close answered, or gone by themselves: this quit's own comes after them, whatever the answer was
   * (VS Code: dialog.contribution.ts processDialogs shows one dialog after the other). False: Cancel at the question about a replace this quit waits for.
   */
  async function othersOver(): Promise<boolean> {
    while (isAnyUp()) {
      const isOver = await new Promise<boolean>((over) => { if (!bookView.afterReplaces(bookView.replacingTabIds(), () => over(true), () => over(false))) over(true) })
      if (!isOver) return false
      if (bookView.pdfClosePending) await questionsAnswered()
    }
    return true
  }
  /** No question is up. */
  const questionsAnswered = () => new Promise<void>((answered) => {
    const stop = watch(() => bookView.pdfClosePending, (question) => { if (!question) { stop(); answered() } }, { flush: 'sync' })
  })
  /** `work` over: true. A long one is shown, and the user can stop waiting for it: false, and it goes on. */
  function waitedFor(work: Promise<unknown>, title: 'saving' | 'reverting', files: readonly UnsavedFile[]): Promise<boolean> {
    return new Promise((done, failed) => {
      let isOver = false
      const ended = () => {
        if (isOver) return      // (stopped before: what is shown now is another's)
        isOver = true
        clearTimeout(shown)
        bookView.longWait = null
      }
      const shown = setTimeout(() => { bookView.longWait = { title, files, stop: () => { ended(); done(false) } } }, WAIT_SHOWN_AFTER_MS)
      work.then(() => { ended(); done(true) }, (error) => { ended(); failed(error) })
    })
  }
}

declare global {
  interface Window {
    /** Called by the desktop host before it closes a window (AppViewer.PageAskedAboutUnsavedPdfAsync). */
    __khsAskUnsavedBeforeQuit?: () => 'asked' | 'clean'
  }
}
