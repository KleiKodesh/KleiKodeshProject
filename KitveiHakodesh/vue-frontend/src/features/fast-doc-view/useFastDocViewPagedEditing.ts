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
import { removePageDrawing, textNodes, type PagedEditReach } from '@fast-doc-view-paged'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { domOffset, domPosition, domText, placeCaret } from '@/features/notebooks/notebookDomText'
import { caretBox, drawnCaretBox, paragraphOf } from './fastDocViewCaretLines'
import { rootReplaced } from './fastDocViewTypedRoots'
import { isNoReach, mergedPairs, movedPairs, movedReach } from './fastDocViewEditReach'
import { useWhenInputRests } from './useWhenInputRests'
import { isShownAt, isShownOnPage as isShown } from './useFastDocViewPagedDrag'
import { FAST_DOC_VIEW_BREAK_SELECTOR, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, GHOST_TEXT_CLASS, PAGE_LAST_MARK_LINE, PAGE_MARK_LINE_CLASS, lockDrawnPartsIfEditable } from './fastDocViewEditableParts'

const PAGE_BLOCK = '.paged-block[data-block]'
const LINE_KEYS = new Set(['End', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'])

export function useFastDocViewPagedEditing(options: {
  /** The Pages view's scrolling element (null while the continuous view shows, or before the pages opened). */
  host: Ref<HTMLElement | null>
  /** The editor: its caret put back after a page is drawn again; a block with typing not sent keeps its copy. */
  editor: () => { keepCaret(): void; caretShown(): void; isBlockHeld(index: number): boolean; composedBlock(): number | null; composedRoot(): Element | null; typedText(): { block: number; text: string; root: HTMLElement | null } | null } | null
  /** The Pages view, told of every block change. */
  pages: () => {
    blocksChanged(first: number, oldLast: number, newLast: number, reach: PagedEditReach, keep: HTMLElement | null, drawnHtml?: string, pageSetup?: boolean): Promise<unknown>
    blocksRefetched(first: number, last: number): Promise<unknown>
    blocksChangedInPlace(pairs: readonly number[], reach: PagedEditReach, pageSetup?: boolean): Promise<unknown>
    /** The browser changed the drawn block `node` is in. */
    typedInto(node: Node): void
  } | null
  /** Block `index`'s HTML as last read, when it is here. */
  blockHtml: (index: number) => string | undefined
  onBlocksChanged: (listener: (first: number, oldLast: number, newLast: number, typedHere: boolean, refetchOnly: boolean, changedBlocks: readonly number[] | undefined, reach: PagedEditReach, isDrawnHere: boolean, pageSetup?: boolean) => void) => () => unknown
  /** Edits this view drew are not all in the file yet: a read waits until they are, and the layout of the next one behind it. */
  isFileBehind: () => boolean
}) {
  const hostWindow = useHostWindow()

  const copiesOf = (index: number) => [...options.host.value?.querySelectorAll<HTMLElement>(`.paged-block[data-block="${index}"]:not(:has(> .paged-endnote))`) ?? []]
  const elementOf = (node: Node | null | undefined) => node ? (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement) : null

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
  /** Told when a change's pages are laid out (renumbered). */
  let layoutWaits: (() => void)[] = []
  function tellLaidOut(): void {
    const told = layoutWaits
    layoutWaits = []
    for (const tell of told) tell()
  }
  onScopeDispose(() => { renumbering.clear(); tellLaidOut() })
  const isBehind = (index: number) => [...renumbering.values()].some((pending) => index >= pending)

  /** Settles once block `index`'s copies carry its number again (blockElement finds them); null: they do now. */
  function renumbered(index: number): Promise<void> | null {
    if (!isBehind(index)) return null
    return new Promise<void>((resolve) => { layoutWaits.push(resolve) }).then(() => renumbered(index) ?? undefined)
  }

  /** Block `index`'s copy the editor works in: the one the selection is in, else one a page shows, else any; none while the pages are behind the blocks. */
  function blockElement(index: number): HTMLElement | null {
    // only the blocks a pending change renumbers (from its first block on) have stale copies; a change within the same
    // blocks keeps every copy's number (VS Code viewLayer.ts VisibleLinesCollection: onLinesChanged keeps the line DOM,
    // onLinesInserted / onLinesDeleted shift the numbers)
    if (isBehind(index)) return null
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
    if (isBehind(index)) return null
    return copiesOf(index).find((copy) => isShown(boxAt(copy, offset) ?? undefined, copy)) ?? null
  }

  /**
   * Which page shows the text at `offset` of block `index`: the drawn `page` (0), one before it (-1) or after it (1); null: not drawn there. Every page
   * lays its blocks out whole: what the pages before show stands above its text area, what those after show below it or in a column beside.
   */
  function sideOf(page: HTMLElement, index: number, offset: number): number | null {
    const copy = isBehind(index) ? null : page.querySelector<HTMLElement>(`.paged-block[data-block="${index}"]`), box = copy && boxAt(copy, offset)
    if (!box) return null
    if (isShown(box, copy)) return 0
    const body = copy.closest('.paged-page-body')!.getBoundingClientRect()
    return box.left <= body.right + body.width && box.top < body.top ? -1 : 1
  }

  /** The editor's `offset` in block `index` (notebookDomText: a table's marks between its cells and a break count) as the pages count it (pagedMeasurer.ts textNodes: letters alone, drawn-only ones too), for the page that shows it. */
  function pageOffset(index: number, offset: number): number {
    if (offset === 0) return 0
    let copy: HTMLElement | null = isBehind(index) ? null : copiesOf(index)[0] ?? null      // (behind: the copies carry other blocks' numbers)
    if (!copy) {
      const html = options.blockHtml(index)
      if (html === undefined) return 0
      copy = hostWindow.document.implementation.createHTMLDocument('').createElement('div')     // (loads no picture)
      copy.innerHTML = html
    }
    const at = domPosition(copy, offset), runs = textNodes(copy)
    if (!at) return runs.at(-1)?.end ?? 0
    const inText = runs.find(({ node }) => node === at.node)
    if (inText) {
      // past its paragraph's last letter: with that letter, the next one may begin the next page
      const paragraph = paragraphOf(at.node), isLast = at.offset === (at.node as Text).data.length && !runs.some(({ node, start }) => start >= inText.end && node.data.length > 0 && paragraph?.contains(node))
      return inText.start + at.offset - (isLast && at.offset > 0 ? 1 : 0)
    }
    const next = at.node.childNodes[at.offset] ?? null
    // a place between elements: the letters before it
    return runs.filter(({ node }) => next ? next.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING
      : at.node.contains(node) || at.node.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING).at(-1)?.end ?? 0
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
    if (!node || !block || !block.hasAttribute(FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE)) return null
    // Drawn once (not cut by a page's edge, no table over pages): shown whole, or no other copy to go to. Not measured: that lays the
    // page out at every key and caret move; one cut by this key is asked about after its layout (below). (VS Code reads the caret's place only in its render: viewCursor.ts _prepareRender.)
    const copies = copiesOf(Number(block.dataset.block))
    if (copies.length < 2 || isShownAt(node, offset, mayEndLine)) return null
    const at = domOffset(block, node, offset), text = domText(block)
    for (const copy of copies) {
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
    if (shownFocus) options.editor()?.caretShown()      // (its page is in: its line comes into view if that waited for it)
  }
  useEventListener(hostWindow.document, 'selectionchange', showCaret)
  // The caret's block taken out of the document: the DOM collapses the caret to its page's body (the page drawn again), to the page's layer (the page replaced) or to
  // the scroller's content (its whole row gone) - put back on the typed row's drawn copy, if there is one, before the next
  // key looks for it. Only that collapse, no mouse button down (a click or drag of the user's own, select all on the host
  // root and the virtual selections are left alone).
  let buttonsDown = 0
  useEventListener(hostWindow.document, 'pointerdown', (event: PointerEvent) => { buttonsDown = event.buttons }, { capture: true })
  // a touch or pen gesture taken over (a scroll): no pointerup comes
  useEventListener(hostWindow.document, 'pointercancel', () => { buttonsDown = 0 }, { capture: true })
  useEventListener(hostWindow.document, 'pointerup', (event: PointerEvent) => { buttonsDown = event.buttons; showCaret() }, { capture: true })
  function caretBackFromRemovedPage(): void {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    const root = options.host.value
    if (buttonsDown || !selection?.isCollapsed || !anchor || anchor === root || !root?.contains(anchor)) return
    const holder = (anchor as Element).classList
    if (!holder?.contains('windowed-scroller-content') && !holder?.contains('paged-view-layer') && !holder?.contains('paged-page-body')) return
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

  /** The layer (PagedView's, one a row) each page was last told in: another one now, and PagedView moved the page. */
  const layerOf = new WeakMap<Element, Element | null>()
  /**
   * PagedView drew a row, took one out, or filled a page: a page composed in that it took out or moved drops the IME (Chromium's
   * composition ends with its node taken out, put back too). The browser's own editing takes nodes out inside a page, never the page
   * from its layer - and a root it took out itself is in no page here.
   */
  function rowDrawn(): void {
    const root = options.editor()?.composedRoot()
    const page = root?.closest('.paged-page')
    if (root && page && (!page.isConnected || (layerOf.has(page) && layerOf.get(page) !== page.parentElement))) rootReplaced(root)
  }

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

  /** A page drawn: its blocks are text roots, the rest locked (those that stand from the drawing before are already); the caret put back if its block was drawn again. */
  function pageFilled(page: HTMLElement): void {
    for (const child of page.children) if (!child.matches('.paged-page-body, [contenteditable]')) child.setAttribute('contenteditable', 'false')
    for (const block of page.querySelectorAll<HTMLElement>(PAGE_BLOCK)) {
      if (block.matches(`[contenteditable], [${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)) continue
      // an endnote drawn after the text (withEndnotes: block bodyBlocks + k) is not a body paragraph: never a text root
      if (block.querySelector(':scope > .paged-endnote')) { block.setAttribute('contenteditable', 'false'); continue }
      block.setAttribute(FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, '')
      if (block.classList.contains('paged-break-only')) addBreakLine(block)
      lockDrawnPartsIfEditable(block, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR)
    }
    // The paragraph composed in is out of the document (drawn anew on this page or another, or gone over to one not drawn): the IME with it.
    // The browser's own editing cannot be what took it: the editor reads its new root in that edit's own input event, before any page is drawn.
    const composedIn = options.editor()?.composedRoot()
    if (composedIn && !composedIn.isConnected) rootReplaced(composedIn)
    else rowDrawn()
    layerOf.set(page, page.parentElement)
    adoptTypedCopy(page)
    // the caret is put back only when this page holds it (or it was in a page taken out), and once per frame while it still stands: each
    // Selection.addRange forced a layout of every page drawn so far - 1.6 s of one 3 s task when an idle step drew many
    // pages (live run 50631383200, undo of Landscape). A caret taken out is put back at once: the next key looks for it.
    const selection = hostWindow.getSelection()
    if (!selection?.anchorNode?.isConnected || caretBlockIndex() < 0) { putCaretBack(page); return }
    if (!holdsCaret(page)) return
    if (caretFrame !== 0) hostWindow.cancelAnimationFrame(caretFrame)
    caretFrame = hostWindow.requestAnimationFrame(() => putCaretBack(page))
  }
  /** `page` shows the block of the caret, or of a selection's other end. */
  function holdsCaret(page: HTMLElement): boolean {
    const selection = hostWindow.getSelection()
    const holds = (node: Node | null | undefined) => {
      const block = elementOf(node)?.closest<HTMLElement>(PAGE_BLOCK)
      return !!block && !!page.querySelector(`.paged-block[data-block="${block.dataset.block}"]`)
    }
    return holds(selection?.focusNode) || (!selection?.isCollapsed && holds(selection?.anchorNode))
  }
  let caretFrame = 0
  function putCaretBack(page: HTMLElement): void {
    if (caretFrame !== 0) hostWindow.cancelAnimationFrame(caretFrame)
    caretFrame = 0
    options.editor()?.keepCaret()
    // the page of a caret whose line no page showed. One without the caret's block shows no line of it: its place is not measured then, which lays out all
    // that was drawn so far (a third of the frame that brings pages in below the caret; VS Code reads the caret's place once a frame: viewCursor.ts _prepareRender)
    if (holdsCaret(page)) showCaret()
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
    rootReplaced(old)
    if (inOld && selection) selection.setBaseAndExtent(inOld[0], inOld[1], inOld[2], inOld[3])
  }

  /**
   * Typing laid out as it goes, not when it is sent: the typed paragraph is measured as the page shows it (its drawing,
   * cleaned of what the page adds) and the pages from it on laid out again - the page typed into stays as the browser drew
   * it, a paragraph that grew pushes its last lines to the next page, which shows them. At most every 120 ms.
   */
  function drawnHtmlOf(block: HTMLElement): string {
    const copy = block.cloneNode(true) as HTMLElement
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
    pages.blocksChanged(index, index, index, {}, block.closest<HTMLElement>('.paged-page'), drawnHtmlOf(block))
      .then(() => showCaret())
      .catch((error: unknown) => console.error('[FastDocView] laying out the typing failed', { index, error }))
  }, 120, true, true)
  useEventListener(options.host, 'input', (event: Event) => {
    const typedAt = hostWindow.getSelection()?.anchorNode
    if (typedAt && options.host.value?.contains(typedAt)) options.pages()?.typedInto(typedAt)
    if ((event as InputEvent).isComposing) return
    typedRedrawn = false
    typedBlock = caretBlockIndex()
    void layOutTyping()
  })
  useEventListener(options.host, 'compositionend', () => { typedRedrawn = false; typedBlock = caretBlockIndex(); void layOutTyping() })

  /** `pageSetup`: a section's page setup is among what changed: the sections are read again with it. */
  interface DueRead { pairs: number[]; reach: PagedEditReach; pageSetup?: boolean }
  /**
   * What an edit reaches beside its own blocks (list numbers after it, notes, fields), and blocks only to be read again (`pairs`: [first, last, ...]):
   * read once the editor lets the typed block go. It is most often on their page too, and drawing that page now would take the caret and the keys typed
   * meanwhile with it. In the order told, each moved with the blocks since.
   */
  let dueAfterTyping: DueRead[] = []
  /**
   * What this view's own Enters and joins made (drawn here at once) and what they reach, to be read from the file once the input rests. Read as each one got
   * to the file, the layout of the next Enter waited for the file to have all those drawn since (a held Enter stood still 130-200 ms at a time, run 51716542628).
   * VS Code: a typed line is drawn from the model and nothing comes back for it; LibreOffice: what need not be seen now is left to the idle layout, given up
   * at input (layact.cxx SwLayIdle, SwLayAction::IsInterrupt).
   */
  let dueAtRest: DueRead[] = []
  const readAtRest: () => void = useWhenInputRests(() => {
    // a word being composed is input too: its page drawn again would take the IME with it
    if (options.isFileBehind() || options.editor()?.composedBlock() != null) { readAtRest(); return }
    dueAfterTyping.push(...dueAtRest)
    dueAtRest = []
    readDueNow()
  })
  const isTypingHeld = () => typedBlock >= 0 && options.editor()?.isBlockHeld(typedBlock) === true
  /** The typed block drawn from the file: a throttled typing layout of it is stale. */
  function typedIsRedrawn(): void { typedRedrawn = true; typedBlock = -1 }
  const isIn = (pairs: readonly number[], block: number) => pairs.some((first, k) => k % 2 === 0 && block >= first && block <= pairs[k + 1]!)
  function readDueNow(): void {
    if (dueAfterTyping.length === 0 || isTypingHeld()) return
    const pages = options.pages(), due = dueAfterTyping
    dueAfterTyping = []
    for (const { pairs, reach, pageSetup } of due) {
      if (isIn(pairs, typedBlock)) typedIsRedrawn()
      changeInPlace(pages, pairs, reach, pageSetup)
    }
  }
  function changeInPlace(pages: ReturnType<typeof options.pages>, pairs: readonly number[], reach: PagedEditReach, pageSetup = false): void {
    pages?.blocksChangedInPlace(pairs, reach, pageSetup)
      .then(() => { options.editor()?.keepCaret(); showCaret() }, (error: unknown) => {
        console.error('[FastDocView] laying out the pages after an edit in place failed', { ranges: pairs.length / 2, first: pairs[0], reach, error })
      })
  }

  // every block change laid out again from the edited page on; the page typed into stays (the browser drew the typing)
  const stop = options.onBlocksChanged((first, oldLast, newLast, typedHere, refetchOnly, changed, reach, isDrawnHere, pageSetup) => {
    const pages = options.pages()
    if (dueAtRest.length > 0) readAtRest()            // no rest yet: counted from the last edit, not from the last answer (one can take longer than the rest)
    // Pages not shown: nothing laid out to update (an editable document keeps no saved layout).
    if (!pages) { dueAfterTyping = []; dueAtRest = []; return }
    // only read again, nothing moved: the shown pages now, the others when shown (PagedView.blocksRefetched)
    if (refetchOnly) {
      // a block the editor holds (typing drawn by the browser, not sent or in flight) keeps its drawing, as the cache keeps it
      // (useFastDocViewDocument: fetched once let go - holdSent refetches it): drawn again now, the page would lose the
      // caret and the keys typed meanwhile would go through the model (run 49455761128: 'pending' after a refetch of the typed row)
      if (first === oldLast && options.editor()?.isBlockHeld(first)) return
      if (isTypingHeld()) { dueAfterTyping.push({ pairs: [first, oldLast], reach: {} }); return }
      if (typedBlock >= first && typedBlock <= oldLast) typedIsRedrawn()
      pages.blocksRefetched(first, oldLast)
        .catch((error: unknown) => console.error('[FastDocView] laying out the pages after a refetch failed', { first, last: oldLast, error }))
      readDueNow()
      return
    }
    if (isDrawnHere) {
      const last = dueAtRest.at(-1), pairs = first <= newLast ? [first, newLast] : []
      if (last && isNoReach(reach) && !pageSetup) last.pairs = mergedPairs(last.pairs, pairs)
      else dueAtRest.push({ pairs, reach, pageSetup })
      readAtRest()
      return
    }
    const splice = { first, oldLast, newLast }
    if (newLast !== oldLast) {
      const moved = (due: DueRead) => ({ ...due, pairs: movedPairs(due.pairs, splice), reach: movedReach(due.reach, splice) })
      dueAfterTyping = dueAfterTyping.map(moved)
      dueAtRest = dueAtRest.map(moved)
    }
    // no block of its own (first past oldLast): only what it reaches
    const changedBlocks = newLast === oldLast && oldLast < first ? [] : changed
    if (typedBlock >= 0 && !typedHere && isIn(changedBlocks ?? [first, oldLast], typedBlock)) typedIsRedrawn()
    else if (typedBlock > oldLast) typedBlock += newLast - oldLast
    // the page typed into waits, whoever's edit reaches it
    const waits = !isNoReach(reach) && isTypingHeld(), now = waits ? {} : reach
    if (waits) dueAfterTyping.push({ pairs: [], reach })
    // blocks changed in place (a Replace All, the count kept): only the blocks really changed are laid out again, the shown
    // pages now and the rest when idle (PagedView.blocksChangedInPlace, after LibreOffice's SwLayAction / SwLayIdle)
    if (changedBlocks && newLast === oldLast && !typedHere) {
      if (changedBlocks.length > 0 || !isNoReach(now) || pageSetup) changeInPlace(pages, changedBlocks, now, pageSetup)
      readDueNow()
      return
    }
    const selection = hostWindow.getSelection()
    const caretBlock = elementOf(selection?.anchorNode)?.closest<HTMLElement>(PAGE_BLOCK)
    const caretIndex = caretBlock ? Number(caretBlock.dataset.block) : -1
    // an edit made before an IME began (an undo) comes back while it composes: its page stays too, drawn again when the word is in
    // the file. (VS Code draws its lines again while composing: the text is in its model at every update, nativeEditContext.ts
    // textupdate -> _emitTypeEvent -> _onType, and the edit context is no part of the lines. Ours is composed in the drawing itself.)
    const isComposedIn = newLast === oldLast && caretIndex >= 0 && options.editor()?.composedBlock() === caretIndex
    const keep = caretBlock && ((typedHere && caretIndex === first) || isComposedIn) ? caretBlock.closest<HTMLElement>('.paged-page') : null
    const version = ++changedVersion
    if (newLast !== oldLast) renumbering.set(version, first)
    const settled = () => { renumbering.delete(version) }
    pages.blocksChanged(first, oldLast, newLast, now, keep, undefined, pageSetup)
      .then(() => { settled(); options.editor()?.keepCaret(); showCaret(); tellLaidOut() }, (error: unknown) => {
        settled()
        tellLaidOut()
        console.error('[FastDocView] laying out the pages after an edit failed', { first, oldLast, newLast, error })
      })
    readDueNow()
  })
  onScopeDispose(stop)
  onScopeDispose(() => { if (caretFrame !== 0) hostWindow.cancelAnimationFrame(caretFrame) })

  return { blockElement, copyShowing, pageOffset, sideOf, renumbered, isShownAt, pageFilled, rowDrawn }
}
