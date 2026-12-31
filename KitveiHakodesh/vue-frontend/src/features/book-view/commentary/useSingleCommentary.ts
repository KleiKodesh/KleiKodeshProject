/**
 * A commentary panel's SINGLE mode: instead of every commentator's words on the line, the
 * panel shows ONE commentary as a whole book, in the lines view itself (BookViewLinesBase,
 * wrapped by SingleCommentaryText) - its own windowed lines, its own in-book search.
 *
 * The book shown is the panel's commentator (usePinnedCommentary's pin), so what picks,
 * restores or links a commentator works the same in both modes, and leaving the mode shows the
 * grouped list on the commentator just read.
 *
 * It follows the panel's line (useCommentaryPanelSource's commentaryLineId, which already holds
 * the line clicked, the panel's sync mode, "follow the book" and a linked book): the service
 * finds the matching place in the commentary (Core ResolveParallelPlace: links, citations, TOC)
 * and the view goes there; with no match it stays where it is. One way only: reading the
 * commentary never moves the text.
 *
 * Lives with the panel, not with its view: a panel moved to its own window (or redrawn) opens
 * where it was. A windowed scroller takes its start row at creation, so the view is drawn only
 * once the place is known (`ready`).
 */
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { resolveParallelPlace } from '@/webview-host/seforimApi'
import { logged } from '@/utils/errorLog'
import type { ReaderSearchOptions } from '@/composables/useReaderSearchOptions'
import { useBookViewSearch } from '../useBookViewSearch'
import { useLines } from '../lines/useBookViewLinesTable'
import { createWordLinkTreatments } from '../lines/useWordLinkAnchors'
import { injectBookWordLinkTargets } from '../lines/bookWordLinkTargets'
import type { ScrollToLineOptions } from '../lines/useBookViewLinesNavigation'
import type { PinnedCommentaryGroup, SingleCommentaryPersistState } from '../bookViewTypes'
import { detailedGroup, type CommentaryGroup, type StaticCommentaryFilterGroups } from './useCommentary'

/** A book listed without details of its own. */
const EMPTY_DETAILS = { path: '', fullTitle: '', category: '', connectionTypes: [] as string[] }

interface BookLine { bookId: number; lineId: number }

/** What the single mode drives of its view while one is drawn. */
export interface SingleCommentaryTextView {
  scrollToLine: (lineIndex: number, options?: ScrollToLineOptions) => unknown
  retainedLineRanges: () => ReadonlyArray<readonly [number, number]>
  onLinesTextEvicted: (lineIds: number[]) => void
}

export function useSingleCommentary(options: {
  /** The mode is on (the panel's own switch). */
  isOn: Ref<boolean>
  /** The panel is open: a closed one holds no text and follows nothing. */
  visible: Ref<boolean>
  /** The panel's commentator: the book shown. */
  pinned: Ref<PinnedCommentaryGroup | null>
  /** The panel knows its commentator, or knows that it has no default. */
  isPinSettled: () => boolean
  pinExplicitly: (bookId: number) => void
  /** The line the panel follows, null before the reader picked one. */
  anchor: () => BookLine | null
  /** The reader's place in the book, where the commentary opens while no line is picked. */
  readerPlace: () => BookLine | null
  /** Every commentary on the book, whatever the line. */
  commentaries: StaticCommentaryFilterGroups
  /** The lines the text's opening landing put the panels on (CommentarySyncRegistry): not the reader's move. */
  openingLineIds?: ReadonlySet<number>
  /** The view's search options. */
  searchOptions: ReaderSearchOptions
}) {
  const { isOn } = options
  const showing = computed(() => isOn.value && options.visible.value)
  const bookId = computed(() => (showing.value ? options.pinned.value?.bookId : undefined))

  const text = shallowRef<SingleCommentaryTextView | null>(null)
  const table = useLines(() => bookId.value, {
    retainedRanges: () => text.value?.retainedLineRanges() ?? [],
    onTextEvicted: (lineIds) => text.value?.onLinesTextEvicted(lineIds),
    wordLinkTreatments: createWordLinkTreatments(injectBookWordLinkTargets()),
  })

  // ── The commentaries offered ────────────────────────────────────────────────
  /**
   * One entry per book (the catalogue lists a book once per section), and the book shown first
   * when it is not among them (a linked source chosen in the list).
   */
  const groups = computed<CommentaryGroup[]>(() => {
    const byBook = new Map<number, CommentaryGroup>()
    for (const listed of options.commentaries.groups.value) if (!byBook.has(listed.bookId)) byBook.set(listed.bookId, listed)
    const shown = options.pinned.value
    const extra = shown && options.commentaries.loaded.value && !byBook.has(shown.bookId)
      ? [detailedGroup({ ...EMPTY_DETAILS, bookId: shown.bookId, bookTitle: shown.bookTitle || table.title.value, sectionLabel: shown.sectionLabel, subSectionLabel: shown.subSectionLabel })]
      : []
    return [...extra, ...byBook.values()]
  })
  const bookTitle = computed(() =>
    groups.value.find((group) => group.bookId === bookId.value)?.bookTitle || options.pinned.value?.bookTitle || table.title.value)
  const ensureCommentaries = () => options.commentaries.ensure().catch(logged('useSingleCommentary: commentaries'))
  // Again for another book linked to the panel: its commentaries are not read yet.
  watch(
    [() => showing.value && !options.commentaries.loaded.value, options.commentaries.groups],
    ([needed]) => { if (needed) void ensureCommentaries() },
    { immediate: true },
  )
  // A panel with no commentator (no default at its rank) shows the book's first commentary.
  watch(
    () => (showing.value && options.pinned.value == null && options.isPinSettled() ? groups.value[0]?.bookId : undefined),
    (first) => { if (first != null) options.pinExplicitly(first) },
  )

  // ── The place ───────────────────────────────────────────────────────────────
  /** The view's place in `bookId` (its top line, pixels into it): where a view is created. */
  const place = shallowRef<SingleCommentaryPersistState['place']>(null)
  /** The first line wholly in view: where the search counts from. */
  const topLineIndex = ref(0)
  /** The last line followed: the same line again never moves the reader (a reopened or restored panel). */
  const followedLineId = ref<number | null>(null)
  /** The book whose place is known and which is being read from it. */
  const readyBookId = ref<number>()
  /** A view may be created. Tied to the book: false in the same moment another one is picked. */
  const ready = computed(() => bookId.value != null && readyBookId.value === bookId.value)
  /**
   * Restored, and the reader has not moved to another line yet. The lines that arrive while the
   * book opens (its saved selected line, the line its landing comes to rest on) are the ones the
   * saved place already belongs to.
   */
  let restored: { selectedLineId: number | null; atSamePlace: boolean } | null = null
  function isFollowed(lineId: number): boolean {
    if (lineId === followedLineId.value) return true
    if (restored && (lineId === restored.selectedLineId || (restored.atSamePlace && options.openingLineIds?.has(lineId)))) return true
    restored = null
    return false
  }
  let placeSeq = 0

  /** The commentary's line at the matching place, or null when there is none. */
  async function matchingLine(line: BookLine, targetBookId: number): Promise<number | null> {
    const found = await resolveParallelPlace({ readerBookId: line.bookId, readerLineId: line.lineId }, targetBookId)
      .catch(logged('useSingleCommentary: resolveParallelPlace', null))
    if (found?.warning) console.error('useSingleCommentary: resolveParallelPlace', found.warning)
    return found?.targetLineIndex ?? null
  }

  function setPlace(id: number, lineIndex: number, offsetPx: number) {
    place.value = { bookId: id, lineIndex, offsetPx }
    topLineIndex.value = lineIndex
  }

  /** A book to show: finds where, then reads it from there. */
  async function openBook(id: number) {
    const seq = ++placeSeq
    const line = options.anchor()
    const kept = place.value?.bookId === id ? place.value : null
    const staysPut = kept != null && (!line || isFollowed(line.lineId))
    const from = staysPut ? null : line ?? options.readerPlace()
    // The commentaries too: the view is created with the book's title.
    const [found] = await Promise.all([from ? matchingLine(from, id) : null, ensureCommentaries()])
    if (seq !== placeSeq || bookId.value !== id) return
    if (line && !staysPut) {
      followedLineId.value = line.lineId
      restored = null
    }
    if (found != null) setPlace(id, found, 0)
    else if (!kept) setPlace(id, 0, 0)
    table.open(place.value!.lineIndex)
    readyBookId.value = id
  }

  async function follow(line: BookLine, id: number) {
    const seq = ++placeSeq
    const found = await matchingLine(line, id)
    if (seq !== placeSeq || bookId.value !== id) return
    followedLineId.value = line.lineId
    if (found == null) return
    setPlace(id, found, 0)
    void text.value?.scrollToLine(found)
  }

  // After useLines' own watcher of the book, which readies its table for it. Post: the book and
  // the line can change together (a linked book), and are then looked at once.
  watch(
    [bookId, () => options.anchor()?.lineId],
    ([id], [previousId]) => {
      if (id !== previousId) {
        readyBookId.value = undefined
        placeSeq++
      }
      if (id == null) return
      if (!ready.value) { void openBook(id); return }
      const line = options.anchor()
      if (!line || isFollowed(line.lineId)) {
        placeSeq++ // back on the line followed: an answer still on its way for another is dropped
        return
      }
      void follow(line, id)
    },
    { flush: 'post' },
  )

  /** The view reports every scroll. */
  function onScrolled(lineIndex: number, offsetPx: number, firstFullLineIndex: number) {
    if (bookId.value == null) return
    setPlace(bookId.value, lineIndex, offsetPx)
    topLineIndex.value = firstFullLineIndex
  }

  /** The view drawn registers itself; the returned call takes it off (the next one may be on already). */
  function attachText(view: SingleCommentaryTextView): () => void {
    text.value = view
    return () => { if (text.value === view) text.value = null }
  }

  // ── Search: the whole commentary ────────────────────────────────────────────
  const search = useBookViewSearch({
    bookId: () => bookId.value,
    activeVersionId: () => null,
    lineCount: () => table.lines.value.length,
    currentLineIndex: () => topLineIndex.value,
    readQuery: (query) => options.searchOptions.read(query),
    optionsVersion: () => options.searchOptions.version.value,
  })

  // ── Saved state ─────────────────────────────────────────────────────────────
  function persistState(): SingleCommentaryPersistState | null {
    if (!isOn.value) return null
    return { place: place.value ? { ...place.value } : null, followedLineId: followedLineId.value }
  }
  /** Before the panel's view is drawn, after its commentator is restored. */
  function restore(
    saved: SingleCommentaryPersistState | null | undefined,
    /** The book's own restore: its selected line, and whether it opens where it was left (not at a requested line). */
    book: { selectedLineId: number | null; atSamePlace: boolean } = { selectedLineId: null, atSamePlace: false },
  ) {
    if (!saved) return
    restored = book
    place.value = saved.place ? { ...saved.place } : null
    followedLineId.value = saved.followedLineId
    isOn.value = true
  }

  return {
    isOn,
    bookId,
    bookTitle,
    groups,
    /** `groups` is known. */
    loaded: options.commentaries.loaded,
    table,
    ready,
    /** Where a view created now opens. */
    openingPlace: () => place.value,
    topLineIndex,
    onScrolled,
    attachText,
    scrollToLine: (lineIndex: number, scrollOptions?: ScrollToLineOptions) => { void text.value?.scrollToLine(lineIndex, scrollOptions) },
    search,
    persistState,
    restore,
  }
}

export type SingleCommentary = ReturnType<typeof useSingleCommentary>
