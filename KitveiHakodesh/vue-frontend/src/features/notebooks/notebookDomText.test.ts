// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { afterEmptyDrawnPart, domOffset, domPosition, domText, lineAround, placeCaret, positionBeforeEmptyDrawnPart, sameCellParagraph } from './notebookDomText'

const root = (html: string) => { const div = document.createElement('div'); div.innerHTML = html; return div }

describe('afterEmptyDrawnPart', () => {
  it('is true right after a note mark at a paragraph start (the caret inside the mark run span)', () => {
    const block = root('<h1><span><sup class="note-reference" data-note-kind="footnote">1</sup>טקסט</span></h1>')
    const span = block.querySelector('span')!
    expect(afterEmptyDrawnPart(block, span, 1)).toBe(true)
    expect(afterEmptyDrawnPart(block, span.lastChild!, 0)).toBe(true)
    expect(afterEmptyDrawnPart(block, span.lastChild!, 2)).toBe(false)
  })
  it('is false after text, and the mark is never text even without its lock', () => {
    const block = root('<p>אבג<sup class="note-reference">1</sup></p>')
    const p = block.querySelector('p')!
    expect(afterEmptyDrawnPart(block, p.firstChild!, 3)).toBe(false)
    expect(afterEmptyDrawnPart(block, p, 2)).toBe(true)
    expect(domText(block)).toBe('אבג')
  })
})

describe('positionBeforeEmptyDrawnPart', () => {
  it('puts a caret after a mark at a paragraph start before the mark run', () => {
    const block = root('<h1><span style="vertical-align:super"><sup class="note-reference">1</sup></span></h1>')
    const h1 = block.querySelector('h1')!
    expect(positionBeforeEmptyDrawnPart(block, h1.firstChild!, 1)).toEqual({ node: h1, offset: 0 })
  })
  it('puts it at the end of the text before the mark', () => {
    const block = root('<p>אבג<span><sup class="note-reference">1</sup></span></p>')
    const p = block.querySelector('p')!
    expect(positionBeforeEmptyDrawnPart(block, p, 2)).toEqual({ node: p.firstChild, offset: 3 })
    expect(positionBeforeEmptyDrawnPart(block, p.firstChild!, 2)).toBeNull()
  })
  it('leaves a caret at a list item\'s start after its label', () => {
    const block = root('<p><span class="list-marker" contenteditable="false">1.</span><span>אב</span></p>')
    const text = block.querySelector('p')!.lastChild!.firstChild!
    expect(positionBeforeEmptyDrawnPart(block, text, 0)).toBeNull()
    expect(afterEmptyDrawnPart(block, text, 0)).toBe(false)
  })
})

describe('a table block', () => {
  const table = () => root('<table><tbody><tr><td><p>אב</p><p></p></td><td><p><span></span></p></td></tr>'
    + '<tr><td class="grid-gap"></td><td><h2>ג</h2></td></tr></tbody></table>')
  const TEXT = 'אב\r\x07\x07ג'

  it('is its cell paragraphs\' texts, marked between paragraphs and between cells', () => {
    expect(domText(table())).toBe(TEXT)
    const repeated = root('<table class="paged-repeated-header"><tbody><tr><td><p>ראש</p></td></tr></tbody></table><div><table><tbody><tr><td><p>ראש</p></td></tr></tbody></table></div>')
    expect(domText(repeated)).toBe('ראש')
  })
  it('gives every offset a place that reads back as the same offset, empty paragraphs included', () => {
    for (let offset = 0; offset <= TEXT.length; offset++) {
      const block = table()
      document.body.replaceChildren(block)
      placeCaret(block, offset)
      const selection = window.getSelection()!
      expect(domOffset(block, selection.anchorNode!, selection.anchorOffset)).toBe(offset)
      expect(domText(block)).toBe(TEXT)
    }
  })
  it('reads a place beside cells as the cell paragraph next to it', () => {
    const block = table()
    const cells = [...block.querySelectorAll('td')]
    expect(domOffset(block, cells[0]!, 0)).toBe(0)
    expect(domOffset(block, cells[0]!, 1)).toBe(3)
    expect(domOffset(block, cells[0]!, 2)).toBe(3)
    expect(domOffset(block, cells[1]!, 0)).toBe(4)
    expect(domOffset(block, block.querySelectorAll('tr')[1]!, 1)).toBe(5)
    expect(domOffset(block, block, 1)).toBe(TEXT.length)
    expect(domPosition(block, 1)).toEqual({ node: block.querySelector('p')!.firstChild, offset: 1 })
  })
  it('has each cell paragraph as a line', () => {
    expect(lineAround(TEXT, 1)).toEqual({ start: 0, end: 2 })
    expect(lineAround(TEXT, 3)).toEqual({ start: 3, end: 3 })
    expect(lineAround(TEXT, 6)).toEqual({ start: 5, end: 6 })
  })
  it('finds the same cell paragraph in a text read another way', () => {
    const drawn = 'see link\x07ab\rcd', file = 'see \x07ab\rcd'
    expect(sameCellParagraph(drawn, file, 2)).toBe(2)
    expect(sameCellParagraph(drawn, file, 7)).toBe(4)
    expect(sameCellParagraph(drawn, file, 10)).toBe(6)
    expect(sameCellParagraph(file, drawn, 8)).toBe(12)
    expect(sameCellParagraph(drawn, 'a\x07b\x07c', 2)).toBeNull()
  })
  it('does not take a drawn part at the end of one cell for one before the next cell\'s start', () => {
    const block = root('<table><tbody><tr><td><p>א<sup class="note-reference">1</sup></p></td><td><p>ב</p></td></tr></tbody></table>')
    expect(afterEmptyDrawnPart(block, block.querySelectorAll('p')[1]!.firstChild!, 0)).toBe(false)
    expect(afterEmptyDrawnPart(block, block.querySelector('p')!, 2)).toBe(true)
  })
})
