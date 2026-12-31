/**
 * A selection of table cells while editing: its two ends stand in different cells of one table, and every cell of the rectangle between them is selected whole (LibreOffice crsrsh.cxx
 * SwCursorShell::UpdateCursor makes a table cursor of such a selection). The DOM selection is the two ends and nothing else is kept beside it but `crossed`; which cells they give:
 * fastDocViewTableGrid.ts. Here: where the moving end may stand, where a key takes it, and the cells drawn as selected. The rules and what LibreOffice does for each: FastDocView
 * NOTES.md, "Selecting table cells".
 *
 * M: the end the selection was begun at (the DOM's anchor); P: the one that moves (its focus).
 */
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { BLOCK_ROW, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, rowBlock } from './fastDocViewEditableParts'
import { domPosition, drawsSomething } from '@/features/notebooks/notebookDomText'
import { PLACE_SELECTOR } from './fastDocViewPlaceMarks'
import { cellAt, cellBeside, cellOver, cellsBetween, columnOf, edgesOf, rowOfCell, takenBy, type Cell, type Row } from './fastDocViewTableGrid'

const TEXT_ROOT = `[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`
const PARAGRAPHS = 'p, h1, h2, h3, h4, h5, h6'
/** On a selected cell, and on the rows from one end to the other: no letters are drawn as selected there. (FastDocViewPage.vue) */
export const SELECTED_CELL = 'fdv-selected-cell'
export const CELLS_ROW = 'fdv-cells-row'

export interface DrawnPosition { node: Node; offset: number }
export type CellMove = 'left' | 'right' | 'up' | 'down' | 'wordLeft' | 'wordRight' | 'textStart' | 'textEnd'
/** Where a key takes P; 'stays': it stands where it may go no further; null: the move is not one over cells. */
export type CellStep = DrawnPosition | 'stays' | null

const elementOf = (node: Node | null) => node && (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
const rootOf = (node: Node | null) => elementOf(node)?.closest<HTMLElement>(TEXT_ROOT) ?? null
/** Whether two text roots draw one block: the same one, or copies of it on two pages (BLOCK_ROW; a text drawn in no row, a header's or a note's, is only itself). */
function isOneBlock(one: HTMLElement, other: HTMLElement): boolean {
  if (one === other) return true
  const [row, otherRow] = [one.closest<HTMLElement>(BLOCK_ROW), other.closest<HTMLElement>(BLOCK_ROW)]
  return !!row && !!otherRow && rowBlock(row) === rowBlock(otherRow)
}
/** The innermost cell a place is in (a page's repeated header rows are no cells of the text). */
export function cellOfNode(node: Node | null): Cell | null {
  const cell = elementOf(node)?.closest<Cell>('td, th') ?? null
  return cell && rootOf(node)?.contains(cell) && !cell.closest('.paged-repeated-header') ? cell : null
}
const isNested = (table: Element) => !!rootOf(table)?.contains(table.parentElement!.closest('td, th'))

/** The tables right in `scope` (a block or a cell), those in their cells left out. */
function* tablesIn(scope: Element): Generator<HTMLTableElement> {
  for (const child of scope.children) {
    if (child.localName === 'table') { if (!child.classList.contains('paged-repeated-header')) yield child as HTMLTableElement }
    else if (!child.matches(PARAGRAPHS)) yield* tablesIn(child)
  }
}

/** The same cell in another copy of its block (the Pages view draws a block cut by a page's edge on each page, whole). */
export function twinIn(cell: Cell, root: HTMLElement): Cell | null {
  const from = rootOf(cell)
  if (from === root || !from) return cell
  const table = cell.closest('table')!, outer = table.parentElement!.closest<Cell>('td, th'), scope = outer && from.contains(outer) ? outer : null
  const within = scope ? twinIn(scope, root) : root
  const twin = within && [...tablesIn(within)][[...tablesIn(scope ?? from)].indexOf(table)]
  const row = twin?.rows[rowOfCell(cell).rowIndex]
  return (row?.children[[...rowOfCell(cell).children].indexOf(cell)] as Cell | undefined) ?? null
}

const ownParagraphs = (cell: Cell) => [...cell.querySelectorAll(PARAGRAPHS)].filter((one) => one.closest('td, th') === cell)
const startOf = (paragraph: Element): DrawnPosition => ({ node: paragraph, offset: 0 })
const endOf = (paragraph: Element): DrawnPosition => ({ node: paragraph, offset: paragraph.childNodes.length })
/** A cell's own text, from its first paragraph to its last. */
function textOf(cell: Cell): [DrawnPosition, DrawnPosition] | null {
  const own = ownParagraphs(cell)
  return own.length ? [startOf(own[0]!), endOf(own.at(-1)!)] : null
}
/** Where P comes into a cell: at its start, or (`fromEnd`) its end. In a table the cell begins (ends) with it may not stand (swcrsr.cxx SwCursor::IsSelOvr): null. */
function entryOf(cell: Cell, fromEnd: boolean): DrawnPosition | null {
  const paragraph = [...cell.querySelectorAll(PARAGRAPHS)].at(fromEnd ? -1 : 0)
  return paragraph?.closest('td, th') !== cell ? null : fromEnd ? endOf(paragraph) : startOf(paragraph)
}

/** What is drawn of the cells selected between two places of a table's text, a range for each cell; none: they are not two cells of one table (nor `isCell`: one, selected as a cell). */
export function cellRanges(root: HTMLElement, places: readonly [number, number], isCell: boolean): Range[] {
  const [from, to] = places.map((place) => cellOfNode(domPosition(root, place)?.node ?? null)) as [Cell | null, Cell | null]
  if (!from || !to || from.closest('table') !== to.closest('table') || (from === to && !isCell)) return []
  return cellsBetween(from, to).map((cell) => {
    const range = root.ownerDocument.createRange()
    range.selectNodeContents(cell)
    return range
  })
}

export function useFastDocViewCellSelection(options: {
  host: Ref<HTMLElement | null>
  /** Puts P in the text behind the table of `root` (down) or in front of it, past the tables beside it. False: there is none. */
  putBeyond: (root: HTMLElement, down: boolean) => boolean
  /** The mouse or a finger is selecting. */
  isDragged: () => boolean
  /** Whether the place is the user's: put by a key, the mouse, a finger; not by code. */
  isUsers: () => boolean
  /** A triple click made the selection, and the mouse has not moved since. */
  isParagraphClicked: () => boolean
}) {
  const hostWindow = useHostWindow()
  const isOverCells = ref(false)
  /**
   * M's cell, once other cells were selected from it: P back in it leaves it selected whole (UpdateCursor stays in table mode while m_pTableCursor is there), till the selection is
   * begun anew.
   */
  let crossed: Cell | null = null
  /** P's last place in M's table. */
  let last: { cell: Cell } & DrawnPosition | null = null
  /** The row P came into a merged cell in while cells were selected: it goes on from there. From text into one: from its first row (the table cursor made then has no m_nRowSpanOffset; run). */
  let entered: { cell: Cell; row: Row } | null = null
  /** Where P stood when the selection was read before this. */
  let before: DrawnPosition | null = null

  const isInHost = (node: Node | null) => !!node && !!options.host.value?.contains(node)
  /** The two ends' cells as drawn, P's in M's copy of the block; null: the selection is not in the text. */
  function ends(selection = hostWindow.getSelection()) {
    if (!selection?.anchorNode || !selection.focusNode || !isInHost(selection.anchorNode) || !isInHost(selection.focusNode)) return null
    const from = cellOfNode(selection.anchorNode), to = cellOfNode(selection.focusNode)
    return { selection, from, to }
  }
  /** Whether two cells, in whichever copies of a block, are of one table; the first one's twin in the other's copy. */
  function inOneTable(from: Cell, to: Cell): Cell | null {
    const [one, other] = [rootOf(from), rootOf(to)]
    if (!one || !other || !isOneBlock(one, other)) return null
    const here = one === other ? from : twinIn(from, other)
    return here && here.closest('table') === to.closest('table') ? here : null
  }

  /** The selection's M when a finger came down: a long press may select anew with no mouse button told of it. */
  let touched: DrawnPosition | null = null
  function select(from: DrawnPosition, to: DrawnPosition): void {
    if (touched) touched = from
    hostWindow.getSelection()!.setBaseAndExtent(from.node, from.offset, to.node, to.offset)
  }

  /**
   * P where it may not stand is put where it may (SwCursor::IsSelOvr). True: the selection was changed, and its selectionchange comes again. In a drag too: the browser goes on from
   * the end the mouse is at, and takes it up again there (put back at the mouse's own event it selects after it).
   */
  function keepEnds(): boolean {
    const now = ends(), was = before
    before = now && { node: now.selection.focusNode!, offset: now.selection.focusOffset }
    if (!now || now.selection.isCollapsed) { crossed = last = null; return false }
    if (touched && (touched.node !== now.selection.anchorNode || touched.offset !== now.selection.anchorOffset)) crossed = last = entered = touched = null
    const { selection, from, to } = now, anchor = { node: selection.anchorNode!, offset: selection.anchorOffset }
    if (crossed && crossed !== from) crossed = null
    const here = from && to && inOneTable(from, to)
    if (!options.isUsers()) { if (here && here !== to) crossed = from; return false }
    // the browser's triple click ends at the start of what comes after the paragraph, a cell too (select.cxx SwWrtShell::SelPara: at its own end)
    const clicked = to !== from && (from || to) && options.isParagraphClicked() ? elementOf(anchor.node)?.closest(PARAGRAPHS) : null
    if (clicked) { select(anchor, endOf(clicked)); return true }
    if (!from) {
      last = null
      if (!to) return false
      // (by a key the way P goes, by the mouse the side of M it is on: SwCursorSelOverFlags::Toggle, which crsrsh.cxx SwCursorShell::SetCursor does not give)
      const side = !options.isDragged() && was?.node.isConnected && !cellOfNode(was.node) ? was.node : anchor.node
      if (!options.putBeyond(rootOf(to)!, !!(side.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING))) {
        const back = side === was?.node ? was : anchor
        select(anchor, back)
      }
      return true
    }
    if (!to || !here) {
      select(anchor, last && last.node.isConnected && inOneTable(from, last.cell) ? last : anchor)
      return true
    }
    last = { cell: to, node: selection.focusNode!, offset: selection.focusOffset }
    if (here !== to) { crossed = from; return false }
    if (crossed !== from) return false
    const [start, end] = textOf(to) ?? [], range = selection.getRangeAt(0)
    const isWhole = !!start && range.startContainer === start.node && range.startOffset === start.offset && range.endContainer === end!.node && range.endOffset === end!.offset
    if (!start || isWhole) return false
    select(start, end!)
    return true
  }
  // The left button begins a selection anew, with Shift it goes on with it. The right one keeps what is selected where it is pressed (edtwin.cxx SwEditWin::SelectMenuPosition, crsrsh.cxx
  // SwCursorShell::TestCurrPam: anywhere in a selected cell; the browser asks for its letters), elsewhere the browser puts the caret there. A finger that scrolls says nothing here; its tap comes as a
  // left button, its long press is seen in what it selects (keepEnds).
  useEventListener(options.host, 'pointerdown', (event: PointerEvent) => {
    const selection = hostWindow.getSelection()
    touched = event.pointerType === 'touch' && selection?.anchorNode ? { node: selection.anchorNode, offset: selection.anchorOffset } : null
  }, { capture: true })
  useEventListener(options.host, 'mousedown', (event: MouseEvent) => {
    if (event.button === 0 && !event.shiftKey) crossed = last = entered = before = null
    if (event.button === 2 && isOver() && elementOf(event.target as Node)?.closest(`.${SELECTED_CELL}`)) event.preventDefault()
  }, { capture: true })

  /** Whether nothing of the cell stands between the place and the cell's end (start). */
  function isAtEdge(cell: Cell, { node, offset }: DrawnPosition, end: boolean): boolean {
    const own = textOf(cell)
    if (!own) return false
    const range = hostWindow.document.createRange()
    if (end) { range.setStart(node, offset); range.setEnd(own[1].node, own[1].offset) } else { range.setStart(own[0].node, own[0].offset); range.setEnd(node, offset) }
    if (range.collapsed) return true
    const between = range.cloneContents()
    for (const label of between.querySelectorAll('.list-marker, .te-label')) label.remove()
    return between.textContent === '' && !between.querySelector('br:not(.last-line), img, table, [contenteditable="false"]') && between.querySelectorAll(PARAGRAPHS).length < 2
      && ![...between.querySelectorAll(PLACE_SELECTOR)].some(drawsSomething)
  }

  /** Where Shift and a key take P from the selection as it is drawn now. `forward`: Left / Right by the text's direction there; `x`: the place across Up and Down keep. */
  function step(move: CellMove, forward: boolean, x: number | null): CellStep {
    const now = ends()
    if (!now?.from || !now.to || !inOneTable(now.from, now.to)) return null
    // back in M's cell right where M stands P would leave nothing selected, and the cell stays selected (UpdateCursor): at the cell's other end then (keepEnds takes it whole)
    const { anchorNode, anchorOffset } = now.selection, isAtM = (at: DrawnPosition) => at.node === anchorNode && at.offset === anchorOffset
    const inCell = (cell: Cell, entry: DrawnPosition) => cell === now.from && isAtM(entry) ? textOf(cell)!.find((edge) => !isAtM(edge)) ?? entry : entry
    const { to } = now, isOver = inOneTable(now.from, to) !== to || crossed === now.from, place = { node: now.selection.focusNode!, offset: now.selection.focusOffset }
    if (move === 'textStart' || move === 'textEnd') return isOver ? textOf(to)?.[move === 'textStart' ? 0 : 1] ?? 'stays' : null
    // LibreOffice's words go on in P's paragraph, unseen, and past its last one to the table's end (wrtsh4.cxx SwWrtShell::NxtWrd_: IsEndPara asks the text's cursor, Right moves the
    // table's; run); back they stay (PrvWrd_)
    if (move === 'wordLeft') return isOver ? 'stays' : null
    if (move === 'wordRight') {
      if (!isOver) return null
      const cell = nextWordIn(place) ?? lastCellOf(to.closest('table')!)
      if (cell && 'node' in cell) return cell
      return (cell && entryOf(cell, true)) ?? 'stays'
    }
    if (move === 'left' || move === 'right') {
      if (!isOver && !isAtEdge(to, place, forward)) return null
      const row = entered?.cell === to && entered.row.isConnected ? entered.row : rowOfCell(to), beside = cellBeside(to, row, forward)
      const entry = beside && entryOf(beside.cell, !isOver && !forward)
      if (!beside || !entry) return 'stays'
      entered = isOver ? beside : null
      return inCell(beside.cell, entry)
    }
    const down = move === 'down', paragraph = elementOf(place.node)?.closest(PARAGRAPHS)
    // text selected in one cell goes to its paragraph's end where P may go no further (swcrsr.cxx SwCursor::UpDown): no cell there, or a table in its own cell comes next
    const textEnd = isOver || !paragraph ? 'stays' as const : down ? endOf(paragraph) : startOf(paragraph)
    if (!isOver && paragraph) {
      const all = [...to.querySelectorAll(PARAGRAPHS)], beside = all[all.indexOf(paragraph) + (down ? 1 : -1)]
      if (beside && beside.closest('td, th') !== to) return textEnd
    }
    const next = cellOver(to, down, isNested(to.closest('table')!) && x !== null ? x : 'middle'), entry = next && entryOf(next, !down)
    return entry ? inCell(next!, entry) : textEnd
  }
  /** The start of the paragraph's next word after a place, or null. */
  function nextWordIn({ node, offset }: DrawnPosition): DrawnPosition | null {
    const paragraph = elementOf(node)?.closest(PARAGRAPHS)
    if (!paragraph) return null
    const range = hostWindow.document.createRange()
    range.setStart(node, offset)
    range.setEnd(paragraph, paragraph.childNodes.length)
    let left = /^\S*\s+(?=\S)/.exec(range.toString())?.[0].length ?? 0
    if (!left) return null
    const texts = hostWindow.document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      const text = texts.currentNode as Text
      if (text !== node && !(range.comparePoint(text, 0) >= 0)) continue
      const start = text === node ? offset : 0, length = text.data.length - start
      if (left < length) return { node: text, offset: start + left }
      left -= length
    }
    return null
  }
  /** The end (start) of the text of the cell P is in, the selection's ends being in one table; else null. */
  function textEdge(end: boolean): DrawnPosition | null {
    const now = ends()
    return now?.from && now.to && inOneTable(now.from, now.to) ? textOf(now.to)?.[end ? 1 : 0] ?? null : null
  }
  /** Whether cells are selected now, asked of the DOM (a key may come before its selectionchange). */
  function isOver(): boolean {
    const now = ends()
    const here = now?.from && now.to ? inOneTable(now.from, now.to) : null
    return !!here && (here !== now!.to || (crossed === now!.from && !now!.selection.isCollapsed))
  }
  /** Whether one whole cell is selected, as a cell and not as its text: a copy is a table of it. */
  function isOneCell(): boolean {
    const now = crossed && ends()
    return !!now && now.from === crossed && !!now.to && !now.selection.isCollapsed && inOneTable(now.from!, now.to) === now.to
  }
  /** The selection was put back by code, over one cell selected as a cell or over text: the cell's element may be another one than before, its block drawn anew. */
  function putBack(isCell: boolean): void {
    const now = ends()
    crossed = isCell ? now?.from ?? null : null
    if (touched && now) touched = { node: now.selection.anchorNode!, offset: now.selection.anchorOffset }
    draw()
  }
  function lastCellOf(table: HTMLTableElement): Cell | null {
    const row = [...table.children].at(-1)?.lastElementChild as Row | null
    for (let column = edgesOf(table).length - 2; row && column >= 0; column--) { const cell = cellAt(row, column); if (cell) return cell }
    return null
  }
  /**
   * What Ctrl+A selects next (select.cxx SwWrtShell::SelAll): the cell's text, then its table, then the cell the table is in, and so on; null: the document.
   */
  function allStep(): [DrawnPosition, DrawnPosition] | null {
    const now = ends()
    if (!now?.from || !now.to) return null
    const from = inOneTable(now.from, now.to), { to } = now
    if (!from) return null
    const table = to.closest('table')!, first = cellAt(table.querySelector('tr')!, 0) ?? table.querySelector<Cell>('td:not(.grid-gap), th')!, end = lastCellOf(table)
    const text = textOf(to)
    if (from === to && text && !(isAtEdge(to, rangeEnd(now.selection, false), false) && isAtEdge(to, rangeEnd(now.selection, true), true) && !(now.selection.isCollapsed && to.textContent !== ''))) return text
    // a table of one cell: that cell, as one
    if (first === end && from === end && crossed !== from && text) { crossed = from; draw(); return text }
    const isWholeTable = end && ((from === first && to === end) || (from === end && to === first))
    if (!isWholeTable && end && first !== end) {
      const start = textOf(first), stop = textOf(end)
      if (start && stop) return [start[0], stop[1]]
    }
    const outer = isNested(table) ? table.parentElement!.closest<Cell>('td, th') : null
    return outer && textOf(outer)
  }
  function rangeEnd(selection: Selection, end: boolean): DrawnPosition {
    const range = selection.getRangeAt(0)
    return end ? { node: range.endContainer, offset: range.endOffset } : { node: range.startContainer, offset: range.startOffset }
  }

  // ---- The cells drawn as selected, in every drawn copy of the table ----

  /** What is drawn in a table: from which row to which, and the ends it was taken from. */
  interface Drawn { one: Cell; other: Cell; top: Row; bottom: Row; left: number; right: number }
  const drawn = new Map<HTMLTableElement, Drawn>()
  /** Tables that got rows or cells since they were drawn: those are not marked yet. */
  const changed = new Set<Element>()
  let visits = 0
  const isBelow = (row: Row, than: Row) => (than.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  function lastRowOf(cell: Cell): Row {
    let row = rowOfCell(cell)
    for (let left = cell.rowSpan; left > 1 && row.nextElementSibling; left--) row = row.nextElementSibling as Row
    return row
  }
  function drawRow(row: Row, taken: ((row: Row) => Cell[]) | null): void {
    visits++
    const cells = new Set(taken?.(row))
    row.classList.toggle(CELLS_ROW, !!taken)
    for (const cell of row.children) cell.classList.toggle(SELECTED_CELL, cells.has(cell as Cell))
    // the last one taken off leaves an empty attribute: the row is again as it was drawn
    if (!taken) for (const one of [row, ...row.children]) if (!one.classList.length) one.removeAttribute('class')
  }
  /** The rows from one to another, whichever is first, with both. */
  function* rowsFrom(one: Row, other: Row): Generator<Row> {
    const [first, end] = isBelow(one, other) ? [other, one] : [one, other]
    for (let row: Row | null = first; row; row = row === end ? null : row.nextElementSibling as Row | null) yield row
  }
  /** The rows drawn in a table; one at an end drawn anew since then tells no way to the others, which are looked up. */
  const rowsDrawnIn = (table: HTMLTableElement, was: Drawn): Iterable<Row> => was.top.isConnected && was.bottom.isConnected ? rowsFrom(was.top, was.bottom)
    : [...table.querySelectorAll<Row>(`.${CELLS_ROW}`)].filter((row) => row.closest('table') === table)
  /** Draws a table's selected cells; only the rows that come, go or hold an end are gone over, all of them when the columns change (SwTableCursor::ActualizeSelection: the boxes that come or go). */
  function drawTable(table: HTMLTableElement, cells: [Cell, Cell] | null): void {
    const was = drawn.get(table)
    if (!cells) {
      if (was) for (const row of rowsDrawnIn(table, was)) drawRow(row, null)
      drawn.delete(table)
      return
    }
    const [one, other] = cells, isChanged = changed.has(table) || !!was && !(was.top.isConnected && was.bottom.isConnected)
    if (was && was.one === one && was.other === other && !isChanged) return
    const bottoms = [lastRowOf(one), lastRowOf(other)] as const, columns = [columnOf(one), columnOf(other)] as const
    const now: Drawn = {
      one, other, top: isBelow(rowOfCell(one), rowOfCell(other)) ? rowOfCell(other) : rowOfCell(one), bottom: isBelow(bottoms[0], bottoms[1]) ? bottoms[0] : bottoms[1],
      left: Math.min(...columns), right: Math.max(columns[0] + one.colSpan, columns[1] + other.colSpan),
    }
    const taken = takenBy(one, other)
    const isIn = (row: Row) => !(isBelow(now.top, row) || isBelow(row, now.bottom))
    if (!was || isChanged || was.left !== now.left || was.right !== now.right) {
      if (was) for (const row of rowsDrawnIn(table, was)) if (!isIn(row)) drawRow(row, null)
      for (const row of rowsFrom(now.top, now.bottom)) drawRow(row, taken)
    } else {
      const rows = new Set([...rowsFrom(was.top, now.top), ...rowsFrom(was.bottom, now.bottom), rowOfCell(was.one), rowOfCell(was.other), rowOfCell(one), rowOfCell(other)])
      for (const row of rows) drawRow(row, isIn(row) ? taken : null)
    }
    drawn.set(table, now)
  }
  const copiesOf = (root: HTMLElement) => root.dataset.block === undefined ? [root]
    : [...options.host.value?.querySelectorAll<HTMLElement>(`.paged-block[data-block="${root.dataset.block}"]${TEXT_ROOT}`) ?? []]
  /** The selected cells drawn anew from the DOM selection. */
  function draw(): void {
    const now = ends(), wanted = new Map<HTMLTableElement, [Cell, Cell]>()
    const here = now?.from && now.to ? inOneTable(now.from, now.to) : null
    if (here && (here !== now!.to || (crossed === now!.from && !now!.selection.isCollapsed)))
      for (const copy of copiesOf(rootOf(now!.to)!)) {
        const one = twinIn(here, copy), other = twinIn(now!.to!, copy)
        if (one && other) wanted.set(one.closest('table')!, [one, other])
      }
    isOverCells.value = wanted.size > 0
    // tables taken whole by a selection from outside: all their cells, so that it is seen what will go
    const range = !here && now && !now.selection.isCollapsed ? now.selection.getRangeAt(0) : null
    if (range) for (const root of options.host.value!.querySelectorAll<HTMLElement>(TEXT_ROOT)) if (range.intersectsNode(root))
      for (const table of tablesIn(root)) {
        const index = [...table.parentNode!.childNodes].indexOf(table), first = table.querySelector<Cell>('td:not(.grid-gap), th'), end = lastCellOf(table)
        if (first && end && range.comparePoint(table.parentNode!, index) >= 0 && range.comparePoint(table.parentNode!, index + 1) <= 0) wanted.set(table, [first, end])
      }
    for (const table of drawn.keys()) if (!table.isConnected) drawn.delete(table)
    for (const table of [...drawn.keys()]) if (!wanted.has(table)) drawTable(table, null)
    for (const [table, cells] of wanted) drawTable(table, cells)
    changed.clear()
    // rows and pages drawn while something is selected (scrolled to, drawn again) show it too
    const isSelected = wanted.size > 0 || !!range
    if (isSelected === isWatching) return
    isWatching = isSelected
    if (isSelected && options.host.value) redraws.observe(options.host.value, { childList: true, subtree: true })
    else redraws.disconnect()
  }
  let isWatching = false
  const redraws = new MutationObserver((records) => {
    const added = records.filter((record) => record.addedNodes.length > 0)
    if (!added.length) return
    for (const { target } of added) if ((target as Element).matches('table, tbody, thead, tfoot, tr')) changed.add((target as Element).closest('table')!)
    draw()
  })
  watch(options.host, () => { redraws.disconnect(); isWatching = false; drawn.clear(); crossed = last = entered = before = null })
  onScopeDispose(() => redraws.disconnect())

  return { isOverCells, isOver, isOneCell, putBack, keepEnds, step, textEdge, allStep, draw, /** Rows gone over to draw, so far (the live check counts them). */ rowsDrawn: () => visits }
}
