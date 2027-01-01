// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { paragraphBesideTable, stepOverTableEdge } from './fastDocViewNestedTableEdge'

const INNER = '<table><tbody><tr><td><p>n</p></td><td><p>m</p></td></tr></tbody></table>'
const draw = (cell: string) => {
  const root = document.createElement('div')
  root.innerHTML = `<table><tbody><tr><td><p>k</p></td><td id="cell">${cell}</td><td><p>z</p></td></tr></tbody></table>`
  return { root, cell: root.querySelector('#cell')!, paragraphs: [...root.querySelectorAll('p')] }
}

describe('a table in a cell: no caret beside it', () => {
  it('a step over its edge goes to the text beside it, both ways', () => {
    const { root, paragraphs: [k, n, m, empty, z] } = draw(`${INNER}<p></p>`)
    expect(stepOverTableEdge(root, k!.firstChild!, 1, true)).toEqual({ paragraph: n, isEnd: false })
    expect(stepOverTableEdge(root, m!.firstChild!, 1, true)).toEqual({ paragraph: empty, isEnd: false })
    expect(stepOverTableEdge(root, empty!, 0, false)).toEqual({ paragraph: m, isEnd: true })
    expect(stepOverTableEdge(root, n!.firstChild!, 0, false)).toEqual({ paragraph: k, isEnd: true })
    // within one table, and inside a paragraph: the browser's own
    expect([stepOverTableEdge(root, n!.firstChild!, 1, true), stepOverTableEdge(root, empty!, 0, true), stepOverTableEdge(root, m!.firstChild!, 0, true)]).toEqual([null, null, null])
    expect(stepOverTableEdge(root, z!.firstChild!, 1, true)).toEqual({ paragraph: null, isEnd: false })
  })
  it('a table that stands first in the first cell: a step back from its first letter leaves the whole block', () => {
    const root = document.createElement('div')
    root.innerHTML = `<table><tbody><tr><td>${INNER}<p>t</p></td></tr></tbody></table>`
    const [n, m] = root.querySelectorAll('p')
    expect(stepOverTableEdge(root, n!.firstChild!, 0, false)).toEqual({ paragraph: null, isEnd: true })
    expect([stepOverTableEdge(root, n!.firstChild!, 1, false), stepOverTableEdge(root, m!.firstChild!, 0, false)]).toEqual([null, null])
    // the browser's step into it stops before the whole table
    expect(paragraphBesideTable(root, root, 0)).toBe(n)
    // the outer table's own first letter: the same
    root.innerHTML = '<table><tbody><tr><td><p>a</p></td></tr></tbody></table>'
    expect(stepOverTableEdge(root, root.querySelector('p')!.firstChild!, 0, false)).toEqual({ paragraph: null, isEnd: true })
  })
  it('a caret beside it counts as being in the paragraph after the place', () => {
    const { root, cell, paragraphs: [, a, n, , t] } = draw(`<p>a</p>${INNER}<p>t</p>`)
    expect([0, 1, 2, 3].map((at) => paragraphBesideTable(root, cell, at))).toEqual([null, n, t, null])
    expect(paragraphBesideTable(root, a!, 0)).toBeNull()
  })
  it('what is drawn only between them (a label) is no paragraph', () => {
    const { root, paragraphs } = draw(`${INNER}<div contenteditable="false"><p>drawn</p></div><p>t</p>`)
    expect(stepOverTableEdge(root, paragraphs[2]!.firstChild!, 1, true)?.paragraph?.textContent).toBe('t')
  })
})
