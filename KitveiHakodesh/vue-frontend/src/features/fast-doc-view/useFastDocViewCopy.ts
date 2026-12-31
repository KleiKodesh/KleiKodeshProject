import type { Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { htmlToPlainText, wrapRtlHtml } from '@/composables/useLineCopy'
import { copyOptionsInUse } from '@/composables/copyOptions'
import { cleanHebrewText } from '@/utils/hebrewTextCleaning'
import { logged } from '@/utils/errorLog'
import { BLOCK_ROW, rowBlock } from './fastDocViewEditableParts'
import { copiedBlocks, copiedHtml, cutAround, drawnPart, drawnRowOf, selectedDrawing } from './fastDocViewSelectedDrawing'
import { domOffset, domPosition } from '@/features/notebooks/notebookDomText'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'

/** Blocks read per service call while the middle of a long selection is gathered. */
const BLOCKS_PER_READ = 200

export interface FastDocViewCopyOptions {
  /** The elements whose text a copy covers: the continuous scroller or the Pages view's host. */
  viewport: () => HTMLElement | null
  /** True while the whole viewport is selected (Ctrl+A / the menu's select all). */
  isSelectAll: Ref<boolean>
  blockCount: () => number
  isRightToLeft: () => boolean
  /** Blocks [first, first + count) as the shown text has them (the service call plus the clean-text flags). */
  readBlocks: (first: number, count: number) => Promise<string[]>
}

/**
 * Copy for the windowed FastDocView (continuous and Pages): the browser copies only the rows that are drawn, so
 * a selection that reaches over rows that are not drawn - a long drag, or select all - is stitched from the service:
 * the selected part of the first and last drawn row, and every block between them read in bounded steps.
 * In the Pages view every copy of the text is made here, from the drawing without what the pages add to it (fastDocViewSelectedDrawing.ts).
 * Any other selection that is whole in the DOM keeps the browser's own copy (its formatting stays). Nothing is held between
 * copies: the blocks are read when the copy happens and only the text going onto the clipboard is in memory.
 * In a document being edited the copy of its text is the editor's, before this one (useFastDocViewEditor.ts onCopyOrCut).
 * The write of blocks read from the service is asynchronous (the clipboard API, inside the key press's activation window); a failure shows a message.
 */
export function useFastDocViewCopy(options: FastDocViewCopyOptions) {
  const hostWindow = useHostWindow()

  const readRange = async (first: number, end: number): Promise<string[]> => {
    const blocks: string[] = []
    for (let at = first; at < end; at += BLOCKS_PER_READ) blocks.push(...await options.readBlocks(at, Math.min(BLOCKS_PER_READ, end - at)))
    return blocks
  }

  /** What a selection's copy needs: its drawn rows' HTML, or (blocks between them not drawn: the browser's copy would miss them) their range to read. */
  interface Selected { first: HTMLElement; last: HTMLElement; start: number; end: number; isDrawn: boolean }
  /** The selection as this copies it; null: the browser's own copy does (a selection the continuous view draws whole, one outside the text). */
  function selectedRows(range: Range, viewport: HTMLElement): Selected | null {
    const first = drawnRowOf(range.startContainer)
    const last = drawnRowOf(range.endContainer)
    if (!first || !last) return null
    const start = rowBlock(first)
    const end = rowBlock(last)
    if (end < start) return null
    const drawn = new Set<number>()
    if (end - start > 1) for (const row of viewport.querySelectorAll<HTMLElement>(BLOCK_ROW)) drawn.add(rowBlock(row))
    let isDrawn = true
    for (let block = start + 1; block < end && isDrawn; block++) isDrawn = drawn.has(block)
    // a page draws lines of its own among the text, and holds more than it shows
    return !isDrawn || first.closest('.paged-page') ? { first, last, start, end, isDrawn } : null
  }

  const wrapped = (html: string) => options.isRightToLeft() ? wrapRtlHtml(html) : html

  /** The copy's clean-text flags; an editor's own copy keeps the text as it is. Taken when the copy is asked for: a one-off choice (withCopyOptions) ends before an asynchronous write. */
  const cleanFlagsNow = (range: Range) => drawnRowOf(range.startContainer)?.isContentEditable ? 0 : copyOptionsInUse().copyCleanFlags
  const cleaned = (html: string, flags: number) => flags ? cleanHebrewText(html, flags) : html

  /** The two flavours of a selection that is drawn whole. */
  function drawnFlavours(range: Range): { html: string; text: string } {
    const drawing = selectedDrawing(range)
    const flags = cleanFlagsNow(range)
    return { html: wrapped(cleaned(copiedHtml(range, drawing), flags)), text: htmlToPlainText(cleaned(drawing.innerHTML, flags), true) }
  }

  async function copyStitched(range: Range, rows: Selected | null, cleanFlags: number) {
    let html: string
    if (rows) {
      // The first and last blocks come from the service too: a drawn row may hold less text than its block (a contents list drawn
      // before the document was read to its end). A row that holds all of it is cut at the selection as it is, else the
      // service's block at the same place in the text (all of it only when that place is not there).
      const blocks = await readRange(rows.start, Math.min(rows.end + 1, options.blockCount()))
      // an endnote the Pages view draws after the text is no block of the service's: from the drawing
      for (let block = rows.start + blocks.length; block <= rows.end; block++) {
        const endnote = options.viewport()?.querySelector<HTMLElement>(`.paged-block[data-block="${block}"]`)
        if (!endnote) throw new Error(`block ${block} of the selection is neither in the document nor drawn`)
        blocks.push(drawnPart(endnote, null, null).innerHTML)
      }
      const inBlock = (html: string) => { const holder = hostWindow.document.createElement('div'); holder.innerHTML = html; return holder }
      const cut = (block: string, row: HTMLElement, node: Node, offset: number, fromThere: boolean) => {
        const holder = inBlock(block)
        if ((row.textContent?.length ?? 0) >= (holder.textContent?.length ?? 0))
          return (fromThere ? drawnPart(row, { node, offset }, null) : drawnPart(row, null, { node, offset })).innerHTML
        const place = domPosition(holder, domOffset(row, node, offset))
        if (place) cutAround(holder, fromThere ? place : null, fromThere ? null : place)
        return holder.innerHTML
      }
      html = cut(blocks[0]!, rows.first, range.startContainer, range.startOffset, true)
        + blocks.slice(1, -1).join('')
        + cut(blocks.at(-1)!, rows.last, range.endContainer, range.endOffset, false)
    } else {
      html = (await readRange(0, options.blockCount())).join('')
    }
    html = cleaned(html, cleanFlags)
    const clipboard = hostWindow.navigator.clipboard
    const { ClipboardItem: HostClipboardItem, Blob: HostBlob } = hostWindow
    await clipboard.write([new HostClipboardItem({
      'text/html': new HostBlob([wrapped(copiedBlocks(range, html))], { type: 'text/html' }),
      'text/plain': new HostBlob([htmlToPlainText(html, true)], { type: 'text/plain' }),
    })])
  }

  /** The selection in the viewport, or null. */
  function selectedRange(viewport: HTMLElement | null): Range | null {
    const selection = hostWindow.getSelection()
    if (!viewport || !selection || selection.rangeCount === 0 || selection.isCollapsed) return null
    const range = selection.getRangeAt(0)
    return viewport.contains(range.commonAncestorContainer) ? range : null
  }

  useEventListener(hostWindow.document, 'copy', (event: ClipboardEvent) => {
    const viewport = options.viewport()
    const range = selectedRange(viewport)
    if (!range) return
    // Decided synchronously (the event must be stopped before the first await).
    const rows = options.isSelectAll.value ? null : selectedRows(range, viewport!)
    if (!rows && !options.isSelectAll.value) return
    event.preventDefault()
    if (rows?.isDrawn) {
      const { html, text } = drawnFlavours(range)
      event.clipboardData?.setData('text/html', html)
      event.clipboardData?.setData('text/plain', text)
      return
    }
    void copyStitched(range.cloneRange(), rows, cleanFlagsNow(range)).catch((caught: unknown) => {
      logged('FastDocViewCopy: copy')(caught)
      showToast(t('fastDocView.copyFailed'))
    })
  })

  // A drag of the selected text out of the read-only view gives what a copy gives. Its data must be there at once: a selection whose middle is not
  // drawn has it in the service only, so that drag does not begin (a part of the text without a word would be worse).
  useEventListener(hostWindow.document, 'dragstart', (event: DragEvent) => {
    const viewport = options.viewport()
    const range = selectedRange(viewport)
    const target = event.target as Node | null
    if (!range || !target || !viewport!.contains(target) || !range.intersectsNode(target)) return
    // while editing a drag moves the text: useFastDocViewEditor onDragStart
    if (drawnRowOf(range.startContainer)?.isContentEditable) return
    const rows = options.isSelectAll.value ? null : selectedRows(range, viewport!)
    if (!rows && !options.isSelectAll.value) return
    if (!rows?.isDrawn) { event.preventDefault(); return }
    const { html, text } = drawnFlavours(range)
    event.dataTransfer?.setData('text/html', html)
    event.dataTransfer?.setData('text/plain', text)
  })
}
