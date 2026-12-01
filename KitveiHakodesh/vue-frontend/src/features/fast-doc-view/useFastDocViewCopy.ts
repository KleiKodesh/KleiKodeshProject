import { watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { htmlToPlainText, wrapRtlHtml } from '@/composables/useLineCopy'
import { logged } from '@/utils/errorLog'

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
 * A selection that is whole in the DOM keeps the browser's own copy (its formatting stays). Select all reads the
 * document as soon as it is selected (as the book view does), so the copy rarely waits; the text is dropped when
 * the selection ends. The write is asynchronous (the clipboard API, inside the key press's activation window).
 */
export function useFastDocViewCopy(options: FastDocViewCopyOptions) {
  const hostWindow = useHostWindow()
  let wholeDocument: Promise<string[]> | null = null

  const readRange = async (first: number, end: number): Promise<string[]> => {
    const blocks: string[] = []
    for (let at = first; at < end; at += BLOCKS_PER_READ) blocks.push(...await options.readBlocks(at, Math.min(BLOCKS_PER_READ, end - at)))
    return blocks
  }

  watch(options.isSelectAll, (on) => {
    wholeDocument = on ? readRange(0, options.blockCount()) : null
    wholeDocument?.catch(logged('FastDocViewCopy: read the document'))
  })

  function serialize(range: Range): string {
    const holder = hostWindow.document.createElement('div')
    holder.appendChild(range.cloneContents())
    return holder.innerHTML
  }

  /** The selection's first and last drawn rows when blocks between them are not drawn (the browser's copy would miss them); else null. */
  function gapBetween(range: Range, viewport: HTMLElement): { first: HTMLElement; last: HTMLElement; start: number; end: number } | null {
    const selector = options.rowSelector()
    const rowOf = (node: Node) => (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest<HTMLElement>(selector) ?? null
    const first = rowOf(range.startContainer)
    const last = rowOf(range.endContainer)
    if (!first || !last) return null
    const start = options.rowIndex(first)
    const end = options.rowIndex(last)
    if (!(end - start > 1)) return null
    const drawn = new Set<number>()
    for (const row of viewport.querySelectorAll<HTMLElement>(selector)) drawn.add(options.rowIndex(row))
    for (let block = start + 1; block < end; block++) if (!drawn.has(block)) return { first, last, start, end }
    return null
  }

  async function copyStitched(range: Range, gap: ReturnType<typeof gapBetween>, whole: Promise<string[]> | null) {
    let html: string
    if (gap) {
      const head = range.cloneRange()
      head.setEndAfter(gap.first)
      const tail = range.cloneRange()
      tail.setStartBefore(gap.last)
      html = serialize(head) + (await readRange(gap.start + 1, gap.end)).join('') + serialize(tail)
    } else {
      html = (await whole).join('')
    }
    const wrapped = options.isRightToLeft() ? wrapRtlHtml(html) : html
    const clipboard = hostWindow.navigator.clipboard
    await clipboard.write([new ClipboardItem({
      'text/html': new Blob([wrapped], { type: 'text/html' }),
      'text/plain': new Blob([htmlToPlainText(html)], { type: 'text/plain' }),
    })])
  }

  useEventListener(hostWindow.document, 'copy', (event: ClipboardEvent) => {
    const viewport = options.viewport()
    const selection = hostWindow.getSelection()
    if (!viewport || !selection || selection.rangeCount === 0 || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    if (!viewport.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== viewport) return
    // Decided synchronously (the event must be stopped before the first await).
    const gap = options.isSelectAll.value && wholeDocument ? null : gapBetween(range, viewport)
    if (!gap && !(options.isSelectAll.value && wholeDocument)) return
    event.preventDefault()
    void copyStitched(range.cloneRange(), gap, wholeDocument).catch(logged('FastDocViewCopy: copy'))
  })
}
