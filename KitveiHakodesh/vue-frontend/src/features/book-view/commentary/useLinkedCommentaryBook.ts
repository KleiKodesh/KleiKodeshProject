/**
 * A commentary panel linked to ANOTHER book than the one it sits beside (the panel's
 * "book" tab): the reader reads book A and the panel shows the commentaries of book B.
 *
 * The panel then shows the commentary of one TOC section of B at a time. Core loads a
 * section's commentary by its line range (book + [fromIndex, toIndex)), so nothing of
 * B's text is read: only its TOC and its line count. The section is picked in the
 * panel's TOC tab, or follows the reader: the host reports its place (a line of a library
 * book, or for a PDF / document the titles of its outline entry or headings) and the service
 * resolves the matching line of B (Core ResolveParallelPlace: links, citations, TOC - indexed
 * reads, never B's whole TOC) together with the TOC section holding it (entry + line range); the
 * panel shows that section. `noMatch` says the last place had none. Following does not use, nor
 * wait for, B's TOC.
 *
 * B's whole TOC is still loaded once, for the panel's TOC tab, the section buttons (next/previous
 * at the same level) and the ranges of sections picked there (no lazy TOC API exists on master:
 * the lazy windowed TOC, 9a1310857 / fb5b0a9d8, was reverted in 7a2077645 and lives on branch
 * book-toc-lazy-session-2026-12-11).
 *
 * Lives in its own effect scope: dropped (and its TOC with it) when the panel goes back
 * to its own book or links another.
 */
import { computed, effectScope, markRaw, ref, shallowRef, type ComputedRef, type EffectScope, type Ref, type ShallowRef } from 'vue'
import { getAllTocEntries, getBookById, getLineIds, resolveParallelPlace, type ParallelSection } from '@/webview-host/seforimApi'
import { logged } from '@/utils/errorLog'
import { SearchableTree, stripTocTitleRoots } from '../toc/tocSearchUtils'
import { useStaticCommentaryFilterGroups, type StaticCommentaryFilterGroups } from './useCommentary'
import type { TocEntry } from '@/webview-host/queries.types'

type SectionRange = { fromIndex: number; toIndex: number }
export type HostPlace = { readerBookId: number; readerLineId: number } | { titlePath: readonly string[] }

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
  /** Moves to the section at the reader's place: its line in a library book, or a document's titles (root first). */
  follow: (place: HostPlace) => void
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
    /** The section the last follow landed on, as the service gave it (its range needs no TOC). */
    const followed = shallowRef<ParallelSection | null>(null)
    /** Only the newest follow's answer is applied. */
    let followSeq = 0
    /** The last follow found a line but no section: no match once the TOC shows the book has sections. */
    let foundWithoutSection = false

    /** The TOC's own entry for a followed section once the TOC is in, else one built from the answer. */
    function entryOf(section: ParallelSection): TocEntry {
      return tocEntries.value.find((e) => e.id === section.entryId) ?? markRaw({
        id: section.entryId,
        parentId: section.parentId,
        level: section.level,
        hasChildren: false,
        text: section.text,
        lineId: section.lineId,
        lineIndex: section.lineIndex,
      })
    }

    const range = computed<SectionRange | null>(() => {
      const current = entry.value
      const f = followed.value
      if (current && f && current.id === f.entryId) return { fromIndex: f.lineIndex, toIndex: f.endIndex }
      if (!ready.value) return null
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
      followSeq++ // a follow still on its way must not replace the reader's pick
      noMatch.value = false
      followed.value = null
      entry.value = picked
    }

    function follow(place: HostPlace) {
      const seq = ++followSeq
      resolveParallelPlace(place, bookId)
        .then((found) => {
          if (seq !== followSeq || !scope.active) return
          if (found.warning) console.error('useLinkedCommentaryBook: resolveParallelPlace', found.warning)
          const section = found.section
          // A book with no TOC is one section: a found line is in it (no section comes back).
          foundWithoutSection = found.targetLineIndex != null && section == null
          noMatch.value = found.targetLineIndex == null || (foundWithoutSection && ready.value && tocEntries.value.some((e) => e.lineId != null))
          if (!section) return
          followed.value = section
          entry.value = entryOf(section)
        })
        .catch(logged('useLinkedCommentaryBook: resolveParallelPlace'))
    }

    function step(direction: 1 | -1) {
      const current = entry.value
      const entries = tocEntries.value
      if (!current) return
      const index = entries.indexOf(current)
      if (index < 0) {
        // A followed section the TOC list does not hold (its title root is stripped): step by line.
        const at = current.lineIndex ?? -1
        let near: TocEntry | undefined
        for (const e of entries) {
          if (e.lineId == null || e.lineIndex == null) continue
          if (direction === 1 && e.lineIndex > at) { near = e; break }
          if (direction === -1 && e.lineIndex < at) near = e
        }
        if (near) select(near)
        return
      }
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
        if (!entries.some((e) => e.lineId != null) && totalLines.value > 0) {
          firstLineId.value = (await getLineIds(bookId, 0, 1))[0] || null
        }
      })
      .catch(logged('useLinkedCommentaryBook: load'))
      .finally(() => {
        ready.value = true
        // A section followed before the TOC came in: swap in the TOC's own entry (section buttons).
        const f = followed.value
        if (f && entry.value?.id === f.entryId) entry.value = entryOf(f)
        else if (!entry.value) {
          const restored = openEntryId == null ? undefined : tocEntries.value.find((e) => e.id === openEntryId)
          // Not select(): a follow on its way still wins over the restored section.
          if (restored?.lineId != null) entry.value = restored
        }
        if (foundWithoutSection && tocEntries.value.some((e) => e.lineId != null)) noMatch.value = true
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
