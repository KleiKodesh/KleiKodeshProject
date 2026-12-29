/**
 * The props of the lines view, shared by the base (BookViewLinesBase) and whoever wraps it.
 *
 * The scroll-related ones come from useBookViewLinesScroll's own interface - never re-declare
 * them here. The hand-copied list diverged once: all of those props are optional, so a renamed
 * prop compiled clean while Vue silently dropped the page's binding into $attrs and saves went
 * out empty.
 */
import type { LinkPassage } from '@/utils/appDeepLink'
import type { BookProtection, TocEntry } from '@/webview-host/queries.types'
import type { ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'
import type { AltTocLineLabels } from '../toc/altTocTextLabels'
import type { LineItem, LinesTable } from './linesTable'
import type { LineDecorations } from './useBookViewLinesTable'
import type { BookViewLinesScrollProps } from './useBookViewLinesScroll'

/** The book's text and everything drawn on it. */
export interface BookViewLinesViewProps extends BookViewLinesScrollProps {
  lines: LinesTable
  /**
   * Bumped on every write to `lines`, which is a shallow store: the row slot reads it
   * so the mounted rows re-render when their text changes in place (a version swap).
   */
  linesRevision?: number
  /** The toolbar's "add note" tool is armed: the next click on a line drops a note there. */
  noteToolArmed?: boolean
  /** Resolves once the lines of [start, end) have their text — the scroller's row source. */
  ensureLines: (start: number, end: number) => Promise<void>
  /** What arrives with each window's text (useLines): anchors, inline notes, the user's notes and highlights. */
  lineDecorations: LineDecorations
  /** Reads the lines of [start, end) for a copy or export, without keeping them. */
  readLines: (start: number, end: number) => Promise<LineItem[]>
  altTocLabelMap?: Map<number, AltTocLineLabels>
  searchQuery?: string
  /** The lines the in-book search results hold: only these are marked with `searchQuery`. */
  searchMatchLines?: { has(lineIndex: number): boolean }
  /** The words a query language matched: marked instead of `searchQuery` (null: `searchQuery` as a substring). */
  searchWords?: readonly string[] | null
  currentMatchLineIndex?: number
  currentMatchOccurrence?: number
  /** The exact text a link opened: landed on, and lit briefly. */
  openPassage?: LinkPassage
  /** Raw-text position of the clicked result's snippet in its line: where the view lands. */
  searchHighlightOffset?: number
  searchHighlightMarks?: number[]
  searchHighlightTerms?: string[]
  /** The word being read aloud, marked in its line. */
  readAloudWord?: ReadAloudWordMark | null
  getActiveTocEntry?: (lineIndex: number) => TocEntry | null
  getActiveAltTocEntry?: (lineIndex: number) => TocEntry | null
  getTocPath?: (entry: TocEntry) => string
  /** Full path of every alt TOC covering a line — the scrollbar label. */
  getAltTocPaths?: (lineIndex: number) => string[]
  /** The book's TOC — the scrollbar's landmarks, one tier per level. */
  tocEntries?: TocEntry[]
  /** The TOC has arrived (with or without entries): flow mode's stretches are final from then on. */
  tocLoaded?: boolean
  selectedSectionLineIds?: number[] | null
  multiSelectLineIds?: number[] | null
  /**
   * This book's text carries cantillation marks. Switches the body font to the
   * teamim family. Per book view rather than a global attribute, so two views showing
   * a teamim book beside a plain one renders each in its own font.
   */
  bookHasTeamim?: boolean
  /** The library marks this book a commentary: clean text accepts plain dibbur hamatchil headings. */
  bookIsCommentary?: boolean
  /** The publisher's limits, from the book's metadata; null = none. */
  bookProtection?: BookProtection | null
  /** The publisher's credit line, from the book's metadata; null = none. */
  publisherBanner?: string | null
  /** Pop this note of the opening line open on arrival (a search hit on a footnote, issue #13). */
  openNoteIndex?: number
  /** The paper (PaperDropdown): the text's background and colour; 'theme' keeps the view's own. */
  paper?: string
}

/** What the base takes besides: which book, and how its text looks (each wrapper has its own source for them). */
export interface BookViewLinesBaseProps extends BookViewLinesViewProps {
  bookId: number
  bookTitle: string
  /** Text zoom percentage (v-model:zoom: Ctrl+wheel, pinch and Ctrl+-/+ change it). */
  zoom: number
  /** The lowest zoom (default ZOOM_CONFIG.MIN). */
  minZoom?: number
  /** The text's size at this zoom. */
  fontPx: number
  /** The clean-text flags the text is drawn with. */
  cleanTextFlags: number
  /** The view does not take the keyboard focus when it opens. */
  leavesFocusOnOpen?: boolean
  /** No commentary panel to show a commentator of these lines in: the context menu's commentators row is off. */
  withoutCommentatorsMenu?: boolean
  /** The TOC path of the reader's place: a copy's source when the selection has no line of its own. */
  currentTocPath?: () => string | undefined
}
