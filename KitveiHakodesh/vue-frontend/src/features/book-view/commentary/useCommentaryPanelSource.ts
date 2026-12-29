/**
 * Where ONE commentary panel gets its line and its commentary from.
 *
 * Normally that is the book: the line the reader picked there (and that the scroll
 * moves, in the mode of the first open panel), with the one commentary load every
 * such panel shares (`live`). A panel keeps an anchor of its OWN, with its own load, when
 *
 *   - its sync mode differs from the book's (useCommentarySyncMode): it still takes
 *     every line the reader picks, but the scroll moves it in its own mode;
 *   - it was told to stop following the book (a detached panel's toolbar button): it
 *     stays on the line it was on, and only its own section buttons move it.
 *
 * A panel can also be linked to ANOTHER book (useLinkedCommentaryBook): it then shows
 * that book's commentaries, one TOC section of it at a time, and - while it follows the
 * book in a sync mode - the section at the reader's place (`hostLine`, or for documents `hostPlace` titles), resolved by the service.
 *
 * Everything a panel reads about "its line" comes through here, so nothing else
 * has to know which of these it is on. `generation` changes on every switch:
 * the panel's view is keyed on it, because the list it shows is a different one.
 */
import type { CommentaryUserAnnotations } from './commentaryUserAnnotations'
import { computed, effectScope, onScopeDispose, ref, shallowRef, watch, type EffectScope, type Ref, type ShallowRef } from 'vue'
import type { LinkedCommentaryBook } from './useLinkedCommentaryBook'
import { useCommentary, type CommentaryPanelInputs, type StaticCommentaryFilterGroups } from './useCommentary'
import type { CommentarySlot } from '../bookViewTypes'
import { createCommentarySyncFollower, type CommentarySyncFollower, type CommentarySyncMode, type CommentarySyncRegistry } from '../useBookViewScrollSync'
import { logged } from '@/utils/errorLog'
import { prepareParallelPlace } from '@/webview-host/seforimApi'
import type { TocEntry } from '@/webview-host/queries.types'
import type { SearchableTree } from '../toc/tocSearchUtils'

type SectionRange = { fromIndex: number; toIndex: number }

/** The book's own line, which every panel that follows the book shows. */
export interface LiveCommentarySource {
  selectedLineId: Ref<number | null>
  commentaryLineId: Ref<number | null>
  /** The lines the commentary covers when a whole section or a range is picked. */
  sectionLineIds: () => number[] | null
  sectionRange: () => SectionRange | null
  /** Where every commentary source of this book view keeps the user's notes and highlights. */
  userAnnotations: CommentaryUserAnnotations
  /** The book's static filter-tree groups, read once and shared by the panels. */
  staticFilter: StaticCommentaryFilterGroups
  /** The scroll sync's followers: a panel's own anchor joins them while it follows the book. */
  sync: CommentarySyncRegistry
  /** The mode the book's own line follows the scroll in (the first open panel's). */
  liveSyncMode: () => CommentarySyncMode
  /** The section a TOC heading line opens; null for any other line. */
  headingSectionRange: (lineId: number | null) => SectionRange | null
  /** A range's line ids, null until all of them are loaded (ensureLineIds fetches them). */
  sectionLineIdsIn: (range: SectionRange | null) => number[] | null
  ensureLineIds: (start: number, end: number) => Promise<void>
  /** The book's TOC: a panel's TOC tree loads the commentary of one section. */
  tocEntries: () => TocEntry[]
  tocSearchTree: () => SearchableTree | undefined
  /** Selects a TOC entry's line in the book, as a click on it would (no scroll). */
  selectTocEntryLine: (entry: TocEntry) => void
  /**
   * The titles of the reader's place, root first (its TOC path), or null when unknown:
   * a panel linked to another book follows the matching section of it.
   */
  hostPlace: () => readonly string[] | null
  /**
   * The reader's line in a library book (the book view), or null: a linked panel follows the
   * place the service resolves for it. Hosts with no book line (documents) give `hostPlace`.
   */
  hostLine?: () => { bookId: number; lineId: number } | null
  /** The line at the top of the text now, null while no lines are drawn. */
  topLine?: () => { bookId: number; lineId: number } | null
}

/** A panel's own line, held while it does not share the book's. */
export interface OwnCommentaryAnchor {
  selectedLineId: Ref<number | null>
  commentaryLineId: Ref<number | null>
  /** Back to a single line: the anchor moved off the section or range it was taken on. */
  clearSection: () => void
}

interface OwnSource extends OwnCommentaryAnchor {
  scope: EffectScope
  /** The anchor's selection: its section or range ids, and its range. */
  lineIds: () => number[] | null
  range: () => SectionRange | null
  follower: CommentarySyncFollower
}

export function useCommentaryPanelSource(
  slot: CommentarySlot,
  bookId: number | undefined,
  live: LiveCommentarySource,
  followsBook: Ref<boolean>,
  syncMode: Ref<CommentarySyncMode>,
  /** A closed panel needs no line of its own: nothing would show it. */
  visible: Ref<boolean>,
  /** What of the panel decides its list (bound once the panel's pin and filter exist). */
  inputs: CommentaryPanelInputs,
  /** The other book the panel shows the commentaries of, or null for the book itself. */
  linked: ShallowRef<LinkedCommentaryBook | null>,
  /** The panel shows the grouped list (not one commentary as a book): without it none is read. */
  showsList: () => boolean,
) {
  const own = shallowRef<OwnSource | null>(null)
  /**
   * The heading line of a TOC section picked in this panel's TOC tree: the panel shows that
   * section's commentary on a line of its own, and the scroll does not move it, until the
   * reader picks a line in the book or changes the panel's sync.
   */
  const tocPickLineId = ref<number | null>(null)
  const generation = ref(0)

  function createOwnSource(): OwnSource {
    // Its own scope: it lives until the panel shares the book's line again, not as long
    // as whatever happened to be running when it was created.
    const scope = effectScope(true)
    return scope.run(() => {
      const selectedLineId = ref(live.selectedLineId.value)
      const commentaryLineId = ref(live.commentaryLineId.value)
      // The book's section or shift-click range, taken with the line. It stays while the
      // anchor is still on that line; once the anchor moves on its own, the section is
      // the one its heading line opens (if it is one).
      const taken = shallowRef<{ lineId: number | null; range: SectionRange | null; ids: number[] | null } | null>(null)
      function take() {
        taken.value = { lineId: live.commentaryLineId.value, range: live.sectionRange(), ids: live.sectionLineIds() }
      }
      take()
      // The book's section ids arrive after its line: keep them while on that line.
      watch([live.sectionRange, live.sectionLineIds], () => {
        if (taken.value && taken.value.lineId === commentaryLineId.value && live.commentaryLineId.value === commentaryLineId.value) take()
      })
      function clearSection() {
        taken.value = null
      }
      const isTaken = () => taken.value != null && taken.value.lineId === commentaryLineId.value
      const headingRange = computed(() => (isTaken() ? null : live.headingSectionRange(commentaryLineId.value)))
      watch(headingRange, (range) => {
        if (range && !live.sectionLineIdsIn(range)) {
          void live.ensureLineIds(range.fromIndex, range.toIndex).catch(logged('useCommentaryPanelSource: ensureLineIds'))
        }
      }, { immediate: true })
      const lineIds = () => (isTaken() ? taken.value!.ids : live.sectionLineIdsIn(headingRange.value))
      const range = () => (isTaken() ? taken.value!.range : headingRange.value)

      // Still following the book: every line the reader picks there comes here too (not
      // the book's scroll-sync loads - this panel follows the scroll in its own mode).
      function takeBookLine() {
        selectedLineId.value = live.selectedLineId.value
        commentaryLineId.value = live.commentaryLineId.value
        take()
        // Last: it may release this source (back to the book's line, which is the same now).
        tocPickLineId.value = null
      }
      watch(live.commentaryLineId, (id) => {
        if (!followsBook.value || id === live.sync.lastLiveCommit) return
        takeBookLine()
      })
      // The reader clicked the very line the scroll sync had loaded (no value changed).
      const onReaderPick = () => { if (followsBook.value) takeBookLine() }
      live.sync.readerPicks.add(onReaderPick)
      onScopeDispose(() => live.sync.readerPicks.delete(onReaderPick))
      const follower = createCommentarySyncFollower(
        live.sync,
        () => (followsBook.value && tocPickLineId.value == null ? syncMode.value : 'off'),
        commentaryLineId,
      )
      return { scope, selectedLineId, commentaryLineId, clearSection, lineIds, range, follower }
    })!
  }

  function releaseOwnSource() {
    own.value?.scope.stop()
    own.value = null
  }

  // A panel that does not follow the book keeps its line while it is closed too; one
  // in another mode needs a line of its own only while it shows.
  // A linked panel takes no line of the book at all.
  const needsOwn = computed(() => linked.value == null && (!followsBook.value || tocPickLineId.value != null || (visible.value && syncMode.value !== live.liveSyncMode())))

  function switchSource(needs: boolean) {
    if (needs === (own.value != null)) return
    if (needs) {
      own.value = createOwnSource()
    } else {
      releaseOwnSource()
    }
    generation.value++
  }

  /**
   * Called once every panel of the book view exists (the book's mode reads them all).
   * Sync flush: the panel's view is re-keyed in the same tick the source changes, so it
   * never renders one source's rows against the other's place.
   */
  function start() {
    switchSource(needsOwn.value)
    // No resync here: a panel that opens (or a mode of another panel) takes the book's
    // line as it is - a restored or clicked line is never overwritten. A mode chosen for
    // this panel moves it (the watcher below).
    watch(needsOwn, (needs) => switchSource(needs), { flush: 'sync' })
    // A panel already on its own line whose mode changes, or that follows the book
    // again, moves to the current place at once.
    // A TOC section picked in the panel gives way to the sync, too.
    watch([syncMode, followsBook], () => {
      tocPickLineId.value = null
      if (own.value && followsBook.value) live.sync.resync(own.value.follower)
    })
    // Another book linked (or the panel's own again): a different list, so a new view.
    watch(linked, (book, previous) => {
      previous?.scope.stop()
      tocPickLineId.value = null
      generation.value++
      if (!book) return
      // The service builds both books' small profiles while the linked book's TOC loads.
      const hostBook = live.hostLine?.()?.bookId
      void prepareParallelPlace(hostBook != null ? [book.bookId, hostBook] : [book.bookId])
        .then((r) => { if (r.warning) console.error('useCommentaryPanelSource: prepareParallelPlace', r.warning) })
        .catch(logged('useCommentaryPanelSource: prepareParallelPlace'))
      followHost()
    }, { flush: 'sync' })
    // A linked panel that follows the book goes to the section matching the reader's place.
    watch([live.hostPlace, () => live.hostLine?.(), syncMode, followsBook], () => followHost())
  }

  /**
   * The linked panel was opened by the reader and still owes one move to the reader's place, whatever
   * its sync mode. Kept until the book is linked and the place is known (a PDF's outline pages come late).
   */
  let owesHostPlace = false

  function followHost() {
    const book = linked.value
    if (!book || (!owesHostPlace && (!followsBook.value || syncMode.value === 'off'))) return
    const line = live.hostLine?.()
    const place = line ? null : live.hostPlace()
    if (!line && !place?.length) return
    owesHostPlace = false
    book.follow(line ? { readerBookId: line.bookId, readerLineId: line.lineId } : { titlePath: place! })
  }

  /** Shows the linked book's section at the reader's place once, even with the sync off. */
  function openAtHostPlace() {
    owesHostPlace = true
    followHost()
  }

  /** The reader chose a section (or closed the panel): the owed move is dropped. */
  function dropOwedHostPlace() {
    owesHostPlace = false
  }

  /**
   * Show the commentary of the TOC section this entry heads. A panel that follows the book
   * selects that line in the book (every following panel goes with it; the lines view does
   * not scroll); one that does not keeps it to itself, on a line of its own.
   */
  function loadTocEntry(entry: TocEntry) {
    if (entry.lineId == null) return
    if (linked.value) {
      dropOwedHostPlace()
      linked.value.select(entry)
      return
    }
    if (followsBook.value) {
      tocPickLineId.value = null
      live.selectTocEntryLine(entry)
      return
    }
    tocPickLineId.value = entry.lineId
    const anchor = own.value // created at once: the needsOwn watcher runs on 'sync' flush
    if (!anchor) return
    anchor.clearSection()
    anchor.selectedLineId.value = entry.lineId
    anchor.commentaryLineId.value = entry.lineId
  }

  onScopeDispose(() => {
    releaseOwnSource()
    linked.value?.scope.stop()
  })

  const selectedLineId = computed(() => (linked.value ? linked.value.lineId.value : own.value ? own.value.selectedLineId.value : live.selectedLineId.value))
  const commentaryLineId = computed(() => (linked.value ? linked.value.lineId.value : own.value ? own.value.commentaryLineId.value : live.commentaryLineId.value))

  // The filter tree's catalogue groups: the linked book's, else the book's own.
  const staticFilterOf = () => linked.value?.staticFilter ?? live.staticFilter
  const staticFilter: StaticCommentaryFilterGroups = {
    groups: computed(() => staticFilterOf().groups.value),
    loaded: computed(() => staticFilterOf().loaded.value),
    ensure: () => staticFilterOf().ensure(),
  }

  // This panel's list: its own (its commentator, its filter, its window), for the book's line
  // or its own anchor. A closed panel reads nothing (and frees what it held).
  const data = useCommentary(
    {
      lineId: () => (visible.value && showsList() ? commentaryLineId.value : null),
      lineIds: () => (linked.value ? null : own.value ? own.value.lineIds() : live.sectionLineIds()),
      bookId: () => linked.value?.bookId ?? bookId,
      range: () => (linked.value ? linked.value.range.value : own.value ? own.value.range() : live.sectionRange()),
    },
    inputs,
    live.userAnnotations,
    staticFilter,
  )

  return {
    data,
    groups: data.groups,
    loading: data.loading,
    loadError: data.loadError,
    selectedLineId,
    commentaryLineId,
    /** The panel's own anchor while it does not share the book's line, else null. */
    ownAnchor: computed<OwnCommentaryAnchor | null>(() => own.value),
    generation,
    start,
    loadTocEntry,
    openAtHostPlace,
    dropOwedHostPlace,
    /** The book's commentaries, whatever the line (the linked book's while one is linked). */
    staticFilter,
    tocEntries: () => (linked.value ? linked.value.tocEntries.value : live.tocEntries()),
    tocSearchTree: () => (linked.value ? linked.value.tocSearchTree.value : live.tocSearchTree()),
    /** The TOC entry's heading line picked in this panel, while it shows that section. */
    tocPickLineId,
    /** The heading line of the section the panel's TOC tab marks (a linked book's shown section). */
    activeTocLineId: computed(() => (linked.value ? linked.value.entry.value?.lineId ?? null : tocPickLineId.value)),
    /** A linked book with no section matching the reader's place. */
    noTocMatch: computed(() => linked.value?.noMatch.value === true),
  }
}

export type CommentaryPanelSource = ReturnType<typeof useCommentaryPanelSource>
