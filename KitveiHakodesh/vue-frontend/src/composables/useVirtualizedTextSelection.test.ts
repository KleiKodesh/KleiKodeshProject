// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useVirtualizedTextSelection } from './useVirtualizedTextSelection'

let stop = () => {}
afterEach(() => stop())

/** Rows 5-8 drawn of a longer list; the text from row 5 to row 8 selected. */
function selected() {
  const scroller = document.createElement('div')
  scroller.innerHTML = [5, 6, 7, 8].map((index) => `<div data-index="${index}"><p>text ${index}</p></div>`).join('')
  document.body.append(scroller)
  const version = ref(0)
  const scope = effectScope()
  stop = () => { scope.stop(); scroller.remove() }
  const selection = scope.run(() => useVirtualizedTextSelection(ref(scroller), () => version.value))!
  const [first, last] = [scroller.querySelector('p')!.firstChild!, scroller.querySelectorAll('p')[3]!.firstChild!]
  getSelection()!.setBaseAndExtent(first, 1, last, 2)
  document.dispatchEvent(new Event('selectionchange'))
  return { ...selection, version }
}

describe('the rows a selection starts and ends in, when an edit changes the rows', () => {
  for (const [what, oldLast, newLast, rows] of [
    ['an Enter above it', 2, 3, [6, 9]],
    ['paragraphs above it deleted', 3, 1, [3, 6]],
    ['an Enter inside it', 6, 7, [5, 9]],
    ['an Enter in its first row: it starts there still', 5, 6, [5, 9]],
    ['its last rows deleted: it ends where they were', 9, 6, [5, 6]],
    ['an Enter below it', 9, 10, [5, 8]],
  ] as const)
    it(what, () => {
      const t = selected()
      expect(t.pinnedRowIndexes.value).toEqual([5, 8])
      t.rowsReplaced(oldLast, newLast)
      expect(t.pinnedRowIndexes.value).toEqual(rows)
      expect(t.selectedRowIndexRange()).toEqual({ firstRowIndex: rows[0], lastRowIndex: rows[1] })
    })

  it('another list: none', async () => {
    const t = selected()
    t.version.value++
    await nextTick()
    expect(t.pinnedRowIndexes.value).toEqual([])
  })
})
