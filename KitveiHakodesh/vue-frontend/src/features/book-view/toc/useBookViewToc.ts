import { t, i18n } from '@/i18n'
import { ref, shallowRef, computed, watch, onScopeDispose } from 'vue'
import {
  getBookTocOutline, getBookTocAtLine, getBookTocPath, getBookTocEntryById, getBookTocSectionAt,
  getBookTocInLineRange, getBookTocLandmarks, getBookTocLabels, getBookTocAdjacent, getBookTocEntryByLineId,
  getBookTocHeadingSection, getBookTocCommentaryCandidates, getBookTocScannedMatch,
  type BookTocOutline, type BookTocTitles, type BookTocAtLine,
} from '@/webview-host/seforimApi'
import type { TocEntry, AltTocStructure } from '@/webview-host/queries.types'
import type { AltTocLineLabels } from './altTocTextLabels'
import type { SearchableTree } from './tocSearchUtils'

/**
 * The book's TOC as the book view reads it: never whole. The service holds the book's TOC
 * (Core SeforimDbBookTocView.cs) and answers by window - the panel's rows, the entry at a
 * line, a path, a search. Here: the outline (the panes' sizes and alt structures), the alt
 * structures' pane titles (our translated names, sent with every call so the service's
 * group rows read as shown), and a bounded cache of entry-at-line answers, so a scroll that
 * stays inside a section asks nothing.
 */

/** One alt structure with all its entries (the reference code the service's port is checked against). */
export interface AltTocSection {
  structure: AltTocStructure
  entries: TocEntry[]
  searchTree?: SearchableTree | null
}

/** The pane title of a structure: our own name for its key, else its Hebrew title. */
export function altTocStructureTitle(structure: AltTocStructure, bookTitle: string | undefined): string {
  const nameKey = `bookView.toc.altStructure.${structure.key.toLowerCase().replace(/[^a-z0-9]/g, '')}`
  if ((i18n.global as unknown as { te: (k: string) => boolean }).te(nameKey)) return t(nameKey)
  // Some libraries hold the book's own title here instead of the structure's name.
  const heTitle = structure.heTitle?.trim()
  return heTitle && heTitle !== bookTitle?.trim() ? heTitle : structure.key
}

/** Entry-at-line answers kept per tab (a line index each; small objects). */
const AT_LINE_CACHE_SIZE = 2000
/** Lines per heading-ids block, and the blocks kept. */
const HEADING_BLOCK = 512
const HEADING_BLOCK_CACHE_SIZE = 64

export type BookViewToc = ReturnType<typeof useToc>

export function useToc(bookId: () => number | undefined, bookTitle?: () => string | undefined) {
  const outline = shallowRef<BookTocOutline | null>(null)
  const loading = ref(false)
  const tocLoaded = ref(false) // true once the first load completes, even if the book has no TOC
  const error = ref<string | null>(null)

  /** The alt structures' pane titles, as every TOC call sends them. */
  const titles = computed<BookTocTitles | undefined>(() => {
    const structures = outline.value?.structures
    if (!structures?.length) return undefined
    return { ids: structures.map((s) => s.id), titles: structures.map((s) => altTocStructureTitle(s, bookTitle?.())) }
  })

  const hasToc = computed(() => tocLoaded.value && (outline.value?.mainCount ?? 0) > 0)
  const hasAlt = computed(() => (outline.value?.altCount ?? 0) > 0)

  /** The scrollbar's landmarks: per level (coarse first) its entries' line indexes. Line numbers only, no entries. */
  const landmarkTiers = shallowRef<number[][]>([])
  /** Every heading's line index, ascending (the pages keep a heading with the text after it); null until known. */
  const headingLines = shallowRef<readonly number[] | null>(null)
  /** Line index → the alt-TOC labels drawn in the text (only the lines that have any). */
  const altTocLabelMap = shallowRef<Map<number, AltTocLineLabels>>(new Map())

  let generation = 0
  onScopeDispose(() => { generation++ })

  // ── Entry at a line (cached) ──────────────────────────────────────────────

  /** "root · parent · entry" of known main entries (every entry-at-line answer carries its chain). */
  const pathById = new Map<number, string>()
  let atLine = new Map<number, BookTocAtLine>()
  const atLineInFlight = new Map<number, Promise<BookTocAtLine>>()
  /** Bumped when an answer arrives: what reads the cache re-reads. */
  const atLineVersion = ref(0)

  function forgetAtLine() {
    atLine = new Map()
    atLineInFlight.clear()
    atLineVersion.value++
  }

  /** The TOC at a line: the main entry with its chain, the preferred alt entry, every alt path. */
  function ensureAtLine(lineIndex: number): Promise<BookTocAtLine> {
    const known = atLine.get(lineIndex)
    if (known) return Promise.resolve(known)
    const id = bookId()
    if (id == null) return Promise.resolve({ main: null, mainChain: [], alt: null, altPaths: [] })
    let pending = atLineInFlight.get(lineIndex)
    if (pending) return pending
    const asked = generation
    const cache = atLine
    pending = getBookTocAtLine(id, lineIndex, titles.value).then((r) => {
      if (asked === generation && cache === atLine) {
        if (atLine.size >= AT_LINE_CACHE_SIZE) atLine.delete(atLine.keys().next().value!)
        atLine.set(lineIndex, r)
        if (r.main && r.mainChain.length) pathById.set(r.main.id, r.mainChain.map((e) => e.text).join(' · '))
        atLineVersion.value++
      }
      return r
    }).finally(() => atLineInFlight.delete(lineIndex))
    atLineInFlight.set(lineIndex, pending)
    return pending
  }

  /** The cached answer for a line, or undefined (then it is asked for, and atLineVersion moves when it lands). */
  function peekAtLine(lineIndex: number): BookTocAtLine | undefined {
    void atLineVersion.value
    const known = atLine.get(lineIndex)
    if (!known) void ensureAtLine(lineIndex).catch(() => undefined)
    return known
  }

  /** The main TOC's entry covering the line, from the cache (null until known). */
  function getActiveTocEntry(lineIndex: number): TocEntry | null {
    return peekAtLine(lineIndex)?.main ?? null
  }

  /** The preferred alt structure's entry covering the line, from the cache. */
  function getActiveAltTocEntry(lineIndex: number): TocEntry | null {
    return peekAtLine(lineIndex)?.alt ?? null
  }

  /** Every alt structure's path covering the line, from the cache (empty until known). */
  function getAltTocPaths(lineIndex: number): string[] {
    return peekAtLine(lineIndex)?.altPaths ?? []
  }

  // ── Paths ─────────────────────────────────────────────────────────────────

  // Declared above its first use in ensureAtLine's callback (a function hoists; a const does not).

  /** The main TOC path of an entry, when known now; else its own text (and the path is asked for). */
  function getTocPath(entry: TocEntry): string {
    const known = pathById.get(entry.id)
    if (known != null) return known
    void ensureTocPath(entry)
    return entry.text
  }

  /** The main TOC path of an entry, from the service when not known. */
  async function ensureTocPath(entry: TocEntry): Promise<string> {
    const known = pathById.get(entry.id)
    if (known != null) return known
    const id = bookId()
    if (id == null) return entry.text
    const r = await getBookTocPath(id, 0, entry.id, titles.value).catch(() => null)
    const path = r?.path || entry.text
    pathById.set(entry.id, path)
    return path
  }

  // ── Other lookups (the service answers; small caches where a scroll repeats them) ──

  /** An entry of the main pane by id. */
  async function entryById(id: number): Promise<TocEntry | null> {
    const book = bookId()
    if (book == null) return null
    return getBookTocEntryById(book, 0, id, titles.value)
  }

  /** The section that holds a line at a follower's level (see getBookTocSectionAt). */
  async function sectionAt(lineIndex: number, anchorLineId: number | null, followedLevel: number | null) {
    const book = bookId()
    if (book == null) return null
    return getBookTocSectionAt(book, lineIndex, anchorLineId, followedLevel, titles.value)
  }

  /** The next / previous main entry with a line, from `entryId` (null: from before the first). */
  async function adjacent(entryId: number | null, direction: 'next' | 'previous'): Promise<TocEntry | null> {
    const book = bookId()
    return book == null ? null : getBookTocAdjacent(book, entryId, direction, titles.value)
  }

  /** The first main entry on a line. */
  async function entryByLineId(lineId: number): Promise<TocEntry | null> {
    const book = bookId()
    return book == null ? null : getBookTocEntryByLineId(book, lineId, titles.value)
  }

  /** The section a heading line opens, [fromIndex, toIndex) (null toIndex: to the end); null when no heading. */
  async function headingSection(lineId: number) {
    const book = bookId()
    return book == null ? null : getBookTocHeadingSection(book, lineId, titles.value)
  }

  /** The commentary's TOC-section step candidates (see getBookTocCommentaryCandidates). */
  async function commentaryCandidates(lineId: number, direction: 'next' | 'previous') {
    const book = bookId()
    return book == null ? null : getBookTocCommentaryCandidates(book, lineId, direction, titles.value)
  }

  /** A scanned PDF's outline rows matched to the TOC (see getBookTocScannedMatch). */
  async function scannedMatch(outlineTexts: string[]) {
    const book = bookId()
    return book == null ? null : getBookTocScannedMatch(book, outlineTexts, titles.value)
  }

  /** Heading line ids per block of HEADING_BLOCK lines (bounded). */
  const headingBlocks = new Map<number, Promise<Set<number>>>()
  function headingBlock(block: number): Promise<Set<number>> {
    let known = headingBlocks.get(block)
    if (known) return known
    const book = bookId()
    if (book == null) return Promise.resolve(new Set())
    const from = block * HEADING_BLOCK
    known = getBookTocInLineRange(book, from, from + HEADING_BLOCK - 1, titles.value)
      .then((r) => new Set(r.main.flatMap((e) => (e.lineId != null ? [e.lineId] : []))))
    known.catch(() => headingBlocks.delete(block))
    if (headingBlocks.size >= HEADING_BLOCK_CACHE_SIZE) headingBlocks.delete(headingBlocks.keys().next().value!)
    headingBlocks.set(block, known)
    return known
  }

  /** The ids of the main TOC's heading lines among the lines [fromIndex, toIndex]. */
  async function headingLineIds(fromIndex: number, toIndex: number): Promise<Set<number>> {
    const sets = []
    for (let block = Math.floor(fromIndex / HEADING_BLOCK); block <= Math.floor(toIndex / HEADING_BLOCK); block++) sets.push(headingBlock(block))
    const all = new Set<number>()
    for (const set of await Promise.all(sets)) for (const lineId of set) all.add(lineId)
    return all
  }

  // ── Loading ───────────────────────────────────────────────────────────────

  async function load(id: number) {
    const asked = ++generation
    loading.value = true
    error.value = null
    forgetAtLine()
    pathById.clear()
    headingBlocks.clear()
    try {
      const first = await getBookTocOutline(id)
      if (asked !== generation) return
      // The titles depend on the structures: the outline the page keeps is the one asked
      // with them, so the service's cached view is built once with our names.
      outline.value = first
      if (first.structures.length) {
        const second = await getBookTocOutline(id, titles.value)
        if (asked !== generation) return
        outline.value = second
        // Answers asked before the titles were known name the alt group rows otherwise.
        forgetAtLine()
      }
      const [tiers, labels] = await Promise.all([
        getBookTocLandmarks(id, titles.value),
        // Small: only the lines that carry a label (the service builds them from every structure).
        getBookTocLabels(id, 0, 2147483647, titles.value),
      ])
      if (asked !== generation) return
      landmarkTiers.value = tiers
      headingLines.value = [...new Set(tiers.flat())].sort((a, b) => a - b)
      altTocLabelMap.value = labels
    } catch (e) {
      if (asked !== generation) return
      outline.value = null
      headingLines.value = []
      error.value = e instanceof Error ? e.message : t('bookView.toc.loadError')
    } finally {
      if (asked === generation) {
        loading.value = false
        tocLoaded.value = true
      }
    }
  }

  watch(
    bookId,
    (id) => {
      if (id == null) return
      tocLoaded.value = false
      outline.value = null
      landmarkTiers.value = []
      headingLines.value = null
      altTocLabelMap.value = new Map()
      void load(id)
    },
    { immediate: true },
  )

  return {
    outline,
    titles,
    hasToc,
    hasAlt,
    loading,
    tocLoaded,
    error,
    atLineVersion,
    ensureAtLine,
    peekAtLine,
    getActiveTocEntry,
    getActiveAltTocEntry,
    getAltTocPaths,
    getTocPath,
    ensureTocPath,
    landmarkTiers,
    headingLines,
    altTocLabelMap,
    entryById,
    entryByLineId,
    adjacent,
    headingSection,
    commentaryCandidates,
    scannedMatch,
    sectionAt,
    headingLineIds,
  }
}
