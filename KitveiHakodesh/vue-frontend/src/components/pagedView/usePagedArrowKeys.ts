import type { Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { usePaneNavigation } from '@/composables/usePaneNavigation'

/**
 * Plain Left / Right turn the page of a Pages view that is read, as PDF.js does (viewer.mjs webViewerKeyDown, keys 37 and 39):
 * pages that overflow sideways keep the browser's own sideways scroll, unless the whole page is fitted to the window; with
 * caret browsing on, the arrows move the caret.
 * Different from PDF.js: Left is the next page (isNextLeft), as the toolbar's page buttons and a Hebrew book. Not by the document's
 * own direction: a .docx tells only its default style's (DocxStyleCascade.IsDocumentRightToLeft), often not its Hebrew paragraphs'.
 */
export function usePagedArrowKeys(host: Readonly<Ref<HTMLElement | null>>, options: {
  /** The pages are typed in: the arrows are the caret's. */
  isEditable: () => boolean
  /** The next page is to the left. */
  isNextLeft: () => boolean
  isPageFit: () => boolean
  turnPage: (step: 1 | -1) => void
}) {
  const hostWindow = useHostWindow()
  const paneNavigation = usePaneNavigation()

  /** Focus in the pages, or nowhere (a view just opened) while these are the pages of the pane the reader is in. */
  function hasKeys(element: HTMLElement): boolean {
    const active = hostWindow.document.activeElement
    if (active && element.contains(active)) return !active.closest('input, textarea, select, [contenteditable="true"]')
    return (!active || active === hostWindow.document.body)
      && paneNavigation.takesKeys !== false
      && paneNavigation.activeTabId === paneNavigation.openTargetTabId      // not a page in the side panel or a widget window
      && element.getClientRects().length > 0
  }

  useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    if (event.code !== 'ArrowLeft' && event.code !== 'ArrowRight') return
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.defaultPrevented) return
    const element = host.value
    if (!element || options.isEditable() || !hasKeys(element)) return
    const step = (event.code === 'ArrowLeft') === options.isNextLeft() ? 1 : -1
    if (element.scrollWidth > element.clientWidth + 1) {
      if (!options.isPageFit()) return
      event.preventDefault()                                       // pages in a row: not the browser's scroll as well
      options.turnPage(step)
      return
    }
    // There is no API to ask whether caret browsing is on: the browser acts first, and a caret that moved took the key
    // (as Ctrl+Up / Down in useBookViewKeyboardShortcuts).
    const before = hostWindow.getSelection()
    const node = before?.focusNode ?? null, offset = before?.focusOffset ?? 0
    setTimeout(() => {
      const after = hostWindow.getSelection()
      if ((after?.focusNode ?? null) === node && (after?.focusOffset ?? 0) === offset) options.turnPage(step)
    }, 0)
  })
}
