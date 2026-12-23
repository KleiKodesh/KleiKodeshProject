// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { domOffset, domText, fieldPartsBefore, placeCaret, placeCaretBesideField, readDrawing } from './notebookDomText'
import { nestedPlaces } from './notebookNestedPlaces'

const root = (html: string) => { const div = document.createElement('div'); div.innerHTML = html; document.body.replaceChildren(div); return div }
const PAGE = '<span data-field="PAGE" contenteditable="false">3</span>'
const held = (text: string) => `<a href="#x">${text}${PAGE}</a>`

/** Paragraphs as letters: a small one is text, L and M links left whole, P a page number, [xy] a link whose text counts. */
const CASES = ['abLcd', 'L', 'LM', 'abLMcd', 'aLbMc', 'P', 'Pb', 'PL', 'aPb', 'aPPb', 'LP', 'a[bc]Ld', 'L[bc]', '[bP]c']
const htmlOf = (shape: string) => `<p>${shape.replace(/[A-Z[\]]/g, (one) => one === '[' ? '<a href="#y">' : one === ']' ? '</a>' : one === 'P' ? PAGE : held(`link ${one}`))}</p>`

describe('nestedPlaces', () => {
  it.each(CASES)('%s: every place of the file is drawn, and read back with its side', (shape) => {
    const block = root(htmlOf(shape))
    const letters = shape.replace(/[[\]]/g, ''), text = letters.replace(/[A-Z]/g, '')
    const places = nestedPlaces(readDrawing(block), text)!
    expect(places).not.toBeNull()
    for (let index = 0; index <= letters.length; index++) {
      const offset = letters.slice(0, index).replace(/[A-Z]/g, '').length, nested = /[A-Z]*$/.exec(letters.slice(0, index))![0].length
      const drawn = places.drawn(offset, nested)
      if (!drawn.field || !placeCaretBesideField(block, drawn.field.ordinal, drawn.field.isAfter)) placeCaret(block, drawn.offset)
      const { anchorNode, anchorOffset } = window.getSelection()!
      const read = places.inFile(domOffset(block, anchorNode!, anchorOffset), fieldPartsBefore(block, anchorNode!, anchorOffset))
      expect(read, `place ${index}`).toEqual({ offset, nested, beside: nested + /^[A-Z]*/.exec(letters.slice(index))![0].length })
    }
  })
  it('gives no place inside a link the file does not count', () => {
    const places = nestedPlaces(readDrawing(root(htmlOf('abLcd'))), 'abcd')!
    expect(places.inFile(4)).toBeNull()
  })
  it('a drawing of another text, or more in it than links and fields: none', () => {
    const drawn = readDrawing(root(htmlOf('abLcd')))
    expect(nestedPlaces(drawn, 'abXcd')).toBeNull()
    expect(nestedPlaces(drawn, 'abc')).toBeNull()
    expect(nestedPlaces(readDrawing(root('<p>ab<ins>more</ins>cd</p>')), 'abcd')).toBeNull()
  })
  it('in a table, each in its cell', () => {
    const block = root(`<table><tbody><tr><td><p>in</p><p>${held('link ')}</p></td><td><p>${PAGE}x</p></td></tr></tbody></table>`)
    expect(domText(block)).toBe('in\rlink \x07x')
    const places = nestedPlaces(readDrawing(block), 'in\r\x07x')!
    expect(places.inFile(3)).toEqual({ offset: 3, nested: 0, beside: 1 })
    expect(places.inFile(8)).toEqual({ offset: 3, nested: 1, beside: 1 })
    expect(places.drawn(4, 1)).toEqual({ offset: 9, field: { ordinal: 2, isAfter: true } })
  })
})
