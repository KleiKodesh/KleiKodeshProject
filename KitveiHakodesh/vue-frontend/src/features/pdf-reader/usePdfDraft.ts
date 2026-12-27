import { onBeforeUnmount, shallowRef, watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { hostDiagLog } from '@/webview-host/hostDiagLog'
import { deletePdfDrafts, draftFromSection, readPdfDrafts, writePdfDraft, type PdfDraft } from './pdfDraft'
import type { PdfSave } from './usePdfSave'

const FIRST_WRITE_MS = 3000
const REPEAT_WRITE_MS = 20000

/**
 * Crash / kill / power-loss safety for unsaved marks, notes and outline edits (pdfDraft.ts).
 * While the document has unsaved content the draft is written a few seconds after the first change
 * and then every 20 seconds (the section is rebuilt each time, so it always holds the latest);
 * it is deleted once a save completed (the dirty state cleared) or the edits were discarded
 * (the viewer closed while dirty - the close guards asked first). A draft left behind by an
 * unclean end is offered the next time that file opens (`offer`).
 * Page edits (a document built from pages) are not drafted: only a whole-file write could hold them.
 */
export function usePdfDraft(
  saving: PdfSave,
  filePath: () => string | null,
  onDocumentInit: (handler: () => void) => void,
) {
  const hostWindow = useHostWindow()
  /** A draft of this file from an earlier session, waiting for the reader's answer. */
  const offer = shallowRef<PdfDraft | null>(null)
  /** The older drafts of this file after the offered one (newest first): offered in turn once it is decided. */
  let waiting: PdfDraft[] = []
  /** Names this viewer's own drafts, so a later write replaces only them, never an earlier session's. */
  const sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  let writtenFor: string | null = null
  let first: number | null = null
  let repeat: number | null = null
  /** Bumped by every clear(): a write that began before it must not leave a draft behind. */
  let epoch = 0

  /** Other work on the document runs, or ran while this was built: the draft gives way, and is made once it is over. */
  let isPutOff = false
  watch(saving.busy, (busy) => { if (!busy && isPutOff) void write() })
  async function write() {
    const path = filePath()
    if (!path || !saving.contentDirty.value) return
    if (isPutOff = saving.busy.value) return
    // (saved as another file meanwhile: the draft of the first is saved there)
    if (writtenFor && writtenFor !== path) void deletePdfDrafts(writtenFor, (d) => d.sessionId === sessionId)
    const started = epoch
    const section = await saving.draftSection()
    // The state may have moved on while the section was built (saved, closed, discarded).
    if (!section || started !== epoch || !saving.contentDirty.value || filePath() !== path) return
    const draft = draftFromSection(path, section, sessionId)
    if (!draft) return
    writtenFor = path
    try {
      await writePdfDraft(draft)
    } catch (e) {
      // The browser's store failed (measured after a hard kill: 'UnknownError: Internal error'): the draft is only a
      // safety net, so this is logged and the next timer tries again - never an uncaught error.
      hostDiagLog('draft', `could not write the recovery draft: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    // A clear() that ran while this write was in flight deleted before the draft existed: delete again.
    if (started !== epoch) await deletePdfDrafts(path, (d) => d.sessionId === sessionId)
  }

  function stopTimers() {
    if (first != null) hostWindow.clearTimeout(first)
    if (repeat != null) hostWindow.clearInterval(repeat)
    first = repeat = null
  }
  async function clear() {
    epoch++
    stopTimers()
    const path = writtenFor
    writtenFor = null
    // Only this session's own draft: an earlier session's undecided one stays.
    if (path) await deletePdfDrafts(path, (d) => d.sessionId === sessionId)
  }

  watch(saving.contentDirty, (dirty) => {
    stopTimers()
    if (!dirty) return void clear()
    first = hostWindow.setTimeout(() => void write(), FIRST_WRITE_MS)
    repeat = hostWindow.setInterval(() => void write(), REPEAT_WRITE_MS)
  })

  // The file was written and the document shown stays (something was made meanwhile): the draft kept is of the file as it was.
  watch(saving.keptOpen, (kept) => { if (kept) void write() })

  // The file just opened: is there a draft of it from an earlier session?
  onDocumentInit(() => {
    const path = filePath()
    if (!path) return
    void readPdfDrafts(path).then((drafts) => {
      if (!drafts.length || saving.contentDirty.value) return
      offer.value = drafts[0]!
      waiting = drafts.slice(1)
    })
  })

  /** The offered draft is decided: the next older one (if any) is offered. */
  function offerNext() {
    offer.value = waiting.shift() ?? null
  }
  async function discardOffer() {
    const draft = offer.value
    if (!draft) return
    offerNext()
    await deletePdfDrafts(draft.filePath, (d) => d.savedAt === draft.savedAt && d.sessionId === draft.sessionId)
  }
  /** Save the draft's changes as a copy the reader names; the original file is never touched. */
  async function restoreOfferAsCopy() {
    const draft = offer.value
    if (!draft) return
    offer.value = null
    if (await saving.saveRecoveredCopy(draft)) {
      await deletePdfDrafts(draft.filePath, (d) => d.savedAt === draft.savedAt && d.sessionId === draft.sessionId)
      // The tab now shows the copy: the older drafts belong to the original file, offered on its next open.
      waiting = []
    } else offer.value = draft // cancelled or refused: still offered (Delete the changes removes it)
  }
  /** "Later": nothing is decided, every kept draft stays for the next open. */
  function postponeOffer() {
    offer.value = null
    waiting = []
  }

  // Closing while dirty means the reader chose to discard (the guards asked first).
  onBeforeUnmount(() => {
    stopTimers()
    if (saving.contentDirty.value) void clear()
  })

  return { offer, discardOffer, restoreOfferAsCopy, postponeOffer, discardDraft: clear }
}
