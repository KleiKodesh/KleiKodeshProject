import { t, i18n } from '@/i18n'
import { ref, shallowRef, computed, watch, onScopeDispose } from 'vue'
import {
  getBookTocOutline, getBookTocAtLine, getBookTocPath,
  type BookTocOutline, type BookTocTitles, type BookTocAtLine,
} from '@/webview-host/seforimApi'
import type { TocEntry, AltTocStructure } from '@/webview-host/queries.types'

/**
 * The book's TOC as the book view reads it: never whole. The service holds the book's TOC
 * (Core SeforimDbBookTocView.cs) and answers by window - the panel's rows, the entry at a
 * line, a path, a search. Here: the outline (the panes' sizes and alt structures), the alt
 * structures' pane titles (our translated names, sent with every call so the service's
 * group rows read as shown), and a bounded cache of entry-at-line answers, so a scroll that
 * stays inside a section asks nothing.
 */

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

  // ── Loading ───────────────────────────────────────────────────────────────

  async function load(id: number) {
    const asked = ++generation
    loading.value = true
    error.value = null
    forgetAtLine()
    pathById.clear()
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
      }
    } catch (e) {
      if (asked !== generation) return
      outline.value = null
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
  }
}
