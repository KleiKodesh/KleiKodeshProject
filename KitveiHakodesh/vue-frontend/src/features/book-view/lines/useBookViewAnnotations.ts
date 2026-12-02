import { oneCopyPerLine, rangeInOneCopy } from './splitLineCopies'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
/**
 * Manages all user annotation state for the book view: highlights, notes,
 * the note bubble overlay, and the selection-to-line-offset conversion logic.
 *
 * Encapsulates:
 * - useBookViewHighlights (load, apply, clear)
 * - useBookViewNotes (lazy viewport-driven loading, create/update/delete)
 * - Active note bubble anchor state (open/close)
 * - extractSelectionOnLine — converts a browser selection to per-line offset ranges
 * - onHighlight / onClearHighlight / onAddNote / onMarkerClick handlers
 */
import type { LineDecorations } from './useBookViewLinesTable'
import { ref, nextTick } from 'vue'
import type { Ref } from 'vue'
import { useBookViewHighlights } from './useBookViewHighlights'
import { useBookViewNotes } from './useBookViewNotes'
import type { Note } from './useBookViewNotes'
import type { LinesTable } from './linesTable'

// ── Internal selection types ──────────────────────────────────────────────────

interface SelectionOnLine {
  lineId: number
  lineIndex: number
  startOffset: number
  endOffset: number
}

/**
 * Multi-line selection support for highlights.
 * A selection spanning multiple lines is treated as a series of separate
 * highlights — one per line, each with its own start/end offsets.
 */
interface MultiLineSelection {
  lines: SelectionOnLine[]
}

// ── Composable ────────────────────────────────────────────────────────────────

export function useBookViewAnnotations(
  bookId: number,
  scrollerEl: Ref<HTMLElement | null>,
  lines: () => LinesTable,
  /** What arrives with each window's text (useLines): the user's notes and highlights among it. */
  source: LineDecorations,
  /**
   * Re-creates the selection after an annotation re-renders the lines it landed on.
   * Applying a highlight or a note replaces those lines' markup, which destroys the
   * text nodes the selection's boundaries point at — so the selection has to be put
   * back rather than simply left alone (see useVirtualizedTextSelection).
   */
  restoreSelectionFromPinnedRows: () => void,
  /**
   * The row index span of the current selection, from the pinned-row tracker. Lets an
   * annotation reach the selected lines the scroller never mounted.
   */
  selectedRowIndexRange: () => { firstRowIndex: number; lastRowIndex: number } | null,
  /**
   * How many annotation offsets a line's model content spans. Supplied by the caller
   * because it depends on the live diacritics and censor settings — the offset space
   * is the text AFTER those transforms, not the raw content.
   */
  annotationOffsetLengthOf: (content: string) => number,
) {
  const hostWindow = useHostWindow()
  // ── Highlights ──────────────────────────────────────────────────────────────

  const { getHighlightsForLine, applyHighlight, clearHighlight, forgetLines: forgetHighlightLines } = useBookViewHighlights(bookId, source)

  // ── Notes ───────────────────────────────────────────────────────────────────

  const { getNotesForLine, getNoteById, loadNotesForLines, forgetLines: forgetNoteLines, createNote, updateNote, deleteNote } =
    useBookViewNotes(bookId, source)

  // ── Note bubble state ───────────────────────────────────────────────────────

  const activeBubbleNote = ref<Note | null>(null)
  const activeBubbleAnchorRect = ref<DOMRect | null>(null)
  function openNoteBubble(note: Note, markerElement: HTMLElement) {
    activeBubbleNote.value = note
    activeBubbleAnchorRect.value = markerElement.getBoundingClientRect()
  }

  function closeNoteBubble() {
    activeBubbleNote.value = null
    activeBubbleAnchorRect.value = null
  }

  // ── Selection → line offsets ────────────────────────────────────────────────

  function extractSelectionOnLine(): MultiLineSelection | null {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
    // A line cut by a page edge (Pages view) is drawn twice: its two copies read as one (splitLineCopies).
    const range = rangeInOneCopy(selection.getRangeAt(0))
    if (!scrollerEl.value) return null
    const lineElements = Array.from(scrollerEl.value.querySelectorAll('.line'))
    const intersected = oneCopyPerLine(lineElements.filter((element) => range.intersectsNode(element)), range)
    if (intersected.length === 0) return null

    const selectionLines: SelectionOnLine[] = []

    for (let i = 0; i < intersected.length; i++) {
      const lineElement = intersected[i] as HTMLElement
      const virtualItemElement = lineElement.closest('[data-index]') as HTMLElement | null
      if (!virtualItemElement) continue
      const virtualIndex = parseInt(virtualItemElement.dataset['index'] ?? '', 10)
      const lineItem = lines().at(virtualIndex)
      if (!lineItem || lineItem.content == null) continue

      const strippedText = (lineElement.textContent ?? '').replace(/[\u0591-\u05C7]/g, '')

      // Any DOM position, not just a text node inside this line: a drag across lines
      // often ends on a row wrapper or an element boundary. A position before the
      // line counts as 0, one after it as the line's full length.
      function countStrippedOffset(node: Node, offsetInNode: number): number {
        const ownerDocument = lineElement.ownerDocument
        const lineRange = ownerDocument.createRange()
        lineRange.selectNodeContents(lineElement)
        if (lineRange.comparePoint(node, offsetInNode) < 0) return 0
        if (lineRange.comparePoint(node, offsetInNode) > 0) return strippedText.length
        lineRange.setEnd(node, offsetInNode)
        return lineRange.toString().replace(/[\u0591-\u05C7]/g, '').length
      }

      const isFirstLine = i === 0
      const isLastLine = i === intersected.length - 1

      let startOffset = 0
      let endOffset = strippedText.length

      if (isFirstLine) startOffset = countStrippedOffset(range.startContainer, range.startOffset)
      if (isLastLine) endOffset = countStrippedOffset(range.endContainer, range.endOffset)

      // Never past the line's own text: the line element can hold more than its text (rendered
      // extras after it), and a selection ending at the element's end would reach into them - a
      // note there has no place in the text (no marker, its editor never opens).
      const textLength = annotationOffsetLengthOf(lineItem.content)
      endOffset = Math.min(endOffset, strippedText.length, textLength)
      startOffset = Math.min(startOffset, endOffset)
      if (startOffset < endOffset) {
        selectionLines.push({
          lineId: lineItem.id,
          lineIndex: lineItem.lineIndex,
          startOffset,
          endOffset,
        })
      }
    }

    appendUnmountedSelectedLines(selectionLines)

    if (selectionLines.length === 0) return null
    return { lines: selectionLines }
  }

  /**
   * Adds the selected lines that are not in the DOM — the ones that scrolled out of
   * the virtualized window while the selection was being dragged over them.
   *
   * The loop above can only see rendered lines, so without this an annotation applied
   * to a selection spanning more than a screen would silently land on the handful of
   * rendered rows and skip every line between them. Those middle lines are selected in
   * full by definition (only the two ends can be partial, and both are always rendered
   * because they are pinned), so each takes a whole-line offset span measured from the
   * model's own text — the same diacritic-stripped count the rendered walk produces.
   */
  function appendUnmountedSelectedLines(selectionLines: SelectionOnLine[]) {
    const rowIndexRange = selectedRowIndexRange()
    if (!rowIndexRange) return
    const { firstRowIndex, lastRowIndex } = rowIndexRange

    const alreadyCollectedLineIds = new Set(selectionLines.map((line) => line.lineId))
    const allLines = lines()

    for (let rowIndex = firstRowIndex + 1; rowIndex < lastRowIndex; rowIndex++) {
      const line = allLines.at(rowIndex)
      if (!line || line.content == null) continue
      if (alreadyCollectedLineIds.has(line.id)) continue
      const strippedLength = annotationOffsetLengthOf(line.content)
      if (strippedLength === 0) continue
      selectionLines.push({
        lineId: line.id,
        lineIndex: line.lineIndex,
        startOffset: 0,
        endOffset: strippedLength,
      })
    }

    selectionLines.sort((first, second) => first.lineIndex - second.lineIndex)
  }

  // ── Annotation action handlers ──────────────────────────────────────────────

  function onHighlight(colorArgb: number) {
    const selection = extractSelectionOnLine()
    if (!selection) return
    // Awaited, THEN restored: applyHighlight only mutates the reactive highlight map
    // after its round-trip to the settings database, so the re-render that destroys
    // the selection's text nodes happens long after this function's own microtasks.
    // Restoring on a bare nextTick would run against the pre-render DOM and be lost.
    return Promise.all(
      selection.lines.map((line) =>
        applyHighlight(line.lineId, line.startOffset, line.endOffset, colorArgb),
      ),
    ).then(() => nextTick(restoreSelectionFromPinnedRows))
  }

  function onClearHighlight() {
    const selection = extractSelectionOnLine()
    if (!selection) return
    return Promise.all(
      selection.lines.map((line) =>
        clearHighlight(line.lineId, line.startOffset, line.endOffset),
      ),
    ).then(() => nextTick(restoreSelectionFromPinnedRows))
  }

  /** A note on the selection, its editor opened (closed with no text, it is dropped, as every
   *  empty note). `fromNoteTool` (the toolbar's add-note tool): the selection was only the note's
   *  range - cleared and not put back. */
  function onAddNote(fromNoteTool = false) {
    const selection = extractSelectionOnLine()
    if (!selection || selection.lines.length === 0) return
    const firstLine = selection.lines[0]!
    const rawQuote = hostWindow.getSelection()?.toString() ?? ''
    const quote = rawQuote.replace(/[\u0591-\u05C7]/g, '').trim()
    // The toolbar's tool: the selection was only the note's range - cleared now (read above), and
    // not put back after the save, so the selection menu does not come up over the editor.
    if (fromNoteTool) hostWindow.getSelection()?.removeAllRanges()
    return createNote(firstLine.lineId, firstLine.startOffset, firstLine.endOffset, quote).then(
      (note) => {
        nextTick(() => {
          if (!fromNoteTool) restoreSelectionFromPinnedRows()
          // The editor opens on the new note's marker, which shows once the line redraws (a frame or
          // so after the save) - so it is looked for over a few frames.
          let framesLeft = fromNoteTool ? 10 : 1
          const openWhenDrawn = () => {
            const markerElement = scrollerEl.value?.querySelector(`[data-note-id="${note.id}"]`) as HTMLElement | null
            if (markerElement) return openNoteBubble(note, markerElement)
            if (--framesLeft > 0) return void hostWindow.requestAnimationFrame(openWhenDrawn)
          }
          openWhenDrawn()
        })
        return note
      },
    )
  }

  function onMarkerClick(event: MouseEvent) {
    const markerElement = (event.target as HTMLElement).closest(
      '[data-note-id]',
    ) as HTMLElement | null
    if (!markerElement) return
    const noteId = parseInt(markerElement.dataset['noteId'] ?? '', 10)
    if (isNaN(noteId)) return
    event.stopPropagation()
    const found = getNoteById(noteId)
    if (found) openNoteBubble(found, markerElement)
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  return {
    // Highlights
    getHighlightsForLine,
    applyHighlight,
    clearHighlight,
    // Note bubble
    activeBubbleNote,
    activeBubbleAnchorRect,
    openNoteBubble,
    closeNoteBubble,
    // Notes
    getNotesForLine,
    getNoteById,
    loadNotesForLines,
    createNote,
    updateNote,
    deleteNote,
    // Handlers
    onHighlight,
    onClearHighlight,
    onAddNote,
    onMarkerClick,
    /** The text of these lines was released: drop our copies of their notes and highlights. */
    forgetLines: (lineIds: number[]) => { forgetHighlightLines(lineIds); forgetNoteLines(lineIds) },
  }
}
