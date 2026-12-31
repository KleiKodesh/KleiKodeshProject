// Everything the reader does ON the book's text, whatever draws it - the lines view (BookViewLinesBase) or the Pages
// view (pages/BookViewPagesView): select and copy (Ctrl+C / Ctrl+A / the context menu / the selection toolbar / copy into
// Word), highlights and notes (the note bubble, the "add note" tool), word-link and inline-note tooltips, abbreviations,
// a line's link, the error report. The text's container only has to hold `[data-index]` rows (the line's index) with a
// `.line` element in each - every piece here finds its line through them. Its menus and popups: BookViewTextOverlays.vue.
import { passageOf, type LinkPassage } from '@/utils/appDeepLink'
import { awaitWithinActivationWindow } from '@/utils/clipboard'
import { selectionTextEnds, sourcePosition } from './linkPassage'
import { computed, nextTick, ref, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useContextMenuLongPress, hasActiveTextSelection } from '@/composables/useContextMenuLongPress'
import { useScopedKeys } from '@/composables/useTextSelectionKeys'
import { useVirtualizedTextSelection } from '@/composables/useVirtualizedTextSelection'
import { useScopedCopy, triggerCopy } from '@/composables/useLineCopy'
import { exportToWord, pasteIntoWord } from '@/webview-host/bridge'
import { showToast } from '@/composables/useToast'
import { useI18n } from 'vue-i18n'
import { logged } from '@/utils/errorLog'
import { useTabStore } from '@/stores/tabStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import type ContextMenu from '@/components/ContextMenu.vue'
import type { BookProtection, TocEntry } from '@/webview-host/queries.types'
import { ensureCopyAllowed } from '../bookProtection'
import { useBookViewErrorReport } from '../errorReport/useBookViewErrorReport'
import type { LineItem, LinesTable } from './linesTable'
import type { LineDecorations } from './useBookViewLinesTable'
import { annotationOffsetLength, contentInAnnotationOffsetSpace } from './useBookViewLineRenderer'
import { useBookViewLineCopyMenu } from './useBookViewLineCopyMenu'
import { useBookViewLineLink } from './useBookViewLineLink'
import { useBookViewAnnotations } from './useBookViewAnnotations'
import { useBookViewAbbrevTooltip } from './useBookViewAbbrevTooltip'
import { useWordLinkTooltip } from './useWordLinkTooltip'
import { useLineNotes, useLineNotesTooltip } from './useLineNotes'
import { useNoteHoverBubble } from './useNoteHoverBubble'
import { useWordLinkAnchors } from './useWordLinkAnchors'
import { createLineDecorationsBatch } from './lineDecorationsBatch'
import { useCopyExportData } from './useCopyExportData'
import { useParagraphLinksMenu } from './useParagraphLinksMenu'
import type { Note } from './useBookViewNotes'

export interface BookViewTextInteractionsOptions {
  bookId: number
  bookTitle: string
  /** The element holding the text's `[data-index]` rows (the scroll box). */
  container: Ref<HTMLElement | null>
  lines: () => LinesTable
  /** What arrives with each window's text: anchors, inline notes, the user's notes and highlights. */
  lineDecorations: LineDecorations
  /** Resolves once the lines of [start, end) have their text in `lines` (a selection's lines). */
  ensureLines: (start: number, end: number) => Promise<void>
  /** Reads lines for a copy or export without keeping them. */
  readLines: (start: number, end: number) => Promise<LineItem[]>
  activeVersionId: () => number | null
  /** A line's HTML as drawn (the renderer's): the copy's formatted text. */
  renderedLineContent: (raw: string, lineIndex: number, lineId: number) => string
  /** The seif label shown before a line, if any; `contentAt`: the text of the lines around it (seifLabel.ts). */
  seifLabel?: (lineIndex: number, contentAt: (index: number) => string | null | undefined) => string | undefined
  /** Changes when the text is replaced under the same lines (a version swap): drops the kept selection ends. */
  selectionKey: () => string
  cleanTextFlags: () => number
  isCommentary: () => boolean
  protection: () => BookProtection | null
  noteToolArmed: () => boolean
  setNoteToolArmed: (armed: boolean) => void
  /** The line a search result opened and its words: they are marked in that line's notes too. */
  searchHighlightLineIndex: () => number | undefined
  searchHighlightTerms: () => string[] | undefined
  getActiveTocEntry?: (lineIndex: number) => TocEntry | null
  getTocPath?: (entry: TocEntry) => string
  /** The TOC path of the reader's place (a copy whose first line is not known). */
  currentTocPath?: () => string | undefined
  onCtrlF: () => void
  onCreateBookmark: () => void
  /** "Commentaries on this paragraph": show this commentator in the commentary panel, on this line. */
  onShowCommentator?: (lineId: number, commentaryBookId: number) => void
  /** Show the commentary panel on this line. */
  onShowAllCommentaries?: (lineId: number) => void
  /** "Links": open a linked book at a line. */
  onOpenLink?: (bookId: number, lineIndex: number | undefined, title: string) => void
  /** A highlight or note was made, changed or removed (a view that keeps its drawn text draws it again). */
  onAnnotationsChanged?: () => void
}

export function useBookViewTextInteractions(o: BookViewTextInteractionsOptions) {
  const hostWindow = useHostWindow()
  const { t } = useI18n()
  const tabStore = useTabStore()
  const settingsStore = useSettingsStore()
  const paneNavigation = usePaneNavigation()
  const scrollerEl = o.container

  const { isSelectAll, selectAllInContainer } = useScopedKeys(scrollerEl, {
    onCtrlF: o.onCtrlF,
    // Ctrl+C is intercepted so it takes the same path as the menu's copy: the export
    // warm-up has to be awaited before the clipboard event fires (see prepareAndCopy).
    onCtrlC: () => onCopy(),
    onCtrlShiftV: () => triggerCopy(() => pasteIntoWord().catch(logged('useBookViewTextInteractions: pasteIntoWord')), hostWindow.document),
    onCtrlShiftC: () => onSearchInRepository(),
  })

  // Keeps the rows holding a selection's two ends mounted however far they scroll
  // away, so a drag past the viewport edge cannot break the selection.
  const { pinnedRowIndexes, selectedRowIndexRange, restoreSelectionFromPinnedRows } = useVirtualizedTextSelection(scrollerEl, o.selectionKey)

  // A selection dragged past the window spans lines never drawn: their text is fetched as
  // the selection grows, so copy and annotations can read it.
  watch(
    () => selectedRowIndexRange(),
    (range) => {
      if (range) void o.ensureLines(range.firstRowIndex, range.lastRowIndex + 1).catch(logged('useBookViewTextInteractions: ensureLines'))
    },
  )

  const annotations = useBookViewAnnotations(
    o.bookId,
    scrollerEl,
    o.lines,
    o.lineDecorations,
    restoreSelectionFromPinnedRows,
    selectedRowIndexRange,
    // Measured in the annotation offset space — after the diacritics and censor
    // transforms, which is the text the highlight walk addresses.
    (content) => annotationOffsetLength(contentInAnnotationOffsetSpace(content, o.cleanTextFlags(), settingsStore.censorOptions)),
  )
  // The selected lines' text first: an annotation reads it (a line without text in the table is skipped), and the Pages
  // view draws from its own fetch, so its lines may not be in the table yet. Then, once saved, the view hears of it
  // (onAnnotationsChanged: the Pages view draws its pages again).
  async function selectionLinesLoaded() {
    const range = selectedRowIndexRange()
    if (range) await o.ensureLines(range.firstRowIndex, range.lastRowIndex + 1).catch(logged('useBookViewTextInteractions: ensureLines'))
  }
  /** Whether every selected line has its text in the table (then the action runs at once, on the live selection). */
  function selectionLinesInTable(): boolean {
    const range = selectedRowIndexRange()
    if (!range) return true
    for (let i = range.firstRowIndex; i <= range.lastRowIndex; i++) if (o.lines().contentAt(i) == null) return false
    return true
  }
  const changed = () => o.onAnnotationsChanged?.()
  function afterSelectionLoaded<A extends unknown[]>(action: (...args: A) => Promise<unknown> | undefined) {
    return (...args: A) => {
      const loaded = selectionLinesInTable()
      const run = () => action(...args)
      const saved = loaded ? run() : selectionLinesLoaded().then(run)
      return Promise.resolve(saved).then(changed)
    }
  }
  const onHighlight = afterSelectionLoaded(annotations.onHighlight)
  const onClearHighlight = afterSelectionLoaded(annotations.onClearHighlight)
  /** A new note: once saved and the view drawn again, its editor opens on its marker (a redrawn page draws it later). */
  const onAddNote = (fromNoteTool = false) => {
    const loaded = selectionLinesInTable()
    const run = () => annotations.onAddNote(fromNoteTool)
    void (loaded ? Promise.resolve(run()) : selectionLinesLoaded().then(run)).then((note) => {
      if (!note || !o.onAnnotationsChanged) return
      changed()
      openNoteEditor(note, 120)
    })
  }
  const updateNote: typeof annotations.updateNote = (...args) => {
    const saved = annotations.updateNote(...args)
    void Promise.resolve(saved).then(changed)
    return saved
  }
  const deleteNote: typeof annotations.deleteNote = (...args) => {
    const saved = annotations.deleteNote(...args)
    void Promise.resolve(saved).then(changed)
    return saved
  }
  const { getHighlightsForLine, getNotesForLine, getNoteById, loadNotesForLines, activeBubbleNote, activeBubbleAnchorRect, openNoteBubble, closeNoteBubble, onMarkerClick } = annotations

  // Word-level link anchors and inline notes come with the text (lineDecorations); the id-based loaders serve exports
  // of lines never loaded. Both in ONE service call per window (lineDecorationsBatch).
  const lineDecorationsBatch = createLineDecorationsBatch()
  const anchorLoader = useWordLinkAnchors(undefined, lineDecorationsBatch.anchorsFor)
  const noteLoader = useLineNotes(undefined, lineDecorationsBatch.notesFor)
  const getWordLinkAnchorsForLine = (lineId: number) => {
    const own = o.lineDecorations.anchorsFor(lineId)
    return own.length ? own : anchorLoader.getWordLinkAnchorsForLine(lineId)
  }
  const getLineNotesForLine = (lineId: number) => {
    const own = o.lineDecorations.notesFor(lineId)
    return own.length ? own : noteLoader.getLineNotesForLine(lineId)
  }

  const contextMenuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
  /**
   * The selected text as a link names it, in the lines' source text (see linkPassage.ts). Null with
   * nothing selected, on a select-all (the link is then to a line), in an alternate version (its
   * text is not the text a link opens), and while an end line's text has not arrived.
   */
  function selectedPassage(): LinkPassage | null {
    if (isSelectAll.value || o.activeVersionId() != null || !scrollerEl.value) return null
    const ends = selectionTextEnds(scrollerEl.value, hostWindow.getSelection())
    if (!ends) return null
    const first = o.lines().at(ends.start.rowIndex), last = o.lines().at(ends.end.rowIndex)
    if (first?.content == null || last?.content == null) return null
    const shown = (content: string) => contentInAnnotationOffsetSpace(content, o.cleanTextFlags(), settingsStore.censorOptions)
    return passageOf(
      first.lineIndex, sourcePosition(first.content, shown(first.content), ends.start.offset, 'start'),
      last.lineIndex, sourcePosition(last.content, shown(last.content), ends.end.offset, 'end'),
    ) ?? null
  }
  const { copyLineLink, pressedLineIndex } = useBookViewLineLink({
    scrollerEl,
    lines: o.lines,
    bookId: o.bookId,
    selectedPassage: async () => {
      if (!isSelectAll.value && !selectionLinesInTable()) await awaitWithinActivationWindow(selectionLinesLoaded())
      return selectedPassage()
    },
  })

  const errorReport = useBookViewErrorReport({
    lines: o.lines,
    pressedLineIndex,
    scrollerEl,
    bookId: o.bookId,
    activeVersionId: o.activeVersionId,
  })

  /** Lines the current copy would hold: the whole book on select-all, else the selected rows. */
  function selectedLineCount(): number {
    if (isSelectAll.value) return o.lines().length
    const range = selectedRowIndexRange()
    if (range) return range.lastRowIndex - range.firstRowIndex + 1
    return 1
  }
  // What copy-with-notes needs beyond the rendered markup: the notes and citations of lines never drawn, plus the target
  // lines those citations point at (they become endnotes). Warmed by the copy actions, never on render.
  const { prepareForLines, prepareForRenderedHtml, resolveWordLinkTarget } = useCopyExportData({
    loadNotes: loadNotesForLines,
    loadWordLinkAnchors: anchorLoader.loadWordLinkAnchorsForLines,
    getWordLinkAnchorsForLine,
    getBookTitle: anchorLoader.getWordLinkTargetBookTitle,
  })
  const { items: contextMenuItems, buildFormattedHtml, wholeBookReady, onCopy, onSearchInRepository, buildSource } = useBookViewLineCopyMenu({
    scrollerEl,
    lines: o.lines,
    isSelectAll,
    selectAllInContainer,
    selectedRowIndexRange,
    get bookTitle() { return o.bookTitle },
    bookId: o.bookId,
    tabStore,
    paneNavigation,
    getActiveTocEntry: o.getActiveTocEntry,
    getTocPath: o.getTocPath,
    currentTocPath: o.currentTocPath,
    getNoteById,
    getRenderedLineContent: o.renderedLineContent,
    seifLabel: o.seifLabel,
    cleanTextFlags: o.cleanTextFlags,
    isCommentary: o.isCommentary,
    onHighlight,
    onClearHighlight,
    onAddNote,
    onCopyLineLink: copyLineLink,
    selectedPassage,
    onReportError: errorReport.openErrorReport,
    onCreateBookmark: o.onCreateBookmark,
    prepareForLines,
    prepareForRenderedHtml,
    resolveWordLinkTarget,
    readLines: o.readLines,
  })
  // The last listed rows, before the icon row: the line's commentators and links, its source and the source's other commentaries.
  const paragraphLinks = useParagraphLinksMenu({
    bookId: o.bookId,
    scrollerEl,
    lines: o.lines,
    onShowCommentator: o.onShowCommentator,
    onShowAllCommentaries: o.onShowAllCommentaries,
    onOpenLink: o.onOpenLink,
  })
  contextMenuItems.splice(contextMenuItems.findIndex((item) => 'iconRow' in item && item.iconRow), 0,
    paragraphLinks.commentatorsItem, paragraphLinks.linksItem, paragraphLinks.sourceItem, paragraphLinks.moreCommentariesItem)
  useScopedCopy(scrollerEl, () => [], isSelectAll, buildFormattedHtml, () => ensureCopyAllowed(o.protection(), selectedLineCount()))
  useContextMenuLongPress(scrollerEl, (event) => {
    contextMenuRef.value?.showAtPosition(event.clientX, event.clientY)
  })

  const { abbrevTooltip } = useBookViewAbbrevTooltip(scrollerEl)

  // Hovering a user-note marker opens the note editor bubble itself.
  const { hoverOpened: noteBubbleHoverOpened } = useNoteHoverBubble(scrollerEl, {
    open: (marker) => {
      const note = getNoteById(parseInt(marker.dataset['noteId'] ?? '', 10))
      if (note) openNoteBubble(note, marker)
    },
    close: () => closeNoteBubble(),
    isOpen: () => activeBubbleNote.value !== null,
  })

  // Inline notes (footnotes): hover preview of a marker's note.
  const lineNoteTooltip = useLineNotesTooltip(
    scrollerEl,
    (marker) => {
      const row = marker.closest<HTMLElement>('[data-index]')
      return row ? { row, lineId: o.lines().idAt(Number(row.dataset.index)) } : null
    },
    getLineNotesForLine,
    (lineId) => {
      const index = o.searchHighlightLineIndex()
      return index != null && o.lines().idAt(index) === lineId ? o.searchHighlightTerms() : undefined
    },
  )

  const wordLinkTooltip = useWordLinkTooltip(scrollerEl, {
    onNavigate: (target, bookTitle) => {
      paneNavigation.openBookTarget({ title: bookTitle, route: '/book-view', bookId: target.bookId, openTocLineIndex: target.lineIndex })
    },
  })

  // ── The toolbar's "add note" tool ──
  // Armed, the reader selects text as usual; when the selection ends (mouse up) with text selected, a note is made on it
  // (as the context menu's "add note") and its editor opens - one note per arming. A click with nothing selected leaves
  // it armed. A note is on ONE line: while armed, once a selection starts every OTHER line is unselectable (CSS
  // user-select, .note-select-line marks the one it started in) - the browser itself stops the selection at that line's
  // edges. Released on mouse up, anywhere.
  let noteSelectionLine: HTMLElement | null = null
  /** Where the drag started (a text position in the line). */
  let noteSelectionStart: { node: Node; offset: number } | null = null
  function releaseNoteSelectionLine() {
    noteSelectionStart = null
    noteSelectionLine?.classList.remove('note-select-line')
    scrollerEl.value?.classList.remove('note-select-locked')
    noteSelectionLine = null
  }
  // pointerdown: a mouse and a finger alike (touch selects by long-press, then its handles).
  let noteSelectionByTouch = false
  useEventListener(scrollerEl, 'pointerdown', (event: PointerEvent) => {
    releaseNoteSelectionLine()
    if (!o.noteToolArmed() || event.button !== 0) return
    noteSelectionByTouch = event.pointerType !== 'mouse'
    const line = (event.target as HTMLElement | null)?.closest<HTMLElement>('.line')
    if (!line) return
    noteSelectionLine = line
    noteSelectionStart = caretAtPoint(line.ownerDocument, event.clientX, event.clientY)
    line.classList.add('note-select-line')
    scrollerEl.value?.classList.add('note-select-locked')
  })
  // Mouse up ANYWHERE (a drag may end outside the text): once the browser has settled the selection, it is trimmed to
  // exactly the line it started in and the note is made from it. Capture phase (and pointerup too): before anything under
  // the release point can stop the event.
  function onNoteDragEnd(event: MouseEvent) {
    const line = noteSelectionLine
    const start = noteSelectionStart
    if (!line) return
    // Once per drag: pointerup and mouseup both come.
    noteSelectionLine = null
    void nextTick(() => {
      if (start && o.noteToolArmed() && event.button === 0) {
        // A mouse: the range from the drag itself. Touch: the browser's selection (its handles end it), cut to the line.
        if (noteSelectionByTouch) clampSelectionToLine(line)
        else selectDragInLine(line, start, event.clientX, event.clientY)
        if (hasActiveTextSelection(hostWindow.document)) {
          // The note first (it reads, then clears, the selection), then disarm - so the selection menu, back once the
          // tool is off, finds no selection to show for.
          onAddNote(true)
          o.setNoteToolArmed(false)
        }
      }
      line.classList.remove('note-select-line')
      scrollerEl.value?.classList.remove('note-select-locked')
      noteSelectionStart = null
    })
  }
  useEventListener(hostWindow, 'pointerup', onNoteDragEnd, { capture: true })
  useEventListener(hostWindow, 'mouseup', onNoteDragEnd, { capture: true })
  // A finger's long-press selection often ends the pointer with pointercancel (the browser took the gesture), then
  // touchend: the note is made on touchend.
  useEventListener(hostWindow, 'touchend', (event: TouchEvent) => {
    if (!noteSelectionLine) return
    const touch = event.changedTouches[0]
    onNoteDragEnd({ type: 'touchend', button: 0, clientX: touch?.clientX ?? 0, clientY: touch?.clientY ?? 0, target: event.target } as unknown as MouseEvent)
  }, { capture: true })
  /** The selection cut to `line`: its ends past the line's edges brought back to them. */
  function clampSelectionToLine(line: HTMLElement) {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    const lineRange = line.ownerDocument.createRange()
    lineRange.selectNodeContents(line)
    if (range.compareBoundaryPoints(Range.END_TO_START, lineRange) >= 0 || range.compareBoundaryPoints(Range.START_TO_END, lineRange) <= 0) {
      selection.removeAllRanges()
      return
    }
    const clamped = range.cloneRange()
    if (clamped.compareBoundaryPoints(Range.START_TO_START, lineRange) < 0) clamped.setStart(lineRange.startContainer, lineRange.startOffset)
    if (clamped.compareBoundaryPoints(Range.END_TO_END, lineRange) > 0) clamped.setEnd(lineRange.endContainer, lineRange.endOffset)
    selection.removeAllRanges()
    selection.addRange(clamped)
  }
  /**
   * The selection made from the drag itself, not the browser's: from where it started to the text position under the
   * release point - past the line's end (or start) it runs to that edge. The browser's own selection is unreliable once
   * the drag leaves the line (the other lines are unselectable; Chromium can drop it).
   */
  function selectDragInLine(line: HTMLElement, start: { node: Node; offset: number }, x: number, y: number) {
    const doc = line.ownerDocument
    const lineRange = doc.createRange()
    lineRange.selectNodeContents(line)
    const startRange = doc.createRange()
    startRange.setStart(start.node, start.offset)
    startRange.collapse(true)
    // The release point: a text position in the line, else the line edge it is beyond.
    const caret = caretAtPoint(doc, x, y)
    const endRange = doc.createRange()
    if (caret && line.contains(caret.node)) {
      endRange.setStart(caret.node, caret.offset)
    } else {
      const box = line.getBoundingClientRect()
      const beyondEnd = caret
        ? !!(line.compareDocumentPosition(caret.node) & Node.DOCUMENT_POSITION_FOLLOWING)
        : y > box.bottom || (y >= box.top && (hostWindow.getComputedStyle(line).direction === 'rtl' ? x < box.left : x > box.right))
      if (beyondEnd) endRange.setStart(lineRange.endContainer, lineRange.endOffset)
      else endRange.setStart(lineRange.startContainer, lineRange.startOffset)
    }
    endRange.collapse(true)
    const range = doc.createRange()
    if (startRange.compareBoundaryPoints(Range.START_TO_START, endRange) <= 0) {
      range.setStart(startRange.startContainer, startRange.startOffset)
      range.setEnd(endRange.startContainer, endRange.startOffset)
    } else {
      range.setStart(endRange.startContainer, endRange.startOffset)
      range.setEnd(startRange.startContainer, startRange.startOffset)
    }
    const selection = hostWindow.getSelection()
    selection?.removeAllRanges()
    if (!range.collapsed) selection?.addRange(range)
  }
  useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !o.noteToolArmed()) return
    event.preventDefault()
    o.setNoteToolArmed(false)
  })
  // Armed, a click anywhere outside the text area disarms (the drop is only on the lines); a right-click anywhere
  // disarms. The click that armed it (the toolbar button / "more" row) is still bubbling when the tool turns on - skipped
  // for that frame.
  let armedThisFrame = false
  watch(o.noteToolArmed, (on) => {
    if (!on) return
    armedThisFrame = true
    hostWindow.requestAnimationFrame(() => { armedThisFrame = false })
  })
  useEventListener(hostWindow, 'click', (event: MouseEvent) => {
    if (!o.noteToolArmed() || armedThisFrame) return
    const target = event.target as Node | null
    if (target && scrollerEl.value?.contains(target)) return
    o.setNoteToolArmed(false)
  })
  useEventListener(hostWindow, 'contextmenu', () => {
    if (o.noteToolArmed()) o.setNoteToolArmed(false)
  }, { capture: true })

  /** The notes tab's delete: through the view's own notes, so the text drops its marker at once. */
  function deleteNoteFromList(note: Note) {
    if (activeBubbleNote.value?.id === note.id) closeNoteBubble()
    return deleteNote(note)
  }
  /** Opens the editor of a drawn note's marker (a few frames, for a marker still being drawn). */
  function openNoteEditor(note: Note, frames = 10) {
    let framesLeft = frames
    const open = () => {
      const marker = scrollerEl.value?.querySelector(`[data-note-id="${note.id}"]`) as HTMLElement | null
      if (marker) return openNoteBubble(note, marker)
      if (--framesLeft > 0) hostWindow.requestAnimationFrame(open)
    }
    open()
  }

  /**
   * Above this much HTML on the clipboard the export goes to Word as a file (exportToWord) instead of a paste. Measured
   * 2026-10-29 (Chromium copy event -> OS clipboard -> Word 16 Selection.Paste of CF_HTML): Word pasted 1 / 3 / 6 / 8 MB
   * whole and died mid-paste at 10 MB (RPC 0x800706BE). 6 MB keeps a margin.
   */
  const PASTE_INTO_WORD_MAX_HTML_CHARS = 6_000_000

  /**
   * The toolbar's export to Word: the custom copy + paste-into-Word path over the whole book (as if Ctrl+A was pressed
   * first). The notes warm-up is awaited IN FULL, so a cold book cannot lose endnotes; if that outlasts the click's
   * clipboard activation the copy does nothing - the warm-up is cached by then, so a second click goes through at once
   * (the toast says so). Resolves to the book's HTML when Word could not take it (the caller offers to save it).
   */
  async function pasteAllIntoWord(requestId?: string, isCancelled: () => boolean = () => false): Promise<{ failedHtml?: string }> {
    let rows: LineItem[] = []
    try { rows = await wholeBookReady() } catch { /* export what is loaded */ }
    if (isCancelled()) return {}
    selectAllInContainer()
    if (settingsStore.copyWithNotes) {
      try { await prepareForLines(rows.map((l) => l.id)) } catch { /* export degrades; proceed */ }
    }
    if (isCancelled()) {
      hostWindow.getSelection()?.removeAllRanges()
      return {}
    }
    let failedHtml: string | undefined
    // Held so the caller's progress spinner lasts until Word has the paste.
    let pasting: Promise<unknown> = Promise.resolve()
    const copied = triggerCopy((html) => {
      const send = html.length > PASTE_INTO_WORD_MAX_HTML_CHARS
        ? (showToast(t('bookView.exportLargeAsFile')), exportToWord(html, o.bookTitle, requestId))
        : pasteIntoWord(requestId)
      pasting = send
        .then((result) => { if (result.error && !result.cancelled) failedHtml = html })
        .catch(() => { failedHtml = html })
    }, hostWindow.document)
    hostWindow.getSelection()?.removeAllRanges()
    await pasting
    if (!copied) showToast(t('bookView.exportReady'))
    return isCancelled() ? {} : { failedHtml }
  }

  /** Lines whose text was just released: their per-line annotation caches go with it. */
  function forgetLines(lineIds: number[]) {
    anchorLoader.evictWordLinkAnchorsForLines(lineIds)
    noteLoader.evictLineNotesForLines(lineIds)
    annotations.forgetLines(lineIds)
  }

  /** What the overlays component draws (BookViewTextOverlays.vue). */
  const overlays = computed(() => ({
    contextMenuItems,
    errorReportTarget: errorReport.target.value,
    awaitErrorReportSource: errorReport.awaitSourceResolution,
    closeErrorReport: errorReport.closeErrorReport,
    buildSource,
    activeBubbleNote: activeBubbleNote.value,
    activeBubbleAnchorRect: activeBubbleAnchorRect.value,
    noteBubbleHoverOpened: noteBubbleHoverOpened.value,
    updateNote,
    deleteNote,
    closeNoteBubble,
    abbrevTooltip: abbrevTooltip.value,
    wordLinkTooltip: wordLinkTooltip.wordLinkTooltip.value,
    closeWordLinkTooltip: wordLinkTooltip.closeWordLinkTooltip,
    keepWordLinkTooltipOpen: wordLinkTooltip.keepOpen,
    releaseWordLinkTooltip: wordLinkTooltip.releaseOpen,
    beginWordLinkTooltipSelection: wordLinkTooltip.beginSelection,
    lineNoteTooltip: lineNoteTooltip.lineNoteTooltip.value,
    closeLineNoteTooltip: lineNoteTooltip.closeLineNoteTooltip,
    keepLineNoteTooltipOpen: lineNoteTooltip.keepLineNoteTooltipOpen,
    releaseLineNoteTooltip: lineNoteTooltip.releaseLineNoteTooltip,
    beginLineNoteTooltipSelection: lineNoteTooltip.beginLineNoteTooltipSelection,
  }))

  return {
    contextMenuRef,
    overlays,
    isSelectAll,
    selectAllInContainer,
    pinnedRowIndexes,
    selectedRowIndexRange,
    getHighlightsForLine,
    getNotesForLine,
    getWordLinkAnchorsForLine,
    getLineNotesForLine,
    getNoteById,
    openNoteBubble,
    openNoteEditor,
    deleteNoteFromList,
    openLineNoteTooltip: lineNoteTooltip.openLineNoteTooltip,
    onMarkerClick,
    pasteAllIntoWord,
    forgetLines,
  }
}

/** The DOM text position under a point of the window this pane is drawn in. */
function caretAtPoint(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const withPosition = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  const position = withPosition.caretPositionFromPoint?.(x, y)
  if (position) return { node: position.offsetNode, offset: position.offset }
  const range = doc.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}
