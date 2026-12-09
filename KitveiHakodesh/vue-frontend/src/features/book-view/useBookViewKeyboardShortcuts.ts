/**
 * Keyboard shortcuts for the book view.
 *
 * Handles two categories:
 * - Ctrl+±/0: zoom. When focus is inside a scroller, the scroller's own
 *   useZoomHandler takes over (but we still preventDefault to block the browser).
 *   When focus is elsewhere (toolbar, etc.) we zoom both panels together.
 * - Ctrl+Left / Ctrl+Right: section navigation (RTL — Left = next, Right = previous).
 * - Ctrl+Down / Ctrl+Up: with caret browsing on, left to Chromium (paragraph jump).
 *   Otherwise: commentary open → select the next / previous line; no commentary →
 *   scroll one line. Not while typing in a field.
 * - Enter: with a commentary open, select the line the caret is in.
 * - book.cleanText (Ctrl+D by default, re-bindable): toggle clean text (the toolbar's eraser button).
 * - book.bookmark (Ctrl+Shift+D by default): create a bookmark at the top line.
 */
import { inject } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useBookViewStore } from '@/stores/bookViewStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'

// Only `$el` is used here (see below) — the scroller API is not part of this
// composable's contract.
type LinesContentInstance = Record<string, unknown>

type CommentaryViewInstance = Record<string, unknown>

export function useBookViewKeyboardShortcuts(
  linesContentRef: () => (LinesContentInstance & { $el?: HTMLElement }) | null,
  /** Every commentary scroller of this book view — one per commentary panel. */
  commentaryViewRefs: Array<() => (CommentaryViewInstance & { $el?: HTMLElement }) | null>,
  hasToc: () => boolean,
  navigateToAdjacentTocSection: (direction: 'next' | 'previous') => void,
  openCleanText: () => void,
  createBookmark: () => void,
  /** Ctrl+Down/Up without caret browsing: step the selected line (commentary open) or scroll one line. */
  stepOrScrollLine: (delta: 1 | -1) => void,
  /** Enter: select the caret's line. True when it did (commentary open, caret in a line). */
  selectLineAtCaret: () => boolean,
  /** The lowest zoom of the text view now shown (the Pages view goes lower than the lines view). */
  linesMinZoom: () => number,
) {
  // The window this is drawn in (an extra app window draws its own, hostWindow.ts).
  const hostWindow = useHostWindow()
  function isTypingField(target: EventTarget | null): boolean {
    return target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]') != null
  }

  const bookViewStore = useBookViewStore()
  const paneNavigation = usePaneNavigation()
  const shortcuts = useShortcutsStore()

  useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    // Only respond when the active tab is a book view.
    if (paneNavigation.activeTab.route !== '/book-view') return
    // Split view: the keys belong to the pane the reader is in.
    if (paneNavigation.takesKeys === false) return
    // No text view on screen (a scanned edition shown in its place): the PDF viewer's keys apply.
    if (!linesContentRef()) return
    const ctrl = event.ctrlKey || event.metaKey

    // Enter: select the line the caret sits in (caret browsing), as a click would.
    if (event.code === 'Enter' && !ctrl && !event.shiftKey && !event.altKey) {
      if (isTypingField(event.target)) return
      const linesRoot = linesContentRef()?.$el
      if (!linesRoot || !linesRoot.contains(hostWindow.document.activeElement)) return
      if (selectLineAtCaret()) event.preventDefault()
      return
    }

    // The user's keys (Settings): Ctrl+D / Ctrl+Shift+D by default.
    const action = shortcuts.which(event, ['book.cleanText', 'book.bookmark'] as const)
    if (action) {
      event.preventDefault()
      if (action === 'book.cleanText') openCleanText()
      else createBookmark()
      return
    }

    if (!ctrl) return

    const isZoomIn = event.code === 'Equal' || event.code === 'NumpadAdd'
    const isZoomOut = event.code === 'Minus' || event.code === 'NumpadSubtract'
    const isReset = event.code === 'Digit0' || event.code === 'Numpad0'
    const isNextSection = event.code === 'ArrowLeft'
    const isPreviousSection = event.code === 'ArrowRight'

    if ((event.code === 'ArrowDown' || event.code === 'ArrowUp') && !event.shiftKey && !event.altKey) {
      // Typing fields keep their own Ctrl+Up/Down.
      if (isTypingField(event.target)) return
      // No preventDefault: with caret browsing on, Chromium's own Ctrl+Up/Down moves the
      // caret by paragraph and must keep doing so. With it off the key has no default
      // action. There is no API to ask which; so let the browser act, then look - a
      // caret that moved means caret browsing handled the key.
      const before = hostWindow.getSelection()
      const node = before?.focusNode ?? null
      const offset = before?.focusOffset ?? 0
      const delta = event.code === 'ArrowDown' ? 1 : -1
      setTimeout(() => {
        const after = hostWindow.getSelection()
        if ((after?.focusNode ?? null) !== node || (after?.focusOffset ?? 0) !== offset) return
        stepOrScrollLine(delta)
      }, 0)
      return
    }

    if (!isZoomIn && !isZoomOut && !isReset && !isNextSection && !isPreviousSection) return

    const focused = hostWindow.document.activeElement
    const linesRoot = linesContentRef()?.$el
    // The commentary check is structural (the slot attribute on each panel's
    // root) rather than $el-based: a stray comment beside a template root turns
    // the component into a fragment and $el into a comment node, which silently
    // breaks contains() - that exact regression double-zoomed the panels once.
    const focusInScroller =
      focused != null &&
      ((linesRoot != null && linesRoot.contains(focused)) ||
        (focused instanceof Element && focused.closest('[data-commentary-slot]') != null))

    if (isNextSection || isPreviousSection) {
      if (!hasToc()) return
      event.preventDefault()
      navigateToAdjacentTocSection(isNextSection ? 'next' : 'previous')
      return
    }

    // Prevent the browser from applying its own page zoom regardless of focus.
    event.preventDefault()

    // If a scroller owns focus, its own useZoomHandler handles the zoom — skip.
    if (focusInScroller) return

    // Zoom this view's own tab — the no-arg forms target the active tab,
    // which is not always the book these shortcuts fire for.
    const tab = paneNavigation.activeTab
    if (isZoomIn) bookViewStore.zoomIn(tab.id, tab.bookId)
    else if (isZoomOut) bookViewStore.zoomOut(tab.id, tab.bookId, linesMinZoom())
    else bookViewStore.resetZoom(tab.id, tab.bookId)
  })
}
