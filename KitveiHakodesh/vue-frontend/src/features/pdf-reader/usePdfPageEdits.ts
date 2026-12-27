import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { t } from '@/i18n'
import { showToast } from '@/composables/useToast'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { GivenUp } from '@/utils/inTurn'
import { savePdfAs } from '@/webview-host/bridge'
import { PRIMARY_SOURCE, assemblePdf, openPdfSource, type OrganizerPage, type OrganizerSource } from '@/features/pdf-organizer/pdfPageAssembly'
import { baseName, pdfBlob, saveBlobAs, saveImagesAs } from '@/features/pdf-organizer/organizerFiles'
import { pageImage } from '@/features/pdf-organizer/pageImages'
import type { PdfScroller } from './usePdfScroller'
import { addOcrTextLayer, type OcrPageText } from './pdfOcrTextLayer'
import type { PdfSave } from './usePdfSave'
import type { PdfOutlineEdit } from './usePdfOutlineEdit'
import { mergeOutline, outlinePlaces, type OutlinePlace } from './pdfOutlineMerge'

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

/** Pages in a document of their own: their numbers (usePdfSave `pageIds`), those of all pages there were, and the contents list then. */
interface SidePages { doc: PDFDocumentProxy; ids: number[]; before: readonly number[]; contents: OutlinePlace[] }
/** The document was given up since the work was asked for (usePdfSave `giveUp`). */
type IsGivenUp = () => boolean

export function usePdfPageEdits(
  pdf: PdfScroller,
  saving: PdfSave,
  outlineEdit: Pick<PdfOutlineEdit, 'roots' | 'arrange'>,
  file: { fileName: () => string | null; filePath: () => string | null; url: () => string | null },
) {
  const hostWindow = useHostWindow()
  /** Selected page numbers (1-based). */
  const selected = ref(new Set<number>())
  /** Copied / cut pages: a side document of just those pages (in the open document's worker). */
  const clipboard = shallowRef<SidePages | null>(null)
  /** The undo bar ("N pages deleted"), or null for the selection status. */
  const undoBar = shallowRef<{ kind: PageEditStatus; count: number } | null>(null)
  /**
   * What the undo of a delete / cut brings back. `isFile`: without the page edit the document is the file: the one the edit made is shown still, `made`, it was as the
   * file before, and the file was not written since.
   */
  let undoState: { removed: SidePages; isFile: () => boolean } | null = null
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
  watch(saving.pageIds, () => { selected.value = new Set() }, { flush: 'sync' })
  // Another file in this view: nothing to paste or undo from the old one. (Not after Save As, whose copy has the same pages.)
  watch(saving.pageIds, (now, before) => {
    if (before.some((id) => now.includes(id))) return
    setClipboard(null)
    setUndo(null)
    undoBar.value = null
    isCut = false
  })

  /** Side documents are closed when nothing refers to them any more. */
  function closeIfUnused(doc: PDFDocumentProxy | null | undefined) {
    if (doc && doc !== clipboard.value?.doc && doc !== undoState?.removed.doc) void doc.loadingTask.destroy()
  }
  function setClipboard(next: typeof clipboard.value) {
    const old = clipboard.value?.doc
    clipboard.value = next
    closeIfUnused(old)
  }
  function setUndo(next: typeof undoState) {
    const old = undoState?.removed.doc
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
    return assemblePdf(list, sources, saving.extractPages(doc))
  }
  /** The given pages of the open document as a side document (only those pages are copied). */
  async function sidePages(doc: PDFDocumentProxy, indices: number[]): Promise<SidePages> {
    const before = saving.pageIds.value, contents = outlinePlaces(outlineEdit.roots(), before)
    return { doc: await openPdfSource({ bytes: await build(doc, pagesOf(indices)) }, doc), ids: indices.map((place) => before[place]!), before, contents }
  }
  /** The open document with `side`'s pages in the places `list` has for them, and their contents entries in theirs. */
  async function showWith(isGivenUp: IsGivenUp, side: SidePages, list: OrganizerPage[], keep?: Parameters<PdfSave['showEditedPages']>[3]): Promise<boolean> {
    const doc = currentDocument(), entries = (await side.doc.getOutline())?.length ?? 0, ids = new Set(side.ids)
    // PDF.js's own list of the new document: that of the source its first page is from, then the other's
    const isSideFirst = list.find((page) => page.pageIndex >= 0)?.source === SIDE_SOURCE
    if (!await saving.showEditedPages(isGivenUp, idsOf(list, side.ids), () => build(doc, list, [[SIDE_SOURCE, side.doc]]), keep)) return false
    if (entries) outlineEdit.arrange(currentDocument(), (roots) => {
      const at = isSideFirst ? entries : roots.length - entries, [first, second] = [roots.slice(0, at), roots.slice(at)]
      return mergeOutline(side.contents, isSideFirst ? second : first, isSideFirst ? first : second, (page) => ids.has(page))
    })
    return true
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
  /** The selected pages, taken at the call: by their own numbers, as the work may wait and the pages move meanwhile. The selection ends (pdf_thumbnail_viewer.js #copyPages, #deletePages). */
  function takeSelection(): number[] {
    const ids = [...selected.value].sort((a, b) => a - b).map((n) => saving.pageIds.value[n - 1]!)
    clearSelection()
    return ids
  }
  /** Where those pages are now (0-based). One that is gone: the reader is told, nothing is done. */
  function placesOf(ids: readonly number[]): number[] {
    const places = ids.map((id) => saving.pageIds.value.indexOf(id))
    if (places.includes(-1)) throw new Error(t('pdfReader.pageManage.gone'))
    return places.sort((a, b) => a - b)
  }
  /** A place between pages, taken at the call; `now`: after the nearest page before it that is still there. */
  function placeAt(index: number): () => number {
    const before = saving.pageIds.value.slice(0, index).reverse()
    return () => {
      const last = before.find((id) => saving.pageIds.value.includes(id))
      return last === undefined ? 0 : saving.pageIds.value.indexOf(last) + 1
    }
  }
  const allPages = (): OrganizerPage[] => pagesOf(Array.from({ length: pageCount.value }, (_, i) => i))
  /** The pages of a new document, by their own numbers: those of the open one, `side`'s (a page brought back is the page it was), and new ones. */
  function idsOf(list: readonly OrganizerPage[], side: readonly number[] = []): number[] {
    const own = saving.pageIds.value, isOwn = new Set(own)
    return list.map((page) => {
      if (page.pageIndex < 0) return saving.newPageId()
      if (page.source === PRIMARY_SOURCE) return own[page.pageIndex]!
      const id = side[page.pageIndex]!
      return isOwn.has(id) ? saving.newPageId() : id
    })
  }

  /**
   * In its turn among the work on the document (usePdfSave); `busy` from the call on. False: it failed, and the reader was told, or nothing
   * was there to do any more (the view closed).
   */
  let count = 0
  async function run(work: (isGivenUp: IsGivenUp) => Promise<boolean>): Promise<boolean> {
    saving.finishEditing()      // (it goes in, or the edit would wait for the end of it)
    const were = saving.pageIds.value
    count++
    busy.value = true
    try {
      return await saving.inTurn(async (isGivenUp) => {
        if (isGone) return false
        // another file is open in the view by now
        if (!were.some((id) => saving.pageIds.value.includes(id))) throw new Error(t('pdfReader.pageManage.gone'))
        return work(isGivenUp)
      })
    } catch (err) {
      if (err instanceof GivenUp) return false
      console.error('[PdfReader] page edit failed', err)
      showToast(t('pdfReader.pageManage.failed', { error: err instanceof Error ? err.message : String(err) }), { variant: 'error' })
      return false
    } finally {
      busy.value = --count > 0
    }
  }

  /** Copy: the selected pages wait to be pasted (paste mode); the undo bar says how many. */
  async function copyPages(ids: number[], isGivenUp: IsGivenUp) {
    const side = await sidePages(currentDocument(), placesOf(ids))
    if (isGone || isGivenUp()) return closeIfUnused(side.doc), false
    setClipboard(side)
    undoBar.value = { kind: 'copy', count: ids.length }
    setUndo(null)
    return true
  }

  /** Delete pages (never all of them); the undo bar brings them back. */
  async function deletePages(ids: number[], isGivenUp: IsGivenUp, kind: 'delete' | 'cut') {
    const doc = currentDocument()
    const gone = new Set(placesOf(ids))
    if (gone.size >= pageCount.value) return false
    const wasFile = !saving.dirty.value, written = saving.pagesWritten.value
    const view = pdf.viewState()
    // Where the reader was: the same page when it stays, else the first page after the deleted ones.
    const remaining = allPages().filter((page) => !gone.has(page.pageIndex))
    const at = remaining.findIndex((page) => page.pageIndex >= view.pageNumber - 1)
    const newIndex = at < 0 ? remaining.length - 1 : at
    const keep = remaining[newIndex]!.pageIndex === view.pageNumber - 1
      ? { ...view, pageNumber: newIndex + 1 }
      : { ...view, pageNumber: newIndex + 1, top: undefined, left: undefined }
    // The removed pages for the undo, and for a cut's paste.
    let removed = null as SidePages | null
    const isShown = await saving.showEditedPages(isGivenUp, idsOf(remaining), async () => {
      closeIfUnused(removed?.doc)
      removed = await sidePages(doc, [...gone])
      return build(doc, remaining)
    }, () => keep).catch((error) => { closeIfUnused(removed?.doc); throw error })
    if (!isShown) return closeIfUnused(removed?.doc), false
    const made = pdf.pdfDocument.value
    if (kind === 'cut') setClipboard(removed!)
    setUndo({ removed: removed!, isFile: () => wasFile && pdf.pdfDocument.value === made && saving.pagesWritten.value === written && !saving.contentDirty.value })
    undoBar.value = { kind, count: ids.length }
    isCut = kind === 'cut'
    return true
  }

  /** Paste the copied / cut pages at `place`. */
  async function pastePages(isGivenUp: IsGivenUp, clip: SidePages, place: () => number) {
    const index = place(), keep = pdf.viewState()
    const list = allPages()
    list.splice(index, 0, ...pagesOf(clip.ids.map((_, i) => i), SIDE_SOURCE))
    // The old viewer goes to the first pasted page.
    if (!await showWith(isGivenUp, clip, list,
      () => ({ ...keep, pageNumber: index + 1, top: undefined, left: undefined }))) return false
    dismissUndo()
    return true
  }

  /** Undo of the bar: leaves paste mode, and brings deleted / cut pages back. */
  async function undo(isGivenUp: IsGivenUp, state: typeof undoState) {
    if (state && !await bringBack(isGivenUp, state)) return false
    dismissUndo()
    return true
  }
  /**
   * The document as it is now with the removed pages in it, each after the nearest of the pages before it: what was done since stays (PDF.js: marks made while the bar
   * is up stay in the pages, pdf_thumbnail_viewer.js #undo; a page edit there needs a selection, which ends the bar, #selectPage. Here a crop, pictures and an OCR's
   * text need none, and the bar stays: the pages it brings back are nowhere else). Back to the file as it is: it is opened again, nothing to build.
   */
  async function bringBack(isGivenUp: IsGivenUp, { removed, isFile }: NonNullable<typeof undoState>): Promise<boolean> {
    const now = saving.pageIds.value, isHere = new Set(now), side = new Map(removed.ids.map((id, i) => [id, i]))
    const after = new Map<number | null, OrganizerPage[]>()
    let last: number | null = null
    for (const id of removed.before) {
      if (isHere.has(id)) { last = id; continue }
      const place = side.get(id)
      if (place === undefined) continue
      const pages = pagesOf([place], SIDE_SOURCE), group = after.get(last)
      if (group) group.push(...pages)
      else after.set(last, pages)
    }
    const list = [...(after.get(null) ?? []), ...allPages().flatMap((page) => [page, ...(after.get(now[page.pageIndex]!) ?? [])])]
    const url = file.url()
    if (isFile() && url && await saving.showFileAgain(isGivenUp, url, idsOf(list, removed.ids))) return true
    return showWith(isGivenUp, removed, list)
  }

  /** "Export selected...": the selected pages, in order, as a new file the reader names. */
  async function exportPages(ids: number[], isGivenUp: IsGivenUp) {
    // Only the selected pages are read and written.
    const bytes = await build(currentDocument(), pagesOf(placesOf(ids)))
    if (isGivenUp()) return false
    const name = `${baseName(file.fileName())} - ${t('pdfOrganizer.extractSuffix')}.pdf`
    const path = file.filePath()
    const i = path ? Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) : -1
    const result = await savePdfAs({ bytes }, name, i > 0 ? path!.slice(0, i) : undefined)
    if (result.kind === 'unsupported') {
      if (await saveBlobAs(hostWindow, pdfBlob(bytes), name)) showToast(t('pdfReader.saveDoc.saved'))
    } else if (result.kind === 'error') throw new Error(result.error)
    else if (result.kind === 'saved') showToast(t('pdfReader.saveDoc.saved'))
    return true
  }

  /** Turn pages a quarter turn (on top of their own rotation); Save writes it. */
  async function rotatePages(ids: number[], isGivenUp: IsGivenUp, delta: 90 | -90) {
    const doc = currentDocument()
    const turned = new Set(placesOf(ids))
    const list = allPages().map((page) => ({ ...page, rotation: turned.has(page.pageIndex) ? (delta + 360) % 360 : 0 }))
    return saving.showEditedPages(isGivenUp, idsOf(list), () => build(doc, list))
  }

  /** The recognised words of pages, each by its own number, as a text layer (invisible text on the pages; see pdfOcrTextLayer). A page gone meanwhile needs none. */
  async function addTextLayer(isGivenUp: IsGivenUp, results: Map<number, OcrPageText>, replaceOld = false) {
    const doc = currentDocument(), list = allPages(), ids = idsOf(list)
    const texts = ids.flatMap((id, pageIndex) => { const text = results.get(id); return text ? [{ ...text, pageIndex }] : [] })
    if (!texts.length) throw new Error(t('pdfReader.pageManage.gone'))
    return saving.showEditedPages(isGivenUp, ids, async () => addOcrTextLayer(await build(doc, list), texts, { replaceOld }))
  }

  /** Crop pages: `boxes` = the visible area per page (by its own number, PDF user space); other pages stay as they are. */
  async function cropPages(isGivenUp: IsGivenUp, boxes: Map<number, [number, number, number, number]>) {
    const doc = currentDocument(), ids = idsOf(allPages())
    placesOf([...boxes.keys()])
    const list = allPages().map((page) => ({ ...page, crop: boxes.get(ids[page.pageIndex]!) }))
    return saving.showEditedPages(isGivenUp, ids, () => build(doc, list))
  }

  /** Picture files as new pages at `place`. */
  async function addImagePages(isGivenUp: IsGivenUp, files: File[], place: () => number) {
    const doc = currentDocument(), at = place()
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
      const list = allPages()
      list.splice(at, 0, ...pictures)
      if (!await saving.showEditedPages(isGivenUp, idsOf(list), () => build(doc, list),
        () => ({ ...keep, pageNumber: at + 1, top: undefined, left: undefined }))) return false
    } finally {
      // The pictures are in the new document now: free their pixels.
      for (const p of pictures) p.image?.close()
    }
    showToast(t('pdfReader.pageManage.imagesAdded', { count: files.length }))
    return true
  }

  /** "Export selected as images": the selected pages as PNG files in one zip the reader names. */
  async function exportImages(ids: number[]) {
    const doc = currentDocument()
    const numbers = placesOf(ids).map((place) => place + 1)
    const sources = primaryOnly(doc)
    const base = baseName(file.fileName())
    const digits = String(pageCount.value).length
    const files: { name: string; blob: Blob }[] = []
    for (const n of numbers) {
      const blob = await pageImage(hostWindow, { key: n, source: PRIMARY_SOURCE, pageIndex: n - 1, rotation: 0 }, sources, 150, 'png')
      files.push({ name: `${base} - ${String(n).padStart(digits, '0')}.png`, blob })
    }
    if (await saveImagesAs(hostWindow, files, `${base} - ${t('pdfReader.pageManage.imagesSuffix')}.zip`)) {
      showToast(t('pdfReader.saveDoc.saved'))
    }
    return true
  }

  /** What is done with the selected pages: they are taken at the call; none: nothing. */
  const withSelection = (work: (ids: number[], isGivenUp: IsGivenUp) => Promise<boolean>) => async () => {
    if (!size.value) return false
    const ids = takeSelection()
    return run((isGivenUp) => work(ids, isGivenUp))
  }
  return {
    exportImagesZip: withSelection(exportImages),
    selected, size, pageCount, allSelected, someSelected, canDelete, pasteMode, undoBar, busy,
    selectPage, toggleSelectAll, dismissUndo,
    copy: withSelection(copyPages),
    cut: async () => canDelete.value && withSelection((ids, isGivenUp) => deletePages(ids, isGivenUp, 'cut'))(),
    remove: async () => canDelete.value && withSelection((ids, isGivenUp) => deletePages(ids, isGivenUp, 'delete'))(),
    paste: async (index: number) => { const place = placeAt(index), clip = clipboard.value; return !!clip && run((isGivenUp) => pastePages(isGivenUp, clip, place)) },
    undo: () => { const state = undoState; clearSelection(); return run((isGivenUp) => undo(isGivenUp, state)) },
    exportSelected: withSelection(exportPages),
    /** After the last selected page, at the end when none is selected. */
    addImages: async (files: File[]) => { const place = placeAt(size.value ? Math.max(...selected.value) : pageCount.value); return files.length > 0 && run((isGivenUp) => addImagePages(isGivenUp, files, place)) },
    textLayer: async (results: Map<number, OcrPageText>, replaceOld = false) => results.size > 0 && run((isGivenUp) => addTextLayer(isGivenUp, results, replaceOld)),
    rotate: (delta: 90 | -90) => withSelection((ids, isGivenUp) => rotatePages(ids, isGivenUp, delta))(),
    crop: (boxes: Map<number, [number, number, number, number]>) => run((isGivenUp) => cropPages(isGivenUp, boxes)),
    pageIds: saving.pageIds, pagesWritten: saving.pagesWritten,
    /** Over when what was asked for on the document by now is, however it ended. */
    settled: () => saving.inTurn(async () => {}).catch(() => {}),
  }
}

export type PdfPageEdits = ReturnType<typeof usePdfPageEdits>
