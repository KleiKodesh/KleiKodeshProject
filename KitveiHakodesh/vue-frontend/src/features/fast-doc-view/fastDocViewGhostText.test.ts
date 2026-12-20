// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { domText } from '@/features/notebooks/notebookDomText'
import { layOutGhostParts, takeOutGhostParts } from './useFastDocViewInlineCompletion'

function paragraph(html: string): HTMLElement {
  document.body.innerHTML = `<div data-fast-doc-view-text-root contenteditable="true"><p>${html}</p></div>`
  return document.body.querySelector('p')!
}
const rootOf = (node: Node) => (node.nodeType === 1 ? node as Element : node.parentElement)!.closest<HTMLElement>('[data-fast-doc-view-text-root]')

describe('ghost text laid out in the line (VS Code injected text)', () => {
  it('mid-paragraph: an inline span at the caret, the text after it pushed along, the paragraph text unchanged', () => {
    const p = paragraph('אמר רבי יוח ועוד')
    const text = p.firstChild as Text
    const selection = document.getSelection()!
    selection.collapse(text, 11)
    const splitOff = new WeakSet<Text>()
    const spans = layOutGhostParts(selection, text, 11, [{ offset: 0, text: 'נן משום' }], rootOf, splitOff)
    expect(p.innerHTML).toContain('אמר רבי יוח<span class="fast-doc-view-ghost-text" contenteditable="false" aria-hidden="true"')
    expect(p.textContent).toBe('אמר רבי יוחנן משום ועוד')
    expect(domText(rootOf(p)!)).toBe('אמר רבי יוח ועוד')        // not the paragraph's text
    expect(selection.anchorNode).toBe(text)
    expect(selection.anchorOffset).toBe(11)                      // the caret before the ghost
    takeOutGhostParts(spans, selection, splitOff)
    expect(p.childNodes.length).toBe(1)                          // the split text node joined again
    expect(selection.anchorNode).toBe(p.firstChild)
    expect(selection.anchorOffset).toBe(11)
  })

  it('a part after letters kept, counted past drawn-only parts', () => {
    const p = paragraph('רבי יוח<span class="note-reference" contenteditable="false">1</span>נן ועוד')
    const first = p.firstChild as Text
    const selection = document.getSelection()!
    selection.collapse(first, 7)
    const splitOff = new WeakSet<Text>()
    const spans = layOutGhostParts(selection, first, 7, [{ offset: 2, text: ' משום' }], rootOf, splitOff)
    expect(spans.length).toBe(1)
    expect(spans[0]!.previousSibling?.textContent).toBe('נן')
    expect(domText(rootOf(p)!)).toBe('רבי יוחנן ועוד')
    takeOutGhostParts(spans, selection, splitOff)
    expect(p.textContent).toBe('רבי יוח1נן ועוד')
    expect(p.querySelectorAll('.fast-doc-view-ghost-text').length).toBe(0)
  })

  it('at a paragraph end', () => {
    const p = paragraph('אמר רבי ')
    const text = p.firstChild as Text
    const selection = document.getSelection()!
    selection.collapse(text, 8)
    layOutGhostParts(selection, text, 8, [{ offset: 0, text: 'יוחנן' }], rootOf, new WeakSet())
    expect(p.lastElementChild?.textContent).toBe('יוחנן')
    expect(selection.anchorNode).toBe(text)
  })
})
