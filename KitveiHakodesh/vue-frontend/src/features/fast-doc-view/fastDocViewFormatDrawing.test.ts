// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { drawOwnLines, drawRunFormat, drawWithoutLook, isSameDrawing } from './fastDocViewFormatDrawing'

// each as FastDocView draws it (format-drawing-scenario.mjs holds random ones against it)
const LABEL = (style: string) => `<span class="list-marker" style="${style}"><span>1.</span></span>`

it.each([
  ['spaces cut off after the last letter set no line', '<p>ab  </p>', 0, 2, { bold: true }, '<p><span style="font-weight:bold;">ab</span><span style="line-height:0;">  </span></p>'],
  ['no line under the spaces that end the paragraph', '<p>ab </p>', 0, 3, { underline: true }, '<p><span style="text-decoration:underline;">ab</span> </p>'],
  ['a break has no line under it', '<p>a<br>b</p>', 0, 3, { underline: true }, '<p><span style="text-decoration:underline;">a</span><br><span style="text-decoration:underline;">b</span></p>'],
  ['a run of several sizes keeps its line, before its look', '<p style="line-height:0;"><span style="line-height:1.15;">a b</span><span style="line-height:1.15;font-size:20pt;">c</span></p>', 1, 2, { bold: true },
    '<p style="line-height:0;"><span style="line-height:1.15;">a</span><span style="font-weight:bold;"> </span><span style="line-height:1.15;">b</span><span style="line-height:1.15;font-size:20pt;">c</span></p>'],
  ['the only other size raised: the paragraph has the line again', '<p style="line-height:0;"><span style="line-height:1.725;">a</span><span style="line-height:1.725;font-size:20pt;">c</span></p>', 1, 2, { vertAlign: 'superscript' }, '<p style="line-height:1.725;">a<span style="vertical-align:super;font-size:smaller;line-height:0;" data-own-size="20">c</span></p>'],
  ['not where the line is the single one: written or not is not told', '<p style="line-height:0;"><span style="line-height:1.15;">a</span><span style="line-height:1.15;font-size:20pt;">c</span></p>', 1, 2, { vertAlign: 'superscript' }, null],
  ['another face raised, the other size stays', '<p style="line-height:0;"><span style="line-height:0.984;font-family:David;">a</span><span style="line-height:1.15;font-size:20pt;">c</span></p>', 0, 1, { vertAlign: 'superscript' }, '<p style="line-height:0;"><span style="vertical-align:super;font-size:smaller;line-height:0;font-family:David;">a</span><span style="line-height:1.15;font-size:20pt;">c</span></p>'],
  ['a link stays in its run', '<p>a<a href="#x">bc</a></p>', 0, 2, { italic: true }, '<p><span style="font-style:italic;">a</span><span style="font-style:italic;"><a href="#x">b</a></span><a href="#x">c</a></p>'],
  ['a list\'s label with the whole paragraph', `<p>${LABEL('min-width:18pt;')}ab</p>`, 0, 2, { bold: true }, `<p>${LABEL('font-weight:bold;min-width:18pt;')}<span style="font-weight:bold;">ab</span></p>`],
  ['not with a part of it', `<p>${LABEL('min-width:18pt;')}ab</p>`, 0, 1, { bold: true }, `<p>${LABEL('min-width:18pt;')}<span style="font-weight:bold;">a</span>b</p>`],
  ['one strike in place of two', '<p><span style="text-decoration:line-through;text-decoration-style:double;">a</span></p>', 0, 1, { strike: true }, '<p><span style="text-decoration:line-through;">a</span></p>'],
  ['a raise taken away', '<p><span style="vertical-align:super;font-size:smaller;line-height:0;">a</span></p>', 0, 1, { vertAlign: 'baseline' }, '<p>a</p>'],
  ['a raise taken away among sizes: its own size, and its line', '<p style="line-height:0;"><span style="line-height:1.15;">a</span><span style="line-height:1.15;font-size:20pt;">c</span><span style="vertical-align:super;font-size:smaller;line-height:0;" data-own-size="16">b</span></p>', 2, 3, { vertAlign: 'baseline' }, '<p style="line-height:0;"><span style="line-height:1.15;">a</span><span style="line-height:1.15;font-size:20pt;">c</span><span style="line-height:1.15;font-size:16pt;">b</span></p>'],
  ['a raise taken away that leaves runs of two sizes: each its line', '<p style="line-height:1.725;">a<span style="vertical-align:super;font-size:smaller;line-height:0;" data-own-size="20">b</span></p>', 1, 2, { vertAlign: 'baseline' }, '<p style="line-height:0;"><span style="line-height:1.725;">a</span><span style="line-height:1.725;font-size:20pt;">b</span></p>'],
  ['a clear takes the look, and the paragraph has the line again', '<p style="line-height:0;"><span style="line-height:1.725;">a</span><span style="line-height:1.725;font-size:20pt;font-weight:bold;"><span style="text-decoration:underline;">b</span></span></p>', 1, 2, { clearFormat: true }, '<p style="line-height:1.725;">ab</p>'],
  ['a clear leaves the look of a character style', '<p>a<span style="font-weight:bold;color:red;" data-cleared="color:red;">b</span></p>', 1, 2, { clearFormat: true }, '<p>a<span style="color:red;" data-cleared="">b</span></p>'],
  ['a format beside a style tells what a clear leaves', '<p><span style="color:red;" data-cleared="">b</span></p>', 0, 1, { bold: true }, '<p><span style="font-weight:bold;color:red;" data-cleared="color:red;">b</span></p>'],
  ['a clear keeps the direction of the letters', '<p><span style="font-weight:bold;unicode-bidi:embed;direction:rtl;">b</span></p>', 0, 1, { clearFormat: true }, '<p><span style="unicode-bidi:embed;direction:rtl;">b</span></p>'],
  ['a clear in a style that has a line under it: how it is drawn is not told', '<p><span style="font-weight:bold;" data-cleared="text-decoration:underline;">b</span></p>', 0, 1, { clearFormat: true }, null],
  ['a size under a raise is told on', '<p style="line-height:0;"><span style="line-height:1.725;">a</span><span style="line-height:1.725;font-size:20pt;color:red;">b</span></p>', 1, 2, { vertAlign: 'superscript' }, '<p style="line-height:1.725;">a<span style="vertical-align:super;font-size:smaller;line-height:0;color:red;" data-own-size="20">b</span></p>'],
  ['a label whose level is bold too: the mark\'s alone goes', '<p><span class="list-marker" style="font-weight:bold;font-weight:bold;min-width:18pt;" data-level-css="1">1.</span>ab</p>', 0, 2, { bold: false }, '<p><span class="list-marker" style="font-weight:bold;min-width:18pt;" data-level-css="1">1.</span>ab</p>'],
  ['a size: each run its line from now on', '<p style="line-height:1.725;font-size:11pt;">abc</p>', 1, 2, { fontSizeHalfPoints: 40 }, '<p style="font-size:11pt;line-height:0;"><span style="line-height:1.725;">a</span><span style="line-height:1.725;font-size:20pt;">b</span><span style="line-height:1.725;">c</span></p>'],
  ['grown from the size each run has', '<p style="line-height:0;font-size:11pt;"><span style="line-height:1.725;">a</span><span style="line-height:1.725;font-size:20pt;color:red;">b</span></p>', 0, 2, { growSteps: 1, growBaseHalfPoints: 22 }, '<p style="line-height:0;font-size:11pt;"><span style="line-height:1.725;font-size:13pt;">a</span><span style="line-height:1.725;font-size:22pt;color:red;">b</span></p>'],
  ['a raised run\'s own size, under the raise', '<p style="font-size:11pt;">a<span style="vertical-align:super;font-size:smaller;line-height:0;">b</span></p>', 1, 2, { fontSizeHalfPoints: 27 }, '<p style="font-size:11pt;">a<span style="vertical-align:super;font-size:smaller;line-height:0;" data-own-size="13.5">b</span></p>'],
  ['a size where the paragraph\'s is not told', '<p>ab</p>', 0, 1, { growSteps: 1, growBaseHalfPoints: 22 }, null],
  ['spaces alone set no line', '<p style="line-height:1.725;font-size:11pt;">a b</p>', 1, 2, { fontSizeHalfPoints: 40 }, '<p style="line-height:1.725;font-size:11pt;">a<span style="font-size:20pt;"> </span>b</p>'],
  ['a colour before the highlight', '<p><span style="background-color:light-dark(#ffff00,#2f2500);">a</span></p>', 0, 1, { color: 'c00000' }, '<p><span style="color:light-dark(#C00000,#ff704c);background-color:light-dark(#ffff00,#2f2500);">a</span></p>'],
  ['the automatic colour where the paragraph has another', '<p style="color:red;">ab</p>', 0, 1, { color: 'auto' }, '<p style="color:red;"><span style="color:inherit;">a</span>b</p>'],
  ['a highlight taken off', '<p><span style="background-color:light-dark(#ffff00,#2f2500);">a</span></p>', 0, 1, { highlight: 'none' }, '<p>a</p>'],
  ['a shading is no highlight', '<p><span style="background-color:light-dark(#FDE9D9,#362618);">a</span></p>', 0, 1, { highlight: 'none' }, '<p><span style="background-color:light-dark(#FDE9D9,#362618);">a</span></p>'],
] as const)('%s', (_, html, from, to, format, drawn) => { expect(drawRunFormat(html, from, to, format)).toBe(drawn) })

it('a label takes the look of a range that goes on, not of one that only ends there', () => {
  const html = `<p>${LABEL('min-width:18pt;')}ab</p>`
  expect(drawRunFormat(html, 1, 2, { bold: true }, { goesOn: true })).toContain(LABEL('font-weight:bold;min-width:18pt;'))
  expect(drawRunFormat(html, 0, 2, { bold: true }, { comesFrom: true })).toContain(LABEL('min-width:18pt;'))
})

it('a line height that differs by less than shows is the same drawing', () => {
  const runs = (line: string) => `<p style="line-height:0;"><span style="line-height:${line};">a</span></p>`
  expect(isSameDrawing(runs('1.15'), runs('1.1499'))).toBe(true)
  expect(isSameDrawing(runs('1.15'), runs('1.221'))).toBe(false)
  expect(isSameDrawing('<p style="line-height:1.1499;">a</p>', '<p>a</p>')).toBe(true)
  // spaces in the letters' look, a run of their own or not
  const cut = '<p><span style="font-style:italic;">a</span><span style="line-height:0;font-style:italic;"> </span></p>'
  expect(isSameDrawing(cut, '<p><span style="font-style:italic;">a </span></p>')).toBe(true)
  expect(isSameDrawing(cut, '<p><span style="font-style:italic;">a</span><span style="font-size:20pt;font-style:italic;"> </span></p>')).toBe(false)
  // a tab keeps its line after a run of spaces, as it does within one
  expect(isSameDrawing('<p style="line-height:0;"><span style="line-height:1.1499;font-style:italic;">a \t</span></p>',
    '<p style="line-height:0;"><span style="line-height:1.1499;font-style:italic;">a</span><span style="font-style:italic;"> </span><span style="line-height:1.1499;font-style:italic;">\t</span></p>')).toBe(true)
})

const SIZES = '<p style="line-height:0;"><span style="line-height:1.15;">ab</span><span style="line-height:1.15;font-size:20pt;">CD</span><span style="line-height:1.15;">ef</span></p>'
it('a delete of all of a look: the run goes, and with one size left the paragraph has the line', () => {
  expect(drawWithoutLook(SIZES, 2, 4)).toBe('<p>abef</p>')
  expect(drawWithoutLook(SIZES, 1, 5)).toBe('<p>af</p>')
  expect(drawWithoutLook('<p>ab<span style="font-weight:bold;">c</span></p>', 2, 3)).toBe('<p>ab</p>')
  // a look that keeps text: the browser's own drawing is right; nothing left: only the file tells the mark's look; a field: not known here
  expect(drawWithoutLook(SIZES, 2, 3)).toBeNull()
  expect(drawWithoutLook(SIZES, 0, 6)).toBeNull()
  expect(drawWithoutLook('<p>ab<span class="field">c</span></p>', 2, 3)).toBeNull()
})
it('a part of a paragraph of several sizes that has one: its lines are its own', () => {
  expect(drawOwnLines('<p style="line-height:0;"><span style="line-height:1.15;">ab</span></p>', [SIZES])).toBe('<p>ab</p>')
  expect(drawOwnLines('<p style="line-height:0;"><span style="line-height:1.15;font-size:20pt;">CD</span></p>', [SIZES])).toBe('<p style="line-height:0;"><span style="line-height:1.15;font-size:20pt;">CD</span></p>')
})
