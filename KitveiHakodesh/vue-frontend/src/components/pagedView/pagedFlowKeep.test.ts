// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { buildFlow } from '../../../../FastDocView/paged-view/src/pagedFlow'
import { DEFAULT_SECTION } from '../../../../FastDocView/paged-view/src/pagedGeometry'

/**
 * buildFlow gives the keep class (break-after / break-inside: avoid) to a table every row of which keeps (data-row-keep, written by
 * FastDocView's renderers: its C# TableKeepDataTest), in every Word compatibility mode. Word's pages: wordPagesCheck.mjs there.
 */
describe('buildFlow: keep-with-next tables', () => {
  const KEEP = ' data-row-keep', HEADER = ' data-header-row'
  const row = (attributes = '', cell = '<p>a</p>') => `<tr${attributes}><td>${cell}</td><td><p>b</p></td></tr>`
  const flow = (html: string, wordCompatibilityMode?: number) => {
    const container = document.createElement('div')
    buildFlow(container, [{ index: 0, html: `<table>${html}</table>` }, { index: 1, html: '<p>x</p>' }], [{ ...DEFAULT_SECTION, wordCompatibilityMode }], { block: 0, offset: 0, y0: 0 })
    return container
  }
  const tableKeeps = (html: string, mode?: number) => flow(html, mode).querySelector('[data-block="0"]')!.classList.contains('paged-keep-next')
  const rowsKept = (html: string, mode?: number) => [...flow(html, mode).querySelectorAll('tr')].map(tr => tr.classList.contains('paged-row-keep'))

  it('every row keeps: the table keeps, whatever its length', () => {
    expect(tableKeeps(row(KEEP))).toBe(true)
    expect(tableKeeps(row(KEEP).repeat(130))).toBe(true)
  })
  it('a row that does not keep: the table does not', () => {
    expect(tableKeeps(row(KEEP) + row())).toBe(false)
  })
  it('a repeated header row is not asked and always keeps, in every mode', () => {
    for (const mode of [undefined, 11, 12, 14, 15]) {
      expect(tableKeeps(row(HEADER) + row(KEEP), mode)).toBe(true)
      expect(rowsKept(row(HEADER) + row() + row(), mode)).toEqual([true, false, false])
    }
  })
  it('a nested table\'s rows do not count for the table around it', () => {
    const nested = (attributes: string) => `<table>${row(attributes)}</table>`
    expect(tableKeeps(row(KEEP, nested('')))).toBe(true)
    expect(tableKeeps(row('', nested(KEEP)))).toBe(false)
  })
  it('rows that keep are marked, the last one too (it keeps with the text after the table: Word, LastKeeps of word-pages.txt)', () => {
    expect(rowsKept(row(KEEP) + row() + row(KEEP) + row(KEEP))).toEqual([true, false, true, true])
    expect(tableKeeps(row() + row(KEEP))).toBe(false)
  })
  it('the last row does not keep with the text of another section', () => {
    const container = document.createElement('div')
    buildFlow(container, [{ index: 0, html: `<table>${row()}${row(KEEP)}${row(KEEP)}</table>` }, { index: 1, html: '<p>x</p>' }],
      [DEFAULT_SECTION, { ...DEFAULT_SECTION, firstBlockIndex: 1, start: 'Continuous' }], { block: 0, offset: 0, y0: 0 })
    expect([...container.querySelectorAll('tr')].map(tr => tr.classList.contains('paged-row-keep'))).toEqual([false, true, false])
  })
})
