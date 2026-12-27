// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { drawRunFormat } from './fastDocViewFormatDrawing'

// each as FastDocView draws it (format-drawing-scenario.mjs holds random ones against it)
const LABEL = (style: string) => `<span class="list-marker" style="${style}"><span>1.</span></span>`

it.each([
  ['spaces cut off after the last letter set no line', '<p>ab  </p>', 0, 2, { bold: true }, '<p><span style="font-weight:bold;">ab</span><span style="line-height:0;">  </span></p>'],
  ['no line under the spaces that end the paragraph', '<p>ab </p>', 0, 3, { underline: true }, '<p><span style="text-decoration:underline;">ab</span> </p>'],
  ['a break has no line under it', '<p>a<br>b</p>', 0, 3, { underline: true }, '<p><span style="text-decoration:underline;">a</span><br><span style="text-decoration:underline;">b</span></p>'],
  ['a run of several sizes keeps its line, before its look', '<p style="line-height:0;"><span style="line-height:1.15;">a b</span><span style="line-height:1.15;font-size:20pt;">c</span></p>', 1, 2, { bold: true },
    '<p style="line-height:0;"><span style="line-height:1.15;">a</span><span style="font-weight:bold;"> </span><span style="line-height:1.15;">b</span><span style="line-height:1.15;font-size:20pt;">c</span></p>'],
  ['the only other size raised: how the paragraph\'s line is then, is not told', '<p style="line-height:0;"><span style="line-height:1.15;">a</span><span style="line-height:1.15;font-size:20pt;">c</span></p>', 1, 2, { vertAlign: 'superscript' }, null],
  ['a link stays in its run', '<p>a<a href="#x">bc</a></p>', 0, 2, { italic: true }, '<p><span style="font-style:italic;">a</span><span style="font-style:italic;"><a href="#x">b</a></span><a href="#x">c</a></p>'],
  ['a list\'s label with the whole paragraph', `<p>${LABEL('min-width:18pt;')}ab</p>`, 0, 2, { bold: true }, `<p>${LABEL('font-weight:bold;min-width:18pt;')}<span style="font-weight:bold;">ab</span></p>`],
  ['not with a part of it', `<p>${LABEL('min-width:18pt;')}ab</p>`, 0, 1, { bold: true }, `<p>${LABEL('min-width:18pt;')}<span style="font-weight:bold;">a</span>b</p>`],
  ['one strike in place of two', '<p><span style="text-decoration:line-through;text-decoration-style:double;">a</span></p>', 0, 1, { strike: true }, '<p><span style="text-decoration:line-through;">a</span></p>'],
  ['a raise taken away: the letters\' own size is not told', '<p><span style="vertical-align:super;font-size:smaller;line-height:0;">a</span></p>', 0, 1, { vertAlign: 'baseline' }, null],
] as const)('%s', (_, html, from, to, format, drawn) => { expect(drawRunFormat(html, from, to, format)).toBe(drawn) })

it('a label takes the look of a range that goes on, not of one that only ends there', () => {
  const html = `<p>${LABEL('min-width:18pt;')}ab</p>`
  expect(drawRunFormat(html, 1, 2, { bold: true }, { goesOn: true })).toContain(LABEL('font-weight:bold;min-width:18pt;'))
  expect(drawRunFormat(html, 0, 2, { bold: true }, { comesFrom: true })).toContain(LABEL('min-width:18pt;'))
})
