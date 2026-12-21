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
    expect(classesOf('<table><tr><td><p data-keep-next>a</p></td><td><p>b</p></td></tr></table>').contains('paged-keep-next')).toBe(true)
  })
  it('a row whose first cell does not keep: the table does not', () => {
    expect(classesOf('<table><tr><td><p data-keep-next>a</p></td></tr><tr><td><p>b</p></td></tr></table>').contains('paged-keep-next')).toBe(false)
  })
})
