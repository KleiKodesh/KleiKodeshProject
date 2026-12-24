// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasLineBeside, nearestOnLine, placeAtOrBefore, positionOffLine, drawnCaretBox } from './fastDocViewCaretLines'
import { offsetAt } from './fastDocViewTableLines'

// jsdom draws nothing: a page of letters 10 wide on lines 20 high, `WIDTH` letters to a line, a page break starting a new one
const WIDTH = 80
let reads = 0
const box = (left: number, top: number, width: number, height = 20) => new DOMRect(left, top, width, height)
/** Each letter's line and place across, by the paragraph's text nodes. */
function placesOf(paragraph: Element): Map<Node, { line: number; column: number }[]> {
  const places = new Map<Node, { line: number; column: number }[]>()
  let line = 0, column = 0
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if ((node as Element).matches('.page-break')) { line += 10; column = 0; places.set(node, [{ line, column }]) }
      continue
    }
    places.set(node, [...(node as Text).data].map(() => {
      if (column === WIDTH) { line++; column = 0 }
      return { line, column: column++ }
    }))
  }
  return places
}
const original = { range: Range.prototype.getClientRects, element: Element.prototype.getClientRects }
let drawn = new Map<Node, { line: number; column: number }[]>()
beforeEach(() => {
  reads = 0
  Range.prototype.getClientRects = function (this: Range) {
    reads++
    const letters = drawn.get(this.startContainer)
    if (!letters) return [] as unknown as DOMRectList
    if (this.collapsed) {
      // (a wrapped place's first box: the end of the line before)
      const before = letters[this.startOffset - 1], at = letters[this.startOffset]
      if (before) return [box((before.column + 1) * 10, before.line * 20, 0)] as unknown as DOMRectList
      return (at ? [box(at.column * 10, at.line * 20, 0)] : []) as unknown as DOMRectList
    }
    const lines = new Map<number, [number, number]>()
    for (const { line, column } of letters.slice(this.startOffset, this.endOffset)) lines.set(line, [Math.min(column, lines.get(line)?.[0] ?? column), column + 1])
    return [...lines].map(([line, [from, to]]) => box(from * 10, line * 20, (to - from) * 10)) as unknown as DOMRectList
  }
  Element.prototype.getClientRects = function (this: Element) {
    reads++
    if (this.matches('.page-break')) return [box(0, drawn.get(this)![0]!.line * 20 - 180, 0, 0)] as unknown as DOMRectList
    return [box(0, 0, WIDTH * 10, 100_000)] as unknown as DOMRectList
  }
})
afterEach(() => { Range.prototype.getClientRects = original.range; Element.prototype.getClientRects = original.element; vi.restoreAllMocks(); document.body.innerHTML = '' })

function draw(html: string): HTMLElement {
  document.body.innerHTML = `<div><p>${html}</p></div>`
  const paragraph = document.querySelector('p')!
  drawn = placesOf(paragraph)
  return paragraph
}

describe('the drawn lines around a caret', () => {
  it('finds the place across from a few boxes, however long the paragraph', () => {
    const text = draw('a'.repeat(20_000)).firstChild!
    for (const [from, x, wanted] of [[8_040, 104, 8_010], [8_010, 756, 8_076], [8_000, 0, 8_000], [8_040, 5_000, 8_079]] as const) {
      reads = 0
      expect(nearestOnLine(text, from, x)).toEqual({ node: text, offset: wanted })
      expect(reads).toBeLessThan(80)
    }
  })
  it('finds it over the texts of several runs, and among letters with points', () => {
    const paragraph = draw(`${'a'.repeat(85)}<b>bcd</b>${'אָ'.repeat(40)}`)
    const [first, bold, last] = [paragraph.firstChild!, paragraph.querySelector('b')!.firstChild!, paragraph.lastChild!]
    expect(nearestOnLine(last, 4, 62)).toEqual({ node: bold, offset: 1 })
    expect(nearestOnLine(bold, 1, 12)).toEqual({ node: first, offset: 81 })
    // (eight letters over: the point goes with its letter)
    expect(nearestOnLine(first, 82, 121)).toEqual({ node: last, offset: 4 })
  })
  it('finds the first place off the line from a few boxes', () => {
    const text = draw('a'.repeat(20_000)).firstChild!
    const line = drawnCaretBox(text, 8_040)!
    reads = 0
    expect(positionOffLine(text, 8_040, line, true)).toEqual({ node: text, offset: 8_080 })
    expect(positionOffLine(text, 8_040, line, false)).toEqual({ node: text, offset: 7_999 })
    expect(reads).toBeLessThan(90)
    expect(positionOffLine(text, 19_990, drawnCaretBox(text, 19_990)!, true)).toBeNull()
  })
  it('takes a joined emoji for one letter from any place inside it', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', text = `ab${family}${family}cd`
    for (let at = 3; at < 2 + family.length; at++) expect(placeAtOrBefore(text, at)).toBe(2)
    for (let at = 3 + family.length; at < 2 + 2 * family.length; at++) expect(placeAtOrBefore(text, at)).toBe(2 + family.length)
  })
  it('finds a table cell\'s place across from a few boxes', () => {
    const paragraph = draw('a'.repeat(20_000))
    reads = 0
    expect(offsetAt(paragraph.parentElement!, paragraph, 304, false)).toBe(30)
    expect(reads).toBeLessThan(80)
  })
  it('knows the next line in a paragraph with a break, up to the break', () => {
    const paragraph = draw(`${'a'.repeat(800)}<span class="page-break"></span>${'b'.repeat(800)}`)
    const page = box(0, 0, 800, 100_000), text = paragraph.firstChild!
    expect(hasLineBeside(text, drawnCaretBox(text, 240)!, page, true)).toBe(true)
    // the last line before the break: the rest of the page is empty
    expect(hasLineBeside(text, drawnCaretBox(text, 730)!, page, true)).toBe(false)
  })
})
