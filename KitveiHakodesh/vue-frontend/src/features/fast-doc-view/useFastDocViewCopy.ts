import type { Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { htmlToPlainText, wrapRtlHtml } from '@/composables/useLineCopy'
import { logged } from '@/utils/errorLog'
import { removePageDrawing } from '@fast-doc-view-paged'
import { rangeInOneCopy } from './fastDocViewSelectedDrawing'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'

/** Blocks read per service call while the middle of a long selection is gathered. */
const BLOCKS_PER_READ = 200

export interface FastDocViewCopyOptions {
  /** The elements whose text a copy covers: the continuous scroller or the Pages view's host. */
  viewport: () => HTMLElement | null
  /** The selector of a block's element in the shown view, and the block index it carries. */
  rowSelector: () => string
  rowIndex: (row: HTMLElement) => number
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
 * A selection over a page's edge is stitched the same way: the DOM between its ends holds more than the text selected.
 * Any other selection that is whole in the DOM keeps the browser's own copy (its formatting stays). Nothing is held between
 * copies: the blocks are read when the copy happens and only the text going onto the clipboard is in memory.
 * The write is asynchronous (the clipboard API, inside the key press's activation window); a failure shows a message.
 */
export function useFastDocViewCopy(options: FastDocViewCopyOptions) {
  const hostWindow = useHostWindow()

  const readRange = async (first: number, end: number): Promise<string[]> => {
    const blocks: string[] = []
    for (let at = first; at < end; at += BLOCKS_PER_READ) blocks.push(...await options.readBlocks(at, Math.min(BLOCKS_PER_READ, end - at)))
    return blocks
  }

  function serialize(range: Range): string {
    const holder = hostWindow.document.createElement('div')
    holder.appendChild(range.cloneContents())
    removePageDrawing(holder)
    return holder.innerHTML
  }

  /** The selection's first and last drawn rows when blocks between them are not drawn (the browser's copy would miss them) or a page's edge is between them (it would copy what the pages hide); else null. */
  function gapBetween(range: Range, viewport: HTMLElement): { first: HTMLElement; last: HTMLElement; start: number; end: number } | null {
    const selector = options.rowSelector()
    const rowOf = (node: Node) => (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest<HTMLElement>(selector) ?? null
    const first = rowOf(range.startContainer)
    const last = rowOf(range.endContainer)
    if (!first || !last) return null
    const start = options.rowIndex(first)
    const end = options.rowIndex(last)
    // over a page's edge the range holds the hidden rest of the page's paragraphs, the footer and the header too
    if (first !== last && first.closest('.paged-page') !== last.closest('.paged-page') && end >= start) return { first, last, start, end }
    if (!(end - start > 1)) return null
    const drawn = new Set<number>()
    for (const row of viewport.querySelectorAll<HTMLElement>(selector)) drawn.add(options.rowIndex(row))
    for (let block = start + 1; block < end; block++) if (!drawn.has(block)) return { first, last, start, end }
    return null
  }

  async function copyStitched(range: Range, gap: ReturnType<typeof gapBetween>) {
    let html: string
    if (gap && gap.start === gap.end) html = serialize(rangeInOneCopy(range, gap.first, gap.last))
    else if (gap) {
      // The first and last blocks come from the service too: the Pages view draws a long block in pieces (one per page),
      // so a drawn row may hold only part of it. A row that holds all of its block's text is cut at the selection as it is;
      // a piece of a longer block gives the whole block (a little more text than selected, never less).
      const blocks = await readRange(gap.start, gap.end + 1)
      const textLength = (html: string) => { const holder = hostWindow.document.createElement('div'); holder.innerHTML = html; return holder.textContent?.length ?? 0 }
      const isWhole = (row: HTMLElement, block: string) => (row.textContent?.length ?? 0) >= textLength(block)
      const head = range.cloneRange()
      head.setEndAfter(gap.first)
      const tail = range.cloneRange()
      tail.setStartBefore(gap.last)
      html = (isWhole(gap.first, blocks[0]!) ? serialize(head) : blocks[0]!) + blocks.slice(1, -1).join('') + (isWhole(gap.last, blocks.at(-1)!) ? serialize(tail) : blocks.at(-1)!)
    } else {
      html = (await readRange(0, options.blockCount())).join('')
    }
    const wrapped = options.isRightToLeft() ? wrapRtlHtml(html) : html
    const clipboard = hostWindow.navigator.clipboard
    await clipboard.write([new ClipboardItem({
      'text/html': new Blob([wrapped], { type: 'text/html' }),
      'text/plain': new Blob([htmlToPlainText(html, true)], { type: 'text/plain' }),
    })])
  }

  useEventListener(hostWindow.document, 'copy', (event: ClipboardEvent) => {
    const viewport = options.viewport()
    const selection = hostWindow.getSelection()
    if (!viewport || !selection || selection.rangeCount === 0 || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    if (!viewport.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== viewport) return
    // Decided synchronously (the event must be stopped before the first await).
    const gap = options.isSelectAll.value ? null : gapBetween(range, viewport)
    if (!gap && !options.isSelectAll.value) return
    event.preventDefault()
    void copyStitched(range.cloneRange(), gap).catch((caught: unknown) => {
      logged('FastDocViewCopy: copy')(caught)
      showToast(t('fastDocView.copyFailed'))
    })
  })
}
