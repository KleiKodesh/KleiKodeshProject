// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { afterEmptyDrawnPart, domText } from './notebookDomText'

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
