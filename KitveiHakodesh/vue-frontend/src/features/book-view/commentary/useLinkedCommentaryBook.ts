/**
 * A commentary panel linked to ANOTHER book than the one it sits beside (the panel's
 * "book" tab): the reader reads book A and the panel shows the commentaries of book B.
 *
 * The panel then shows the commentary of one TOC section of B at a time. Core loads a
 * section's commentary by its line range (book + [fromIndex, toIndex)), so nothing of
 * B's text is read: only its TOC and its line count. The section is picked in the
 * panel's TOC tab, or follows the reader: the host reports the titles of the place it
 * is at (a TOC path, a PDF outline entry, a document heading) and `follow` finds B's
 * matching section (tocTitleMatch). `noMatch` says the last place had none.
 *
 * Lives in its own effect scope: dropped (and its TOC with it) when the panel goes back
 * to its own book or links another.
 */
import { computed, effectScope, markRaw, ref, shallowRef, type ComputedRef, type EffectScope, type Ref, type ShallowRef } from 'vue'
import { getAllTocEntries, getBookById, getLineIds } from '@/webview-host/seforimApi'
import { logged } from '@/utils/errorLog'
import { SearchableTree, stripTocTitleRoots } from '../toc/tocSearchUtils'
import { buildTocMatchIndex, matchTocPath } from './tocTitleMatch'
import { useStaticCommentaryFilterGroups, type StaticCommentaryFilterGroups } from './useCommentary'
import type { TocEntry } from '@/webview-host/queries.types'

type SectionRange = { fromIndex: number; toIndex: number }

export interface LinkedCommentaryBook {
  bookId: number
  title: string
  tocEntries: ShallowRef<TocEntry[]>
  tocSearchTree: ShallowRef<SearchableTree | undefined>
  /** The TOC and the line count are in (or failed: then the book shows no section). */
  ready: Ref<boolean>
  /** The section shown; null before one is picked (or for a book with no TOC: the whole book). */
  entry: ShallowRef<TocEntry | null>
  /** The section to save: the one shown, or until the TOC is in, the one it opens on. */
  savedEntryId: () => number | null
  /** The line the commentary list is loaded for: the section's heading line. */
  lineId: ComputedRef<number | null>
  range: ComputedRef<SectionRange | null>
  /** The last place followed had no matching section in this book. */
  noMatch: Ref<boolean>
  staticFilter: StaticCommentaryFilterGroups
  select: (entry: TocEntry) => void
  /** Moves to the section matching a place given by its titles (root first). */
  follow: (path: readonly string[]) => void
  /** The next / previous section at the shown one's level (the panel's section buttons). */
  step: (direction: 1 | -1) => void
  scope: EffectScope
}

export function createLinkedCommentaryBook(
  bookId: number,
  title: string,
  /** The section to open on (a restored panel's), by TOC entry id. */
  openEntryId: number | null = null,
): LinkedCommentaryBook {
  const scope = effectScope(true)
  return scope.run(() => {
    const tocEntries = shallowRef<TocEntry[]>(markRaw([]))
    const tocSearchTree = shallowRef<SearchableTree | undefined>(undefined)
    const ready = ref(false)
    const totalLines = ref(0)
    const entry = shallowRef<TocEntry | null>(null)
    const noMatch = ref(false)
    /** For a book with no TOC: its first line (the whole book is one section). */
    const firstLineId = ref<number | null>(null)
    let matchIndex: ReturnType<typeof buildTocMatchIndex> | null = null
    /** A place asked for before the TOC arrived: followed once it does. */
    let pendingPath: readonly string[] | null = null

    const range = computed<SectionRange | null>(() => {
      if (!ready.value) return null
      const current = entry.value
      if (!current) return firstLineId.value != null && totalLines.value > 0 ? { fromIndex: 0, toIndex: totalLines.value } : null
      if (current.lineIndex == null) return null
      const entries = tocEntries.value
      const index = entries.indexOf(current)
      const next = entries.slice(index + 1).find((e) => e.lineIndex != null && e.level <= current.level)
      return { fromIndex: current.lineIndex, toIndex: next?.lineIndex ?? totalLines.value }
    })
    const lineId = computed(() => (entry.value ? entry.value.lineId : firstLineId.value))

    function select(picked: TocEntry) {
      if (picked.lineId == null) return
      noMatch.value = false
      entry.value = picked
    }

    function follow(path: readonly string[]) {
      if (!ready.value) { pendingPath = path; return }
      if (!matchIndex || !path.length) return
      const found = matchTocPath(matchIndex, path)
      noMatch.value = found == null
      if (found) entry.value = found
    }

    function step(direction: 1 | -1) {
      const current = entry.value
      const entries = tocEntries.value
      if (!current) return
      const index = entries.indexOf(current)
      for (let i = index + direction; i >= 0 && i < entries.length; i += direction) {
        const candidate = entries[i]!
        if (candidate.level === current.level && candidate.lineId != null) { select(candidate); return }
      }
    }

    void Promise.all([getAllTocEntries(bookId), getBookById(bookId)])
      .then(async ([rows, info]) => {
        const entries = markRaw(stripTocTitleRoots(rows, info?.title ?? title, { singleRootOnly: true, bookId, inPlace: true }))
        totalLines.value = info?.totalLines ?? 0
        tocEntries.value = entries
        tocSearchTree.value = new SearchableTree(entries)
        matchIndex = buildTocMatchIndex(entries)
        if (!entries.some((e) => e.lineId != null) && totalLines.value > 0) {
          firstLineId.value = (await getLineIds(bookId, 0, 1))[0] || null
        }
      })
      .catch(logged('useLinkedCommentaryBook: load'))
      .finally(() => {
        ready.value = true
        const restored = openEntryId == null ? undefined : tocEntries.value.find((e) => e.id === openEntryId)
        if (restored) select(restored)
        if (pendingPath) follow(pendingPath)
        pendingPath = null
        // Nothing followed: the book opens on its first section.
        if (!entry.value) {
          const first = tocEntries.value.find((e) => e.lineId != null)
          if (first) entry.value = first
        }
      })

    return {
      bookId,
      title,
      tocEntries,
      tocSearchTree,
      ready,
      entry,
      savedEntryId: () => entry.value?.id ?? (ready.value ? null : openEntryId),
      lineId,
      range,
      noMatch,
      staticFilter: useStaticCommentaryFilterGroups(bookId),
      select,
      follow,
      step,
      scope,
    }
  })!
}
