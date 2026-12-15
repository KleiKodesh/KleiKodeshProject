// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { afterEmptyDrawnPart, domText, positionBeforeEmptyDrawnPart } from './notebookDomText'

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
