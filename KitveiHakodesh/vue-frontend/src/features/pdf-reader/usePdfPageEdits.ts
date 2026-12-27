import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { t } from '@/i18n'
import { showToast } from '@/composables/useToast'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { savePdfAs } from '@/webview-host/bridge'
import { PRIMARY_SOURCE, assemblePdf, openPdfSource, type OrganizerPage, type OrganizerSource } from '@/features/pdf-organizer/pdfPageAssembly'
import { baseName, pdfBlob, saveBlobAs, saveImagesAs } from '@/features/pdf-organizer/organizerFiles'
import { pageImage } from '@/features/pdf-organizer/pageImages'
import type { PdfScroller } from './usePdfScroller'
import { addOcrTextLayer, type OcrPageText } from './pdfOcrTextLayer'
import type { PdfSave } from './usePdfSave'

/**
 * Page selection and the "Manage" menu of the thumbnails panel - the old PDF viewer's views
 * manager (PDFThumbnailViewer with enableSplitMerge): select pages, then copy / cut / delete
 * them or export them to a new file. Copy and cut enter paste mode (paste buttons between the
 * thumbnails); delete and cut show an undo bar, as do copies (whose undo leaves paste mode).
 *
 * Where PDF.js edits a page map and writes it on save, here each edit builds the new document
 * at once with the organizer's engine (assemblePdf: PDF.js's extractPages) and the view shows
 * it; the document is then dirty and Save writes it (usePdfSave).
 *
 * Nothing holds the file's bytes: each build copies only the pages it needs from the open
 * document (unsaved marks, notes and outline included) and from a small side document of the
 * pages taken away (cut / copied / deleted pages, built once from those pages only and kept in
 * the PDF.js worker). Undo rebuilds from the open document and those pages; an undo back to
 * the file as it was reopens the file itself.
 */
export type PageEditStatus = 'copy' | 'cut' | 'delete'

export function usePdfPageEdits(
  pdf: PdfScroller,
  saving: PdfSave,
  file: { fileName: () => string | null; filePath: () => string | null; url: () => string | null },
) {
  const hostWindow = useHostWindow()
  /** Selected page numbers (1-based). */
  const selected = ref(new Set<number>())
  /** Copied / cut pages: a side document of just those pages (in the open document's worker). */
  const clipboard = shallowRef<{ doc: PDFDocumentProxy; count: number } | null>(null)
  /** The undo bar ("N pages deleted"), or null for the selection status. */
  const undoBar = shallowRef<{ kind: PageEditStatus; count: number } | null>(null)
  /**
   * What the undo of a delete / cut brings back: the removed pages (a side document, in order)
   * and the positions they had; `edited` = the document differed from the file before.
   */
  let undoState: { removed: PDFDocumentProxy; positions: number[]; edited: boolean } | null = null
  let isCut = false
  const busy = shallowRef(false)

  const pageCount = computed(() => pdf.pdfDocument.value?.numPages ?? 0)
  const pasteMode = computed(() => !!clipboard.value)
  const size = computed(() => selected.value.size)
  /** Never every page: a PDF keeps at least one. */
  const canDelete = computed(() => size.value > 0 && size.value < pageCount.value)
  const allSelected = computed(() => pageCount.value > 0 && size.value >= pageCount.value)
  const someSelected = computed(() => size.value > 0 && size.value < pageCount.value)

  // A new document (an edit, another file): page numbers mean other pages. Not after a save of this one, whose pages are the same.
  watch(pdf.pdfDocument, () => { if (!saving.isShowingSaved()) selected.value = new Set() }, { flush: 'sync' })
  // Another file in this view: nothing to paste or undo from the old one.
  watch(file.url, () => {
    setClipboard(null)
    setUndo(null)
    undoBar.value = null
    isCut = false
  })

  /** Side documents are closed when nothing refers to them any more. */
  function closeIfUnused(doc: PDFDocumentProxy | null | undefined) {
    if (doc && doc !== clipboard.value?.doc && doc !== undoState?.removed) void doc.loadingTask.destroy()
  }
  function setClipboard(next: { doc: PDFDocumentProxy; count: number } | null) {
    const old = clipboard.value?.doc
    clipboard.value = next
    closeIfUnused(old)
  }
  function setUndo(next: typeof undoState) {
    const old = undoState?.removed
    undoState = next
    closeIfUnused(old)
  }

  function clearSelection() {
    selected.value = new Set()
  }
  // Closing the viewer frees the side documents (copied pages, pages kept for undo): they live in
  // the shared PDF.js worker, which outlives this view.
  let isGone = false
  onBeforeUnmount(() => {
    isGone = true
    setClipboard(null)
    setUndo(null)
  })
  function dismissUndo() {
    setClipboard(null)
    setUndo(null)
    isCut = false
    undoBar.value = null
  }
  function selectPage(pageNumber: number, checked: boolean) {
    if (undoBar.value) dismissUndo()
    const set = new Set(selected.value)
    if (checked) set.add(pageNumber)
    else set.delete(pageNumber)
    selected.value = set
  }
  function toggleSelectAll(checked: boolean) {
    if (!pageCount.value) return
    if (checked) {
      if (undoBar.value) dismissUndo()
      selected.value = new Set(Array.from({ length: pageCount.value }, (_, i) => i + 1))
    } else clearSelection()
  }

  /** A new PDF of `pages` (sources: the open document as it now is, plus `extra`). */
  async function build(doc: PDFDocumentProxy, pages: OrganizerPage[], extra: [number, PDFDocumentProxy][] = []): Promise<Uint8Array> {
    const sources = primaryOnly(doc)
    for (const [id, d] of extra) sources.set(id, { id, doc: d, name: '' })
    const list = pages.map((p, key) => ({ ...p, key }))
    return saving.withEditsStaged(doc, (options) => assemblePdf(doc, list, sources, options))
  }
  /** The given pages of the open document as a side document (only those pages are copied). */
  async function sideDocument(doc: PDFDocumentProxy, indices: number[]): Promise<PDFDocumentProxy> {
    return openPdfSource({ bytes: await build(doc, pagesOf(indices)) }, doc)
  }
  function currentDocument(): PDFDocumentProxy {
    const doc = pdf.pdfDocument.value
    if (!doc) throw new Error('no document')
    return doc
  }
  const primaryOnly = (doc: PDFDocumentProxy) => new Map<number, OrganizerSource>([[PRIMARY_SOURCE, { id: PRIMARY_SOURCE, doc, name: '' }]])
  const SIDE_SOURCE = PRIMARY_SOURCE + 1
  const pagesOf = (indices: number[], source = PRIMARY_SOURCE): OrganizerPage[] =>
    indices.map((pageIndex, key) => ({ key, source, pageIndex, rotation: 0 }))
  const sortedSelection = () => [...selected.value].sort((a, b) => a - b)

  /**
   * One after the other, and after a save that runs, which opens the file again: what was asked for is made then, of the pages selected (PDF.js makes it at once, beside
   * the save, pdf_thumbnail_viewer.js #deletePages: its pages are a list of their own till the save). Nothing when the view was closed meanwhile.
   */
  let inTurn: Promise<void> = Promise.resolve()
  function run(work: () => Promise<void>): Promise<void> {
    return inTurn = inTurn.then(() => runNow(work))
  }
  async function runNow(work: () => Promise<void>) {
    await saving.whenIdle()
    if (isGone) return
    busy.value = true
    try {
      await work()
    } catch (err) {
      console.error('[PdfReader] page edit failed', err)
      showToast(t('pdfReader.pageManage.failed', { error: err instanceof Error ? err.message : String(err) }), { variant: 'error' })
    } finally {
      busy.value = false
    }
  }

  /** Copy: the selected pages wait to be pasted (paste mode); the undo bar says how many. */
  async function copyPages() {
    if (!size.value) return
    const indices = sortedSelection().map((n) => n - 1)
    const side = await sideDocument(currentDocument(), indices)
    setClipboard({ doc: side, count: indices.length })
    undoBar.value = { kind: 'copy', count: indices.length }
    setUndo(null)
    clearSelection()
  }

  /** Delete the selected pages (never all of them); the undo bar brings them back. */
  async function deletePages(kind: 'delete' | 'cut' = 'delete') {
    if (!canDelete.value) return
    const doc = currentDocument()
    const gone = new Set(selected.value)
    const count = gone.size
    const edited = saving.dirty.value
    const view = pdf.viewState()
    // Where the reader was: the same page when it stays, else the first page after the deleted ones.
    const all = Array.from({ length: pageCount.value }, (_, i) => i + 1)
    const remaining = all.filter((n) => !gone.has(n))
    const removedNumbers = all.filter((n) => gone.has(n))
    const at = remaining.findIndex((n) => n >= view.pageNumber)
    const newIndex = at < 0 ? remaining.length - 1 : at
    const keep = remaining[newIndex] === view.pageNumber
      ? { ...view, pageNumber: newIndex + 1 }
      : { ...view, pageNumber: newIndex + 1, top: undefined, left: undefined }
    // The removed pages for the undo, and for a cut's paste.
    let removed: PDFDocumentProxy | null = null
    const isShown = await saving.showEditedPages(async () => {
      closeIfUnused(removed)
      removed = await sideDocument(doc, removedNumbers.map((n) => n - 1))
      return build(doc, pagesOf(remaining.map((n) => n - 1)))
    }, () => keep)
    if (!isShown) return closeIfUnused(removed)
    if (kind === 'cut') setClipboard({ doc: removed!, count })
    setUndo({ removed: removed!, positions: removedNumbers.map((n) => n - 1), edited })
    undoBar.value = { kind, count }
  }

  /** Cut = delete, the pages kept to be pasted; nothing when every page is selected. */
  async function cutPages() {
    if (!canDelete.value) return
    isCut = true
    await deletePages('cut')
  }

  /** Paste the copied / cut pages before index `index` (0 = before the first page). */
  async function pastePages(index: number) {
    const clip = clipboard.value
    if (!clip) return
    const doc = currentDocument()
    const own = Array.from({ length: pageCount.value }, (_, i) => i)
    const pasted = pagesOf(Array.from({ length: clip.count }, (_, i) => i), SIDE_SOURCE)
    const keep = pdf.viewState()
    // The old viewer goes to the first pasted page.
    await saving.showEditedPages(() => build(doc, [...pagesOf(own.slice(0, index)), ...pasted, ...pagesOf(own.slice(index))], [[SIDE_SOURCE, clip.doc]]),
      () => ({ ...keep, pageNumber: index + 1, top: undefined, left: undefined }))
    setClipboard(null)
    isCut = false
    setUndo(null)
    undoBar.value = null
  }

  /** Undo of the bar: leaves paste mode, and brings deleted / cut pages back. */
  async function undo() {
    clearSelection()
    const state = undoState
    undoBar.value = null
    isCut = false
    setClipboard(null)
    if (!state) return
    try {
      const url = file.url()
      // Marks, notes or outline edits made AFTER the page edit are unsaved too: reopening the file
      // would drop them, so that case rebuilds from the open document instead.
      if (!state.edited && !saving.contentDirty.value && url) {
        // Back to the file as it is on disk: reopen it (nothing to build), unless something is made meanwhile.
        if (await saving.showFileAgain(url)) return
      }
      // The open pages with the removed ones back at their places.
      const doc = currentDocument()
      const total = pageCount.value + state.positions.length
      const back = new Map(state.positions.map((pos, i) => [pos, i]))
      const list: OrganizerPage[] = []
      for (let pos = 0, own = 0; pos < total; pos++) {
        const r = back.get(pos)
        list.push(r != null ? { key: 0, source: SIDE_SOURCE, pageIndex: r, rotation: 0 } : { key: 0, source: PRIMARY_SOURCE, pageIndex: own++, rotation: 0 })
      }
      await saving.showEditedPages(() => build(doc, list, [[SIDE_SOURCE, state.removed]]))
    } finally {
      setUndo(null)
    }
  }

  /** "Export selected...": the selected pages, in order, as a new file the reader names. */
  async function exportSelected() {
    if (!size.value) return
    const indices = sortedSelection().map((n) => n - 1)
    // Only the selected pages are read and written.
    const bytes = await build(currentDocument(), pagesOf(indices))
    clearSelection()
    const name = `${baseName(file.fileName())} - ${t('pdfOrganizer.extractSuffix')}.pdf`
    const path = file.filePath()
    const i = path ? Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) : -1
    const result = await savePdfAs({ bytes }, name, i > 0 ? path!.slice(0, i) : undefined)
    if (result.kind === 'unsupported') {
      if (await saveBlobAs(hostWindow, pdfBlob(bytes), name)) showToast(t('pdfReader.saveDoc.saved'))
    } else if (result.kind === 'error') throw new Error(result.error)
    else if (result.kind === 'saved') showToast(t('pdfReader.saveDoc.saved'))
  }

  /** Turn the selected pages a quarter turn (on top of their own rotation); Save writes it. */
  async function rotatePages(delta: 90 | -90) {
    if (!size.value) return
    const doc = currentDocument()
    const turned = new Set(selected.value)
    const list = Array.from({ length: pageCount.value }, (_, i): OrganizerPage => ({
      key: i, source: PRIMARY_SOURCE, pageIndex: i, rotation: turned.has(i + 1) ? (delta + 360) % 360 : 0,
    }))
    await saving.showEditedPages(() => build(doc, list))
  }

  /** The recognised words of pages as a text layer (invisible text on the pages; see pdfOcrTextLayer). */
  async function addTextLayer(results: OcrPageText[], replaceOld = false) {
    if (!results.length) return
    const doc = currentDocument()
    const all = pagesOf(Array.from({ length: pageCount.value }, (_, i) => i))
    await saving.showEditedPages(async () => addOcrTextLayer(await build(doc, all), results, { replaceOld }))
  }

  /** Crop pages: `boxes` = the visible area per page (0-based index, PDF user space); other pages stay as they are. */
  async function cropPages(boxes: Map<number, [number, number, number, number]>) {
    if (!boxes.size) return
    const doc = currentDocument()
    const list = Array.from({ length: pageCount.value }, (_, i): OrganizerPage => ({
      key: i, source: PRIMARY_SOURCE, pageIndex: i, rotation: 0, crop: boxes.get(i),
    }))
    await saving.showEditedPages(() => build(doc, list))
  }

  /** Picture files as new pages, after the last selected page (at the end when none is selected). */
  async function addImagePages(files: File[]) {
    if (!files.length) return
    const doc = currentDocument()
    const own = Array.from({ length: pageCount.value }, (_, i) => i)
    const at = size.value ? sortedSelection().at(-1)! : own.length
    const MAX_SIDE = 2400
    const pictures: OrganizerPage[] = []
    for (const [key, file] of files.entries()) {
      const full = await createImageBitmap(file)
      const k = Math.min(1, MAX_SIDE / Math.max(full.width, full.height))
      const image = k < 1
        ? await createImageBitmap(full, { resizeWidth: Math.round(full.width * k), resizeHeight: Math.round(full.height * k), resizeQuality: 'high' })
        : full
      const blankSize = { width: full.width, height: full.height }
      if (image !== full) full.close()
      pictures.push({ key, source: PRIMARY_SOURCE, pageIndex: -1, rotation: 0, blankSize, image })
    }
    const keep = pdf.viewState()
    try {
      await saving.showEditedPages(() => build(doc, [...pagesOf(own.slice(0, at)), ...pictures, ...pagesOf(own.slice(at))]),
        () => ({ ...keep, pageNumber: at + 1, top: undefined, left: undefined }))
    } finally {
      // The pictures are in the new document now: free their pixels.
      for (const p of pictures) p.image?.close()
    }
    showToast(t('pdfReader.pageManage.imagesAdded', { count: files.length }))
  }

  /** "Export selected as images": the selected pages as PNG files in one zip the reader names. */
  async function exportSelectedImages() {
    if (!size.value) return
    const doc = currentDocument()
    const numbers = sortedSelection()
    const sources = primaryOnly(doc)
    const base = baseName(file.fileName())
    const digits = String(pageCount.value).length
    const files: { name: string; blob: Blob }[] = []
    for (const n of numbers) {
      const blob = await pageImage(hostWindow, { key: n, source: PRIMARY_SOURCE, pageIndex: n - 1, rotation: 0 }, sources, 150, 'png')
      files.push({ name: `${base} - ${String(n).padStart(digits, '0')}.png`, blob })
    }
    clearSelection()
    if (await saveImagesAs(hostWindow, files, `${base} - ${t('pdfReader.pageManage.imagesSuffix')}.zip`)) {
      showToast(t('pdfReader.saveDoc.saved'))
    }
  }

  return {
    addImagePages, exportImagesZip: () => run(exportSelectedImages),
    selected, size, pageCount, allSelected, someSelected, canDelete, pasteMode, undoBar, busy,
    selectPage, toggleSelectAll, dismissUndo,
    copy: () => run(copyPages),
    cut: () => run(cutPages),
    remove: () => run(() => deletePages('delete')),
    paste: (index: number) => run(() => pastePages(index)),
    undo: () => run(undo),
    exportSelected: () => run(exportSelected),
    addImages: (files: File[]) => run(() => addImagePages(files)),
    textLayer: (results: OcrPageText[], replaceOld = false) => run(() => addTextLayer(results, replaceOld)),
    rotate: (delta: 90 | -90) => run(() => rotatePages(delta)),
    crop: (boxes: Map<number, [number, number, number, number]>) => run(() => cropPages(boxes)),
  }
}

export type PdfPageEdits = ReturnType<typeof usePdfPageEdits>
