/** The caret moved by lines and by pages (Up, Down, Page Up, Page Down), its place along the line kept; a line not drawn yet is waited for. By the rows as they are drawn. */
import type { Place } from './fastDocViewCaretState'
import type { CellMove } from './useFastDocViewCellSelection'
import { elementOfNode } from './fastDocViewEditorParts'
import { BLOCK_ROW, rowTextRoot, PAGE_MARK_LINE_CLASS, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, rowBlock } from './fastDocViewEditableParts'
import { nearestOnLine, hasLineBeside, positionOffLine, shownTextEdge } from './fastDocViewCaretLines'
import { tableLineStep, isOnBlockEdgeLine, edgeRowParagraph, paragraphAt, offsetAt } from './fastDocViewTableLines'
import { domOffset, domText, domPosition, placesBefore } from '@/features/notebooks/notebookDomText'
import { samePlace } from './fastDocViewPlaces'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewLineMovesFunctions {
  landWhenDrawn: (land: () => Place | null, reveal: (frame: number) => void, extend: boolean) => 'moved' | 'waiting'
  cellMoveHere: (move: CellMove, x?: number) => 'moved' | false
  lineMoveHere: (down: boolean, extend: boolean) => "moved" | "waiting" | false
  pageMoveHere: (down: boolean, extend: boolean, lines: number, left?: { top: number; x: number; place: number; }) => boolean
  pageLines: () => number
}

export function useFastDocViewLineMoves({
  options, host, hostWindow, caretState, nextFrame, kindAt, count, blockElement, placeOf, endOfDrawn, shownCaretBox, revealCaretLine, bringIn, selectionMade, cells,
  selectionRests, caretMoves, selectionIsDrawn, kindDrawn, shownRoot, isRtlAt, caretRoot, placeCaretFrom, stepTo,
}: Pick<EditorFunctions,
  'options' | 'host' | 'hostWindow' | 'caretState' | 'nextFrame' | 'kindAt' | 'count' | 'blockElement' | 'placeOf' | 'endOfDrawn' | 'shownCaretBox' | 'revealCaretLine' |
  'bringIn' | 'selectionMade' | 'cells' | 'selectionRests' | 'caretMoves' | 'selectionIsDrawn' | 'kindDrawn' | 'shownRoot' | 'isRtlAt' | 'caretRoot' | 'placeCaretFrom' |
  'stepTo'>) {
  /**
   * A move over a page's edge or into a table: `land` puts the caret, or gives null while its line is not drawn. Then
   * 'waiting': `reveal` brings it (called before each frame), the caret lands once it is; keys wait for it and go after it,
   * the user's own move meanwhile wins (as caretToEdge).
   */
  function landWhenDrawn(land: () => Place | null, reveal: (frame: number) => void, extend: boolean): 'moved' | 'waiting' {
    if (land()) return 'moved'
    const moves = caretMoves()
    caretState.awaitingCaret++
    selectionRests()
    caretState.landing = (async () => {
      try {
        let place: Place | null = null
        for (let frame = 0; frame < 40 && host.value && caretMoves() === moves && !place; frame++) {
          reveal(frame)
          await nextFrame()
          if (caretMoves() === moves) place = land()
        }
        if (caretMoves() !== moves) return
        if (!place) console.warn('[FastDocView] the caret was not moved: the line it goes to was not drawn')
        else if (extend) selectionIsDrawn()      // a selection made: the drawing's
        else { caretState.modelCaret = place; caretState.modelCaretMoves = moves; caretState.lastCaret = place }
      } catch (error) {
        console.error('[FastDocView] moving the caret failed', error)
      } finally { caretState.awaitingCaret-- }
    })()
    return 'waiting'
  }

  /** The place across that Up / Down keeps over short lines and cells (VS Code cursor.ts leftoverVisibleColumns), while the caret stays where they left it. */
  let lineGoal: { x: number; node: Node | null; offset: number } | null = null
  /** The same while the browser moves the caret by lines itself (where it lands is not known before): of the move just before this one only. */
  let browserLineGoal: { x: number; moves: number } | null = null
  /** Shift and a key where the selection's moving end goes from cell to cell. False: it does not, the text's move. `x`: the place across it keeps. */
  function cellMoveHere(move: CellMove, x?: number): 'moved' | false {
    const root = caretState.virtual ? null : caretRoot(), selection = hostWindow.getSelection()
    if (!root) return false
    const node = selection!.focusNode!, offset = selection!.focusOffset
    const isGoalHere = lineGoal && lineGoal.node === node && lineGoal.offset === offset
    const across = move !== 'up' && move !== 'down' ? null : x ?? (isGoalHere ? lineGoal!.x : shownCaretBox(node, offset)?.left ?? null)
    const to = cells.step(move, (move === 'right') !== isRtlAt(root, node), across)
    if (to === null) return false
    if (to === 'stays') return 'moved'
    if (options.isShownAt?.(to.node, to.offset) ?? true) {
      selection!.extend(to.node, to.offset)
      cells.keepEnds()      // (in the key, as crsrsh.cxx SwCursorShell::UpdateCursor: the next one may come before its selectionchange)
      revealCaretLine()
    } else {      // (the row is on another page)
      const place = placeOf(to.node, to.offset)
      stepTo(() => place, true)
    }
    if (across !== null) lineGoal = { x: across, node: selection!.focusNode, offset: selection!.focusOffset }
    return 'moved'
  }

  /**
   * Up / Down where the browser goes wrong: in a table's cell and into a table from the paragraph beside it
   * (fastDocViewTableLines.ts), and from a page's first or last line, whose next line another page shows. False: the
   * browser's own move does it. 'waiting': see landWhenDrawn. Without Shift a selection is left from its start (Up) or its
   * end (Down), as VS Code cursorMoveOperations.ts moveUp / moveDown. On the document's last (first) line to that line's end
   * (start), the place across kept unless the caret was there already (cursorMoveOperations.ts vertical, allowMoveOnEdgeLine).
   */
  function lineMoveHere(down: boolean, extend: boolean): 'moved' | 'waiting' | false {
    const selection = hostWindow.getSelection()
    if (!selection?.rangeCount) return false
    if (extend && cells.isOver()) return cellMoveHere(down ? 'down' : 'up')
    const range = selection.getRangeAt(0)
    const [node, offset] = extend || selection.isCollapsed ? [selection.focusNode!, selection.focusOffset]
      : down ? [range.endContainer, range.endOffset] : [range.startContainer, range.startOffset]
    const at = placeOf(node, offset)
    const row = elementOfNode(node)?.closest<HTMLElement>(BLOCK_ROW)
    const root = row && rowTextRoot(row)
    if (!at || !root?.contains(node)) return false
    const isPaged = root.matches('.paged-block')
    const isTable = kindDrawn(at.block) === 'table'
    // the text beside (bookmarks and the like between are blocks of their own, and a hidden paragraph is none)
    const next = (block: number) => { do block += down ? 1 : -1; while (block >= 0 && block < count() && kindDrawn(block) === 'other'); return block }
    let beside = next(at.block)
    if (!isTable && !isPaged && kindAt(beside) !== 'table') return false
    // a selection from outside a table goes over it, and the tables after it, to its place across in the text there (swcrsr.cxx SwCursor::IsSelOvr, then UpDown's own place across; run)
    const isOverTable = extend && !isTable && kindDrawn(beside) === 'table'
    if (isOverTable) while (beside >= 0 && beside < count() && kindDrawn(beside) === 'table') beside = next(beside)
    const box = shownCaretBox(node, offset)
    if (!box) return false
    const isGoalHere = lineGoal && lineGoal.node === node && lineGoal.offset === offset
    const x = isGoalHere ? lineGoal!.x : browserLineGoal?.moves === caretMoves() ? browserLineGoal.x : box.left
    browserLineGoal = null
    // the browser's own move, the place across kept: the browser knows only the one it began with itself
    const browserMove = (): 'moved' | false => {
      if (!isPaged || isTable) return false
      if (Math.abs(x - box.left) < 1) { browserLineGoal = { x, moves: caretMoves() + 1 }; return false }
      selection.modify(extend ? 'extend' : 'move', down ? 'forward' : 'backward', 'line')
      const landed = caretRoot()
      if (landed && options.isShownAt?.(selection.focusNode!, selection.focusOffset) !== false) {
        const nearest = nearestOnLine(selection.focusNode!, selection.focusOffset, x)
        if (extend) selection.extend(nearest.node, nearest.offset)
        else selection.collapse(nearest.node, nearest.offset)
      }
      lineGoal = { x, node: selection.focusNode, offset: selection.focusOffset }
      revealCaretLine()
      return 'moved'
    }
    // (most lines of a long paragraph: no need to look at them)
    const page = isPaged && !isTable ? root.closest('.paged-page-body')?.getBoundingClientRect() : null
    if (page && hasLineBeside(node, box, page, down)) return browserMove()
    // pages side by side: the place across is taken from each page's own edge
    const edgeOf = (element: Element) => (element.closest('.paged-page-body') ?? host.value!).getBoundingClientRect().left
    const across = x - edgeOf(root)
    // where it goes: a paragraph of the block by its start, a line of the paragraph by a place on it, or (null) the text beside
    let target: { start: number } | { on: number } | null = null
    const step = isTable ? tableLineStep(root, node, offset, down, x, extend) : { to: isOnBlockEdgeLine(root, node, offset, down) ? 'out' as const : 'native' as const }
    if (step.to === 'cells') return cellMoveHere(down ? 'down' : 'up', x)
    if (step.to === 'paragraph') target = { start: step.start }
    else if (step.to === 'native') {
      const line = isPaged ? positionOffLine(node, offset, box, down) : null
      if (!line || (options.isShownAt?.(line.node, line.offset) ?? true)) return browserMove()
      target = { on: domOffset(root, line.node, line.offset) }
    } else if (!isTable && !isOverTable && kindDrawn(beside) === 'paragraph') {
      // the text beside on this page: the browser's move
      const here = root.parentElement?.closest('.paged-page-body')?.querySelector<HTMLElement>(`.paged-block[data-block="${beside}"]`)
      if (!isPaged) return false
      // (the line of a paragraph's mark after a break, or of a picture alone, holds no text: the browser goes over it)
      if (here && domText(here).length > 0 && !here.querySelector(`.${PAGE_MARK_LINE_CLASS}`)
          && options.copyShowing?.(beside, down ? 0 : domText(here).length) === here) return browserMove()
    }
    if (!target && (beside < 0 || beside >= count())) {
      if (isTable) return 'moved'      // nothing there: the caret stays in its cell
      const edge = down ? endOfDrawn(at.block, root) : { block: at.block, offset: 0 }, wasThere = samePlace(at, edge)
      placeCaretFrom(root, edge, extend)
      lineGoal = wasThere ? null : { x, node: selection.focusNode, offset: selection.focusOffset }
      revealCaretLine()
      return 'moved'
    }
    const land = (): Place | null => {
      let drawn: HTMLElement | null, put: number, places: number | undefined
      const kind = target ? null : kindDrawn(beside)
      if (kind === 'other') beside = next(beside)
      if (!target && kind !== 'table') {
        const text = blockElement(beside)
        if (!text || kindDrawn(beside) === 'other') return null
        ;({ offset: put, places } = down || text.classList.contains('paged-break-only') ? { offset: 0, places: 0 } : endOfDrawn(beside, text))
        drawn = shownRoot({ block: beside, offset: put })
      } else if (target && 'on' in target) drawn = shownRoot({ block: at.block, offset: put = target.on })
      else {
        let start = target?.start
        if (start === undefined) {
          const table = blockElement(beside)?.querySelector<HTMLTableElement>('table:not(.paged-repeated-header)')
          const cell = table && edgeRowParagraph(table, edgeOf(table) + across, !down)
          if (!cell) return null
          start = domOffset(table.closest<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)!, cell, 0)
        }
        drawn = shownRoot({ block: target ? at.block : beside, offset: put = start })      // (the row may be on another page's copy)
        const paragraph = drawn && paragraphAt(drawn, start)
        if (!drawn || !paragraph) return null
        put = offsetAt(drawn, paragraph, edgeOf(drawn) + across, !down)
      }
      if (!drawn) return null
      const on = kind === 'table' || (target && 'start' in target) ? null : domPosition(drawn, put)
      if (on) { const nearest = nearestOnLine(on.node, on.offset, edgeOf(drawn) + across); put = domOffset(drawn, nearest.node, nearest.offset); places = placesBefore(drawn, nearest.node, nearest.offset).places }
      placeCaretFrom(drawn, { block: rowBlock(drawn.closest<HTMLElement>(BLOCK_ROW)!), offset: put, places }, extend)
      selectionMade.value = null
      lineGoal = { x: edgeOf(drawn) + across, node: selection.focusNode, offset: selection.focusOffset }
      revealCaretLine()
      return { block: target ? at.block : beside, offset: put }
    }
    return landWhenDrawn(land, (frame) => {
      if (!target) { if (frame === 0) bringIn(beside) }
      else host.value!.scrollTop += (down ? 1 : -1) * host.value!.clientHeight / 2
    }, extend)
  }

  /**
   * Page Up / Page Down in the Pages view: line by line as Up / Down is made, up to one window's height, and the pages scroll
   * by what the caret went (LibreOffice viewport.cxx SwView::PageDownCursor, by GetPageScrollDownOffset: the visible height);
   * `lines` at the most (VS Code coreCommands.ts CursorMoveBasedCommand: pageSize wrapped lines). `left`: out of a header or footer, the caret stood there
   * (`top` and `x` on the screen, `place` in the pages) and the window's height counts from there.
   */
  function pageMoveHere(down: boolean, extend: boolean, lines: number, left?: { top: number; x: number; place: number }): boolean {
    const root = host.value
    if (!root || !caretRoot()?.matches('.paged-block')) return false
    const caretTop = () => {
      const selection = hostWindow.getSelection()
      return selection?.focusNode ? shownCaretBox(selection.focusNode, selection.focusOffset)?.top ?? null : null
    }
    const screen = left?.top ?? caretTop(), from = left?.place ?? (screen === null ? null : root.scrollTop + screen)
    if (left) { const { focusNode: node, focusOffset: offset } = hostWindow.getSelection()!; lineGoal = { x: left.x, node, offset } }
    const moves = caretMoves()
    /**
     * As far as the page plainly shows text, in one step: the place under the point that many lines away (LibreOffice
     * move.cxx SwWrtShell::PushCursor: GetContentPos of the caret's point moved by the offset). Returns the lines left.
     */
    const goShown = (left: number): number => {
      const selection = hostWindow.getSelection()!, drawn = caretRoot(), node = selection.focusNode
      const body = drawn?.closest('.paged-page-body'), page = body?.getBoundingClientRect()
      const edge = page && drawn ? shownTextEdge(drawn, page, down) : null
      const box = node && shownCaretBox(node, selection.focusOffset)
      if (!node || !body || !page || !box || edge === null || from === null || (!extend && !selection.isCollapsed)) return left
      const far = from - root.scrollTop + (down ? 1 : -1) * root.clientHeight * 0.9
      const room = down ? Math.min(edge, far) - box.bottom : box.top - Math.max(edge, far)
      const lines = Math.min(left, Math.floor(room / box.height) - 1)
      if (lines < 2) return left
      const x = lineGoal && lineGoal.node === node && lineGoal.offset === selection.focusOffset ? lineGoal.x : box.left
      const y = box.top + box.height / 2 + (down ? 1 : -1) * lines * box.height
      // the point into the window, to be found there (the pages are scrolled to the caret at the end)
      const view = root.getBoundingClientRect(), top = root.scrollTop
      root.scrollTop += y - (view.top + view.height / 2)
      const hit = hostWindow.document.caretPositionFromPoint(x, y - (root.scrollTop - top))
      if (!hit || !body.contains(hit.offsetNode) || !placeOf(hit.offsetNode, hit.offset) || !(options.isShownAt?.(hit.offsetNode, hit.offset) ?? true)) return left
      if (extend) selection.extend(hit.offsetNode, hit.offset)
      else selection.collapse(hit.offsetNode, hit.offset)
      lineGoal = { x, node: hit.offsetNode, offset: hit.offset }
      return left - lines
    }
    const go = (left: number): void => {
      let last: Element | null = null
      for (; left > 0; left--) {
        const page = caretRoot()?.closest('.paged-page-body') ?? null
        if (page !== last) { last = page; left = goShown(left); if (left <= 0) break }
        const at = caretTop()
        if (at !== null && from !== null && Math.abs(root.scrollTop + at - from) >= root.clientHeight * 0.9) break
        const { focusNode, focusOffset } = hostWindow.getSelection()!
        const moved = lineMoveHere(down, extend)
        // the document's first or last line, at its edge: no line is left
        if (moved === 'moved' && hostWindow.getSelection()!.focusNode === focusNode && hostWindow.getSelection()!.focusOffset === focusOffset) break
        if (moved === false) hostWindow.getSelection()?.modify(extend ? 'extend' : 'move', down ? 'forward' : 'backward', 'line')
        else if (moved === 'waiting') {
          caretState.awaitingCaret++
          void caretState.landing!.then(() => { caretState.awaitingCaret--; if (caretMoves() === moves) go(left - 1) })
          return
        }
      }
      const at = caretTop()
      if (at !== null && screen !== null) root.scrollTop += at - screen
      revealCaretLine()
    }
    go(lines)
    return true
  }

  /** The lines of a window's height. */
  function pageLines(): number {
    const root = host.value?.querySelector<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    const line = root ? parseFloat(hostWindow.getComputedStyle(root).lineHeight) || 20 : 20
    return Math.max(1, Math.floor((host.value?.clientHeight ?? 600) / line) - 1)
  }

  return { landWhenDrawn, cellMoveHere, lineMoveHere, pageMoveHere, pageLines }
}
