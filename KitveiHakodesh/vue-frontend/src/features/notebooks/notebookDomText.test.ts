// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { deletedBeside, heldForWord, placeOverThing, placesBehindAll, thingsInText, thingsNear, placeCaret, placesAt, placesBefore, stepOverThing, splitDrawnParagraph, afterEmptyDrawnPart, alignDrawing, cutDrawnParagraphs, joinDrawnParagraphs, fieldPartsBefore, domOffset, domPosition, domText, lineAround, placeInOther, positionBeforeEmptyDrawnPart, sameCellParagraph, meetsLinkEdge, drawnTextBeside, readDrawing, readsAs, drawnCharacterBeside, isDrawnAsFile, takeOwnLineOfTyped, isOnMarksLine, moveIntoBreaksRun } from './notebookDomText'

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

describe('placeCaret in an empty paragraph', () => {
  it.each([['a paragraph', '<p></p>', 0], ['a cell\'s', '<table><tr><td><p>a</p></td><td><p></p></td></tr></table>', 2]])('%s: in it itself, no text node left behind (Chromium\'s arrows go over a paragraph with an empty one)', (_, html, offset) => {
    const block = document.createElement('div')
    block.innerHTML = html
    document.body.append(block)
    placeCaret(block, offset)
    const empty = [...block.querySelectorAll('p')].at(-1)!, caret = getSelection()!
    expect([caret.anchorNode, caret.anchorOffset, empty.childNodes.length]).toEqual([empty, 0, 0])
    block.remove()
  })
})

describe('placeCaret in a paragraph with no text but notes\' marks', () => {
  it('stands before the marks, the second time too', () => {
    const block = document.createElement('div')
    block.innerHTML = '<p><span><sup class="note-reference" contenteditable="false">1</sup><sup class="note-reference" contenteditable="false">2</sup></span></p>'
    document.body.append(block)
    for (let time = 0; time < 2; time++) {
      placeCaret(block, 0)
      const marks = block.querySelectorAll('sup'), caret = getSelection()!.getRangeAt(0)
      expect([...marks].map((mark) => caret.comparePoint(mark, 0))).toEqual([1, 1])
      expect(domOffset(block, caret.startContainer, caret.startOffset)).toBe(0)
    }
    block.remove()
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
    // text in the cell the file does not count: a place after it is as far from the end
    expect(sameCellParagraph('x\x07ab new cd\x07y', 'x\x07ab cd\x07y', 10)).toBe(6)
  })
  it('finds a place in a paragraph the file counts without a part of it', () => {
    const at = (offset: number) => placeInOther('ab new cd', 'ab cd', offset)
    expect([0, 2, 3, 5, 7, 8, 9].map(at)).toEqual([0, 2, 3, 3, 3, 4, 5])
    expect(placeInOther('same', 'same', 3)).toBe(3)
    expect(placeInOther('all new', '', 4)).toBe(0)
    expect(placeInOther('aa', 'a', 2)).toBe(1)
  })
  it('does not take a drawn part at the end of one cell for one before the next cell\'s start', () => {
    const block = root('<table><tbody><tr><td><p>א<sup class="note-reference">1</sup></p></td><td><p>ב</p></td></tr></tbody></table>')
    expect(afterEmptyDrawnPart(block, block.querySelectorAll('p')[1]!.firstChild!, 0)).toBe(false)
    expect(afterEmptyDrawnPart(block, block.querySelector('p')!, 2)).toBe(true)
  })
})

describe('alignDrawing: a drawing whose fields and links read otherwise in the file', () => {
  const FIELD = '<span data-field="PAGE" contenteditable="false">#</span>'
  const drawn = (html: string) => { const root = document.createElement('div'); root.innerHTML = html; return root }
  it('beside a page number its side decides', () => {
    const root = drawn(`<p>Page ${FIELD} of</p>`)
    const at = alignDrawing(root, 'Page 3 of')
    expect([at.placeAt(0, 0), at.placeAt(5, 0), at.placeAt(5, 1), at.placeAt(8, 1)]).toEqual([0, 5, 6, 9])
    expect(alignDrawing(drawn(`<p>Page ${FIELD}</p>`), 'Page 3').placeAt(5, 0)).toBe(5)
    expect(alignDrawing(drawn(`<p>Page ${FIELD}</p>`), 'Page 3').placeAt(5, 1)).toBe(6)
    expect(alignDrawing(drawn(`<p>${FIELD} items</p>`), '3 items').placeAt(0, 1)).toBe(1)
  })
  it('two fields in a paragraph: each on its own', () => {
    const at = alignDrawing(drawn(`<p>Page ${FIELD} of ${FIELD}</p>`), 'Page 3 of 10')
    expect([at.placeAt(5, 0), at.placeAt(5, 1), at.placeAt(9, 1), at.placeAt(9, 2)]).toEqual([5, 6, 10, 12])
    const start = alignDrawing(drawn(`<p>${FIELD} of ${FIELD} x</p>`), '3 of 10 x')
    expect([start.placeAt(0, 0), start.placeAt(0, 1), start.placeAt(6, 2)]).toEqual([0, 1, 9])
  })
  it('from the file to the drawing: in a field\'s result, before the field', () => {
    const at = alignDrawing(drawn(`<p>Page ${FIELD} of</p>`), 'Page 13 of')
    expect([4, 5, 6, 7, 9].map((offset) => at.drawnAt(offset))).toEqual([4, 5, 5, 5, 7])
    expect(alignDrawing(drawn('<p>see <a href="#x">link</a> now</p>'), 'see  now').drawnAt(6)).toBe(10)
    const other = alignDrawing(drawn('<p>old text</p>'), 'new text')
    expect([other.drawnAt(3), other.nearestBefore(3)]).toEqual([null, null])
    const twice = alignDrawing(drawn(`<p>a${FIELD}1${FIELD}b</p>`), 'a111b')      // which 1 is not told
    expect([twice.drawnAt(2), twice.nearestBefore(2), twice.nearestBefore(0)]).toEqual([null, 1, 0])
  })
  it('text that fits in two ways, or not at all, is not known', () => {
    const twice = alignDrawing(drawn(`<p>a${FIELD}1${FIELD}b</p>`), 'a111b')
    expect([twice.placeAt(1, 0), twice.placeAt(1, 1), twice.placeAt(3, 2)]).toEqual([1, null, 5])
    expect(alignDrawing(drawn('<p>old text</p>'), 'new text').placeAt(3, 0)).toBeNull()
    expect(alignDrawing(drawn(`<p>ab${FIELD}bc</p>`), 'abc').placeAt(2, 0)).toBeNull()
  })
  it('a link whose text the file counts is plain text, beside a field too', () => {
    const at = alignDrawing(drawn(`<p>see <a href="#x">the link</a> on ${FIELD}, <a href="#y">two</a><a href="#z">three</a></p>`), 'see the link on 12, twothree')
    expect([at.placeAt(0, 0), at.placeAt(6, 0), at.placeAt(12, 0), at.placeAt(16, 0), at.placeAt(16, 1), at.placeAt(20, 1), at.placeAt(26, 1)]).toEqual([0, 6, 12, 16, 18, 22, 28])
    expect(at.hasLinkIn(0, Infinity)).toBe(false)
    // a link alone in a cell, beside a field in another
    const cells = alignDrawing(drawn(`<table><tr><td><p><a href="#x">link</a></p></td><td><p>a ${FIELD}</p></td></tr></table>`), 'link\x07a 12')
    expect([cells.placeAt(1, 0), cells.placeAt(4, 0), cells.hasLinkIn(0, Infinity)]).toEqual([1, 4, false])
  })
  it('a link whose text the file does not count: its ends, never inside, and told as left', () => {
    const at = alignDrawing(drawn('<p>see <a href="#x">link</a> now</p>'), 'see  now')
    expect([at.placeAt(4), at.placeAt(6), at.placeAt(8), at.placeAt(12)]).toEqual([4, null, 4, 8])
    expect([at.hasLinkIn(0, 8), at.hasLinkIn(0, 4), at.hasLinkIn(8, 12)]).toEqual([true, false, false])
    // a reference drawn as a link whose result the file counts is no link left out
    expect(alignDrawing(drawn('<p>see <a href="#x">12</a> now</p>'), 'see 3 now').hasLinkIn(0, 6)).toBe(false)
  })
  it('a page number that is a link too (a cross-reference) is a page number', () => {
    const root = drawn(`<p>see page <a href="#x">${FIELD}</a> now</p>`)
    const at = alignDrawing(root, 'see page 3 now')
    expect([at.placeAt(9, 0), at.placeAt(9, 1), at.placeAt(13, 1)]).toEqual([9, 10, 14])
    expect(at.hasLinkIn(0, 13)).toBe(false)
    const [before, link, after] = [...root.firstChild!.childNodes]
    expect([fieldPartsBefore(root, before!, 9), fieldPartsBefore(root, link!, 0), fieldPartsBefore(root, link!, 1), fieldPartsBefore(root, after!, 0)]).toEqual([0, 0, 1, 1])
    expect(alignDrawing(drawn(`<p>page <a href="#x">${FIELD}</a></p>`), 'page 3').placeAt(5, 1)).toBe(6)
  })
  it('a link that ends the paragraph', () => {
    const at = alignDrawing(drawn('<p>see <a href="#x">link</a></p>'), 'see ')
    expect([at.placeAt(4), at.placeAt(8), at.hasLinkIn(0, Infinity)]).toEqual([4, 4, true])
  })
  it("a content control's paragraphs and table: as the service counts them", () => {
    const root = drawn('<p>one</p><p>two</p><table><tbody><tr><td><p>in</p></td></tr></tbody></table><p>last</p>')
    expect(domText(root)).toBe('one\rtwo\x07in\x07last')
    for (const [at, text, offset] of [[4, 'two', 0], [9, 'in', 1], [15, 'last', 4]] as const) {
      const place = domPosition(root, at)!
      expect([place.node.textContent, place.offset]).toEqual([text, offset])
      expect(domOffset(root, place.node, place.offset)).toBe(at)
    }
  })
  it('cells one by one', () => {
    const root = drawn(`<table><tbody><tr><td><p>ab${FIELD}</p></td><td><p>cd</p></td></tr></tbody></table>`)
    const at = alignDrawing(root, domText(root).replace('ab', 'ab7'))
    expect([at.placeAt(2, 0), at.placeAt(2, 1), at.placeAt(3, 1), at.placeAt(5, 1)]).toEqual([2, 3, 4, 6])
  })
  it('knows the text typed at a link\'s edge from the text typed inside it', () => {
    const root = drawn('<p>see <a href="#x">link</a> now</p>')
    const [before, link, after] = [...root.firstChild!.childNodes]
    const text = link!.firstChild!
    expect([meetsLinkEdge(root, before!, 4, 4, 4), meetsLinkEdge(root, text, 0, 4, 4), meetsLinkEdge(root, text, 2, 6, 6), meetsLinkEdge(root, text, 4, 8, 8), meetsLinkEdge(root, after!, 0, 8, 8), meetsLinkEdge(root, after!, 1, 9, 9)])
      .toEqual([false, true, false, true, true, false])
    expect([meetsLinkEdge(root, text, 1, 5, 7), meetsLinkEdge(root, text, 0, 4, 6), meetsLinkEdge(root, before!, 1, 1, 3), meetsLinkEdge(root, before!, 2, 2, 10)]).toEqual([false, true, false, true])
    // formatted parts, an empty wrapper, a mark between; a link in another cell paragraph
    const parts = drawn('<p><a href="#x"><b>li</b><i>nk</i></a><span></span><sup class="note-mark" contenteditable="false"></sup><b>x</b></p>')
    const [bold, italic] = [...parts.querySelector('a')!.children].map((one) => one.firstChild!), x = parts.querySelector('p > b')!.firstChild!
    expect([meetsLinkEdge(parts, bold!, 0, 0, 0), meetsLinkEdge(parts, bold!, 2, 2, 2), meetsLinkEdge(parts, italic!, 0, 2, 2), meetsLinkEdge(parts, italic!, 2, 4, 4),
      meetsLinkEdge(parts, x, 0, 4, 4), meetsLinkEdge(parts, x, 1, 5, 5), meetsLinkEdge(parts, parts.firstChild!, 1, 4, 4)]).toEqual([true, false, false, true, true, false, true])
    const cells = drawn('<table><tbody><tr><td><p><a href="#x">link</a></p></td><td><p>next</p></td></tr></tbody></table>')
    const next = cells.querySelectorAll('p')[1]!.firstChild!
    expect([meetsLinkEdge(cells, next, 0, 5, 5), meetsLinkEdge(cells, next, 0, 5, 7), meetsLinkEdge(cells, cells.querySelector('a')!.firstChild!, 4, 4, 4)]).toEqual([false, false, true])
  })
  it('counts the fields before a drawn place, inside one past its start', () => {
    const root = drawn(`<p>Page ${FIELD} of</p>`)
    const [before, field, after] = [...root.firstChild!.childNodes]
    const counts = [[before!, 5], [field!.firstChild!, 0], [field!.firstChild!, 1], [after!, 0], [root.firstChild!, 1], [root.firstChild!, 2]] as const
    expect(counts.map(([node, offset]) => fieldPartsBefore(root, node, offset))).toEqual([0, 0, 1, 1, 0, 1])
  })
})

describe('a page or column break (one character of the text, as the service counts it)', () => {
  const draw = (html: string) => { const root = document.createElement('div'); root.innerHTML = html; document.body.append(root); return root }
  for (const kind of ['page-break', 'column-break']) {
    const mark = `<span class="${kind}" contenteditable="false"></span>`

    it(`${kind}: text, offsets and places before, at and after it`, () => {
      const root = draw(`<p><span>abcd${mark}efgh</span></p>`)
      const [before, , after] = root.querySelector('p > span')!.childNodes
      expect(domText(root)).toBe('abcd\nefgh')
      expect([domOffset(root, before!, 4), domOffset(root, after!, 0), domOffset(root, after!, 2)]).toEqual([4, 5, 7])
      expect(domPosition(root, 4)).toEqual({ node: before, offset: 4 })
      expect(domPosition(root, 5)).toEqual({ node: after, offset: 0 })
      expect(domPosition(root, 7)).toEqual({ node: after, offset: 2 })
    })

    it(`${kind}: counted without its lock too, and in a table cell`, () => {
      expect(domText(draw(`<p>ab<span class="${kind}"></span>cd</p>`))).toBe('ab\ncd')
      expect(domText(draw(`<table><tr><td><p>a${mark}b</p></td><td><p>c</p></td></tr></table>`))).toBe('a\nb\x07c')
    })

    it(`${kind}: beside the caret only with nothing between`, () => {
      const root = draw(`<p><b>ab</b>${mark}<i>cd</i><img>${mark}</p>`)
      const [ab, cd] = [root.querySelector('b')!.firstChild!, root.querySelector('i')!.firstChild!]
      expect(drawnCharacterBeside(root, ab, 2, true)).toBe(true)
      expect(drawnCharacterBeside(root, cd, 0, false)).toBe(true)
      expect(drawnCharacterBeside(root, root.firstChild!, 1, true)).toBe(true)
      expect(drawnCharacterBeside(root, ab, 1, true)).toBe(false)
      expect(drawnCharacterBeside(root, ab, 0, false)).toBe(false)
      expect(drawnCharacterBeside(root, cd, 2, true)).toBe(false)      // a picture between
    })
  }

  it('the line a page draws for the mark after a break is not text', () => {
    const root = draw('<p>ab<span class="page-break"></span><span class="paged-mark-line">\u200B</span></p>')
    expect(domText(root)).toBe('ab\n')
    expect(splitDrawnParagraph(root, 1)).toEqual(['<p>a</p>', '<p data-enter-read="always">b<span class="page-break"></span></p>'])
  })

  it('an Enter: what the paragraph says itself of its page stays with the first half, what its style says does not', () => {
    const [first, second] = splitDrawnParagraph(draw('<p data-keep-next data-page-break-before data-enter-pagination="keep-next">ab</p>'), 1)!
    expect(first).toBe('<p data-keep-next="" data-page-break-before="" data-enter-pagination="keep-next">a</p>')
    expect(second).toBe('<p data-keep-next="">b</p>')
    expect(isDrawnAsFile(first) && isDrawnAsFile(second)).toBe(true)
  })

  it('an Enter in a style with contextual spacing: the second half has the space the file gives it, and so has a half of that', () => {
    const [first, second] = splitDrawnParagraph(draw('<p style="margin-top:10pt;margin-bottom:8pt" data-enter-space="-8pt">abc</p>'), 1)!
    expect(draw(first).querySelector('p')!.style.marginTop).toBe('10pt')
    expect(draw(second).querySelector('p')!.style.marginTop).toBe('-8pt')
    expect(draw(splitDrawnParagraph(draw(second), 1)![1]).querySelector('p')!.style.marginTop).toBe('-8pt')
    expect(isDrawnAsFile(second)).toBe(true)
  })

  it('an Enter only the file can draw is one to read again: a box, an empty line after a heading, a break in the paragraph', () => {
    const isKnown = (html: string, offset: number) => splitDrawnParagraph(draw(html), offset)!.every(isDrawnAsFile)
    expect(isKnown('<p>ab</p>', 1)).toBe(true)
    expect(isKnown('<p data-enter-read="always">ab</p>', 1)).toBe(false)
    expect(isKnown('<h1 data-enter-read="end">ab</h1>', 1)).toBe(true)
    expect(isKnown('<h1 data-enter-read="end">ab</h1>', 2)).toBe(false)
    expect(isKnown('<p>ab<span class="page-break"></span>c</p>', 1)).toBe(false)
  })

  it('an empty first half has the line of the run it was cut in, an empty second one its mark\'s: the paragraph has none where its runs carry the heights', () => {
    const html = '<p style="line-height:0"><span style="line-height:1.2;font-size:20pt">ab</span></p>'
    for (const [offset, empty, look] of [[2, 1, ['1.2', '']], [0, 0, ['1.2', '20pt']]] as const) {
      const halves = splitDrawnParagraph(draw(html), offset)!, line = draw(halves[empty]!).querySelector('p')!
      expect(line.textContent).toBe('')
      expect([line.style.lineHeight, line.style.fontSize]).toEqual(look)
      expect(draw(halves[1 - empty]!).querySelector('p')!.style.lineHeight).toBe('0')
      expect(halves.every(isDrawnAsFile)).toBe(true)
    }
    expect(splitDrawnParagraph(draw('<p style="line-height:0">ab</p>'), 2)!.every(isDrawnAsFile)).toBe(false)
  })

  it('a letter typed in the run that stands ready in an empty paragraph: of another size it carries the line, else the paragraph does', () => {
    const typed = (html: string) => {
      const root = draw(html)
      root.querySelector('p')!.prepend('x')      // (as Chromium: beside the empty run)
      takeOwnLineOfTyped(root)
      return root.innerHTML
    }
    expect(typed('<p><span style="font-size:20pt;"></span></p>')).toBe('<p style="line-height: 0;"><span style="line-height:1.15;font-size:20pt;">x</span></p>')
    expect(typed('<p style="line-height:1.5;"><span style="font-weight:bold;"></span></p>')).toBe('<p style="line-height:1.5;"><span style="font-weight:bold;">x</span></p>')
    // an exact line stays the paragraph's; what line another face has only the service tells
    expect(typed('<p style="line-height:14pt;"><span style="font-size:20pt;"></span></p>')).toBe('<p style="line-height:14pt;"><span style="font-size:20pt;">x</span></p>')
    expect(typed('<p><span style="font-family:\'David\';"></span></p>')).toContain('<p><span')
    // the first half of an Enter at the start of a big run (its line and size on the paragraph meanwhile)
    const [first] = splitDrawnParagraph(draw('<p style="line-height:0;font-size:11pt"><span style="line-height:1.2;font-size:20pt">ab</span></p>'), 0)!
    expect(typed(first)).toBe('<p style="line-height: 0; font-size: 11pt;"><span style="line-height:1.2;font-size: 20pt;">x</span></p>')
  })
  it.each(['before', 'behind'] as const)('a letter typed %s a run that holds a picture or another thing without text: that run stands not ready, the letter stays where it is typed', (side) => {
    for (const thing of ['<img class="word-picture" data-place="">', '<img>', '<fdv-place></fdv-place>', '<br>']) {
      const root = draw(`<p><span style="font-size:11pt;">${thing}</span></p>`), paragraph = root.querySelector('p')!
      if (side === 'before') paragraph.prepend('x')
      else paragraph.append('x')
      const typed = root.innerHTML
      takeOwnLineOfTyped(root)
      expect(root.innerHTML).toBe(typed)
      expect(root.querySelector('span')!.textContent).toBe('')
    }
  })
  it('an empty half joined with text again has no line of its own any more: its runs carry it, as in the file', () => {
    const html = '<p style="line-height:0;font-size:11pt"><span style="line-height:1.2;font-size:20pt">ab</span></p>'
    for (const offset of [0, 1, 2]) {
      const [first, second] = splitDrawnParagraph(draw(html), offset)!
      const joined = draw(joinDrawnParagraphs(draw(first), draw(second))!).querySelector('p')!
      expect([joined.textContent, joined.style.lineHeight, joined.style.fontSize, joined.getAttributeNames()]).toEqual(['ab', '0', '11pt', ['style']])
    }
    // both halves empty: still a paragraph with no text, with the line it was given
    const [, empty] = splitDrawnParagraph(draw(html), 2)!, [one, two] = splitDrawnParagraph(draw(empty), 0)!
    expect(draw(joinDrawnParagraphs(draw(one), draw(two))!).querySelector('p')!.style.lineHeight).toBe('1.2')
  })

  it('a break a page before had is one that breaks again in a new drawing', () => {
    const root = draw('<p>ab<span class="page-break paged-break-done"></span>cd</p>')
    expect(splitDrawnParagraph(root, 4)).toEqual(['<p>ab<span class="page-break"></span>c</p>', '<p data-enter-read="always">d</p>'])
  })

  it('a caret after a break that ends the paragraph has a line of its own, counted as nothing', () => {
    const root = draw('<p>ab<span class="page-break" contenteditable="false"></span></p>')
    placeCaret(root, 3)
    placeCaret(root, 3)
    const { focusNode, focusOffset } = getSelection()!
    expect(domOffset(root, focusNode!, focusOffset)).toBe(3)
    expect(root.querySelectorAll('.paged-mark-line').length).toBe(1)
    expect(domText(root)).toBe('ab\n')
    expect(drawnCharacterBeside(root, focusNode!, focusOffset, false)).toBe(true)
  })
})

describe('a link the file does not count, its page number drawn as a field', () => {
  const drawn = (html: string) => { const root = document.createElement('div'); root.innerHTML = html; return root }
  const CODED = '<a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a>'
  it('is one piece with its field', () => {
    const at = alignDrawing(drawn(`<p>see ${CODED} now</p>`), 'see  now')
    expect([at.hasLinkIn(0, 14), at.hasLinkIn(4, 10), at.hasLinkIn(0, 9), at.hasLinkIn(5, 14), at.hasLinkIn(10, 14)]).toEqual([true, true, false, false, false])
    expect([at.placeAt(4, 0), at.placeAt(7, 0), at.placeAt(10, 1), at.placeAt(14, 1)]).toEqual([4, null, 4, 8])
  })
  it('a copy\'s ends know its two sides, and take it whole from inside', () => {
    const at = alignDrawing(drawn(`<p>see ${CODED} now</p>`), 'see  now')
    expect([at.copyEnd(4, 0, false), at.copyEnd(10, 1, false), at.copyEnd(6, 0, false), at.copyEnd(6, 0, true), at.copyEnd(12, 1, true)]).toEqual([
      { offset: 4, isPastNested: false }, { offset: 4, isPastNested: true }, { offset: 4, isPastNested: false }, { offset: 4, isPastNested: true }, { offset: 6, isPastNested: false }])
    const number = alignDrawing(drawn('<p>see <a href="#x"><span data-field="PAGEREF" contenteditable="false">#</span></a> now</p>'), 'see  now')
    expect([number.copyEnd(4, 0, true), number.copyEnd(4, 1, true)]).toEqual([{ offset: 4, isPastNested: false }, { offset: 4, isPastNested: true }])
    expect(alignDrawing(drawn('<p>old text</p>'), 'new text').copyEnd(3, 0, false)).toBeNull()
  })
  it('is one piece with a page break in it, which the page draws between two halves of it', () => {
    const cut = (inside: string) => alignDrawing(drawn(`<p>see ${inside} now</p>`), 'see  now')
    const BREAK = '<span class="page-break" contenteditable="false" data-paged-in-link=""></span>', ON = 'data-paged-link-goes-on=""'
    for (const inside of [`<a href="#x">ab</a>${BREAK}<span class="paged-mark-line">\u200B</span><a href="#x" ${ON}>cd</a>`, `<a href="#x">abcd</a>${BREAK}`, `${BREAK}<a href="#x" ${ON}>abcd</a>`]) {
      const at = cut(inside)
      expect([at.placeAt(4, 0), at.placeAt(6, 0), at.placeAt(9, 0), at.placeAt(13, 0), at.hasLinkIn(4, 9), at.hasLinkIn(4, 6)]).toEqual([4, null, 4, 8, true, false])
    }
    // the text of a link the file counts is lined up as plain text, the break too
    expect(alignDrawing(drawn(`<p>see <a href="#x">ab</a>${BREAK}<a href="#x" ${ON}>cd</a> now</p>`), 'see ab\ncd now').placeAt(8, 0)).toBe(8)
  })
  it('reads as the file\'s text only without it, cell by cell', () => {
    expect([readsAs(readDrawing(drawn(`<p>see ${CODED} now</p>`)), 'see  now'), readsAs(readDrawing(drawn('<p>see <a href="#x">it</a></p>')), 'see it'), readsAs(readDrawing(drawn('<p></p>')), '')]).toEqual([false, true, true])
    const table = drawn('<table><tbody><tr><td><p>ab</p><p>c</p></td><td><p></p></td></tr></tbody></table>')
    expect([readsAs(readDrawing(table), 'ab\rc\x07'), readsAs(readDrawing(table), 'ab\rc'), readsAs(readDrawing(table), 'a\rbc\x07')]).toEqual([true, false, false])
    expect(drawnTextBeside(readDrawing(table), 'x\ry\x07z')).toBe('ab\rc\x07')
  })
})

describe('the empty line after a break that ends the paragraph (a filler, no character)', () => {
  const LINE = '<br class="last-line">'
  it('is not text, and a caret after the break stands before it', () => {
    for (const html of [`<p><span>ab<br>${LINE}</span></p>`, `<p><span>ab<br></span><span class="mark-line">${LINE}</span></p>`]) {
      const block = root(html), line = block.querySelector('br.last-line')!
      expect(domText(block)).toBe('ab\n')
      expect(readDrawing(block)[0]![0]!.text).toBe('ab\n')
      const place = domPosition(block, 3)!
      expect(place.node.childNodes[place.offset]).toBe(line)
      expect(domOffset(block, line.parentNode!, 0 + [...line.parentNode!.childNodes].indexOf(line))).toBe(3)
      expect(domOffset(block, line.parentNode!, line.parentNode!.childNodes.length)).toBe(3)
    }
  })
  it('stands outside the run of the break only where it is drawn so', () => {
    const apart = root(`<p><span>ab<br></span><span class="mark-line">${LINE}</span></p>`)
    expect([2, 3].map((at) => isOnMarksLine(apart, at))).toEqual([false, true])
    expect(isOnMarksLine(root(`<p>ab<br>${LINE}</p>`), 3)).toBe(false)
    expect(moveIntoBreaksRun(apart)).toBe(true)
    expect(apart.innerHTML).toBe(`<p><span>ab<br>${LINE}</span></p>`)
    const justified = root(`<p><span class="justified-lines"><b>ab<br></b></span><span class="after-justified-lines"><span class="mark-line">${LINE}</span></span></p>`)
    expect(moveIntoBreaksRun(justified)).toBe(true)
    expect(justified.innerHTML).toBe(`<p><span class="justified-lines"><b>ab<br></b></span><span class="after-justified-lines"><b>${LINE}</b></span></p>`)
    for (const around of ['<a href="#x">ab<br></a>', '<span class="range-field">ab<br></span>']) expect(moveIntoBreaksRun(root(`<p>${around}<span class="mark-line">${LINE}</span></p>`))).toBe(false)
  })
  it('is there after a split, a cut and a join that leave a break last, and nowhere else', () => {
    expect(splitDrawnParagraph(root('<p>ab<br>cd</p>'), 3)).toEqual([`<p>ab<br>${LINE}</p>`, '<p>cd</p>'])
    expect(splitDrawnParagraph(root(`<p>ab<br>${LINE}</p>`), 1)).toEqual(['<p>a</p>', `<p>b<br>${LINE}</p>`])
    expect(cutDrawnParagraphs(root('<p>ab<br>cd</p>'), 3, root('<p>ef</p>'), 2)).toBe(`<p>ab<br>${LINE}</p>`)
    expect(joinDrawnParagraphs(root(`<p>ab<br><span class="mark-line">${LINE}</span></p>`), root('<p>cd</p>'))).toBe('<p>ab<br>cd</p>')
    expect(joinDrawnParagraphs(root('<p>ab</p>'), root(`<p>cd<br>${LINE}</p>`))).toBe(`<p>abcd<br>${LINE}</p>`)
  })
})

describe('paragraphs joined, and typed over, as the service joins them', () => {
  const LABEL = '<span class="list-marker" contenteditable="false">1.</span>'
  it('nothing left in the first: the look and the label are the last one\'s, the page break before the first\'s', () => {
    expect(joinDrawnParagraphs(root('<p style="text-align:center;" data-page-break-before=""></p>'), root(`<p style="margin-left:36pt;">${LABEL}ab</p>`))).toBe(`<p style="margin-left:36pt;" data-page-break-before="">${LABEL}ab</p>`)
    expect(cutDrawnParagraphs(root('<p style="text-align:center;">ab</p>'), 0, root(`<p style="margin-left:36pt;">${LABEL}cd</p>`), 1)).toBe(`<p style="margin-left:36pt;">${LABEL}d</p>`)
  })
  it('nothing in either: the first\'s, with the last one\'s mark', () => {
    const big = '<span style="font-size:20pt;"></span>', small = '<span style="font-weight:bold;"></span>'
    expect(joinDrawnParagraphs(root(`<p style="text-align:center;">${small}</p>`), root(`<p style="margin-left:36pt; font-size:20pt;">${LABEL}${big}</p>`))).toBe(`<p style="text-align: center; font-size: 20pt;">${big}</p>`)
    expect(joinDrawnParagraphs(root(`<p style="text-align: center; font-size: 20pt;">${LABEL}${big}</p>`), root(`<p>${small}</p>`))).toBe(`<p style="text-align: center;">${LABEL}${small}</p>`)
    // the last one is empty as the file has it: its mark is known, whatever the first one held
    expect(cutDrawnParagraphs(root('<p><span style="color:red">ab</span></p>'), 0, root(`<p>${small}</p>`), 0)).toBe(`<p>${small}</p>`)
  })
  it('nothing in either and marks alike, or a picture in the first: the first\'s', () => {
    expect(joinDrawnParagraphs(root('<p style="text-align:center;"></p>'), root('<p></p>'))).toBe('<p style="text-align:center;"></p>')
    expect(joinDrawnParagraphs(root('<p style="text-align:center;"><img></p>'), root('<p>ab</p>'))).toBe('<p style="text-align:center;"><img>ab</p>')
  })
  it('a list item joined to the paragraph before it leaves its label', () => {
    expect(joinDrawnParagraphs(root('<p>ab</p>'), root(`<p>${LABEL}cd</p>`))).toBe('<p>abcd</p>')
  })
  it('runs that carry their lines beside a paragraph with a line of its own: all carry theirs', () => {
    const mixed = '<p style="line-height:0;"><span style="line-height:1.2;font-size:20pt;">ab</span></p>'
    const one = root(joinDrawnParagraphs(root(mixed), root('<p style="line-height:1.3;">cd<a href="#x">ef</a> </p>'))!)
    expect([...one.querySelectorAll<HTMLElement>('p, span')].map((run) => [run.textContent, run.style.lineHeight])).toEqual([['abcdef ', '0'], ['ab', '1.2'], ['cd', '1.3'], ['ef', '1.3']])
    const other = root(joinDrawnParagraphs(root('<p>cd</p>'), root(mixed))!)
    expect([...other.querySelectorAll<HTMLElement>('p, span')].map((run) => [run.textContent, run.style.lineHeight])).toEqual([['cdab', '0'], ['cd', '1.15'], ['ab', '1.2']])
  })
  it('a letter typed over them has the look of the first one deleted, and the file is asked how it is drawn', () => {
    const typed = (first: string, from: number, last = '<p>cd</p>', to = 1) => cutDrawnParagraphs(root(first), from, root(last), to, 'x')
    expect(typed('<p>a<b>bc</b></p>', 2)).toBe('<p data-enter-read="always">a<b>b</b><b>x</b>d</p>')
    // from the end of the first: the next one's first character
    expect(typed('<p>ab</p>', 2, '<p><span style="color:red">c</span>d</p>', 1)).toBe('<p data-enter-read="always">ab<span style="color:red">x</span>d</p>')
    expect(typed('<p>ab<br>cd</p>', 3)).toBe('<p data-enter-read="always">ab<br>xd</p>')
    expect(typed('<p><span style="color:red">ab</span></p>', 0)).toBe('<p data-enter-read="always"><span style="color:red">x</span>d</p>')
  })
  it('not where that is no run\'s own look: a link\'s, a field\'s, a paragraph between them', () => {
    for (const [first, from] of [['<p><a href="#x">ab</a></p>', 0], ['<p><span class="range-field">ab</span></p>', 1]] as const)
      expect(cutDrawnParagraphs(root(first), from, root('<p>cd</p>'), 1, 'x')).toBeNull()
    expect(cutDrawnParagraphs(root('<p>ab</p>'), 2, root('<p>cd</p>'), 1, 'x', false)).toBeNull()
  })
})
describe('things with a place and no text', () => {
  const PICTURE = '<img src="" alt="" data-place>', SYMBOL = '<span style="font-family:x" data-place>\u263a</span>', NOTHING = '<fdv-place></fdv-place>'
  const CONTROL = '<fdv-place><span>in</span> it</fdv-place>', NOTE = '<span style="x:y"><sup class="note-reference" data-note-kind="footnote" contenteditable="false" data-place>1</sup></span>'
  const FLOAT = '<span class="word-shape" contenteditable="false">f</span>'
  const made = (html: string) => {
    const block = document.createElement('div')
    block.innerHTML = html
    document.body.replaceChildren(block)
    return block
  }
  const standsAt = (block: HTMLElement) => {
    const { anchorNode, anchorOffset } = window.getSelection()!
    return { offset: domOffset(block, anchorNode!, anchorOffset), ...placesBefore(block, anchorNode!, anchorOffset) }
  }

  it('counts none of what they show as text', () => {
    expect(domText(made(`<p>a${PICTURE}${SYMBOL}b${CONTROL}${NOTE}c</p>`))).toBe('abc')
    // a field is a character, whatever it is marked with
    expect(domText(made('<p>a<span class="field-object" contenteditable="false" data-place>7</span></p>'))).toBe('a\uFFFC')
    expect(domText(made('<p>a<span class="tab-space" contenteditable="false" data-place></span></p>'))).toBe('a')
  })

  it('puts a caret behind each and reads it back, at a paragraph\'s start and end, in a cell and with nothing else', () => {
    for (const html of [`<p>a${PICTURE}${SYMBOL}${CONTROL}${NOTE}b</p>`, `<p>${PICTURE}${SYMBOL}${NOTE}${CONTROL}b</p>`, `<p>ab${CONTROL}${NOTE}${SYMBOL}${PICTURE}</p>`, `<p><span>${PICTURE}</span>${NOTE}${SYMBOL}${CONTROL}</p>`,
      `<table><tr><td><p>a</p></td><td><p>${PICTURE}${CONTROL}</p><p>${NOTE}${SYMBOL}x</p></td></tr></table>`]) {
      const block = made(html), text = domText(block)
      let stood = 0
      for (let offset = 0; offset <= text.length; offset++) for (let places = 0; places <= placesAt(block, offset); places++) {
        expect(placeCaret(block, offset, places)).toBe(places)
        expect(standsAt(block)).toEqual({ offset, ...(placesAt(block, offset) && { places }) })
        if (places > 0) stood++
      }
      expect(stood).toBe(4)
    }
  })

  it('a place in what one shows: before its first letter, inside, behind its last', () => {
    const block = made(`<p>a${PICTURE}${CONTROL}b</p>`), control = block.querySelector('fdv-place')!
    const [first, last] = [control.firstChild!.firstChild!, control.lastChild!]
    expect([placesBefore(block, first, 0), placesBefore(block, first, 1), placesBefore(block, last, 0), placesBefore(block, last, 3), placesBefore(block, control, 0), placesBefore(block, control, 2)]).toEqual([
      { places: 1 }, { places: 2, within: 1 }, { places: 2, within: 2 }, { places: 2 }, { places: 1 }, { places: 2 }])
    expect(afterEmptyDrawnPart(block, first, 1)).toBe(true)
  })

  it('one that shows nothing makes no second place', () => {
    const block = made(`<p>a${NOTHING}b${PICTURE}${NOTHING}c</p>`)
    expect([placeCaret(block, 1, 1), placeCaret(block, 2, 2)]).toEqual([0, 1])
    expect(standsAt(block)).toEqual({ offset: 2, places: 1 })
    expect(placesBefore(block, block.firstChild!.childNodes[2]!, 0).places).toBe(0)
  })

  it('a step goes over one at a time, never to a place that looks as the one it left', () => {
    const block = made(`<p>${PICTURE}a${NOTHING}${PICTURE}${SYMBOL}b${NOTHING}c</p>`)
    const steps = (offset: number) => [0, 1, 2, 3].slice(0, placesAt(block, offset) + 1).map((places) => [stepOverThing(block, offset, places, false), stepOverThing(block, offset, places, true)])
    expect(steps(0)).toEqual([[null, 1], [0, null]])
    expect(steps(1)).toEqual([[null, 2], [0, 2], [0, 3], [2, null]])
    expect(stepOverThing(block, 2, 0, true)).toBeNull()
    expect(stepOverThing(made('<p>ab</p>'), 1, 0, true)).toBeNull()
  })

  it('a hidden run in one shows nothing, and a delete goes over what shows nothing to what the user sees', () => {
    const HIDDEN = '<fdv-place><span style="display:none;color:red">in</span></fdv-place>', HIDDEN_PICTURE = `<span style="color:red;display:none">${PICTURE}</span>`
    const block = made(`<p>a${HIDDEN}${HIDDEN_PICTURE}b${NOTHING}${PICTURE}${NOTHING}<fdv-place kept>in</fdv-place>c</p>`)
    expect(thingsInText(block)).toEqual([[1, false, false], [1, false, false], [2, false, false], [2, true, false], [2, false, false], [2, true, true]].map(([offset, isSeen, isKept]) => ({ offset, isSeen, isKept })))
    const beside = (offset: number, places: number) => [false, true].map((forward) => { const { places: at, isThing } = deletedBeside(block, offset, places, forward); return isThing ? at : `letter ${at}` })
    expect([beside(1, 0), beside(1, 2), beside(2, 0), beside(2, 2), beside(2, 3), beside(2, 4)]).toEqual([
      ['letter 0', 'letter 2'], ['letter 0', 'letter 2'], ['letter 0', 1], [2, 3], [2, 3], [4, 'letter 4']])
  })

  it("the letters read for the caret's side are its own cell paragraph's, however long the table", () => {
    const read = (cells: number) => {
      const block = made(`<table>${`<tr><td><p>ab${PICTURE}cd</p></td></tr>`.repeat(cells)}</table>`), own = block.querySelectorAll('p')[2]!.lastChild!, text = domText(block), at = 12
      const data = Object.getOwnPropertyDescriptor(CharacterData.prototype, 'data')!
      let count = 0
      const counted = (what: () => unknown, expected: unknown) => { count = 0; expect(what()).toEqual(expected); return count }
      Object.defineProperty(CharacterData.prototype, 'data', { configurable: true, get() { count++; return data.get!.call(this) } })
      try {
        return [
          counted(() => placesBefore(block, own, 0), { places: 1 }), counted(() => placesAt(block, at, text), 1), counted(() => placesBehindAll(block, at, text), 1),
          counted(() => stepOverThing(block, at, 0, true, text), 1), counted(() => thingsNear(block, text, at, () => (offset) => offset).map(({ offset }) => offset), [7, 12, 17]),
          // (a place past the thing: none is stepped over, nothing before the cell is read)
          counted(() => placeOverThing(block, own, 1, true), null),
        ]
      } finally { Object.defineProperty(CharacterData.prototype, 'data', data) }
    }
    expect(read(400)).toEqual(read(4))
  })

  it('what changed since the drawing is worked out once a paragraph, however many things it holds', () => {
    const block = made(`<p>${`ab${PICTURE}`.repeat(50)}</p>`), text = `x${domText(block)}`
    const moved = vi.fn(() => (offset: number) => offset + 1)
    expect(thingsNear(block, text, 9, moved)).toHaveLength(50)
    expect(moved).toHaveBeenCalledTimes(1)
    expect([stepOverThing(block, 9, 0, true, text, moved), placesBehindAll(block, 9, text, moved)]).toEqual([1, 1])
    expect(moved).toHaveBeenCalledTimes(3)
  })

  it('of a table, the paragraph an offset is in, in drawn order: what only a page adds and a box holds is none of it', () => {
    const block = made(`<table class="paged-repeated-header" contenteditable="false"><tr><td><p>h${SYMBOL}</p></td></tr></table><table><tr><td><p>a${PICTURE}</p><p></p></td><td><p>${PICTURE}b<span class="word-shape" contenteditable="false"></span></p>`
      + `<table><tr><td><p>c${SYMBOL}${PICTURE}d</p></td></tr></table></td></tr></table>`)
    // (a paragraph in a paragraph: a parser would end the outer one)
    block.querySelector('.word-shape')!.append(Object.assign(document.createElement('p'), { textContent: 'in' }))
    const text = domText(block)
    expect(text).toBe('a\r\x07b\x07cd')
    expect([...Array(text.length + 1).keys()].map((offset) => placesAt(block, offset, text))).toEqual([0, 1, 0, 1, 0, 0, 2, 0])
    expect([...Array(text.length + 1).keys()].map((offset) => placesAt(block, offset))).toEqual([0, 1, 0, 1, 0, 0, 2, 0])
    // the things of a cell typed in and not drawn yet stand with their letters
    expect(thingsNear(block, 'a\r\x07xxb\x07cd', 4, (drawn, now) => (offset) => offset + now.length - drawn.length).map(({ offset }) => offset)).toEqual([5, 8, 8])
  })

  it('a box, a line or a break is seen with nothing in it; what only holds the text is not', () => {
    const seen = (html: string) => thingsInText(made(`<p>a${html}b</p>`)).map(({ isSeen }) => isSeen)
    for (const inside of ['<span class="text-box" style="border:1px solid" contenteditable="false"><p></p></span>', '<span class="word-shape"></span>', '<span class="page-break"></span>', '<span class="column-break"></span>', '<sup></sup>', '<i></i>', '<svg><text>x</text></svg>'])
      expect([inside, seen(`<fdv-place>${inside}</fdv-place>`), seen(`<fdv-place kept><span style="color:red">${inside}</span></fdv-place>`)]).toEqual([inside, [true], [true]])
    for (const inside of ['', '<span style="color:red"></span>', '<a href="x"></a>', '<span class="bookmark"></span>', '<span class="paged-cut-hidden"></span>', '<span style="display:none"><span class="page-break"></span></span>'])
      expect([inside, seen(`<fdv-place>${inside}</fdv-place>`)]).toEqual([inside, [false]])
    const box = made('<p>a<fdv-place><span class="text-box" contenteditable="false"><p></p></span></fdv-place>b</p>')
    expect([false, true].map((forward) => deletedBeside(box, 1, forward ? 0 : 1, forward).isThing)).toEqual([true, true])
    placeCaret(box, 1, 1)
    expect(standsAt(box)).toEqual({ offset: 1, places: 1 })
    placeCaret(box, 1, 0)
    expect(standsAt(box)).toEqual({ offset: 1, places: 0 })
  })

  it('a floating picture has no place: the caret goes before it, but stays behind one that has', () => {
    const block = made(`<p>a${PICTURE}${FLOAT}b</p>`)
    placeCaret(block, 1, 1)
    expect(standsAt(block).places).toBe(1)
    expect(positionBeforeEmptyDrawnPart(block, block.firstChild!, 3)).toEqual({ node: block.firstChild, offset: 2 })
    expect(positionBeforeEmptyDrawnPart(block, block.firstChild!, 2)).toBeNull()
  })

  it('splits and cuts on the told side', () => {
    const halves = (offset: number, places: number) => splitDrawnParagraph(made(`<p>${PICTURE}a${PICTURE}${SYMBOL}</p>`), offset, places)!.map((html) => html.replace(/<img[^>]*>/g, 'P').replace(/<span[^>]*>\u263a<\/span>/g, 'S').replace(/<[^>]*>/g, ''))
    expect([halves(0, 0), halves(0, 1), halves(1, 0), halves(1, 1), halves(1, 2)]).toEqual([['', 'PaPS'], ['P', 'aPS'], ['Pa', 'PS'], ['PaP', 'S'], ['PaPS', '']])
    const cut = (startPlaces: number, endPlaces: number) => {
      const first = made(`<p>a${PICTURE}${SYMBOL}b</p>`), last = first.cloneNode(true) as HTMLElement
      return cutDrawnParagraphs(first, 1, last, 1, '', true, startPlaces, endPlaces)!.replace(/<img[^>]*>/g, 'P').replace(/<span[^>]*>\u263a<\/span>/g, 'S').replace(/<[^>]*>/g, '')
    }
    expect([cut(0, 0), cut(1, 1), cut(0, 2), cut(2, 0)]).toEqual(['aPSb', 'aPSb', 'ab', 'aPSPSb'])
  })
})

it('a picture last in a cell: both sides of it told', () => {
  const root = document.createElement('div')
  root.innerHTML = '<table><tbody><tr><td><p>תא</p></td><td><p>בג<img alt="" data-place></p></td></tr></tbody></table>'
  document.body.append(root)
  const paragraph = root.querySelectorAll('p')[1]!
  expect([domOffset(paragraph, paragraph, 2), domOffset(root, paragraph, 2), placesBefore(root, paragraph, 1).places, placesBefore(root, paragraph, 2).places]).toEqual([2, 5, 0, 1])
  root.remove()
})

describe('a word composed beside what has a place and no letter', () => {
  const at = (root: Element, node: Node, offset: number) => { root.ownerDocument.getSelection()!.collapse(node, offset); return root.ownerDocument.getSelection()!.getRangeAt(0) }
  const drawn = (html: string) => { const root = document.createElement('div'); root.innerHTML = html; document.body.replaceChildren(root); return root.firstElementChild! }
  it('gets a text of its own on the caret\'s side, which goes when the word ends', () => {
    const p = drawn('<p><img data-place>ab<img data-place></p>'), html = p.outerHTML
    for (const [node, offset, index] of [[p, 0, 0], [p, 1, 1], [p, 2, 2], [p, 3, 3], [p.childNodes[1]!, 0, 1], [p.childNodes[1]!, 2, 2]] as const) {
      const letGo = heldForWord(p, at(p, node, offset))!
      const text = p.childNodes[index] as Text
      expect([text.data, document.getSelection()!.anchorNode === text, document.getSelection()!.anchorOffset]).toEqual(['\u200B', true, 1])
      letGo()
      expect(p.outerHTML).toBe(html)
    }
    const letGo = heldForWord(p, at(p, p, 3))!
    ;(p.lastChild as Text).appendData('word')
    letGo()
    expect(p.lastChild!.textContent).toBe('word')
  })
  it('none beside letters alone', () => {
    const p = drawn('<p>ab<img data-place></p>')
    expect(heldForWord(p, at(p, p.firstChild!, 1))).toBeNull()
    expect(p.childNodes).toHaveLength(2)
  })
})
