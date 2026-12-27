import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PdfOutline, PdfOutlineEntry } from './usePdfOutline'
import { streamHeaderOutline, type HeaderOutlineEntry } from './pdfHeaderOutline'
import { ocrHeaderLines, type PdfOcrSource } from './pdfOcrService'

/** One entry of saveDocument({ outline }) in our PDF.js fork (KleiKodesh/pdf.js 954500124). */
export interface EditedOutlineItem {
  title: string
  /** 1-based page number (used by entries without `src`). */
  page: number
  /** Index of the original item in the outline flattened breadth-first: keeps its /Dest or /A, style, colour, closed state. */
  src?: number
  items?: EditedOutlineItem[]
}

export type OutlineDropPosition = 'before' | 'after' | 'into'

/**
 * Editing the PDF outline (the old viewer's outline-search.js editing, on the Vue TOC):
 * add / rename / delete (children promoted) / retarget to the current page / move among
 * siblings / indent / outdent / drag to before, after or into a row. The model is
 * usePdfOutline's tree; `dirty` is true after any real change, until a new document loads.
 * There is deliberately no visual dirty cue in the panel (as the old viewer).
 */
export function usePdfOutlineEdit(
  outline: PdfOutline,
  pdfDocument: Ref<PDFDocumentProxy | null>,
  pageNumber: Ref<number>,
  ocrSourceOf: (doc: PDFDocumentProxy) => Promise<PdfOcrSource>,
) {
  const dirty = shallowRef(false)
  watch(pdfDocument, () => (dirty.value = false))

  /** True while the page headers are being read: the outline is locked meanwhile. */
  const generating = shallowRef(false)
  /** The header scan's progress (pages read of all), while it runs. */
  const progress = shallowRef<{ done: number; total: number } | null>(null)
  /** The "From page headers" row the running scan fills, if it made one (the panel opens it). */
  const generatingGroupId = shallowRef<number | null>(null)
  /**
   * Entries the scan found but is not sure of: the panel asks the reader to add or skip them.
   * Cleared by either answer and when another document loads.
   */
  const unsureOffer = shallowRef<{ count: number; accept: () => void; dismiss: () => void } | null>(null)
  watch(pdfDocument, () => (unsureOffer.value = null))

  /**
   * XFA documents: the save skips their outline, so edits would be silently lost. While the
   * header scan fills the outline, hand edits wait (the scan replaces its rows on each update).
   */
  const canEdit = computed(() => !!pdfDocument.value && !pdfDocument.value.isPureXfa && !generating.value)

  interface Location { list: PdfOutlineEntry[]; index: number; parent: PdfOutlineEntry | null }

  function locate(id: number, list = outline.roots(), parent: PdfOutlineEntry | null = null): Location | null {
    for (let index = 0; index < list.length; index++) {
      const entry = list[index]!
      if (entry.id === id) return { list, index, parent }
      const inner = locate(id, entry.children, entry)
      if (inner) return inner
    }
    return null
  }

  function contains(entry: PdfOutlineEntry, id: number): boolean {
    return entry.id === id || entry.children.some((c) => contains(c, id))
  }

  function changed() {
    dirty.value = true
    outline.commit()
  }

  function newEntry(title: string): PdfOutlineEntry {
    return { id: outline.newId(), title, dest: null, url: null, pageIndex: pageNumber.value - 1, children: [] }
  }

  /** Renames; only an actual text change counts. Empty titles are refused. */
  function rename(id: number, title: string): boolean {
    const loc = locate(id)
    const text = title.trim()
    if (!loc || !text || loc.list[loc.index]!.title === text) return false
    loc.list[loc.index]!.title = text
    changed()
    return true
  }

  /** A new entry at the current page, after `afterId` (same level), or at the end. Returns its id. */
  function addAfter(afterId: number | null | undefined, title: string): number | null {
    if (!canEdit.value) return null
    const entry = newEntry(title)
    const loc = afterId == null ? null : locate(afterId)
    if (loc) loc.list.splice(loc.index + 1, 0, entry)
    else outline.roots().push(entry)
    changed()
    return entry.id
  }

  /** A new entry at the current page, as the last child of `parentId`. Returns its id. */
  function addChild(parentId: number, title: string): number | null {
    const loc = locate(parentId)
    if (!canEdit.value || !loc) return null
    const entry = newEntry(title)
    loc.list[loc.index]!.children.push(entry)
    changed()
    return entry.id
  }

  /** Deletes the entry; its children take its place (promoted, not dropped). */
  function remove(id: number) {
    const loc = locate(id)
    if (!canEdit.value || !loc) return
    const entry = loc.list[loc.index]!
    loc.list.splice(loc.index, 1, ...entry.children)
    changed()
  }

  /** Points the entry at the current page; it becomes editor-owned (its original target and style link dropped). */
  function retarget(id: number) {
    const loc = locate(id)
    if (!canEdit.value || !loc) return
    const entry = loc.list[loc.index]!
    entry.pageIndex = pageNumber.value - 1
    entry.dest = null
    entry.url = null
    entry.src = undefined
    changed()
  }

  /** Moves among its siblings (-1 up, +1 down). */
  function moveSibling(id: number, delta: -1 | 1): boolean {
    const loc = locate(id)
    if (!canEdit.value || !loc) return false
    const to = loc.index + delta
    if (to < 0 || to >= loc.list.length) return false
    const [entry] = loc.list.splice(loc.index, 1)
    loc.list.splice(to, 0, entry!)
    changed()
    return true
  }

  /** Nests it as the last child of its previous sibling. Returns the new parent's id. */
  function indent(id: number): number | null {
    const loc = locate(id)
    if (!canEdit.value || !loc || loc.index === 0) return null
    const parent = loc.list[loc.index - 1]!
    const [entry] = loc.list.splice(loc.index, 1)
    parent.children.push(entry!)
    changed()
    return parent.id
  }

  /** Moves it out of its parent, right after the parent. */
  function outdent(id: number): boolean {
    const loc = locate(id)
    if (!canEdit.value || !loc || !loc.parent) return false
    const parentLoc = locate(loc.parent.id)!
    const [entry] = loc.list.splice(loc.index, 1)
    parentLoc.list.splice(parentLoc.index + 1, 0, entry!)
    changed()
    return true
  }

  /** Whether `id` may be dropped at `targetId` (never into or beside its own subtree). */
  function canDrop(id: number, targetId: number): boolean {
    const loc = locate(id)
    return !!loc && canEdit.value && id !== targetId && !contains(loc.list[loc.index]!, targetId)
  }

  /** Drag & drop: before / after the target row, or into it (as its last child). */
  function moveTo(id: number, targetId: number, position: OutlineDropPosition): boolean {
    if (!canDrop(id, targetId)) return false
    const loc = locate(id)!
    const [entry] = loc.list.splice(loc.index, 1)
    const target = locate(targetId)!
    if (position === 'into') target.list[target.index]!.children.push(entry!)
    else target.list.splice(target.index + (position === 'after' ? 1 : 0), 0, entry!)
    changed()
    return true
  }

  /**
   * Adds a table of contents built from the running headers at the top of the pages. The
   * headers stream from the PDF.js worker page by page; the entries appear and are refined
   * while the scan runs. An empty outline gets the entries as its rows; an existing one gets
   * them under one new entry titled `groupTitle`, so nothing is replaced. Returns how many
   * entries there are at the end (0 = no headers found), or null when it did not finish.
   */
  let abortScan: () => void = () => {}
  onScopeDispose(() => abortScan())

  async function generateFromHeaders(groupTitle: string): Promise<number | null> {
    const doc = pdfDocument.value
    if (!canEdit.value || !doc || generating.value) return null
    unsureOffer.value?.dismiss()
    generating.value = true
    progress.value = { done: 0, total: doc.numPages }
    // The service's OCR of page tops stops at once when another document is shown or the view closes.
    const scanAbort = new AbortController()
    const stopWatchingDoc = watch(pdfDocument, () => scanAbort.abort())
    abortScan = () => scanAbort.abort()
    const roots = outline.roots()
    const group = roots.length ? { ...newEntry(groupTitle), children: [] as PdfOutlineEntry[] } : null
    if (group) {
      roots.push(group)
      generatingGroupId.value = group.id
      outline.commit()
    }
    /** The rows this scan added last time (replaced on each update). */
    let added: PdfOutlineEntry[] = []
    const sameRows = (entries: HeaderOutlineEntry[]) =>
      entries.length === added.length && entries.every((e, i) => e.title === added[i]!.title && e.pageIndex === added[i]!.pageIndex)
    const place = (found: HeaderOutlineEntry[], pagesDone: number, pagesTotal: number) => {
      progress.value = { done: pagesDone, total: pagesTotal }
      if (sameRows(found)) return
      const list = group ? group.children : roots
      const start = list.indexOf(added[0]!)
      // Rows that did not change keep their object (and id): the list redraws only what changed.
      const previous = new Map(added.map((e) => [`${e.pageIndex}|${e.title}`, e]))
      const entries = found.map(({ title, pageIndex }) => {
        // Each kept row is used once (two equal entries must not share one row).
        const key = `${pageIndex}|${title}`
        const kept = previous.get(key)
        previous.delete(key)
        return kept ?? { ...newEntry(title), pageIndex }
      })
      list.splice(start < 0 ? list.length : start, added.length, ...entries)
      added = entries
      if (group) group.pageIndex = entries[0]?.pageIndex ?? group.pageIndex
      changed()
    }
    const dropEmptyGroup = () => {
      const at = group && !group.children.length ? roots.indexOf(group) : -1
      if (at >= 0 && pdfDocument.value === doc) {
        roots.splice(at, 1)
        outline.commit()
      }
    }
    try {
      // A scanned book's page tops are read by the service (OCR); the stream stops when this scan is no longer current.
      const ocrLines = async function* (pages: number[]) {
        yield* ocrHeaderLines(await ocrSourceOf(doc), pages, scanAbort.signal)
      }
      const found = await streamHeaderOutline(doc, () => pdfDocument.value === doc, place, ocrLines)
      if (found === null) return null
      if (found.sure || !found.entries.length) {
        dropEmptyGroup()
        return found.sure ? found.entries.length : 0
      }
      // Not sure: the reader decides (the empty group row waits for the answer).
      unsureOffer.value = {
        count: found.entries.length,
        accept: () => {
          unsureOffer.value = null
          if (pdfDocument.value !== doc) return
          // The outline may have changed while the question was up: put the group back if gone.
          const current = outline.roots()
          if (group && !current.includes(group)) current.push(group)
          else if (!group && current !== roots) return
          if (group) generatingGroupId.value = group.id
          place(found.entries, doc.numPages, doc.numPages)
          progress.value = null
          outline.commit()
        },
        dismiss: () => {
          unsureOffer.value = null
          dropEmptyGroup()
        },
      }
      return null
    } catch (error) {
      if (scanAbort.signal.aborted) return null // another document shown or the view closed: not a failure
      console.error('usePdfOutlineEdit: reading the page headers failed', error)
      dropEmptyGroup()
      return null
    } finally {
      stopWatchingDoc()
      scanAbort.abort()
      generating.value = false
      progress.value = null
      generatingGroupId.value = null
    }
  }

  /**
   * The edited outline in saveDocument({ outline }) form, or null when nothing was edited
   * (then the save must leave the outline as it is). Entries whose destination never
   * resolved take the nearest previous entry's page, as the old viewer did.
   *
   * usePdfSave passes it to saveDocument({ outline }) when the engine supports that (our
   * PDF.js fork build, KleiKodesh/pdf.js 954500124); stock pdfjs-dist cannot, and the save
   * tells the reader the outline changes were not kept.
   */
  function buildSaveOutline(): EditedOutlineItem[] | null {
    if (!dirty.value) return null
    let lastPage = 1
    const convert = (list: PdfOutlineEntry[]): EditedOutlineItem[] =>
      list.map((entry) => {
        if (entry.pageIndex != null) lastPage = entry.pageIndex + 1
        const item: EditedOutlineItem = { title: entry.title, page: lastPage }
        if (entry.src != null) item.src = entry.src
        if (entry.children.length) item.items = convert(entry.children)
        return item
      })
    return convert(outline.roots())
  }

  /** `doc`, just shown, has its list in another order than it should: `how` puts it right, as an edit of it. */
  const arrange = (doc: PDFDocumentProxy, how: (roots: PdfOutlineEntry[]) => PdfOutlineEntry[]) =>
    outline.arrange(doc, (roots) => { dirty.value = true; return how(roots) })

  return {
    roots: outline.roots, arrange,
    dirty, canEdit, generating, progress, generatingGroupId, unsureOffer,
    rename, generateFromHeaders, addAfter, addChild, remove, retarget, moveSibling, indent, outdent, canDrop, moveTo,
    buildSaveOutline,
  }
}

export type PdfOutlineEdit = ReturnType<typeof usePdfOutlineEdit>
