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
  const busy = shallowRef(false)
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
    const wasHeld = storage?.holdModified ?? false, hash = storage?.serializable.hash
    if (storage) storage.holdModified = true
    try {
      return await work()
    } finally {
      if (storage) storage.holdModified = wasHeld
      // Staging notes into the storage and taking them out again must not leave it "modified" either; a mark made meanwhile does.
      // Not when another document is open now (a Save finished and reopened the file while this ran, e.g. the
      // periodic draft build): the flag belongs to the new, clean document and must not be put back.
      if (pdf.pdfDocument.value === startedOn && !before) {
        const isChanged = storage?.serializable.hash !== hash
        if (!isChanged) storage?.resetModified()      // (it tells of the next mark then)
        annotationsDirty.value = isChanged
      }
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
  /** The document that takes the shown one's place now is the same, saved. */
  let isShowingSaved = false
  /** Which pages the document shown has: the same number after a save of it, another for any other document. */
  const pagesId = shallowRef(0)
  watch(pdf.pdfDocument, () => { if (!isShowingSaved) pagesId.value++ }, { flush: 'sync' })
  /**
   * After a write: the file opened again from the disk, its new document clean, unless something was made since `was`: then the document shown stays,
   * unsaved. `source`: the file's address, or its bytes.
   */
  async function showSaved(was: ReturnType<typeof contentNow>, section: SaveSection | null, held: Uint8Array | null, source: string | Uint8Array): Promise<void> {
    const url = typeof source === 'string' ? `${source}${source.includes('?') ? '&' : '?'}kk-saved=${Date.now()}` : null      // (a fresh address: no cached read of the old bytes)
    isShowingSaved = true
    try {
      if (isStill(was) && await pdf.open(url ?? source, pdf.viewState(), false, () => isStill(was))) return
    } finally { isShowingSaved = false }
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
   * endDrawing). Unsaved like any other.
   */
  const isMarkUnfinished = shallowRef(false)
  const viewerElement = () => (pdf.viewer.value as unknown as { container: HTMLElement } | null)?.container
  const isDrawing = () => (pdf.viewer.value?.annotationEditorMode as unknown as number) === AnnotationEditorType.INK
  function lookAtMark(event: Event) {
    const typing = pdf.editManagers.getUiManager()?.getActive()
    if (typing?.isInEditMode?.()) {
      if (event.type === 'input') isMarkUnfinished.value = !typing.isEmpty() || !!pdf.pdfDocument.value?.annotationStorage.has(typing.id)
    } else if (!isDrawing()) isMarkUnfinished.value = false
    else if (event.type === 'pointerup' && (event.target as Element | null)?.closest?.('.annotationEditorLayer')) isMarkUnfinished.value = true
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
  const canSave = computed(() => !!pdf.pdfDocument.value && !!file.filePath() && dirty.value && !busy.value)
  const canSaveAs = computed(() => !!pdf.pdfDocument.value && !busy.value)

  /** PDF.js's save, with the notes staged in only for it (the notes list stays their source). */
  async function engineSave<T>(doc: PDFDocumentProxy, params: ForkSaveParams): Promise<T> {
    const storage = doc.annotationStorage, wasHeld = storage.holdModified ?? false, before = annotationsDirty.value
    storage.holdModified = true
    try {
      // PDF.js takes what there is in the call itself: the notes are out of its storage again before anything else is made, and a mark made while it
      // works tells of itself as any
      const unstage = notes.stage(doc)
      let saved: Promise<unknown>
      try {
        const outline = outlineEdit.buildSaveOutline()
        const save = doc.saveDocument as unknown as ForkSave
        saved = save.call(doc, { ...params, mergeIntoLastUpdate: true, ...(outline ? { outline } : {}) } as ForkSaveParams)
      } finally {
        unstage()
        if (!before) {
          storage.holdModified = wasHeld
          storage.resetModified()
          storage.holdModified = true
        }
        annotationsDirty.value = before
      }
      return (await saved) as T
    } finally {
      storage.holdModified = wasHeld
    }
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

  /** Reopen the file from disk where the reader was (a fresh URL: no cached read of the old bytes). */
  async function reopenFromDisk(url: string) {
    const fresh = `${url}${url.includes('?') ? '&' : '?'}kk-saved=${Date.now()}`
    await pdf.open(fresh, pdf.viewState())
  }

  /** The recovery draft's section build in progress: a Save starts after it (both stage the notes into the same storage keys). */
  let draftBuild: Promise<void> = Promise.resolve()

  /** The run under way, or the last one: over when nothing is written any more. */
  let running: Promise<boolean> = Promise.resolve(true)
  /** No save, nor Save As, runs. */
  async function whenIdle(): Promise<void> { while (busy.value) await running }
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
  const saveInTurn = oneSaveAtATime(() => dirty.value, async () => {
    await whenIdle()      // (a copy is being written: this one goes after it)
    return saveNow()
  })
  function save(): Promise<boolean> {
    finishEditing()
    return saveInTurn()
  }
  async function saveNow(): Promise<boolean> {
    const doc = pdf.pdfDocument.value
    const path = file.filePath()
    const url = file.url()
    if (!doc) return false
    if (!path || !url) return saveAs()
    if (!dirty.value) return true
    // A file marked read-only: the reader may save a copy instead (after this run ends: one at a time).
    let copyInstead = false
    let was = contentNow(), written: SaveSection | null = null, held: Uint8Array | null = null
    const saved = await run(async () => {
      // Built anew for each attempt: what changed while the read-only question was open is in it.
      const outcome = await readOnlyPrompt.write(async (clearReadOnly) => {
        const current = pdf.pdfDocument.value
        if (!current) return 'the document was closed'
        endDrawing()      // (what is drawn by now is saved)
        was = contentNow()
        // A document built from page edits: the whole file is new.
        if (pagesEdited.value) return writePdfFile(path, await engineSave<Uint8Array>(current, {}), clearReadOnly)
        const build = engineSave<SaveSection>(current, { sectionOnly: true })
        draftBuild = build.then(() => undefined, () => undefined)
        const section = written = ofFile(await build)
        if (!section.data.length) return null
        held = await heldBefore(current, section)
        return writePdfTail(path, section.start, section.data, section.anchor, section.length, clearReadOnly)
      }, {
        onAsk: dismissToast,
        onResume: () => showToast(t('pdfReader.saveDoc.saving'), { duration: 0 }),
      })
      copyInstead = outcome === 'copy'
      if (outcome !== 'written') return false
      await showSaved(was, written, held, url)
      showToast(t('pdfReader.saveDoc.saved'))
      return true
    })
    return copyInstead ? saveAs() : saved
  }

  /** Save to a file the reader picks; the tab then shows that file. True once written. */
  async function saveAs(): Promise<boolean> {
    const doc = pdf.pdfDocument.value
    if (!doc) return false
    finishEditing()
    return run(async () => {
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
      const newUrl = await file.onSavedAs(result.filePath, result.fileName)
      await showSaved(was, section, held, newUrl ?? bytes ?? (await engineSave<Uint8Array>(doc, {})))
      showToast(t('pdfReader.saveDoc.saved'))
      return true
    })
  }

  /** The unsaved content's update section for the recovery draft (usePdfDraft); null when there is none to build now. */
  async function draftSection(): Promise<SaveSection | null> {
    const doc = pdf.pdfDocument.value
    if (!doc || !file.filePath() || pagesEdited.value || !contentDirty.value || busy.value) return null
    try {
      const section = ofFile(await engineSave<SaveSection>(doc, { sectionOnly: true }))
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
  /**
   * Shows a document built from the one shown (page edits) where the reader was, `keep`: unsaved, it is in no file yet. It takes the place of all that
   * is shown: something made while it was built, or while it was opened, is not in it, and it is built again (`build`), after what is still being made.
   */
  async function showEditedPages(build: () => Promise<Uint8Array>, keep: () => ReturnType<typeof pdf.viewState> = pdf.viewState) {
    const doc = pdf.pdfDocument.value
    for (;;) {
      while (isMaking() && !isGone) await new Promise((resolve) => setTimeout(resolve, 50))
      endDrawing()
      const was = contentNow()
      const bytes = await build()
      if (isGone || pdf.pdfDocument.value !== doc) return false      // another file is shown now, or none
      if (isStill(was) && await pdf.open(bytes, keep(), false, () => isStill(was))) break
    }
    pagesEditedDoc.value = pdf.pdfDocument.value
    return true
  }
  /** The file as it is on the disk, in place of a document with nothing unsaved but its pages' edits; false: something was made meanwhile, it stays. */
  async function showFileAgain(url: string): Promise<boolean> {
    const was = contentNow()
    return isStill(was) && !contentDirty.value && pdf.open(`${url}${url.includes('?') ? '&' : '?'}kk-undo=${Date.now()}`, pdf.viewState(), false, () => isStill(was))
  }

  return { dirty, contentDirty, keptOpen, busy, canSave, canSaveAs, save, saveAs, finishEditing, withEditsStaged, showEditedPages, showFileAgain, whenIdle, isShowingSaved: () => isShowingSaved, pagesId, draftSection, saveRecoveredCopy, readOnlyPrompt }
}

export type PdfSave = ReturnType<typeof usePdfSave>
