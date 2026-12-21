// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { buildFlow } from '../../../../FastDocView/paged-view/src/pagedFlow'
import { DEFAULT_SECTION } from '../../../../FastDocView/paged-view/src/pagedGeometry'

/** buildFlow gives the keep class (break-after / break-inside: avoid) to a table that keeps with the next block as Word's. */
describe('buildFlow: keep-with-next tables', () => {
  const classesOf = (html: string) => {
    const container = document.createElement('div')
    buildFlow(container, [{ index: 0, html }, { index: 1, html: '<p>x</p>' }], [DEFAULT_SECTION], { block: 0, offset: 0, y0: 0 })
    return container.querySelector('[data-block="0"]')!.classList
  }
  it('every row\'s first cell keeps: the table keeps', () => {
    expect(classesOf('<table><tr><td><p data-keep-next data-keep-next-direct>a</p></td><td><p>b</p></td></tr></table>').contains('paged-keep-next')).toBe(true)
  })
  it('a row whose first cell does not keep: the table does not', () => {
    expect(classesOf('<table><tr><td><p data-keep-next data-keep-next-direct>a</p></td></tr><tr><td><p>b</p></td></tr></table>').contains('paged-keep-next')).toBe(false)
  })
  const K = '<p data-keep-next data-keep-next-direct>a</p>', N = '<p>b</p>'
  const keeps = (html: string) => classesOf(html).contains('paged-keep-next')
  const row = (first: string, attributes = '') => `<tr${attributes}><td>${first}</td><td>${N}</td></tr>`
  it('a repeated header row is not asked (AreAllRowsKeepWithNext from GetFirstNonHeadlineRow)', () => {
    expect(keeps(`<table>${row(N, ' data-header-row')}${row(K)}</table>`)).toBe(true)
  })
  it('a table of a header row only: no row asked, no keep', () => {
    expect(keeps(`<table>${row(K, ' data-header-row')}</table>`)).toBe(false)
  })
  it('a first cell starting with a nested table: no keep (ShouldRowKeepWithNext wants a text frame first)', () => {
    expect(keeps(`<table>${row(`<table><tr><td>${K}</td></tr></table>${K}`)}</table>`)).toBe(false)
  })
  it('an exact-height row\'s clipping div around the first paragraph: still read', () => {
    expect(keeps(`<table>${row(`<div style="max-height:12pt;overflow:hidden">${K}</div>`)}</table>`)).toBe(true)
  })
  it('more than 64 rows: never kept (bLargeTable, GetTabLines().size() > 64)', () => {
    expect(keeps(`<table>${row(K).repeat(64)}</table>`)).toBe(true)
    expect(keeps(`<table>${row(K).repeat(65)}</table>`)).toBe(false)
  })
  it('a grid-gap first cell (w:gridBefore) is the first cell: no paragraph, no keep', () => {
    expect(keeps(`<table><tr><td class="grid-gap"></td><td>${K}</td></tr></table>`)).toBe(false)
  })
  it('rows whose first cell keeps are marked (SwRowFrame::ShouldRowKeepWithNext); a nested table\'s rows never', () => {
    const container = document.createElement('div')
    const nested = `<table><tr><td>${K}</td></tr></table>`
    buildFlow(container, [{ index: 0, html: `<table>${row(K)}${row(N)}${row(`<div style="max-height:9pt">${K}</div>`)}<tr><td>${N}${nested}</td></tr></table>` }], [DEFAULT_SECTION], { block: 0, offset: 0, y0: 0 })
    const rows = [...container.querySelectorAll('tr')].map(tr => tr.classList.contains('paged-row-keep'))
    expect(rows).toEqual([true, false, true, false, false])   // the last row: never (its keep would pass up to the table)
  })
  it('a keep from the style only (no data-keep-next-direct): the table does not keep (bCheckParents=false)', () => {
    expect(keeps(`<table data-direct-keeps>${row('<p data-keep-next>a</p>')}</table>`)).toBe(false)
    expect(keeps(`<table data-direct-keeps>${row(K)}</table>`)).toBe(true)
  })
  it('a table from a reader that does not tell direct keeps apart (.rtf / .odt / .doc): any keep of the first paragraph, as before', () => {
    expect(keeps(`<table>${row('<p data-keep-next>a</p>')}</table>`)).toBe(true)
  })
  it('only the last row keeps: neither the table nor its last row keeps with the text after it', () => {
    const container = document.createElement('div')
    buildFlow(container, [{ index: 0, html: `<table>${row(N)}${row(K)}</table>` }, { index: 1, html: N }], [DEFAULT_SECTION], { block: 0, offset: 0, y0: 0 })
    expect(container.querySelector('[data-block="0"]')!.classList.contains('paged-keep-next')).toBe(false)
    expect(container.querySelectorAll('tr.paged-row-keep').length).toBe(0)
  })
})
