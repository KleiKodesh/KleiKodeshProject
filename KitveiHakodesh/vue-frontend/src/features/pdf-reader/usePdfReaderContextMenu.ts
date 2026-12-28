import { IconComment20Regular } from '@iconify-prerendered/vue-fluent'
import { IconCopy20Regular, IconDocumentArrowRight20Regular, IconSearch20Regular, IconLibrary20Regular, IconImageCopy20Regular, IconHighlight20Regular, IconDelete20Regular, IconBookmarkAdd20Regular, IconLink20Regular } from '@iconify-prerendered/vue-fluent'
import { t } from '@/i18n'
import { shallowRef, onScopeDispose, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import type ContextMenu from '@/components/ContextMenu.vue'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { attachScopedCopy, triggerCopy } from '@/composables/useLineCopy'
import { useContextMenuLongPress } from '@/composables/useContextMenuLongPress'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { pasteIntoWord } from '@/webview-host/bridge'
import { showToast } from '@/composables/useToast'
import { toHebrewSearchQuery } from '@/features/book-view/lines/useBookViewLineCopyMenu'
import { selectionToHtml, selectionToText } from './pdfSelectionText'
import { logged } from '@/utils/errorLog'
import { copyTextToClipboard } from '@/utils/clipboard'

/**
 * The PDF view's right-click / long-press menu (the old viewer's items): copy, copy into Word,
 * search the selection in the library / catalog, add a note (on it, or at the click point), copy the page as an image.
 * Copies (menu and Ctrl+C) go out as RTL Word-friendly text with the word gaps of OCR'd pages.
 */
export function usePdfReaderContextMenu(
  scroller: Ref<HTMLElement | null>,
  menuRef: Ref<InstanceType<typeof ContextMenu> | null>,
  options: {
    isBlocked: () => boolean
    copyPageAsImage: () => void
    /** The link that opens this file at a page (1-based); null = no link opens this file. */
    pageLink: (page: number) => string | null
    searchInLibrary: (query: string) => void
    searchInCatalog: (query: string) => void
    /** Highlights the selected text (PDF.js's highlight, default colour). */
    highlightSelection: () => void
    /** "Delete highlight" for the highlights under these window rects (the click point and the selection); null = none there. */
    deleteHighlightsAt: (rects: DOMRect[]) => (() => void) | null
    /** "Add note" for the selection as it is now: a note at its end (usePdfNotes), no highlight; null = none. */
    noteAtSelection: () => (() => void) | null
    /** "Add note" with nothing selected: a note at the click point; null = no page there. */
    noteAtPoint: (x: number, y: number) => (() => void) | null
    /** The toolbar's "add bookmark": at the current place. */
    addBookmark: () => void
  },
) {
  const hostWindow = useHostWindow()
  const items = shallowRef<ContextMenuItem[]>([])
  // The selection's text when the menu opened; the menu's own copy falls back to it.
  let capturedText = ''
  let menuCopyInProgress = false

  /** The selected text when the selection lies in this viewer's pages, else ''. */
  function selectedText(): string {
    const sel = hostWindow.getSelection()
    const el = scroller.value
    if (!el || !sel || sel.rangeCount === 0 || sel.isCollapsed) return ''
    if (!el.contains(sel.getRangeAt(0).commonAncestorContainer)) return ''
    return selectionToText(hostWindow)
  }

  // Every copy of text selected in the pages (Ctrl+C and the menu) gets the Word-friendly shape.
  // Capture phase on the document: PDF.js's text layer stops the copy event at the target.
  onScopeDispose(attachScopedCopy(hostWindow.document, () => {
    const text = selectedText() || (menuCopyInProgress ? capturedText : '')
    return selectionToHtml(text) || null
  }))

  function copySelection(afterCopy?: () => void): boolean {
    menuCopyInProgress = true
    try {
      return triggerCopy(afterCopy, hostWindow.document)
    } finally {
      menuCopyInProgress = false
    }
  }

  function copyIntoWord(text = selectedText()) {
    if (!text.trim()) return
    capturedText = text
    // Word is told to paste only once the clipboard really holds the text.
    if (!copySelection(() => void pasteIntoWord().catch(logged('usePdfReaderContextMenu: pasteIntoWord')))) showToast(t('pdfReader.menu.copyFailed'))
  }

  function searchSelection(text = selectedText(), inCatalog = false) {
    const query = toHebrewSearchQuery(text)
    if (!query) return
    if (inCatalog) options.searchInCatalog(query)
    else options.searchInLibrary(query)
  }

  /** The page (1-based) under a point of this window, else null. */
  function pageAt(x: number, y: number): number | null {
    const page = hostWindow.document.elementFromPoint(x, y)?.closest<HTMLElement>('.page')
    return page && scroller.value?.contains(page) ? Number(page.dataset.pageNumber) || null : null
  }

  async function copyPageLink(link: string) {
    if (await copyTextToClipboard(link)) showToast(t('bookView.link.copied'))
    else showToast(t('bookView.link.failed'), { variant: 'error' })
  }

  // The book view's order: the copy and search actions listed, then the icon row.
  function buildItems(text: string, deleteHighlights: (() => void) | null, addNote: (() => void) | null, page: number | null): ContextMenuItem[] {
    const hasText = !!text.trim()
    const list: ContextMenuItem[] = []
    if (hasText) {
      list.push({ label: t('pdfReader.menu.copy'), icon: IconCopy20Regular, action: () => void copySelection(), shortcut: 'Ctrl+C' })
      list.push({ label: t('pdfReader.menu.copyIntoWord'), icon: IconDocumentArrowRight20Regular, action: () => copyIntoWord(text), shortcut: 'Ctrl+Shift+V' })
      list.push({ label: t('pdfReader.menu.searchInLibrary'), icon: IconSearch20Regular, action: () => searchSelection(text), shortcut: 'Ctrl+Shift+C' })
      list.push({ label: t('pdfReader.menu.searchInCatalog'), icon: IconLibrary20Regular, action: () => searchSelection(text, true) })
    }
    const link = page == null ? null : options.pageLink(page)
    if (link) list.push({ label: t('pdfReader.menu.copyPageLink'), icon: IconLink20Regular, action: () => void copyPageLink(link) })
    // The icon row, in the book view's order: highlight, bookmark, note, then the rest.
    if (hasText) list.push({ label: t('pdfReader.edit.highlight'), icon: IconHighlight20Regular, iconRow: true, action: options.highlightSelection })
    list.push({ label: t('pdfReader.panel.addBookmarkShort'), title: t('pdfReader.panel.addBookmark'), icon: IconBookmarkAdd20Regular, iconRow: true, action: options.addBookmark, shortcut: 'Ctrl+Shift+D' })
    if (addNote) list.push({ label: t('pdfReader.notes.add'), icon: IconComment20Regular, iconRow: true, action: addNote })
    list.push({ label: t('pdfReader.menu.copyPageAsImage'), icon: IconImageCopy20Regular, iconRow: true, action: options.copyPageAsImage })
    if (deleteHighlights) list.push({ label: t('pdfReader.menu.deleteHighlight'), icon: IconDelete20Regular, iconRow: true, action: deleteHighlights })
    return list
  }

  /** The selection's line boxes in this window, when there is one. */
  function selectionRects(): DOMRect[] {
    const sel = hostWindow.getSelection()
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return []
    return [...sel.getRangeAt(0).getClientRects()].filter((r) => r.width > 0 && r.height > 0)
  }

  function openAt(x: number, y: number) {
    capturedText = selectedText()
    // Read before the menu opens: the click point (a zero-size box) and the selection.
    const deleteHighlights = options.deleteHighlightsAt([new DOMRect(x, y, 0, 0), ...selectionRects()])
    // Read where the selection ends now: clicking the menu may clear it.
    const addNote = capturedText.trim() ? options.noteAtSelection() : options.noteAtPoint(x, y)
    items.value = buildItems(capturedText, deleteHighlights, addNote, pageAt(x, y))
    void menuRef.value?.showAtPosition(x, y)
  }

  useEventListener(scroller, 'contextmenu', (e: MouseEvent) => {
    if (options.isBlocked()) return
    // Only over the pages: form fields and the editors keep the browser's own menu.
    if ((e.target as Element | null)?.closest('input, textarea, select, [contenteditable="true"]')) return
    e.preventDefault()
    openAt(e.clientX, e.clientY)
  })
  useContextMenuLongPress(scroller, (e) => {
    if (!options.isBlocked()) openAt(e.clientX, e.clientY)
  })

  /** Builds the items for the selection as it is now (the selection dot, before it shows). */
  function prepareForSelection() {
    capturedText = selectedText()
    // The dot opens this same list: offer "Delete highlight" for highlights the selection touches.
    const rects = selectionRects()
    const last = rects[rects.length - 1]
    items.value = buildItems(capturedText, options.deleteHighlightsAt(rects), options.noteAtSelection(), last ? pageAt(last.x + last.width / 2, last.y + last.height / 2) : null)
  }

  return { items, selectedText, copyIntoWord, searchSelection, prepareForSelection }
}
