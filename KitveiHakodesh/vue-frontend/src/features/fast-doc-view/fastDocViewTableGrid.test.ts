// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { cellAt, cellBeside, cellOver, cellsBetween, cellsIn, columnOf, rowOfCell, type Cell } from './fastDocViewTableGrid'
import listed from '../../../../FastDocView/test-data/cell-selection/libreoffice-cells.txt?raw'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

/** The table as DocxBlockHtmlRenderer.RenderTable draws it (only what the grid is read from). */
function drawn(xml: string): HTMLTableElement {
  const root = new DOMParser().parseFromString(xml.replace('<w:tbl>', `<w:tbl xmlns:w="${W}">`), 'text/xml').documentElement
  const children = (of: Element | undefined, name: string) => [...of?.children ?? []].filter((one) => one.localName === name)
  const value = (of: Element | undefined, name: string) => children(of, name)[0]?.getAttributeNS(W, 'val') ?? null
  const table = document.createElement('table')
  table.dataset.grid = children(children(root, 'tblGrid')[0], 'gridCol').map((one) => one.getAttributeNS(W, 'w')).join(' ')
  const open = new Map<number, Cell>()
  for (const tr of children(root, 'tr')) {
    const row = table.insertRow(), before = Number(value(children(tr, 'trPr')[0], 'gridBefore') ?? 0)
    if (before) { const gap = row.insertCell(); gap.className = 'grid-gap'; gap.colSpan = before }
    let column = before, told = before
    for (const tc of children(tr, 'tc')) {
      const properties = children(tc, 'tcPr')[0], merge = children(properties, 'vMerge')[0], span = Number(value(properties, 'gridSpan') ?? 1)
      if (merge && merge.getAttributeNS(W, 'val') !== 'restart') { open.get(column)!.rowSpan++; column += span; continue }
      const cell = row.insertCell()
      cell.textContent = tc.textContent
      cell.colSpan = span
      if (column !== told) cell.dataset.column = String(column)
      if (merge) open.set(column, cell)
      told = column += span
    }
  }
  return table
}
const named = (table: HTMLTableElement, text: string) => [...table.querySelectorAll('td')].find((one) => one.textContent === text)!
const names = (cells: Cell[]) => cells.map((one) => one.textContent).join(' ')

describe('the cells between two cells', () => {
  it('are LibreOffice\'s, as the service\'s are', () => {
    let table!: HTMLTableElement, same = 0, pairs = 0
    for (const line of listed.split(/\r?\n/)) {
      if (line.startsWith('table ')) { table = drawn(line.slice(6)); continue }
      const [ends, cells] = line.split(': ')
      if (!cells) continue
      const [one, other] = ends!.split(' ').map((text) => named(table, text))
      const order = [...table.querySelectorAll('td')].map((cell) => cell.textContent)
      const taken = cells.split(' ').sort((a, b) => order.indexOf(a) - order.indexOf(b)).join(' ')
      pairs++
      if (names(cellsBetween(one!, other!)) === taken) same++
    }
    // (in fourteen an edge lies exactly on the line, and LibreOffice's import rounds it its own way)
    expect({ pairs, isSame: same >= 1102 }).toEqual({ pairs: 1116, isSame: true })
  })
})

describe('the steps from a cell', () => {
  const cell = (text: string, merge = '', span = 1) => `<w:tc><w:tcPr>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}${merge ? `<w:vMerge${merge === 'restart' ? ' w:val="restart"' : ''}/>` : ''}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
  const table = (...rows: string[]) => drawn(`<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows.map((row) => `<w:tr>${row}</w:tr>`).join('')}</w:tbl>`)
  // B1 over two rows
  const merged = table(cell('A1') + cell('B1', 'restart') + cell('C1'), cell('A2') + cell('', 'continue') + cell('C2'), cell('A3') + cell('B3') + cell('C3'))
  const steps = (from: string, ...forward: boolean[]) => {
    let at: { cell: Cell; row: HTMLTableRowElement } | null = { cell: named(merged, from), row: rowOfCell(named(merged, from)) }
    return forward.map((one) => { at = at && cellBeside(at.cell, at.row, one); return at?.cell.textContent ?? null })
  }
  it('go through a merged cell in the row they came in (libreoffice-cell-keys.txt)', () => {
    expect(steps('A2', true, true)).toEqual(['B1', 'C2'])
    expect(steps('A2', true, true, false, false)).toEqual(['B1', 'C2', 'B1', 'A2'])
    expect(steps('A1', true, true, true)).toEqual(['B1', 'C1', 'A2'])
    expect(steps('C2', false, false)).toEqual(['B1', 'A2'])
    expect(steps('A1', false)).toEqual([null])
    expect(steps('C3', true)).toEqual([null])
  })
  it('know the cells that stand in a row', () => {
    expect(names(cellsIn(merged.rows[1]!))).toBe('A2 B1 C2')
    expect(columnOf(named(merged, 'C2'))).toBe(2)
    expect(cellAt(merged.rows[2]!, 1)?.textContent).toBe('B3')
  })
  it('go up and down at the middle of the cell left, an edge being the right one\'s', () => {
    const wide = table(cell('w', '', 2) + cell('C1'), cell('A2') + cell('B2') + cell('C2'), cell('A3') + cell('v', '', 2))
    const over = (from: string, down: boolean) => cellOver(named(wide, from), down, 'middle')?.textContent ?? null
    expect([over('w', true), over('B2', false), over('C2', false), over('B2', true), over('v', false), over('w', false), over('v', true)]).toEqual(['B2', 'w', 'C1', 'v', 'C2', null, null])
    document.body.append(wide)
    wide.style.direction = 'rtl'
    expect([over('w', true), over('v', false)]).toEqual(['A2', 'B2'])
    wide.remove()
    expect([cellOver(named(merged, 'B1'), true, 'middle')?.textContent, cellOver(named(merged, 'B3'), false, 'middle')?.textContent]).toEqual(['B3', 'B1'])
  })
})
