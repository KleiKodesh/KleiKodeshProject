import type { TreeViewScrollPosition } from '@/components/treeViewRows'
/**
 * Shared types for the book-view feature.
 * Import from here — never from a component file.
 */

/**
 * The book view hosts three independent commentary panels: one stacked below the
 * text and one on each side of it. They share the fetched commentary of the
 * current line and nothing else - filter tree, pin, scroll position and search
 * are per slot, so each panel can show a different commentator on the same verse.
 *
 * 'side' is the column on the RTL start edge (physically right), 'side-left' the
 * one on the end edge. Both are only reachable on a wide pane (see isWideScreen
 * in BookViewPage); 'bottom' works at any width.
 */
export type { CommentarySlot } from '@/components/readingSearchModes'
import type { CommentarySlot } from '@/components/readingSearchModes'

export const COMMENTARY_SLOTS = ['bottom', 'side', 'side-left'] as const

/** The slots that need a pane wide enough to sit beside the text. */
export const SIDE_COMMENTARY_SLOTS = ['side', 'side-left'] as const

export function isSideCommentarySlot(slot: CommentarySlot): boolean {
  return slot === 'side' || slot === 'side-left'
}

export { searchModeForSlot, slotForSearchMode } from '@/components/readingSearchModes'
export type { SearchMode } from '@/components/readingSearchModes'

/**
 * Visibility state for one commentary entry in the tree panel.
 * bookId + sectionLabel + subSectionLabel uniquely identifies an entry
 * (the same book can appear under multiple sections).
 *
 * isVisible = isChecked: only the checkboxes filter the commentary view. isSearchMatch
 * marks the panel's search results, which are for navigation only (true when no search).
 */
export interface CommentaryVisibilityItem {
  bookId: number
  sectionLabel: string    // e.g. "מפרשים"
  subSectionLabel: string // e.g. "ראשונים", or "" if none
  bookTitle: string       // display name — taken from the live group, never stored
  isChecked: boolean
  isSearchMatch: boolean
}

export function isCommentaryItemVisible(item: CommentaryVisibilityItem): boolean {
  return item.isChecked
}

/** One book of a custom group: enough to check it on any line (its check-tree path). */
export interface CommentaryGroupBook {
  bookId: number
  sectionLabel: string
  subSectionLabel: string
  bookTitle: string
}

/** A custom group: the books a filter search listed when it was saved, under the search's text. */
export interface CommentaryBookGroup {
  name: string
  books: CommentaryGroupBook[]
}

/** Live state for the commentary filter panel. */
export interface CommentaryTreeState {
  /** The + search (only while it is open; not saved). */
  searchQuery: string
  tokens: string[]
  visibilityList: CommentaryVisibilityItem[]
  /** The reader's custom groups, one pill each (CommentaryScopePills). */
  groups: CommentaryBookGroup[]
}

/**
 * The saved form of the above: the reader's custom groups, and nothing else (older records
 * carry the search text instead; it is no longer restored - the search opens from +).
 *
 * `visibilityList` is deliberately NOT persisted. Every field of it is derived —
 * `bookId`/`sectionLabel`/`bookTitle` are book data already in the seforim DB,
 * `isChecked` is a cache over the check-tree (persisted separately as `checkState`),
 * and `isSearchMatch` follows from `searchQuery`. `syncVisibilityList` rebuilds
 * the whole list from the live commentary groups as soon as they load, so a stored
 * copy is overwritten unread — it was ~115 duplicated book titles per panel in every
 * saved record, and restoring it flashed a screen of untitled rows.
 */
export interface CommentaryTreeStatePersist {
  groups?: CommentaryBookGroup[]
}

/**
 * Identifies a specific commentary group by book + section.
 * A book can appear in multiple sections (e.g. once as COMMENTARY and once as
 * REFERENCE), so bookId alone is not a unique key — sectionLabel and
 * subSectionLabel are required to pinpoint the exact group.
 */
export interface PinnedCommentaryGroup {
  bookId: number
  sectionLabel: string      // e.g. "מפרשים"
  subSectionLabel: string   // e.g. "ראשונים", or "" if none
  /** The group's title as shown, kept so the header can show it while the list reloads. */
  bookTitle?: string
  /**
   * True when the READER put the panel on this book (scrolled to it, picked it
   * from the header toolbar, navigated to it); false/absent when it was derived
   * for them - the book's default commentator on a blank slate.
   *
   * The difference decides what happens when the pinned book has no commentary on
   * the next line. A derived default should give way to the next default that
   * does have text; a chosen book must NOT - it keeps its place via the injected
   * "no text for this line" placeholder, so the reader stays on their commentator
   * across lines it happens to skip. Without this distinction the fallback in
   * usePinnedCommentary's groups watcher reassigned the pin before the
   * placeholder could be built, and the panel jumped to another commentator on
   * exactly the lines the placeholder exists to cover.
   */
  chosen?: boolean
}

/**
 * One panel's filter check-tree, flattened for storage. Mirrors the live state in
 * uncheckedCommentaryBooks.ts, which uses Maps and a Set — neither survives the
 * structured clone into IndexedDB.
 *
 * A book entry is [bookId, path, checked], where path is `${section}::${subSection}`.
 */
export interface CommentaryCheckStateSnapshot {
  /** Root ("show all") default; undefined = checked. */
  root?: boolean
  sections: [string, boolean][]
  subsections: [string, boolean][]
  books: [number, string, boolean][]
  /** The section pills unpicked (see uncheckedCommentaryBooks ScopeCheckState.hidden); older records have none. */
  hidden?: string[]
}

/**
 * Everything one commentary panel persists per (tab, book). Both panels store one
 * of these under `BookState.commentaryPanels` / `LastReadState.commentaryPanels`,
 * keyed by slot, so neither panel can clobber the other's saved place.
 */
export interface CommentaryPanelPersistState {
  visible?: boolean
  scrollIndex?: number | null
  scrollOffset?: number | null
  filterState?: CommentaryTreeStatePersist
  /**
   * Which commentaries are ticked in the filter tree. Separate from `filterState`
   * because that only describes the current line's books, while this is the whole
   * virtual tree — see CommentaryCheckStateSnapshot.
   */
  checkState?: CommentaryCheckStateSnapshot
  pinnedGroup?: PinnedCommentaryGroup | null
  /** Divider position, 0.1-0.9: pane width for 'side', pane height for 'bottom'. */
  fraction?: number
  /** This panel's text zoom percentage (50-400). */
  zoom?: number
  /**
   * The other book whose commentaries this panel shows (its "book" tab), and the section of
   * it shown; absent = the book the panel sits beside.
   */
  linkedBook?: { bookId: number; title: string; tocEntryId: number | null } | null
  /** The panel shows one commentary as a whole book (its `pinnedGroup`); absent = the grouped list. */
  single?: SingleCommentaryPersistState | null
}

/** The single mode's place (useSingleCommentary). */
export interface SingleCommentaryPersistState {
  place: { bookId: number; lineIndex: number; offsetPx: number } | null
  /** The line of the text the commentary last went to. */
  followedLineId: number | null
}

/** Both panels' persisted state. A missing slot means "never opened". */
export type CommentaryPanelPersistStates = Partial<
  Record<CommentarySlot, CommentaryPanelPersistState>
>

/**
 * What the panels hand over at save time: the same fields, but `filterState` is
 * still the panel's LIVE reactive tree state. The save path clones it into the
 * persisted form (dropping `isChecked`) before it reaches IndexedDB.
 */
export interface CommentaryPanelLiveState extends Omit<CommentaryPanelPersistState, 'filterState'> {
  filterState?: CommentaryTreeState
}

export type CommentaryPanelLiveStates = Partial<
  Record<CommentarySlot, CommentaryPanelLiveState>
>

/**
 * The TOC side panel's saved state, per (tab, book).
 *
 * The panel is `v-if`'d, so its whole subtree is destroyed when it closes and again
 * on every tab switch — none of this survives in component state. Expanded nodes are
 * stored as ids rather than a tree so the shape does not depend on the TOC's own.
 */
export interface TocPersistState {
  visible?: boolean
  searchQuery?: string
  /** Expanded node ids for the main TOC tree. */
  expanded?: number[]
  /** Expanded node ids for the alternate structure tree (daf, parasha, …). */
  altExpanded?: number[]
  /** The main tree's first visible row and the pixels into it (row index in the tree as expanded above). */
  scroll?: TreeViewScrollPosition | null
  altScroll?: TreeViewScrollPosition | null
}

