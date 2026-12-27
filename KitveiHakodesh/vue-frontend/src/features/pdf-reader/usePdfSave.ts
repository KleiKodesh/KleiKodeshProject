import type { EditedOutlineItem } from './usePdfOutlineEdit'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { AnnotationEditorType, type PDFDocumentProxy } from 'pdfjs-dist'
import { t } from '@/i18n'
import { showToast, dismissToast } from '@/composables/useToast'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { savePdfAs, writePdfFile, writePdfTail, type SavePdfAsContent } from '@/webview-host/bridge'
import { draftAsTail, type PdfDraft } from './pdfDraft'
import { usePdfReadOnlyPrompt } from './usePdfReadOnlyPrompt'
import { GivenUp, inTurns } from '@/utils/inTurn'
import { readingAll } from './pdfRangeTransport'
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
 *
 * What was made since the save began (a mark, a note, a contents entry, one still being made) is not in it: the document
 * then stays as it is shown, and unsaved, and the next save writes its section again, in place of this one (VS Code: textFileEditorModel.ts
 * handleSaveSuccess, a save clears `dirty` only when `versionId` is still the one it wrote).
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
  notes: Pick<PdfNotes, 'dirty' | 'stage' | 'box' | 'finishBox' | 'unsavedText'>,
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
  /**
   * Whatever builds from the document, writes its file or puts another in its place, one at a time: a save, Save As, a page edit, the organizer's write, the recovery
   * draft's build. PDF.js's worker numbers the new objects of a build with one counter for the document, which the first build to end sets back
   * (pdf.worker.mjs saveDocument, resetNewTemporaryRef): two at once would give one number to two objects.
   */
  const { inTurn, giveUp: dropWork, busy } = inTurns()
  /** The host's writing of the file, or the last one. */
  let writing: Promise<unknown> = Promise.resolve()
  /** The document is given up, with what is asked for on it: what waits is dropped, and what runs ends without writing. Over when nothing is written any more. */
  async function giveUp(): Promise<void> {
    dropWork()
    await writing
  }
  /** `work` writes the file, unless the document was given up by then. */
  async function writeFile<T>(isGivenUp: () => boolean, work: () => Promise<T>): Promise<T> {
    if (isGivenUp()) throw new GivenUp()
    const mine = work()
    writing = mine.catch(() => {})
    return mine
  }
  /** One more each time the file is written with pages that may be others, from the start of the write: what counts on its pages as they were looks here. */
  const pagesWritten = shallowRef(0)
  /** The whole file anew. An error's message, or null: written. */
  const writeWhole = (isGivenUp: () => boolean, path: string, bytes: Uint8Array, clearReadOnly: boolean) =>
    writeFile(isGivenUp, () => { pagesWritten.value++; return writePdfFile(path, bytes, clearReadOnly) })
  const readOnlyPrompt = usePdfReadOnlyPrompt()
  /** The view was closed. */
  let isGone = false
  onScopeDispose(() => { isGone = true })

  /**
   * The document shown stayed after its file was written (something was made meanwhile): how long the file is now, and what it held where the section was
   * written, `was`. The file has what is undone here since, so the document is unsaved till it is written again.
   */
  const keptOpen = shallowRef<{ doc: PDFDocumentProxy; length: number; start: number; anchor: Uint8Array; was: Uint8Array | null } | null>(null)

  watch(pdf.pdfDocument, (doc) => {
    annotationsDirty.value = false
    keptOpen.value = null
    if (!doc) return
    const storage = doc.annotationStorage
    const prevSet = storage.onSetModified
    const prevReset = storage.onResetModified
    storage.onSetModified = () => { annotationsDirty.value = true; prevSet?.() }
    storage.onResetModified = () => { annotationsDirty.value = false; prevReset?.() }
  }, { immediate: true })

  /**
   * One build by PDF.js (its saveDocument or extractPages, called in `build`), in its turn. The notes are staged only for the call itself, which takes what there is
   * in the storage at once: they are out again before anything else is made. PDF.js counts everything as saved when a build ENDS, whether or not anything was written
   * (annotationStorage.resetModified): the fork's holdModified keeps it from that. Only a document opened again from the file written is clean (the watch above).
   */
  const built = <T>(doc: PDFDocumentProxy, build: (outline: EditedOutlineItem[] | null) => Promise<T>, others: PDFDocumentProxy[] = []): Promise<T> =>
    readingAll([doc, ...others], () => buildNow(doc, build))
  async function buildNow<T>(doc: PDFDocumentProxy, build: (outline: EditedOutlineItem[] | null) => Promise<T>): Promise<T> {
    const storage = doc.annotationStorage, wasDirty = annotationsDirty.value
    storage.holdModified = true
    try {
      const unstage = notes.stage(doc)
      let building: Promise<T>
      try {
        building = build(outlineEdit.buildSaveOutline())
      } finally {
        unstage()
        if (!wasDirty) {
          // (the staging told of a change: the next mark made must tell of itself)
          storage.holdModified = false
          storage.resetModified()
          storage.holdModified = true
        }
        annotationsDirty.value = wasDirty
      }
      return await building
    } finally {
      storage.holdModified = false
    }
  }

  const keptNow = () => (keptOpen.value && keptOpen.value.doc === pdf.pdfDocument.value ? keptOpen.value : null)
  const isKeptOpen = computed(() => !!keptNow())
  /** The section as the file on the disk takes it. */
  function ofFile(section: SaveSection): SaveSection {
    const kept = keptNow()
    if (!kept) return section
    // everything undone: the file gets back what it held there
    if (!section.data.length) {
      if (!kept.was) throw new Error('what the file held is not known')
      return { start: kept.start, data: kept.was, length: kept.length, anchor: kept.anchor }
    }
    return { ...section, length: kept.length }
  }

  /** What the file holds where the section goes, read before it is written. */
  async function heldBefore(doc: PDFDocumentProxy, section: SaveSection): Promise<Uint8Array | null> {
    const kept = keptNow()
    if (kept) return kept.was
    if (section.start >= section.length) return new Uint8Array([10])      // (nothing: a line's end after the file's own does no harm)
    try {
      return pdf.rangeTransport.value ? await pdf.rangeTransport.value.readRange(section.start, section.length) : (await doc.getData()).slice(section.start)
    } catch (error) {
      console.error('[PdfReader] what the file held before the save could not be read', error)
      return null
    }
  }
  /**
   * Each page of the document shown by a number of its own, in order. It stays the page's through a save and through page edits: what was asked for by the pages as they
   * were (a page edit that waits its turn, the organizer's list, an OCR's results) finds them by it. VS Code has one model that all editors of a file share
   * (textFileEditorModelManager.ts doResolve); here each has a list of its own of the same pages.
   */
  const pageIds = shallowRef<readonly number[]>([])
  let lastPageId = 0
  const newPageId = () => ++lastPageId
  /** The pages of the document that takes the shown one's place in this very moment, when they are known ones. */
  let nextPageIds: readonly number[] | null = null
  watch(pdf.pdfDocument, (doc) => {
    pageIds.value = !doc ? [] : nextPageIds?.length === doc.numPages ? nextPageIds : Array.from({ length: doc.numPages }, newPageId)
    nextPageIds = null
  }, { flush: 'sync', immediate: true })
  /** `source` in place of the document shown, its pages being `ids`, as long as that one is `was` still and is not given up. 'superseded': another opening took over meanwhile. */
  async function openInPlace(isGivenUp: () => boolean, source: string | Uint8Array, was: ReturnType<typeof contentNow>, ids: readonly number[], keep = pdf.viewState()) {
    let isTaken = false
    const outcome = await pdf.open(source, keep, false, () => {
      if (isGivenUp() || !isStill(was)) return false
      isTaken = true
      nextPageIds = ids      // (usePdfScroller.ts open puts the document in place right after it asked)
      return true
    })
    return outcome === 'shown' && !isTaken ? 'superseded' : outcome
  }
  /**
   * After a write: the file opened again from the disk, its new document clean, unless something was made since `was`, or it cannot be read just now: then the document shown stays,
   * unsaved. `source`: the file's address, or its bytes.
   */
  async function showSaved(isGivenUp: () => boolean, was: ReturnType<typeof contentNow>, section: SaveSection | null, held: Uint8Array | null, source: string | Uint8Array): Promise<void> {
    const url = typeof source === 'string' ? `${source}${source.includes('?') ? '&' : '?'}kk-saved=${Date.now()}` : null      // (a fresh address: no cached read of the old bytes)
    if (isGivenUp()) return      // (the file is opened again by what gave it up)
    if (isStill(was) && /shown|superseded/.test(await openInPlace(isGivenUp, url ?? source, was, pageIds.value))) return
    if (!was.doc || pdf.pdfDocument.value !== was.doc) return
    if (url) pdf.rangeTransport.value?.readFrom(url)
    if (section?.data.length) keptOpen.value = { doc: was.doc, length: section.start + section.data.length, start: section.start, anchor: section.anchor, was: held }
  }

  /** The document's unsaved content at one moment. */
  const contentNow = () => {
    const doc = pdf.pdfDocument.value
    return { doc, content: doc && [doc.annotationStorage.serializable.hash, notes.unsavedText(), JSON.stringify(outlineEdit.buildSaveOutline())].join('\n') }
  }
  /** Something is being made: a note's box is open, a text is typed, a line is drawn. */
  function isMaking(): boolean {
    return !!notes.box.value || !!pdf.editManagers.getUiManager()?.getActive()?.isInEditMode?.()
      || !!(pdf.viewer.value as unknown as { container: HTMLElement } | null)?.container.querySelector('.annotationEditorLayer.drawing')
  }
  /** Nothing was made since `was`, and nothing is being made now. */
  function isStill(was: ReturnType<typeof contentNow>): boolean {
    if (pdf.pdfDocument.value !== was.doc || isMaking()) return false
    endDrawing()
    return contentNow().content === was.content
  }
  /**
   * A text typed on the page, or lines drawn, that is no mark yet: PDF.js tells its storage of it only when it is ended (freetext.js commit, draw.js
   * endDrawing). Unsaved like any other. `drawn` follows the lines' path; undone, it is empty (draw.js _endDraw, removeLastElement).
   */
  const isMarkUnfinished = shallowRef(false)
  let drawn: MutationObserver | undefined
  onScopeDispose(() => drawn?.disconnect())
  const viewerElement = () => (pdf.viewer.value as unknown as { container: HTMLElement } | null)?.container
  const isDrawing = () => (pdf.viewer.value?.annotationEditorMode as unknown as number) === AnnotationEditorType.INK
  function lookAtMark(event: Event) {
    const typing = pdf.editManagers.getUiManager()?.getActive()
    if (typing?.isInEditMode?.()) {
      if (event.type === 'input') isMarkUnfinished.value = !typing.isEmpty() || !!pdf.pdfDocument.value?.annotationStorage.has(typing.id)
    } else if (!isDrawing()) isMarkUnfinished.value = false
    else if (event.type === 'pointerup') {
      const page = (event.target as Element | null)?.closest?.('.annotationEditorLayer') && (event.target as Element).closest('.page')
      if (!page) return
      isMarkUnfinished.value = true
      drawn?.disconnect()
      const lines = [...page.querySelectorAll('svg.draw path')].at(-1)
      if (!lines) return
      drawn = new hostWindow.MutationObserver(() => { if (isDrawing()) isMarkUnfinished.value = !!lines.getAttribute('d') })
      drawn.observe(lines, { attributes: true })
    }
  }
  useEventListener(viewerElement, ['input', 'pointerup'], lookAtMark)
  useEventListener(viewerElement, ['keydown', 'focusout'], (event: Event) => hostWindow.setTimeout(() => lookAtMark(event)))      // (after PDF.js ended it)
  watch(pdf.pdfDocument, () => { isMarkUnfinished.value = false })
  /** What is being typed or drawn goes in, as before PDF.js's own save (app.js _downloadOrSave: endCurrentEditing). */
  function finishEditing() {
    notes.finishBox()
    pdf.editManagers.getUiManager()?.endCurrentEditing()
    isMarkUnfinished.value = false
  }
  /** Lines drawn and not made a mark yet become one (PDF.js keeps them apart till the pen is put down). */
  function endDrawing() {
    if (isDrawing()) pdf.editManagers.getUiManager()?.unselectAll()
  }

  /** The open document came from page edits (deleted / pasted pages), not from the file. */
  const pagesEditedDoc = shallowRef<PDFDocumentProxy | null>(null)
  const pagesEdited = computed(() => !!pagesEditedDoc.value && pagesEditedDoc.value === pdf.pdfDocument.value)
  /** Unsaved edits on the pages' content (marks, notes, outline) - the ones only PDF.js's save writes. */
  const contentDirty = computed(() => annotationsDirty.value || isMarkUnfinished.value || notes.dirty.value || outlineEdit.dirty.value || isKeptOpen.value)
  const dirty = computed(() => contentDirty.value || pagesEdited.value)
  const canSave = computed(() => !!pdf.pdfDocument.value && !!file.filePath() && dirty.value)

  /** PDF.js's save. */
  const engineSave = <T>(doc: PDFDocumentProxy, params: ForkSaveParams): Promise<T> => built(doc, (outline) =>
    (doc.saveDocument as unknown as ForkSave).call(doc, { ...params, mergeIntoLastUpdate: true, ...(outline ? { outline } : {}) } as ForkSaveParams) as Promise<T>)

  /** PDF.js's page editor on the document, for assemblePdf. */
  const extractPages = (doc: PDFDocumentProxy) => (infos: Parameters<PDFDocumentProxy['extractPages']>[0]) =>
    built(doc, (outline) => doc.extractPages(infos, undefined, outline ? { outline } : {}),
      infos.flatMap(({ document }) => document && !ArrayBuffer.isView(document) ? [document as unknown as PDFDocumentProxy] : []))

  function baseDir(path: string | null): string | undefined {
    if (!path) return undefined
    const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
    return i > 0 ? path.slice(0, i) : undefined
  }

  function suggestedName(): string {
    const name = file.fileName() || 'document.pdf'
    return /\.pdf$/i.test(name) ? name : `${name}.pdf`
  }

  /** Reopen the file from disk where the reader was (a fresh URL: no cached read of the old bytes). */
  async function reopenFromDisk(url: string) {
    const fresh = `${url}${url.includes('?') ? '&' : '?'}kk-saved=${Date.now()}`
    await pdf.open(fresh, pdf.viewState())
  }

  /** A save's turn: told of while it waits and runs, and a failure. */
  async function saving(work: (isGivenUp: () => boolean) => Promise<boolean>): Promise<boolean> {
    showToast(t('pdfReader.saveDoc.saving'), { duration: 0 })
    try {
      return await inTurn(async (isGivenUp) => isGone ? false : work(isGivenUp))
    } catch (err) {
      if (err instanceof GivenUp) return dismissToast(), false
      console.error('[PdfReader] save failed', err)
      showToast(t('pdfReader.saveDoc.failed', { error: err instanceof Error ? err.message : String(err) }))
      return false
    }
  }

  /** Save into the open file. No file (a downloaded or embedded document): Save As. True once written. One asked for while it runs joins it. */
  const saveOnce = oneSaveAtATime(() => dirty.value, () => saving(saveNow))
  function save(): Promise<boolean> {
    finishEditing()
    return saveOnce()
  }
  async function saveNow(isGivenUp: () => boolean): Promise<boolean> {
    const doc = pdf.pdfDocument.value
    const path = file.filePath()
    const url = file.url()
    if (!doc) return dismissToast(), false
    if (!path || !url) return saveAsNow(isGivenUp)
    if (!dirty.value) return dismissToast(), true      // (what waited before it took care of it)
    let was = contentNow(), written: SaveSection | null = null, held: Uint8Array | null = null
    // Built anew for each attempt: what changed while the read-only question was open is in it.
    const outcome = await readOnlyPrompt.write(async (clearReadOnly) => {
      const current = pdf.pdfDocument.value
      if (!current) return 'the document was closed'
      endDrawing()      // (what is drawn by now is saved)
      was = contentNow()
      // A document built from page edits: the whole file is new.
      if (pagesEdited.value) {
        const bytes = await engineSave<Uint8Array>(current, {})
        return writeWhole(isGivenUp, path, bytes, clearReadOnly)
      }
      const section = written = ofFile(await engineSave<SaveSection>(current, { sectionOnly: true }))
      if (!section.data.length) return null
      held = await heldBefore(current, section)
      return writeFile(isGivenUp, () => writePdfTail(path, section.start, section.data, section.anchor, section.length, clearReadOnly))
    }, {
      onAsk: dismissToast,
      onResume: () => showToast(t('pdfReader.saveDoc.saving'), { duration: 0 }),
    })
    if (outcome === 'copy') return saveAsNow(isGivenUp)
    if (outcome !== 'written') return false
    await showSaved(isGivenUp, was, written, held, url)
    showToast(t('pdfReader.saveDoc.saved'))
    return true
  }

  /** Save to a file the reader picks; the tab then shows that file. True once written. */
  async function saveAs(): Promise<boolean> {
    if (!pdf.pdfDocument.value) return false
    finishEditing()
    return saving(saveAsNow)
  }
  async function saveAsNow(isGivenUp: () => boolean): Promise<boolean> {
    const doc = pdf.pdfDocument.value
    if (!doc) return dismissToast(), false
    const path = file.filePath()
    // From the file on disk: only PDF.js's update section (if anything changed) travels.
    const fromDisk = !!path && !pagesEdited.value
    endDrawing()
    const was = contentNow()
    let bytes: Uint8Array | null = null
    const section = fromDisk && contentDirty.value ? ofFile(await engineSave<SaveSection>(doc, { sectionOnly: true })) : null
    const held = section?.data.length ? await heldBefore(doc, section) : null
    const content: SavePdfAsContent = fromDisk
      ? { sourcePath: path!, ...(section ? { tail: toTail(section) } : {}) }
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
    if (!fromDisk) pagesWritten.value++
    const newUrl = await file.onSavedAs(result.filePath, result.fileName)
    await showSaved(isGivenUp, was, section, held, newUrl ?? bytes ?? (await engineSave<Uint8Array>(doc, {})))
    showToast(t('pdfReader.saveDoc.saved'))
    return true
  }

  /** The unsaved content's update section for the recovery draft (usePdfDraft); null when there is none to build now: it gives way to all other work (`busy`). */
  async function draftSection(): Promise<SaveSection | null> {
    const doc = pdf.pdfDocument.value
    if (!doc || !file.filePath() || pagesEdited.value || !contentDirty.value || busy.value) return null
    try {
      const section = await inTurn(async () => ofFile(await engineSave<SaveSection>(doc, { sectionOnly: true })))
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
    return saving(async () => {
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
   * Shows a document built from the one shown (page edits) where the reader was, `keep`: unsaved, it is in no file yet. It takes the place of all that
   * is shown: something made while it was built, or while it was opened, is not in it, and it is built again (`build`), after what is still being made.
   * `ids`: its pages.
   */
  async function showEditedPages(isGivenUp: () => boolean, ids: readonly number[], build: () => Promise<Uint8Array>, keep: () => ReturnType<typeof pdf.viewState> = pdf.viewState) {
    const doc = pdf.pdfDocument.value
    const isOver = () => isGone || isGivenUp() || pdf.pdfDocument.value !== doc      // (another file is shown now, or none)
    for (;;) {
      while (isMaking() && !isOver()) await new Promise((resolve) => setTimeout(resolve, 50))      // (a save asked for meanwhile ends it: finishEditing)
      if (isOver()) return false
      endDrawing()
      const was = contentNow()
      const bytes = await build()
      if (isOver()) return false
      if (!isStill(was)) continue
      const outcome = await openInPlace(isGivenUp, bytes, was, ids, keep())
      if (outcome === 'superseded') return false
      if (outcome === 'failed') throw new Error('the pages that were built cannot be opened')
      if (outcome === 'shown') break
    }
    pagesEditedDoc.value = pdf.pdfDocument.value
    return true
  }
  /** The file as it is on the disk, in place of a document with nothing unsaved but its pages' edits; false: something was made meanwhile, it stays. */
  async function showFileAgain(isGivenUp: () => boolean, url: string, ids: readonly number[]): Promise<boolean> {
    const was = contentNow()
    return isStill(was) && !contentDirty.value
      && await openInPlace(isGivenUp, `${url}${url.includes('?') ? '&' : '?'}kk-undo=${Date.now()}`, was, ids) === 'shown'
  }

  return { dirty, contentDirty, keptOpen, busy, canSave, save, saveAs, finishEditing, inTurn, giveUp, writeWhole, pagesWritten: pagesWritten as Readonly<typeof pagesWritten>, extractPages, showEditedPages, showFileAgain, pageIds, newPageId, draftSection, saveRecoveredCopy, readOnlyPrompt }
}

export type PdfSave = ReturnType<typeof usePdfSave>
