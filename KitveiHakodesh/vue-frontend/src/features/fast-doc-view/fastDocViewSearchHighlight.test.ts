import { describe, expect, it } from 'vitest'
import { highlightFastDocViewSearchMatches } from './fastDocViewSearchHighlight'

// The library's ruby markup (FastDocView WordFieldRuby.ToHtml / the .docx renderer): base first, guide in rt
const plain = 'case ruby: <ruby>base<rt style="font-size:5pt;">gd</rt></ruby> tail'
const comma = 'before <ruby><span class="ruby-guide-rest" style="font-size:10pt;">3</span>,base<rt style="font-size:10pt;">g</rt></ruby> after'
const head = (n: number) => `<mark class="search-match" data-search-part="${n}">`
const part = (n: number) => `<mark class="search-match-continued" data-search-part="${n}">`

describe('highlightFastDocViewSearchMatches', () => {
  it('numbers the marks of a block without ruby in page order', () => {
    expect(highlightFastDocViewSearchMatches('a <b>x</b> b x', 'x')).toBe(`a <b>${head(0)}x</mark></b> b ${head(1)}x</mark>`)
  })

  it('splits a match over two runs instead of letting the parser cut it at the first end tag', () => {
    expect(highlightFastDocViewSearchMatches('<span>ab</span><span>cd</span>', 'bc')).toBe(`<span>a${head(0)}b</mark></span><span>${part(0)}c</mark>d</span>`)
  })

  it('marks a match across guide and base, read guide first (Word\'s Find)', () => {
    expect(highlightFastDocViewSearchMatches(plain, 'gdbase'))
      .toBe(`case ruby: <ruby>${part(0)}base</mark><rt style="font-size:5pt;">${head(0)}gd</mark></rt></ruby> tail`)
  })

  it('does not match base then guide', () => {
    expect(highlightFastDocViewSearchMatches(plain, 'basegd')).toBe(plain)
  })

  it('carries a match out of the ruby without crossing its tags', () => {
    expect(highlightFastDocViewSearchMatches(plain, 'base tail'))
      .toBe(`case ruby: <ruby>${head(0)}base</mark><rt style="font-size:5pt;">gd</rt></ruby>${part(0)} tail</mark>`)
    expect(highlightFastDocViewSearchMatches(plain, ': gd'))
      .toBe(`case ruby${head(0)}: </mark><ruby>base<rt style="font-size:5pt;">${part(0)}gd</mark></rt></ruby> tail`)
  })

  it('reads a comma guide as written (head, comma, rest) and not its base', () => {
    expect(highlightFastDocViewSearchMatches(comma, 'g,3 after'))
      .toBe(`before <ruby><span class="ruby-guide-rest" style="font-size:10pt;">${part(0)}3</mark></span>,base<rt style="font-size:10pt;">${head(0)}g</mark></rt></ruby>${part(0)} after</mark>`)
    expect(highlightFastDocViewSearchMatches(comma, 'base')).toBe(comma)
    expect(highlightFastDocViewSearchMatches(comma, '3,base')).toBe(comma)
  })

  it('numbers first marks in reading order', () => {
    const html = highlightFastDocViewSearchMatches('<ruby>ab<rt>a</rt></ruby>', 'a')
    expect(html).toBe(`<ruby>${head(1)}a</mark>b<rt>${head(0)}a</mark></rt></ruby>`)
  })

  it('marks web archive ::before / ::after text, which the library draws as real spans', () => {
    // FastDocView MarkupBlockRenderer.GeneratedBox: <span data-wa-gb="rule ids">string</span> first in its element
    const block = '<p><span data-wa-gb="3">Zebra </span>Paragraph 1<span data-wa-ga="4"> [A]</span></p>'
    expect(highlightFastDocViewSearchMatches(block, 'zebra para'))
      .toBe(`<p><span data-wa-gb="3">${head(0)}Zebra </mark></span>${part(0)}Para</mark>graph 1<span data-wa-ga="4"> [A]</span></p>`)
    expect(highlightFastDocViewSearchMatches(block, '1 [a]'))
      .toBe(`<p><span data-wa-gb="3">Zebra </span>Paragraph ${head(0)}1</mark><span data-wa-ga="4">${part(0)} [A]</mark></span></p>`)
  })

  it('leaves visibility:hidden text unmarked (data-wa-visibility, inherited), a visible child inside still marked', () => {
    const block = '<p>key <span style="visibility:hidden;" data-wa-visibility="hidden">key <b>key</b> '
      + '<span data-wa-visibility="visible">key</span><br>key</span> key</p>'
    expect(highlightFastDocViewSearchMatches(block, 'key'))
      .toBe(`<p>${head(0)}key</mark> <span style="visibility:hidden;" data-wa-visibility="hidden">key <b>key</b> `
        + `<span data-wa-visibility="visible">${head(1)}key</mark></span><br>key</span> ${head(2)}key</mark></p>`)
    // a match runs across the unshown text, as the library's search reads past it
    expect(highlightFastDocViewSearchMatches('<p>a<span data-wa-visibility="hidden">zz</span>b</p>', 'ab'))
      .toBe(`<p>${head(0)}a</mark><span data-wa-visibility="hidden">zz</span>${part(0)}b</mark></p>`)
  })

  it('leaves text the page does not show unmarked (data-wa-hidden), numbering the shown matches from 0', () => {
    // a display:none element before a shown match: the library does not count it, so the shown one is mark 0
    const block = '<div><div style="display:none;" data-wa-hidden>key <div>key</div></div>after key</div>'
    expect(highlightFastDocViewSearchMatches(block, 'key'))
      .toBe(`<div><div style="display:none;" data-wa-hidden>key <div>key</div></div>after ${head(0)}key</mark></div>`)
    // a ::before box made visibility:hidden: drawn, not shown, not marked; a match runs past it as the search reads past it
    const invisible = '<p>ab<span data-wa-gb="5" data-wa-hidden>zz</span>c</p>'
    expect(highlightFastDocViewSearchMatches(invisible, 'zz')).toBe(invisible)
    expect(highlightFastDocViewSearchMatches(invisible, 'bc'))
      .toBe(`<p>a${head(0)}b</mark><span data-wa-gb="5" data-wa-hidden>zz</span>${part(0)}c</mark></p>`)
  })
})
