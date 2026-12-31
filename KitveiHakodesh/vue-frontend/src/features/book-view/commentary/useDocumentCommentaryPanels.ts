/**
 * The commentary panels of a reading view that has no library book of its own - the PDF
 * viewer and FastDocView. They are the book view's panels (useCommentaryPanelSlot), each
 * always linked to a library book (useLinkedCommentaryBook): by default the book whose
 * title the file's name gives (`defaultBookName`, the word "על" disregarded) - or the text book a
 * scanned edition was opened from (`defaultBookId`) - else the one
 * the reader picks in the panel's book tab. A panel follows the reader's place (`hostPlace`:
 * the titles of the PDF's outline entry or the document's headings at the place shown) to
 * the matching section of its book while its sync mode is on; with the sync off it goes there
 * once, each time the reader opens it (a restored open panel stays on its saved section).
 *
 * CommentaryPanelsLayout draws them; `persistState` / `restore` carry each panel's state with
 * the view's own saved state (its tab state and its "last place" memory).
 */
import { computed, ref, watch, type Ref } from 'vue'
import { findBooksByName, getBookById } from '@/webview-host/seforimApi'
import { logged } from '@/utils/errorLog'
import { createCommentaryUserAnnotations } from './commentaryUserAnnotations'
import { useStaticCommentaryFilterGroups, type CommentaryGroup } from './useCommentary'
import { useReaderSearchOptions } from '@/composables/useReaderSearchOptions'
import { useCommentaryPanelSlot, type CommentaryPanel, type CommentaryViewInstance } from './useCommentaryPanelSlot'
import { createCommentarySyncRegistry } from '../useBookViewScrollSync'
import { useBookViewCommentaryAnnotations } from '../useBookViewCommentaryAnnotations'
import { serializeCommentaryCheckState, hydrateCommentaryCheckState, hasCommentaryCheckState } from './uncheckedCommentaryBooks'
import { COMMENTARY_SLOTS, type CommentaryPanelPersistState, type CommentaryPanelPersistStates, type CommentarySlot } from '../bookViewTypes'
import type { CommentaryHostSharedProps } from './CommentaryPanelsLayout.vue'

type ViewRef = () => CommentaryViewInstance | null

/** The library titles a file's name may stand for, best first: the part after "על", the name without it, the name. */
export function bookNameCandidates(fileName: string): string[] {
  const words = fileTitle(fileName).split(' ')
  const at = words.indexOf('על')
  return [...new Set([at >= 0 ? words.slice(at + 1).join(' ') : '', ...ownBookNameCandidates(fileName).reverse()].filter(Boolean))]
}

/** The titles of the book the file itself is (a commentary "X על Y" is X's book, never Y): the name, then without "על". */
export function ownBookNameCandidates(fileName: string): string[] {
  return ownBookTitleCandidates(fileTitle(fileName))
}

/** The same for a book's title (a catalog's, not a file name: its dots and slashes are its own). */
export function ownBookTitleCandidates(title: string): string[] {
  return [...new Set([title, title.split(' ').filter((word) => word !== 'על').join(' ')].filter(Boolean))]
}

/** A file's name without its folder and extension, its underscores as spaces. */
function fileTitle(fileName: string): string {
  const base = fileName.substring(Math.max(fileName.lastIndexOf('\\'), fileName.lastIndexOf('/')) + 1)
  return base.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
}

export function useDocumentCommentaryPanels(options: {
  tabId: string
  /** The file's name: the default book of every panel is the library book it names. */
  defaultBookName: () => string | null
  /** The text book a scanned edition of it was opened from: the default book, ahead of the file's name. */
  defaultBookId?: () => number | null
  /** The PDF is a scanned edition of the default book: its panels leave out the commentaries printed on the page. */
  scannedEdition?: () => boolean
  /** The titles of the reader's place, root first, or null when unknown. */
  hostPlace: () => readonly string[] | null
  /** Each panel's view (CommentaryPanelsLayout.view). */
  viewRefs: Record<CommentarySlot, ViewRef>
}) {
  const userAnnotations = createCommentaryUserAnnotations()
  /** Every panel's default book (below). */
  const defaultBook = ref<{ bookId: number; title: string } | null>(null)
  // No book of its own: no line to pick, no TOC, nothing that follows a scroll of lines.
  const noLine = ref<number | null>(null)
  const shared = {
    bookId: undefined,
    hostPlace: options.hostPlace,
    sync: createCommentarySyncRegistry(),
    liveSyncMode: () => 'off' as const,
    headingSectionRange: () => null,
    sectionLineIdsIn: () => null,
    ensureLineIds: () => Promise.resolve(),
    tocEntries: () => [],
    tocSearchTree: () => undefined,
    selectTocEntryLine: () => {},
    scannedDafBookTitle: () => (options.scannedEdition?.() ? defaultBook.value?.title ?? null : null),
    sectionLineIds: () => null,
    sectionRange: () => null,
    userAnnotations,
    staticFilter: useStaticCommentaryFilterGroups(undefined),
    selectedLineId: noLine,
    commentaryLineId: noLine,
    hasCommentaries: ref(false),
    searchOptions: useReaderSearchOptions(),
    lines: () => ({ loadedCount: 0 }),
    getHighlightsForLine: (lineId: number) => annotations.getHighlightsForLine(lineId),
    getNotesForLine: (lineId: number) => annotations.getNotesForLine(lineId),
    getWordLinkAnchorsForLine: (lineId: number) => annotations.getWordLinkAnchorsForLine(lineId),
    getLineNotesForLine: (lineId: number) => annotations.getLineNotesForLine(lineId),
  }

  const panels = Object.fromEntries(
    COMMENTARY_SLOTS.map((slot) => [slot, useCommentaryPanelSlot(slot, options.tabId, options.viewRefs[slot], shared)]),
  ) as Record<CommentarySlot, CommentaryPanel>
  for (const slot of COMMENTARY_SLOTS) panels[slot].source.start()

  const annotationGroups = computed<CommentaryGroup[]>(() => {
    const seen = new Set<CommentaryGroup>()
    for (const slot of COMMENTARY_SLOTS) for (const group of panels[slot].groupsForDisplay.value) seen.add(group)
    return [...seen]
  })
  const annotations = useBookViewCommentaryAnnotations(
    () => annotationGroups.value,
    (lineId) => {
      for (const slot of COMMENTARY_SLOTS) {
        const bookId = panels[slot].source.data.bookIdOfLine(lineId)
        if (bookId != null) return bookId
      }
      return undefined
    },
    userAnnotations,
  )

  // ── The default book: the text book the scan was opened from, else the one the file's name names ──
  watch(
    () => [options.defaultBookId?.() ?? null, options.defaultBookName()] as const,
    ([bookId, name]) => {
      defaultBook.value = null
      if (bookId != null) {
        void getBookById(bookId)
          .then((book) => {
            if (book?.title && options.defaultBookId?.() === bookId) defaultBook.value = { bookId, title: book.title }
          })
          .catch(logged('useDocumentCommentaryPanels: getBookById'))
        return
      }
      if (!name) return
      const candidates = bookNameCandidates(name)
      void findBooksByName([candidates.map((title) => ({ title }))])
        .then(async ([bookId]) => {
          if (!bookId) return
          const title = (await getBookById(bookId))?.title ?? candidates[0]!
          if (options.defaultBookName() === name) defaultBook.value = { bookId, title }
        })
        .catch(logged('useDocumentCommentaryPanels: findBooksByName'))
    },
    { immediate: true },
  )
  // A panel the reader opens shows the section at the reader's place, its sync on or off.
  // Sync flush: `restore` tells a panel it brings back from one the reader opens.
  let restoringSection = false
  for (const slot of COMMENTARY_SLOTS) {
    watch(panels[slot].visible, (visible) => {
      if (!visible) panels[slot].source.dropOwedHostPlace()
      else if (!restoringSection) panels[slot].source.openAtHostPlace()
    }, { flush: 'sync' })
  }
  // A panel that opens with no book takes the default one (a restored or picked book stays).
  for (const slot of COMMENTARY_SLOTS) {
    watch(
      [panels[slot].visible, defaultBook],
      ([visible, book]) => {
        if (visible && book && !panels[slot].linked.value) panels[slot].linkBook(book)
      },
      { immediate: true },
    )
  }

  /** What every panel host takes (CommentaryPanelsLayout's sharedProps). */
  const sharedProps = computed<CommentaryHostSharedProps>(() => ({
    bookId: undefined,
    getHighlightsForLine: annotations.getHighlightsForLine,
    applyHighlight: annotations.applyHighlight,
    clearHighlight: annotations.clearHighlight,
    getNotesForLine: annotations.getNotesForLine,
    scheduleWordLinkAnchorsLoad: annotations.scheduleWordLinkAnchorsLoad,
    getLineNotesForLine: annotations.getLineNotesForLine,
    scheduleLineNotesLoad: annotations.scheduleLineNotesLoad,
    prepareExportData: annotations.prepareForLines,
    prepareExportTargets: annotations.prepareForRenderedHtml,
    resolveWordLinkTarget: annotations.resolveWordLinkTarget,
    createNote: annotations.createNote,
    updateNote: annotations.updateNote,
    deleteNote: annotations.deleteNote,
    commentaryTocPaths: annotations.commentaryTocPaths.value,
  }))

  /** A panel's section buttons: the next / previous section of its book. */
  function onNavigateSection(slot: CommentarySlot, direction: 'next' | 'prev', commentaryBookId: number) {
    const book = panels[slot].linked.value
    if (!book) return
    panels[slot].pinExplicitly(commentaryBookId)
    panels[slot].source.dropOwedHostPlace()
    book.step(direction === 'next' ? 1 : -1)
  }

  // ── Saved state ──────────────────────────────────────────────────────────────
  /** Every panel's state, as plain objects (it goes to IndexedDB). */
  function persistState(): CommentaryPanelPersistStates {
    const result: CommentaryPanelPersistStates = {}
    for (const slot of COMMENTARY_SLOTS) {
      const panel = panels[slot]
      const pinned = panel.pinnedCommentaryGroup.value
      const book = panel.linked.value
      result[slot] = {
        visible: panel.visible.value,
        scrollIndex: panel.scrollIndex.value,
        scrollOffset: panel.scrollOffset.value,
        checkState: serializeCommentaryCheckState(panel.scopeKey),
        pinnedGroup: pinned ? { ...pinned } : null,
        fraction: panel.fraction.value,
        linkedBook: book ? { bookId: book.bookId, title: book.title, tocEntryId: book.savedEntryId() } : null,
        single: panel.single.persistState(),
      }
    }
    return result
  }

  /** Brings the panels back as saved (the book first: linking one clears the commentator). */
  function restore(saved: CommentaryPanelPersistStates | null | undefined) {
    for (const slot of COMMENTARY_SLOTS) {
      const state: CommentaryPanelPersistState | undefined = saved?.[slot]
      if (!state) continue
      const panel = panels[slot]
      if (!hasCommentaryCheckState(panel.scopeKey)) hydrateCommentaryCheckState(panel.scopeKey, state.checkState)
      if (state.fraction != null) panel.fraction.value = state.fraction
      if (state.linkedBook) panel.linkBook(state.linkedBook)
      if (state.pinnedGroup) panel.restorePin(state.pinnedGroup)
      panel.single.restore(state.single)
      if (state.scrollIndex != null && state.scrollOffset != null) {
        panel.scrollIndex.value = state.scrollIndex
        panel.scrollOffset.value = state.scrollOffset
      }
      if (state.visible) {
        restoringSection = state.linkedBook?.tocEntryId != null
        panel.visible.value = true
        restoringSection = false
      }
    }
  }

  return { panels, sharedProps, onNavigateSection, persistState, restore, defaultBook: defaultBook as Readonly<Ref<typeof defaultBook.value>> }
}
