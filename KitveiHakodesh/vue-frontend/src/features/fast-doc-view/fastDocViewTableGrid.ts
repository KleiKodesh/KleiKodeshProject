/**
 * The cells of a drawn table by their place in its grid. The service writes on the table its columns' widths (data-grid, twips) and on a cell its column where the cells drawn before
 * it in the row do not tell it (data-column: below a cell merged down). A question reads the rows it is about, never the whole table.
 *
 * Which cells are selected between two: LibreOffice swnewtable.cxx SwTable::CreateSelection and lcl_SearchSelBox (FastDocView NOTES.md, "Selecting table cells"), the twin of the
 * service's DocxTableEditor.CellsBetween; both are checked against the same list of LibreOffice's answers.
 */
export type Cell = HTMLTableCellElement
export type Row = HTMLTableRowElement

export const GRID_GAP = 'grid-gap'
export const tableOf = (cell: Element): HTMLTableElement => cell.closest('table')!
export const rowOfCell = (cell: Cell) => cell.parentElement as Row

/** Where each column begins, and after them the last one's end, in twips. */
export function edgesOf(table: HTMLTableElement): number[] {
  const edges = [0]
  for (const width of (table.dataset.grid ?? '').split(' ')) if (width) edges.push(edges.at(-1)! + Number(width))
  return edges
}

/** The cells drawn in a row, each with its column; skipped columns (grid-gap) are among them. */
function* drawnIn(row: Row): Generator<[Cell, number]> {
  let column = 0
  for (let cell = row.firstElementChild as Cell | null; cell; cell = cell.nextElementSibling as Cell | null) {
    column = Number(cell.dataset.column ?? column)
    yield [cell, column]
    column += cell.colSpan
  }
}

export function columnOf(cell: Cell): number {
  for (const [one, column] of drawnIn(rowOfCell(cell))) if (one === cell) return column
  return 0
}

/** The row `rows` further down (up), or null. */
export function rowFrom(row: Row, rows: number): Row | null {
  let at: Element | null = row
  for (let left = Math.abs(rows); at && left > 0; left--) at = rows > 0 ? at.nextElementSibling : at.previousElementSibling
  return at as Row | null
}

/** The cell that stands in a column of a row, one merged down over it too; null: no cell there. */
export function cellAt(row: Row, column: number): Cell | null {
  for (let at: Row | null = row, up = 0; at; at = rowFrom(at, -1), up++)
    for (const [cell, from] of drawnIn(at)) if (column >= from && column < from + cell.colSpan) return cell.rowSpan > up && !cell.classList.contains(GRID_GAP) ? cell : null
  return null
}

/** The cells that stand in a row, those merged down over it too. */
export function cellsIn(row: Row): Cell[] {
  const cells: Cell[] = []
  for (let column = 0, columns = edgesOf(tableOf(row)).length - 1; column < columns;) {
    const cell = cellAt(row, column)
    if (cell) cells.push(cell)
    column = cell ? columnOf(cell) + cell.colSpan : column + 1
  }
  return cells
}

/** The rows from one end of a selection of cells to the other, a merged end down to its last row. */
export function* rowsBetween(one: Cell, other: Cell): Generator<Row> {
  const isAfter = (one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
  const [first, last] = isAfter ? [other, one] : [one, other], lastRow = rowOfCell(last)
  let isPast = false, left = first.rowSpan
  for (let row: Row | null = rowOfCell(first); row; row = rowFrom(row, 1)) {
    if (row === lastRow) { isPast = true; left = Math.max(left, last.rowSpan) }
    if (isPast && left <= 0) return
    yield row
    left--
  }
}

/** What of a row a selection between two cells takes. */
export function takenBy(one: Cell, other: Cell): (row: Row) => Cell[] {
  const edges = edgesOf(tableOf(one)), from = columnOf(one), to = columnOf(other)
  const left = edges[Math.min(from, to)]!, right = edges[Math.max(from + one.colSpan, to + other.colSpan)]!, middle = Math.floor((left + right) / 2)
  return (row) => {
    const cells: Cell[] = []
    for (const [cell, column] of drawnIn(row)) {
      const start = edges[column]!, end = edges[column + cell.colSpan]!
      const isTaken = end > left && (end <= right ? start >= left || end >= middle || end - left > left - start : start <= middle || end - right < right - start)
      if ((isTaken || cell === one || cell === other) && !cell.classList.contains(GRID_GAP)) cells.push(cell)
      if (end >= right) break
    }
    return cells
  }
}

/** The cells selected between two cells of one table, both among them, in the table's order. */
export function cellsBetween(one: Cell, other: Cell): Cell[] {
  const taken = takenBy(one, other)
  return [...rowsBetween(one, other)].flatMap(taken)
}

/**
 * The next (previous) cell in the table's order (swcrsr.cxx SwCursor::GoPrevNextCell): a merged cell counts once in every row it stands in, and is left in the row it was come to in
 * (m_nRowSpanOffset): `row`. Null: there is none. LibreOffice makes cells of the columns a row skips, which are none here: they are passed over.
 */
export function cellBeside(cell: Cell, row: Row, forward: boolean): { cell: Cell; row: Row } | null {
  let at: Row | null = row, cells = cellsIn(row), index = cells.indexOf(cell) + (forward ? 1 : -1)
  while (!cells[index]) {
    at = rowFrom(at, forward ? 1 : -1)
    if (!at) return null
    cells = cellsIn(at)
    index = forward ? 0 : cells.length - 1
  }
  return { cell: cells[index]!, row: at }
}

/**
 * The cell under (over) `cell` at a place across: `x` on the screen, or the middle of the cell left (trvlfrm.cxx lcl_UpDown; a place on the edge of two is the right one's,
 * SwRect::Contains). A row with none there is passed over, as there. By what is drawn; a row that is not drawn here (another page shows it) by the grid's widths. Null: no row has one.
 */
export function cellOver(cell: Cell, down: boolean, x: number | 'middle'): Cell | null {
  const table = tableOf(cell), parts = [...cell.getClientRects()], part = Math.max(0, parts.findIndex((one) => x === 'middle' || (x >= one.left - 2 && x <= one.right + 2)))
  const box = parts[part] ?? cell.getBoundingClientRect(), rows = rowOfCell(cell).getClientRects()
  const across = (x === 'middle' ? (box.left + box.right) / 2 : x) - (rows[part] ?? rows[0] ?? box).left
  const isRtl = table.ownerDocument.defaultView!.getComputedStyle(table).direction === 'rtl'
  const edges = edgesOf(table), column = columnOf(cell), start = edges[column]!, width = edges[column + cell.colSpan]! - start
  const share = x === 'middle' || !box.width ? 0.5 : Math.min(1, Math.max(0, (isRtl ? box.right - x : x - box.left) / box.width))
  const place = x === 'middle' ? start + (isRtl ? width - Math.floor(width / 2) : Math.floor(width / 2)) : start + share * width
  for (let row = rowFrom(rowOfCell(cell), down ? cell.rowSpan : -1); row; row = rowFrom(row, down ? 1 : -1)) {
    const cells = cellsIn(row), isDrawn = cells.some((one) => one.offsetWidth > 0)
    const found = cells.filter((one) => {
      // (the boxes of the screen come to parts of a pixel: an edge that near is the same edge)
      if (isDrawn) { const { left, right } = sidesOf(one); return across >= left - 0.5 && across < right - 0.5 }
      const at = columnOf(one), from = edges[at]!, to = edges[at + one.colSpan]!
      return isRtl ? place > from && place <= to : place >= from && place < to
    })[0]
    if (found) return found
    // (a caret beside its cells' edges, or on the table's own: the nearest, as a caret coming from outside goes)
    if (x !== 'middle' && cells.length) return cells.reduce((best, one) => away(sidesOf(one), across) < away(sidesOf(best), across) ? one : best)
  }
  return null
}

/** A cell's sides from its row's left one: a page's edge cuts a table into columns of the page (pagedFlow.ts), and a cell cut so has a box in each, far apart on the screen. */
function sidesOf(cell: Cell): { left: number; right: number } {
  const box = cell.getClientRects()[0] ?? cell.getBoundingClientRect(), from = (rowOfCell(cell).getClientRects()[0] ?? box).left
  return { left: box.left - from, right: box.right - from }
}
const away = ({ left, right }: { left: number; right: number }, x: number) => Math.max(left - x, x - right, 0)

/** How far a cell's box is from a place across. */
export const awayFrom = (cell: Cell, x: number): number => away(cell.getBoundingClientRect(), x)
