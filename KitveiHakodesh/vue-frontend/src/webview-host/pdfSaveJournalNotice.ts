import { t } from '@/i18n'
import { showToast } from '@/composables/useToast'
import { allHostWindows, onDetachedWindowOpened } from '@/composables/detachedWindow/hostWindow'
import { onWebviewEvent } from './seforimDb'

/**
 * The host settled a PDF save that was cut short (power loss, kill) - on start or as the file was
 * opened (PdfSaveJournal): the file was put back exactly as before the save, or could not be checked
 * safely and was left untouched.
 */
export function installPdfSaveJournalNotice(): void {
  onWebviewEvent((msg) => {
    if (msg.event !== 'pdfSaveJournalRecovered') return
    const name = typeof msg.filePath === 'string' ? msg.filePath.replace(/^.*[\/]/, '') : ''
    const text = t(msg.undone === true ? 'pdfReader.saveDoc.journalUndone' : 'pdfReader.saveDoc.journalDoubt')
    const show = () => showToast(name ? `${name}: ${text}` : text, { duration: 12000 })
    // On app start the page host has opened no window yet, and a toast needs one the user can see.
    if (!window.__khsPageHost || allHostWindows().some((w) => w !== window && !w.closed)) return show()
    const stop = onDetachedWindowOpened(() => {
      stop()
      setTimeout(show, 500) // the window's toast banner mounts a moment after it opens
    })
  })
}
