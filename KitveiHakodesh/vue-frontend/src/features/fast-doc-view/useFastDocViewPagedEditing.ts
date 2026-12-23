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
import { onScopeDispose, watch, type Ref } from 'vue'
import { useEventListener, useThrottleFn } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { domOffset, domPosition, domText, placeCaret } from '@/features/notebooks/notebookDomText'
import { caretBox, drawnCaretBox, paragraphOf } from './fastDocViewCaretLines'
import { FAST_DOC_VIEW_BREAK_SELECTOR, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, GHOST_TEXT_CLASS, PAGE_LAST_MARK_LINE, PAGE_MARK_LINE_CLASS, lockDrawnPartsIfEditable, removePageDrawing } from './fastDocViewEditableParts'

const PAGE_BLOCK = '.paged-block[data-block]'
const LINE_KEYS = new Set(['End', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'])

export function useFastDocViewPagedEditing(options: {
  /** The Pages view's scrolling element (null while the continuous view shows, or before the pages opened). */
  host: Ref<HTMLElement | null>
  /** The editor: its caret put back after a page is drawn again; a block with typing not sent keeps its copy. */
  editor: () => { keepCaret(): void; isBlockHeld(index: number): boolean; typedText(): { block: number; text: string; root: HTMLElement | null } | null } | null
  /** The Pages view, told of every block change. */
  pages: () => {
    blocksChanged(first: number, oldLast: number, newLast: number, keep: HTMLElement | null, drawnHtml?: string): Promise<unknown>
    blocksRefetched(first: number, last: number): Promise<unknown>
    blocksChangedInPlace(pairs: readonly number[]): Promise<unknown>
  } | null
  onBlocksChanged: (listener: (first: number, oldLast: number, newLast: number, typedHere: boolean, refetchOnly: boolean, changedBlocks?: readonly number[]) => void) => () => unknown
}) {
  const hostWindow = useHostWindow()

  const copiesOf = (index: number) => [...options.host.value?.querySelectorAll<HTMLElement>(`.paged-block[data-block="${index}"]:not(:has(> .paged-endnote))`) ?? []]
  const elementOf = (node: Node | null | undefined) => node ? (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement) : null

  /** The part of the page's text area a rectangle is in, or false (the hidden columns beside it, or another page). */
  function isShown(rect: DOMRect | undefined, root: Element): boolean {
    const body = root.closest('.paged-page-body')
    if (!rect || !body) return false
    if (rect.width === 0 && rect.height === 0 && rect.x === 0 && rect.y === 0) return true    // nothing to measure: left alone
    const box = body.getBoundingClientRect()
    // a caret after a line's last spaces: they hang past the text area's edge (a justified line's always), still on the line;
    // what the page hides is a page's width away (pagedView.ts: the body's column gap)
    const hang = rect.width === 0 ? Math.min(box.width, 4 * rect.height) : 1
    return rect.left >= box.left - hang && rect.right <= box.right + hang && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
  }
  const rectOf = (range: Range) => range.getClientRects()[0] ?? range.getBoundingClientRect()

  /**
   * Block changes counted by version; those whose pages are still being laid out again (laid out < changed): until then the drawn copies carry the block numbers from
   * before the change (an Enter's new paragraph is not on a page yet; its number names the old next block's copy).
   */
  let changedVersion = 0
  /**
   * The pending changes that renumber blocks (by version): their first block - from there on the copies are stale. A change a
   * later one overtook settles with that one (PagedView.blocksChanged).
   */
  const renumbering = new Map<number, number>()

  /** Block `index`'s copy the editor works in: the one the selection is in, else one a page shows, else any; none while the pages are behind the blocks. */
  function blockElement(index: number): HTMLElement | null {
    // only the blocks a pending change renumbers (from its first block on) have stale copies; a change within the same
    // blocks keeps every copy's number (VS Code viewLayer.ts VisibleLinesCollection: onLinesChanged keeps the line DOM,
    // onLinesInserted / onLinesDeleted shift the numbers)
    for (const pending of renumbering.values()) if (index >= pending) return null
    const copies = copiesOf(index)
    if (copies.length <= 1) return copies[0] ?? null
    const anchor = elementOf(hostWindow.getSelection()?.anchorNode)?.closest<HTMLElement>(PAGE_BLOCK)
    if (anchor && copies.includes(anchor)) return anchor
    return copies.find((copy) => isShown(copy.getClientRects()[0], copy)) ?? copies[0]!
  }

  /** The box of the place at `offset` of a block's copy (past a final break: the line drawn for the paragraph's mark), or null. */
  function boxAt(copy: HTMLElement, offset: number): DOMRect | null {
    const at = domPosition(copy, offset)
    const box = at && drawnCaretBox(at.node, at.offset)
    if (box) return box
    const paragraph = at ? paragraphOf(at.node) : [...copy.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6')].at(-1)
    return [...paragraph?.querySelector(PAGE_LAST_MARK_LINE)?.getClientRects() ?? paragraph?.getClientRects() ?? []].at(-1) ?? null
  }

  /** The copy of block `index` whose page shows the text at `offset` (each page holds a whole copy, the parts of other pages hidden), or null. */
  function copyShowing(index: number, offset: number): HTMLElement | null {
    for (const pending of renumbering.values()) if (index >= pending) return null
    return copiesOf(index).find((copy) => isShown(boxAt(copy, offset) ?? undefined, copy)) ?? null
  }

  /** Whether a page shows the caret put at (node, offset). `endsLine`: a caret at a wrapped line's end counts as on that line. */
  function isShownAt(node: Node, offset: number, endsLine = false): boolean {
    const block = elementOf(node)?.closest<HTMLElement>(PAGE_BLOCK)
    const box = block && drawnCaretBox(node, offset)
    return !box || isShown(box, block) || (endsLine && isShown(caretBox(node, offset) ?? undefined, block))
  }

  /**
   * No end of the selection stays in a hidden part of a block's copy: it goes to the same place in the copy a page shows,
   * whatever put it there (a key, a click, a drag once the button is up, code).
   */
  // End, a move by lines and a click may put the caret at a wrapped line's end, where the browser then draws it; the other
  // moves mean the start of the next line, the same place in the text
  let mayEndLine = false
  useEventListener(hostWindow.document, 'keydown', (event: KeyboardEvent) => { mayEndLine = LINE_KEYS.has(event.key) }, { capture: true })
  useEventListener(hostWindow.document, 'pointerdown', () => { mayEndLine = true }, { capture: true })
  function shownPlace(node: Node | null, offset: number): { node: Node; offset: number } | null {
    const block = node && options.host.value?.contains(node) ? elementOf(node)?.closest<HTMLElement>(PAGE_BLOCK) : null
    if (!node || !block || !block.hasAttribute(FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE) || isShownAt(node, offset, mayEndLine)) return null
    const index = Number(block.dataset.block), at = domOffset(block, node, offset), text = domText(block)
    for (const copy of copiesOf(index)) {
      // only a copy showing the same text (typing not laid out yet is in this copy only: the caret waits for the layout)
      if (copy === block || domText(copy) !== text || !isShown(boxAt(copy, at) ?? undefined, copy)) continue
      const position = domPosition(copy, at)
      if (position) return position
      placeCaret(copy, at)
      const selection = hostWindow.getSelection()!
      return { node: selection.focusNode!, offset: selection.focusOffset }
    }
    return null
  }
  function showCaret(): void {
    const selection = hostWindow.getSelection()
    if (!selection?.rangeCount || !selection.anchorNode || !selection.focusNode || (buttonsDown && !selection.isCollapsed)) return
    const anchor = { node: selection.anchorNode, offset: selection.anchorOffset }, focus = { node: selection.focusNode, offset: selection.focusOffset }
    const shownFocus = shownPlace(focus.node, focus.offset)
    const shownAnchor = selection.isCollapsed ? shownFocus : shownPlace(anchor.node, anchor.offset)
    if (!shownFocus && !shownAnchor) return
    const from = shownAnchor ?? anchor, to = shownFocus ?? focus
    selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset)
  }
  useEventListener(hostWindow.document, 'selectionchange', showCaret)
  // A page typed into taken out of the document: the DOM collapses the caret to the page's layer (the page replaced) or to
  // the scroller's content (its whole row gone) - put back on the typed row's drawn copy, if there is one, before the next
  // key looks for it. Only that collapse, no mouse button down (a click or drag of the user's own, select all on the host
  // root and the virtual selections are left alone).
  let buttonsDown = 0
  // A drag from the text into the endnotes drawn after it (locked, not text): the browser cannot end the selection there
  // and leaves it collapsed in the endnote - Word selects from where the drag began to the text's end
  let dragFrom: { node: Node; offset: number } | null = null
  const endnoteOf = (element: Element | null) => element?.closest<HTMLElement>(PAGE_BLOCK)?.querySelector(':scope > .paged-endnote') ? element.closest<HTMLElement>(PAGE_BLOCK) : null
  useEventListener(hostWindow.document, 'pointerdown', (event: PointerEvent) => {
    buttonsDown = event.buttons
    dragFrom = null
    if (event.button !== 0 || event.shiftKey || !options.host.value?.contains(event.target as Node)) return
    const at = hostWindow.document.caretRangeFromPoint?.(event.clientX, event.clientY)
    const block = elementOf(at?.startContainer)?.closest<HTMLElement>(PAGE_BLOCK)
    if (at && block && block.hasAttribute(FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE)) dragFrom = { node: at.startContainer, offset: at.startOffset }
  }, { capture: true })
  // a touch or pen gesture taken over (a scroll): no pointerup comes
  useEventListener(hostWindow.document, 'pointercancel', () => { buttonsDown = 0; dragFrom = null }, { capture: true })
  useEventListener(hostWindow.document, 'pointerup', (event: PointerEvent) => {
    buttonsDown = event.buttons
    const from = dragFrom
    dragFrom = null
    showCaret()
    const endnote = endnoteOf(hostWindow.document.elementFromPoint(event.clientX, event.clientY))
    if (!from || !endnote || !from.node.isConnected) return
    // the last text root drawn before the endnote: the text's end
    const roots = [...options.host.value?.querySelectorAll<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`) ?? []]
    const last = roots.filter((root) => root.compareDocumentPosition(endnote) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)
    if (!last) return
    hostWindow.requestAnimationFrame(() => {
      if (!from.node.isConnected || !last.isConnected) return
      options.host.value?.focus({ preventScroll: true })
      hostWindow.getSelection()?.setBaseAndExtent(from.node, from.offset, last, last.childNodes.length)
    })
  }, { capture: true })
  function caretBackFromRemovedPage(): void {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    const root = options.host.value
    if (buttonsDown || !selection?.isCollapsed || !anchor || anchor === root || !root?.contains(anchor)) return
    const holder = (anchor as Element).classList
    if (!holder?.contains('windowed-scroller-content') && !holder?.contains('paged-view-layer')) return
    options.editor()?.keepCaret()
  }
  useEventListener(hostWindow.document, 'selectionchange', caretBackFromRemovedPage)
  // selectionchange is a task of its own and may come after the next key: the page's removal is seen at once too (a
  // mutation record is delivered in the same task, before any input event)
  const removals = new MutationObserver((records) => {
    if (records.some((record) => record.removedNodes.length > 0)) caretBackFromRemovedPage()
  })
  watch(options.host, (element) => {
    removals.disconnect()
    if (element) removals.observe(element, { childList: true, subtree: true })
  }, { immediate: true })
  onScopeDispose(() => removals.disconnect())

  /**
   * A paragraph holding only a break has no line on its page, and the browser draws no caret there: the line of its mark is
   * drawn before the break. The pages were laid out without it (pagedFlow.ts), so it takes no room: in the flow it pushed what
   * follows down where something does (columns, then a section on the same page), and the page's last line was on no page.
   */
  function addBreakLine(block: HTMLElement): void {
    const mark = block.querySelector(FAST_DOC_VIEW_BREAK_SELECTOR)
    if (!mark?.parentElement?.matches('p, h1, h2, h3, h4, h5, h6')) return
    const line = hostWindow.document.createElement('span')
    line.className = PAGE_MARK_LINE_CLASS
    line.textContent = '\u200B'
    mark.before(line)
    block.classList.add('paged-break-line')      // (FastDocViewPagedView.vue: the line's height, taken back)
  }

  /** A page drawn: its blocks are text roots, the rest locked; the caret put back if its page was the one drawn again. */
  function pageFilled(page: HTMLElement): void {
    for (const child of page.children) if (!child.classList.contains('paged-page-body')) child.setAttribute('contenteditable', 'false')
    for (const block of page.querySelectorAll<HTMLElement>(PAGE_BLOCK)) {
      // an endnote drawn after the text (withEndnotes: block bodyBlocks + k) is not a body paragraph: never a text root
      if (block.querySelector(':scope > .paged-endnote')) { block.setAttribute('contenteditable', 'false'); continue }
      block.setAttribute(FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, '')
      if (block.classList.contains('paged-break-only')) addBreakLine(block)
      lockDrawnPartsIfEditable(block, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR)
    }
    adoptTypedCopy(page)
    options.editor()?.keepCaret()
  }

  /**
   * A page drawn to replace one still shown (PagedView keeps a replaced page until its replacement is filled): keys typed
   * into the old page's copy meanwhile are not in the new one (drawn from the cache). The old copy that shows the typing
   * goes into the new page in its place - the text the user typed into stays drawn, as VS Code never redraws a line from
   * anything but the model's current text (viewLayer.ts renderLine reads the view model at render time).
   */
  function adoptTypedCopy(page: HTMLElement): void {
    const typed = options.editor()?.typedText()
    if (!typed) return
    const fresh = page.querySelectorAll<HTMLElement>(`.paged-block[data-block="${typed.block}"]`)
    if (fresh.length !== 1 || domText(fresh[0]!) === typed.text) return
    // the copy typed into last: out of the document (its page taken out) or in a page being replaced, and showing the typing
    const old = typed.root
    if (!old || old === fresh[0] || old.dataset.block !== String(typed.block) || domText(old) !== typed.text) return
    if (old.isConnected && !old.closest('.paged-page[data-retiring]')) return
    // moving a node out of the document and back drops a selection inside it (the DOM collapses it to the parent): the
    // caret the user is typing at is put back on the same text nodes, which move with the copy
    const selection = hostWindow.getSelection()
    const inOld = selection && selection.rangeCount > 0 && selection.anchorNode && selection.focusNode
      && old.contains(selection.anchorNode) && old.contains(selection.focusNode)
      ? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset] as const : null
    fresh[0]!.replaceWith(old)
    if (inOld && selection) selection.setBaseAndExtent(inOld[0], inOld[1], inOld[2], inOld[3])
  }

  /**
   * Typing laid out as it goes, not when it is sent: the typed paragraph is measured as the page shows it (its drawing,
   * cleaned of what the page adds) and the pages from it on laid out again - the page typed into stays as the browser drew
   * it, a paragraph that grew pushes its last lines to the next page, which shows them. At most every 120 ms.
   */
  function drawnHtmlOf(block: HTMLElement): string {
    const copy = block.cloneNode(true) as HTMLElement
    // a table cut by the page before: the repeated header rows (a copy) and the marks of the rows shown before are the page's
    for (const repeated of copy.querySelectorAll('.paged-repeated-header')) repeated.remove()
    const cutRest = copy.querySelector(':scope > .paged-cut-rest')
    if (cutRest?.firstElementChild) cutRest.replaceWith(...cutRest.firstElementChild.childNodes)
    for (const row of copy.querySelectorAll('.paged-row-shown-before')) row.classList.remove('paged-row-shown-before')
    removePageDrawing(copy)
    for (const locked of copy.querySelectorAll('[contenteditable]')) locked.removeAttribute('contenteditable')
    for (const mark of copy.querySelectorAll('mark.search-match, mark.search-match-continued')) mark.replaceWith(...mark.childNodes)
    // an inline suggestion's ghost text is the line's drawing only (useFastDocViewInlineCompletion)
    for (const ghost of copy.querySelectorAll(`.${GHOST_TEXT_CLASS}`)) ghost.remove()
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
  const stop = options.onBlocksChanged((first, oldLast, newLast, typedHere, refetchOnly, changedBlocks) => {
    const pages = options.pages()
    // Pages not shown: nothing laid out to update (an editable document keeps no saved layout).
    if (!pages) return
    // blocks changed in place (a Replace All, the count kept): only the blocks really changed are laid out again, the shown
    // pages now and the rest when idle (PagedView.blocksChangedInPlace, after LibreOffice's SwLayAction / SwLayIdle)
    if (changedBlocks && changedBlocks.length > 0 && newLast === oldLast && !typedHere) {
      const touchesTyped = (block: number) => { for (let k = 0; k < changedBlocks.length; k += 2) if (block >= changedBlocks[k]! && block <= changedBlocks[k + 1]!) return true; return false }
      if (typedBlock >= 0 && touchesTyped(typedBlock)) { typedRedrawn = true; typedBlock = -1 }
      pages.blocksChangedInPlace(changedBlocks)
        .then(() => { options.editor()?.keepCaret(); showCaret() }, (error: unknown) => {
          console.error('[FastDocView] laying out the pages after an edit in place failed', { first, last: oldLast, ranges: changedBlocks.length / 2, error })
        })
      return
    }
    // only read again, nothing moved: the shown pages now, the others when shown (PagedView.blocksRefetched)
    if (refetchOnly) {
      // a block the editor holds (typing drawn by the browser, not sent or in flight) keeps its drawing, as the cache keeps it
      // (useFastDocViewDocument: fetched once let go - holdSent refetches it): drawn again now, the page would lose the
      // caret and the keys typed meanwhile would go through the model (run 49455761128: 'pending' after a refetch of the typed row)
      if (first === oldLast && options.editor()?.isBlockHeld(first)) return
      if (typedBlock >= first && typedBlock <= oldLast) { typedRedrawn = true; typedBlock = -1 }
      pages.blocksRefetched(first, oldLast)
        .catch((error: unknown) => console.error('[FastDocView] laying out the pages after a refetch failed', { first, last: oldLast, error }))
      return
    }
    const selection = hostWindow.getSelection()
    const caretBlock = elementOf(selection?.anchorNode)?.closest<HTMLElement>(PAGE_BLOCK)
    const keep = typedHere && caretBlock && Number(caretBlock.dataset.block) === first ? caretBlock.closest<HTMLElement>('.paged-page') : null
    // drawn from the file (not this page's own typing): a throttled typing layout of that block is stale now
    if (!typedHere && typedBlock >= first && typedBlock <= oldLast) { typedRedrawn = true; typedBlock = -1 }
    else if (typedBlock > oldLast) typedBlock += newLast - oldLast
    const version = ++changedVersion
    if (newLast !== oldLast) renumbering.set(version, first)
    const settled = () => { renumbering.delete(version) }
    pages.blocksChanged(first, oldLast, newLast, keep)
      .then(() => { settled(); options.editor()?.keepCaret(); showCaret() }, (error: unknown) => {
        settled()
        console.error('[FastDocView] laying out the pages after an edit failed', { first, oldLast, newLast, error })
      })
  })
  onScopeDispose(stop)

  return { blockElement, copyShowing, isShownAt, pageFilled }
}
