/**
 * Editing in the Pages view: what the one editor (useFastDocViewEditor) needs from the pages, and what the pages need
 * after an edit. The pages are the editing host as the continuous view's scroller is; each block drawn on a page is its
 * own text root, everything else on a page (headers, footers, notes, numbers) is locked.
 *
 * A block cut by a page edge is drawn whole on both pages, each clipped to its part (the paginator's CSS columns), and a
 * page draws a few blocks after its own, hidden, for keep-with-next. So a block may be in the DOM more than once: the
 * editor works in the copy the caret is in, and a caret that moves into a hidden part (an arrow key past the page's last
 * line) is moved to the same place in the copy a page shows.
 *
 * After an edit only the pages from the edited one on are laid out again (PagedView.blocksChanged); the page typed into
 * stays as the browser drew it while its start and size stay, and a page drawn again gets the caret back.
 */
import { onScopeDispose, type Ref } from 'vue'
import { useEventListener, useThrottleFn } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { domOffset, domPosition, domText } from '@/features/notebooks/notebookDomText'
import { FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, lockDrawnPartsIfEditable } from './fastDocViewEditableParts'

const PAGE_BLOCK = '.paged-block[data-block]'

export function useFastDocViewPagedEditing(options: {
  /** The Pages view's scrolling element (null while the continuous view shows, or before the pages opened). */
  host: Ref<HTMLElement | null>
  /** The editor: its caret put back after a page is drawn again; a block with typing not sent keeps its copy. */
  editor: () => { keepCaret(): void; isBlockHeld(index: number): boolean } | null
  /** The Pages view, told of every block change. */
  pages: () => {
    blocksChanged(first: number, oldLast: number, newLast: number, keep: HTMLElement | null, drawnHtml?: string): Promise<unknown>
    blocksRefetched(first: number, last: number): Promise<unknown>
  } | null
  onBlocksChanged: (listener: (first: number, oldLast: number, newLast: number, typedHere: boolean, refetchOnly: boolean) => void) => () => unknown
}) {
  const hostWindow = useHostWindow()

  const copiesOf = (index: number) => [...options.host.value?.querySelectorAll<HTMLElement>(`.paged-block[data-block="${index}"]`) ?? []]
  const elementOf = (node: Node | null | undefined) => node ? (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement) : null

  /** The part of the page's text area a rectangle is in, or false (the hidden columns beside it, or another page). */
  function isShown(rect: DOMRect | undefined, root: Element): boolean {
    const body = root.closest('.paged-page-body')
    if (!rect || !body) return false
    if (rect.width === 0 && rect.height === 0 && rect.x === 0 && rect.y === 0) return true    // nothing to measure: left alone
    const box = body.getBoundingClientRect()
    return rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
  }
  const rectOf = (range: Range) => range.getClientRects()[0] ?? range.getBoundingClientRect()

  /**
   * Block changes counted by version; those whose pages are still being laid out again (laid out < changed): until then the drawn copies carry the block numbers from
   * before the change (an Enter's new paragraph is not on a page yet; its number names the old next block's copy).
   */
  let changedVersion = 0
  /** The newest block change whose layout has settled (PagedView runs them in order, each promise settles, failed or superseded). */
  let laidOutVersion = 0

  /** Block `index`'s copy the editor works in: the one the selection is in, else one a page shows, else any; none while the pages are behind the blocks. */
  function blockElement(index: number): HTMLElement | null {
    if (laidOutVersion < changedVersion) return null
    const copies = copiesOf(index)
    if (copies.length <= 1) return copies[0] ?? null
    const anchor = elementOf(hostWindow.getSelection()?.anchorNode)?.closest<HTMLElement>(PAGE_BLOCK)
    if (anchor && copies.includes(anchor)) return anchor
    return copies.find((copy) => isShown(copy.getClientRects()[0], copy)) ?? copies[0]!
  }

  /** A caret in a hidden part of a block's copy goes to the same place in a copy a page shows. */
  let moving = false
  function showCaret(): void {
    const root = options.host.value
    const selection = hostWindow.getSelection()
    if (moving || !root || !selection?.rangeCount || !selection.isCollapsed || !root.contains(selection.anchorNode)) return
    const block = elementOf(selection.anchorNode)?.closest<HTMLElement>(PAGE_BLOCK)
    if (!block) return
    const index = Number(block.dataset.block)
    if (isShown(rectOf(selection.getRangeAt(0)), block)) return
    const offset = domOffset(block, selection.anchorNode!, selection.anchorOffset)
    const text = domText(block)
    for (const copy of copiesOf(index)) {
      // only a copy showing the same text (typing not laid out yet is in this copy only: the caret waits for the layout)
      if (copy === block || domText(copy) !== text) continue
      const position = domPosition(copy, offset)
      if (!position) continue
      const range = hostWindow.document.createRange()
      range.setStart(position.node, position.offset)
      if (!isShown(rectOf(range), copy)) continue
      moving = true
      try { selection.collapse(position.node, position.offset) } finally { moving = false }
      return
    }
  }
  useEventListener(hostWindow.document, 'selectionchange', showCaret)

  /** A page drawn: its blocks are text roots, the rest locked; the caret put back if its page was the one drawn again. */
  function pageFilled(page: HTMLElement): void {
    for (const child of page.children) if (!child.classList.contains('paged-page-body')) child.setAttribute('contenteditable', 'false')
    for (const block of page.querySelectorAll<HTMLElement>(PAGE_BLOCK)) {
      block.setAttribute(FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, '')
      lockDrawnPartsIfEditable(block, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR)
    }
    options.editor()?.keepCaret()
  }

  /**
   * Typing laid out as it goes, not when it is sent: the typed paragraph is measured as the page shows it (its drawing,
   * cleaned of what the page adds) and the pages from it on laid out again - the page typed into stays as the browser drew
   * it, a paragraph that grew pushes its last lines to the next page, which shows them. At most every 120 ms.
   */
  function drawnHtmlOf(block: HTMLElement): string {
    const copy = block.cloneNode(true) as HTMLElement
    for (const locked of copy.querySelectorAll('[contenteditable]')) locked.removeAttribute('contenteditable')
    for (const mark of copy.querySelectorAll('mark.search-match, mark.search-match-continued')) mark.replaceWith(...mark.childNodes)
    return copy.innerHTML
  }
  // The typed block drawn from the file since the page last typed (a key typed through the model): a throttled layout
  // then would lay the page's older drawing of it over the file's - skipped (the change's own layout drew it). A change
  // to another block does not skip it: the typed page may be overfull.
  let typedRedrawn = false
  const caretBlockIndex = () => {
    const block = elementOf(hostWindow.getSelection()?.anchorNode)?.closest<HTMLElement>(PAGE_BLOCK)
    return block ? Number(block.dataset.block) : -1
  }
  let typedBlock = -1
  const layOutTyping = useThrottleFn(() => {
    if (typedRedrawn) return
    const pages = options.pages()
    const block = elementOf(hostWindow.getSelection()?.anchorNode)?.closest<HTMLElement>(PAGE_BLOCK)
    if (!pages || !block || !options.host.value?.contains(block)) return
    const index = Number(block.dataset.block)
    pages.blocksChanged(index, index, index, block.closest<HTMLElement>('.paged-page'), drawnHtmlOf(block))
      .then(() => showCaret())
      .catch((error: unknown) => console.error('[FastDocView] laying out the typing failed', { index, error }))
  }, 120, true, true)
  useEventListener(options.host, 'input', (event: Event) => {
    if ((event as InputEvent).isComposing) return
    typedRedrawn = false
    typedBlock = caretBlockIndex()
    void layOutTyping()
  })
  useEventListener(options.host, 'compositionend', () => { typedRedrawn = false; typedBlock = caretBlockIndex(); void layOutTyping() })

  // every block change laid out again from the edited page on; the page typed into stays (the browser drew the typing)
  const stop = options.onBlocksChanged((first, oldLast, newLast, typedHere, refetchOnly) => {
    const pages = options.pages()
    // Pages not shown: nothing laid out to update (an editable document keeps no saved layout).
    if (!pages) return
    // only read again, nothing moved: the shown pages now, the others when shown (PagedView.blocksRefetched)
    if (refetchOnly) {
      if (typedBlock >= first && typedBlock <= oldLast) { typedRedrawn = true; typedBlock = -1 }
      pages.blocksRefetched(first, oldLast)
        .catch((error: unknown) => console.error('[FastDocView] laying out the pages after a refetch failed', { first, last: oldLast, error }))
      return
    }
    const selection = hostWindow.getSelection()
    const caretBlock = elementOf(selection?.anchorNode)?.closest<HTMLElement>(PAGE_BLOCK)
    const keep = typedHere && caretBlock && Number(caretBlock.dataset.block) === first ? caretBlock.closest<HTMLElement>('.paged-page') : null
    // this page's own typing sent, the count kept: the page already shows it and maybe keys typed since (not sent yet) -
    // laid out from the page's own drawing (VS Code: the view keeps what was typed), never redrawn from the copy, which
    // would wipe those keys
    if (keep && caretBlock && newLast === oldLast) {
      pages.blocksChanged(first, first, first, keep, drawnHtmlOf(caretBlock))
        .then(() => { options.editor()?.keepCaret(); showCaret() },
          (error: unknown) => console.error('[FastDocView] laying out the typing failed', { index: first, error }))
      return
    }
    // drawn from the file (not this page's own typing): a throttled typing layout of that block is stale now
    if (!typedHere && typedBlock >= first && typedBlock <= oldLast) { typedRedrawn = true; typedBlock = -1 }
    else if (typedBlock > oldLast) typedBlock += newLast - oldLast
    // only a change that renumbers blocks makes the drawn copies' numbers stale until laid out; one that keeps the count
    // (typing sent, a block read again) leaves them right - the editor keeps typing into the page meanwhile, never a
    // model edit (a service round trip) per key while the page lays the paragraph out
    const renumbers = newLast !== oldLast
    const version = renumbers ? ++changedVersion : changedVersion
    const settled = () => { if (renumbers) laidOutVersion = Math.max(laidOutVersion, version) }
    pages.blocksChanged(first, oldLast, newLast, keep)
      .then(() => { settled(); options.editor()?.keepCaret(); showCaret() }, (error: unknown) => {
        settled()
        console.error('[FastDocView] laying out the pages after an edit failed', { first, oldLast, newLast, error })
      })
  })
  onScopeDispose(stop)

  return { blockElement, pageFilled }
}
