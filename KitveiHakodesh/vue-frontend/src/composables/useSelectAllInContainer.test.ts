// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { effectScope, ref } from 'vue'
import { useSelectAllInContainer } from './useSelectAllInContainer'

let stop = () => {}
afterEach(() => stop())

function container() {
  const element = document.createElement('div')
  element.innerHTML = '<p>first line</p><p>second line</p>'
  document.body.append(element)
  const scope = effectScope()
  stop = () => { scope.stop(); element.remove() }
  return { element, ...scope.run(() => useSelectAllInContainer(ref(element)))! }
}
/** As a browser fires it: at the document, not bubbling. */
const selectionChanged = () => document.dispatchEvent(new Event('selectionchange'))

describe('a select-all', () => {
  it('holds while its selection stands', () => {
    const t = container()
    t.selectAll()
    selectionChanged()
    expect(t.isSelectAll.value).toBe(true)
  })

  it('is over when a few words are selected in its place, so a copy takes only them', () => {
    const t = container()
    t.selectAll()
    selectionChanged()
    const text = t.element.querySelector('p')!.firstChild!
    getSelection()!.setBaseAndExtent(text, 0, text, 5)
    selectionChanged()
    expect(t.isSelectAll.value).toBe(false)
  })

  it('is over when the selection is cleared', () => {
    const t = container()
    t.selectAll()
    getSelection()!.removeAllRanges()
    selectionChanged()
    expect(t.isSelectAll.value).toBe(false)
  })
})
