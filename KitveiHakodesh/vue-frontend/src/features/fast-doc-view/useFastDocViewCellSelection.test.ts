// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { SELECTED_CELL, useFastDocViewCellSelection } from './useFastDocViewCellSelection'

const table = (name: string) => `<table data-grid="2000 2000"><tbody>${[0, 1].map((row) => `<tr>${[0, 1].map((column) => `<td><p>${name}${row}${column}</p></td>`).join('')}</tr>`).join('')}</tbody></table>`
const ROOT = 'data-fast-doc-view-text-root'
/** How each view draws tables A and B in text roots of their own. */
const VIEWS = {
  'the continuous view': `<div data-index="1"><div ${ROOT}>${table('a')}</div></div><div data-index="2"><div ${ROOT}>${table('b')}</div></div>`,
  'the Pages view': `<div class="paged-block" data-block="1" ${ROOT}>${table('a')}</div><div class="paged-block" data-block="2" ${ROOT}>${table('b')}</div>`,
  'texts in no row (a header, a note)': `<div ${ROOT}>${table('a')}</div><div ${ROOT}>${table('b')}</div>`,
}

let scope: EffectScope | null = null
function open(html: string) {
  const host = document.createElement('div')
  host.innerHTML = html
  document.body.replaceChildren(host)
  scope = effectScope()
  const cells = scope.run(() => useFastDocViewCellSelection({ host: ref(host), putBeyond: () => false, isDragged: () => false, isUsers: () => true, isParagraphClicked: () => false }))!
  const text = (name: string, copy = 0) => [...host.querySelectorAll('p')].filter((one) => one.textContent === name)[copy]!.firstChild!
  const select = (from: string, start: number, to: string, end: number, copy = 0) => {
    getSelection()!.setBaseAndExtent(text(from), start, text(to, copy), end)
    cells.keepEnds()
    cells.draw()
  }
  const press = (name: string, type: string, init: object) => { const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init }); text(name).parentElement!.dispatchEvent(event); return event }
  return { host, cells, select, press, marked: () => [...host.querySelectorAll(`.${SELECTED_CELL}`)].map((one) => one.textContent).join(' ') }
}
afterEach(() => { scope?.stop(); getSelection()!.removeAllRanges() })

describe('a selection of table cells', () => {
  it.each(Object.entries(VIEWS))('from one table into another in %s: it stays in its own', (_view, html) => {
    const { cells, select, marked } = open(html)
    select('a00', 1, 'a11', 1)
    expect(marked()).toBe('a00 a01 a10 a11')
    expect(cells.isOver()).toBe(true)
    select('a00', 1, 'b11', 2)
    expect(marked()).not.toContain('b')
    expect(getSelection()!.focusNode!.textContent).toBe('a11')      // (SwCursor::IsSelOvr, RestoreSavePos: where it stood)
    getSelection()!.setBaseAndExtent(getSelection()!.anchorNode!, 1, [...document.querySelectorAll('p')].find((one) => one.textContent === 'b01')!.firstChild!, 1)
    expect(cells.isOver()).toBe(false)      // (asked before it was put back)
  })

  it('a table over two pages is one', () => {
    const { select, marked } = open(`<div class="paged-block" data-block="1" ${ROOT}>${table('a')}</div><div class="paged-block" data-block="1" ${ROOT}>${table('a')}</div>`)
    select('a00', 1, 'a10', 1, 1)
    expect(marked()).toBe('a00 a10 a00 a10')
  })

  /** a00 selected as a cell: over to a01 and back. */
  function oneCell() {
    const all = open(VIEWS['the continuous view'])
    all.select('a00', 1, 'a01', 1)
    all.select('a00', 1, 'a00', 2)
    expect(all.cells.isOneCell()).toBe(true)
    return all
  }
  it('one cell stays one under the right button, anywhere in it; the left one begins anew', () => {
    const { cells, press } = oneCell()
    press('a00', 'pointerdown', { button: 2 })
    expect(press('a00', 'mousedown', { button: 2 }).defaultPrevented).toBe(true)
    expect(cells.isOneCell()).toBe(true)
    expect(press('a11', 'mousedown', { button: 2 }).defaultPrevented).toBe(false)      // (the browser's caret goes there)
    press('a00', 'mousedown', { button: 0, shiftKey: true })
    expect(cells.isOneCell()).toBe(true)
    press('a00', 'mousedown', { button: 0 })
    expect(cells.isOneCell()).toBe(false)
  })
  it('a finger that scrolls keeps it, its long press on a word selects the word', () => {
    const { cells, host, select } = oneCell()
    const down = Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerType: 'touch' })
    host.querySelector('p')!.dispatchEvent(down)
    cells.keepEnds()
    expect(cells.isOneCell()).toBe(true)
    select('a00', 1, 'a00', 3)
    expect(cells.isOneCell()).toBe(false)
    expect(getSelection()!.toString()).toBe('00')
  })

  it('one cell pressed by a finger stays one when its table is drawn anew, and its next long press on a word selects the word', () => {
    const { cells, host, select, marked } = oneCell()
    host.querySelector('p')!.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerType: 'touch' }))
    host.querySelector(`[${ROOT}]`)!.innerHTML = table('a')
    const paragraph = host.querySelector('p')!
    getSelection()!.setBaseAndExtent(paragraph, 0, paragraph, 1)
    cells.putBack(true)
    cells.keepEnds()
    cells.draw()
    expect(cells.isOneCell()).toBe(true)
    expect(marked()).toBe('a00')
    select('a00', 1, 'a00', 3)
    expect(cells.isOneCell()).toBe(false)
  })
  it.each([0, 1])('the end row %i drawn anew and the selection gone with it: no cell stays marked', async (row) => {
    const { host, cells, select, marked } = open(VIEWS['the continuous view'])
    host.querySelector('tr')!.insertAdjacentHTML('afterend', '<tr><td><p>x0</p></td><td><p>x1</p></td></tr>')
    select('a00', 1, 'a11', 1)
    expect(marked()).toBe('a00 a01 x0 x1 a10 a11')
    const old = [...host.querySelectorAll('tr')][row * 2]!
    getSelection()!.removeAllRanges()
    old.replaceWith(Object.assign(document.createElement('tr'), { innerHTML: '<td><p>n0</p></td><td><p>n1</p></td>' }))
    await new Promise((resolve) => setTimeout(resolve))
    cells.draw()
    expect(marked()).toBe('')
    expect(host.querySelectorAll('.fdv-cells-row').length).toBe(0)
  })

  it('a row put in between the ends is marked', async () => {
    const { host, select, marked } = open(VIEWS['the continuous view'])
    select('a00', 1, 'a11', 1)
    host.querySelector('tr')!.insertAdjacentHTML('afterend', '<tr><td><p>x0</p></td><td><p>x1</p></td></tr>')
    await new Promise((resolve) => setTimeout(resolve))
    expect(marked()).toBe('a00 a01 x0 x1 a10 a11')
  })
})
