import type { EditedOutlineItem } from './usePdfOutlineEdit'
import { computed, shallowRef, watch } from 'vue'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { t } from '@/i18n'
import { showToast, dismissToast } from '@/composables/useToast'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { savePdfAs, writePdfFile, writePdfTail, type SavePdfAsContent } from '@/webview-host/bridge'
import { draftAsTail, type PdfDraft } from './pdfDraft'
import { usePdfReadOnlyPrompt } from './usePdfReadOnlyPrompt'
import { oneSaveAtATime } from '@/utils/oneSaveAtATime'
import type { PdfScroller } from './usePdfScroller'
import type { PdfOutlineEdit } from './usePdfOutlineEdit'
import type { PdfNotes } from './usePdfNotes'

/** saveDocument({ sectionOnly }) in our PDF.js fork (KleiKodesh/pdf.js): the update section only. */
interface SaveSection { data: Uint8Array; start: number; length: number; anchor: Uint8Array }
interface ForkSaveParams { outline?: EditedOutlineItem[] | null; mergeIntoLastUpdate?: boolean; sectionOnly?: boolean }
type ForkSave = {
  (p: ForkSaveParams & { sectionOnly: true }): Promise<SaveSection>
  (p: ForkSaveParams): Promise<Uint8Array>
}

/**
 * Save (in place) and Save As for the PDF view, with the document's dirty state.
 *
 * Dirty = annotation edits (PDF.js's annotationStorage "modified" signal), notes (usePdfNotes,
 * staged into annotationStorage so PDF.js writes them as sticky notes) or outline edits
 * (saveDocument({ outline })) - all written by PDF.js's own save, in one update section.
 *
 * Save in place: PDF.js returns only its update section (sectionOnly), merged into the file's
 * last update section (mergeIntoLastUpdate: repeated saves rewrite the app's own section instead
 * of adding one each time). Only that section travels to the host / service, which writes it at
 * its offset after checking the bytes before it (writePdfTail); the whole file is never held
 * twice. The view then reopens the file from disk at the same page and zoom.
 * Save As of the open file: the host copies the file on disk to the picked place and writes the
 * same update section into the copy - the file's bytes never pass through the page. Only a
 * document built by page edits, or one with no file on disk, sends its whole bytes.
 *
 * Page edits from the thumbnails panel (usePdfPageEdits) open a new document built from the old
 * one's pages: that document is dirty as a whole, and Save writes the whole file (writePdfFile).
 */
export function usePdfSave(
  pdf: PdfScroller,
  outlineEdit: PdfOutlineEdit,
  notes: Pick<PdfNotes, 'dirty' | 'stage'>,
  file: {
    filePath: () => string | null
    fileName: () => string | null
    /** The URL the view reads the open file from (reopened after a save in place). */
    url: () => string | null
    /** Save As wrote a new file: point the tab at it. Returns the URL the view reads it from
     *  (the view reopens it from there), or null when it cannot be served. */
    onSavedAs: (filePath: string, fileName: string) => Promise<string | null> | string | null
  },
) {
  const hostWindow = useHostWindow()
  const annotationsDirty = shallowRef(false)
  const busy = shallowRef(false)
  const readOnlyPrompt = usePdfReadOnlyPrompt()

  watch(pdf.pdfDocument, (doc) => {
    annotationsDirty.value = false
    if (!doc) return
    const storage = doc.annotationStorage
    // Edits made while the document was still loading (on its saved start pages) came before this.
    annotationsDirty.value = storage.modified
    const prevSet = storage.onSetModified
    const prevReset = storage.onResetModified
    storage.onSetModified = () => { annotationsDirty.value = true; prevSet?.() }
    storage.onResetModified = () => { annotationsDirty.value = false; prevReset?.() }
  }, { immediate: true })

  /**
   * PDF.js's saveDocument / extractPages call annotationStorage.resetModified() when they END,
   * whether or not anything was written - so a save that then failed (locked file, file changed
   * on disk, Save As cancelled) or a page export would silently clear the unsaved state and the
   * close / leave guards would let the marks go. While such a call runs the flag is held: only a
   * COMPLETED save clears it, by reopening the saved file (the watch above).
   */
  async function keepingDirtyState<T>(work: () => Promise<T>): Promise<T> {
    const before = annotationsDirty.value
    const startedOn = pdf.pdfDocument.value
    // The fork's holdModified: while true, annotationStorage.resetModified() leaves the modified state alone.
    const storage = startedOn?.annotationStorage
    const wasHeld = storage?.holdModified ?? false
    if (storage) storage.holdModified = true
    try {
      return await work()
    } finally {
      if (storage) storage.holdModified = wasHeld
      // Staging notes into the storage and taking them out again must not leave it "modified" either.
      // Not when another document is open now (a Save finished and reopened the file while this ran, e.g. the
      // periodic draft build): the flag belongs to the new, clean document and must not be put back.
      if (pdf.pdfDocument.value === startedOn) annotationsDirty.value = before
    }
  }

  /** The open document came from page edits (deleted / pasted pages), not from the file. */
  const pagesEditedDoc = shallowRef<PDFDocumentProxy | null>(null)
  const pagesEdited = computed(() => !!pagesEditedDoc.value && pagesEditedDoc.value === pdf.pdfDocument.value)
  /** Unsaved edits on the pages' content (marks, notes, outline) - the ones only PDF.js's save writes. */
  const contentDirty = computed(() => annotationsDirty.value || notes.dirty.value || outlineEdit.dirty.value)
  const dirty = computed(() => contentDirty.value || pagesEdited.value)
  const canSave = computed(() => !!pdf.pdfDocument.value && !!file.filePath() && dirty.value && !busy.value)
  const canSaveAs = computed(() => !!pdf.pdfDocument.value && !busy.value)

  /** PDF.js's save, with the notes staged in only for it (the notes list stays their source). */
  async function engineSave<T>(doc: PDFDocumentProxy, params: ForkSaveParams): Promise<T> {
    return keepingDirtyState(async () => {
      const unstage = notes.stage(doc)
      try {
        const outline = outlineEdit.buildSaveOutline()
        const save = doc.saveDocument as unknown as ForkSave
        return (await save.call(doc, { ...params, mergeIntoLastUpdate: true, ...(outline ? { outline } : {}) })) as T
      } finally {
        unstage()
      }
    })
  }

  function baseDir(path: string | null): string | undefined {
    if (!path) return undefined
    const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
    return i > 0 ? path.slice(0, i) : undefined
  }

  function suggestedName(): string {
    const name = file.fileName() || 'document.pdf'
    return /\.pdf$/i.test(name) ? name : `${name}.pdf`
  }

  /** Reopen the written bytes where the reader was; the new document starts clean. */
  async function reopen(bytes: Uint8Array) {
    await pdf.open(bytes, pdf.viewState())
  }
  /** Reopen the file from disk where the reader was (a fresh URL: no cached read of the old bytes). */
  async function reopenFromDisk(url: string) {
    const fresh = `${url}${url.includes('?') ? '&' : '?'}kk-saved=${Date.now()}`
    await pdf.open(fresh, pdf.viewState())
  }

  /** The recovery draft's section build in progress: a Save starts after it (both stage the notes into the same storage keys). */
  let draftBuild: Promise<void> = Promise.resolve()

  /** The run under way, or the last one: over when nothing is written any more. */
  let running: Promise<boolean> = Promise.resolve(true)
  async function run(work: () => Promise<boolean>): Promise<boolean> {
    await draftBuild
    if (busy.value) return false
    busy.value = true
    return running = written(work)
  }
  async function written(work: () => Promise<boolean>): Promise<boolean> {
    showToast(t('pdfReader.saveDoc.saving'), { duration: 0 })
    try {
      return await work()
    } catch (err) {
      console.error('[PdfReader] save failed', err)
      showToast(t('pdfReader.saveDoc.failed', { error: err instanceof Error ? err.message : String(err) }))
      return false
    } finally {
      busy.value = false
    }
  }

  /** Save into the open file. No file (a downloaded or embedded document): Save As. True once written. One asked for while it runs joins it. */
  const save = oneSaveAtATime(() => dirty.value, async () => {
    while (busy.value) await running      // (a copy is being written: this one goes after it)
    return saveNow()
  })
  async function saveNow(): Promise<boolean> {
    const doc = pdf.pdfDocument.value
    const path = file.filePath()
    const url = file.url()
    if (!doc) return false
    if (!path || !url) return saveAs()
    if (!dirty.value) return true
    // A file marked read-only: the reader may save a copy instead (after this run ends: one at a time).
    let copyInstead = false
    const saved = await run(async () => {
      // Built anew for each attempt: what changed while the read-only question was open is in it.
      const outcome = await readOnlyPrompt.write(async (clearReadOnly) => {
        const current = pdf.pdfDocument.value
        if (!current) return 'the document was closed'
        // A document built from page edits: the whole file is new.
        if (pagesEdited.value) return writePdfFile(path, await engineSave<Uint8Array>(current, {}), clearReadOnly)
        const build = engineSave<SaveSection>(current, { sectionOnly: true })
        draftBuild = build.then(() => undefined, () => undefined)
        const section = await build
        if (!section.data.length) return null
        return writePdfTail(path, section.start, section.data, section.anchor, section.length, clearReadOnly)
      }, {
        onAsk: dismissToast,
        onResume: () => showToast(t('pdfReader.saveDoc.saving'), { duration: 0 }),
      })
      copyInstead = outcome === 'copy'
      if (outcome !== 'written') return false
      await reopenFromDisk(url)
      showToast(t('pdfReader.saveDoc.saved'))
      return true
    })
    return copyInstead ? saveAs() : saved
  }

  /** Save to a file the reader picks; the tab then shows that file. True once written. */
  async function saveAs(): Promise<boolean> {
    const doc = pdf.pdfDocument.value
    if (!doc) return false
    return run(async () => {
      const path = file.filePath()
      // From the file on disk: only PDF.js's update section (if anything changed) travels.
      const fromDisk = !!path && !pagesEdited.value
      let bytes: Uint8Array | null = null
      const content: SavePdfAsContent = fromDisk
        ? { sourcePath: path!, ...(contentDirty.value ? { tail: toTail(await engineSave<SaveSection>(doc, { sectionOnly: true })) } : {}) }
        : { bytes: (bytes = await engineSave<Uint8Array>(doc, {})) }
      const result = await savePdfAs(content, suggestedName(), baseDir(path))
      if (result.kind === 'cancelled') return dismissToast(), false
      if (result.kind === 'error') throw new Error(result.error)
      if (result.kind === 'unsupported') {
        // No host dialog (dev browser only): the browser's own save needs the whole bytes. The tab keeps its file.
        if (!(await browserSaveAs(bytes ?? (await engineSave<Uint8Array>(doc, {}))))) return dismissToast(), false
        showToast(t('pdfReader.saveDoc.saved'))
        return true
      }
      const newUrl = await file.onSavedAs(result.filePath, result.fileName)
      if (newUrl) await reopenFromDisk(newUrl)
      else await reopen(bytes ?? (await engineSave<Uint8Array>(doc, {})))
      showToast(t('pdfReader.saveDoc.saved'))
      return true
    })
  }

  /** The unsaved content's update section for the recovery draft (usePdfDraft); null when there is none to build now. */
  async function draftSection(): Promise<SaveSection | null> {
    const doc = pdf.pdfDocument.value
    if (!doc || !file.filePath() || pagesEdited.value || !contentDirty.value || busy.value) return null
    try {
      const section = await engineSave<SaveSection>(doc, { sectionOnly: true })
      // A Save that finished meanwhile reopened the file: this section holds edits that are already saved.
      return pdf.pdfDocument.value === doc && contentDirty.value ? section : null
    } catch {
      return null
    }
  }

  /**
   * A recovered draft applied to the file on disk as a NEW file the reader picks (Save As); the
   * original is never written. The host refuses it when the file is no longer the one the draft was
   * made from. True once the copy was written (the tab then shows it).
   */
  async function saveRecoveredCopy(draft: PdfDraft): Promise<boolean> {
    return run(async () => {
      const path = file.filePath()
      if (!path) throw new Error('no file')
      const base = suggestedName().replace(/\.pdf$/i, '')
      const result = await savePdfAs({ sourcePath: path, tail: draftAsTail(draft) }, `${base} (${t('pdfReader.draft.suffix')}).pdf`, baseDir(path))
      if (result.kind === 'cancelled') return dismissToast(), false
      // The host checks the file is still the one the draft was made from: a changed file is refused, nothing written.
      if (result.kind === 'error') throw new Error(/changed on disk/i.test(result.error) ? t('pdfReader.draft.changed') : result.error)
      if (result.kind === 'unsupported') throw new Error('unsupported')
      const newUrl = await file.onSavedAs(result.filePath, result.fileName)
      if (newUrl) await reopenFromDisk(newUrl)
      showToast(t('pdfReader.saveDoc.saved'))
      return true
    })
  }

  /** The update section as Save As's tail; an empty section (nothing new) = a plain copy. */
  function toTail(section: SaveSection) {
    return section.data.length ? { offset: section.start, data: section.data, anchor: section.anchor, length: section.length } : undefined
  }

  async function browserSaveAs(bytes: Uint8Array): Promise<boolean> {
    const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
    const picker = (hostWindow as unknown as { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker
    if (picker) {
      let handle: FileSystemFileHandle
      try {
        handle = await picker.call(hostWindow, { suggestedName: suggestedName(), types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }] })
      } catch {
        return false // cancelled
      }
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      return true
    }
    const url = URL.createObjectURL(blob)
    const a = hostWindow.document.createElement('a')
    a.href = url
    a.download = suggestedName()
    hostWindow.document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return true
  }

  /**
   * Run PDF.js's page editor on the open document with what its save would write: the notes
   * staged into annotationStorage (marks are there already) and the edited outline - so a
   * document built from its pages keeps them. The file's bytes are never read whole.
   */
  async function withEditsStaged<T>(doc: PDFDocumentProxy, work: (options: { outline?: EditedOutlineItem[] | null }) => Promise<T>): Promise<T> {
    return keepingDirtyState(async () => {
      const unstage = notes.stage(doc)
      try {
        const outline = outlineEdit.buildSaveOutline()
        return await work(outline ? { outline } : {})
      } finally {
        unstage()
      }
    })
  }
  /** Show a document built by page edits where the reader was; `edited` = it differs from the file. */
  async function showEditedPages(bytes: Uint8Array, edited = true, keep = pdf.viewState()) {
    await pdf.open(bytes, keep)
    pagesEditedDoc.value = edited ? pdf.pdfDocument.value : null
  }

  return { dirty, contentDirty, busy, canSave, canSaveAs, save, saveAs, withEditsStaged, showEditedPages, draftSection, saveRecoveredCopy, readOnlyPrompt }
}

export type PdfSave = ReturnType<typeof usePdfSave>
