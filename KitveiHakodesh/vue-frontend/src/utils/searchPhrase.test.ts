// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import cases from './searchPhrase.cases.json'
import { highlightSearchPhrase } from './searchMatchHighlight'
import { hasSearchOperators } from './searchLanguage'
import { searchPhrasePattern, searchPhraseWords } from './searchPhrase'
import { highlightFastDocViewSearchMatches } from '@/features/fast-doc-view/fastDocViewSearchHighlight'
import { snippetFromMarkedHtml } from './searchSnippet'

describe('highlightSearchPhrase (the same cases as the service: --line-phrase-selftest)', () => {
  for (const { name, query, html, count } of cases) {
    it(name, () => {
      const body = new DOMParser().parseFromString(highlightSearchPhrase(html, query), 'text/html').body
      expect(body.querySelectorAll('mark.search-match').length).toBe(count)
      expect(body.textContent).toBe(new DOMParser().parseFromString(html, 'text/html').body.textContent)
    })
  }
  it('marks the whole phrase across a tag, as one match', () => {
    const marked = highlightSearchPhrase('כי <b>אמר</b> רב כהנא', 'אמר רב')
    expect(snippetFromMarkedHtml(marked, 0)).toEqual({ before: 'כי ', match: 'אמר רב', after: ' כהנא' })
  })
})

describe('highlightFastDocViewSearchMatches with phrase (the same cases; a phrase stays within its line)', () => {
  for (const { name, query, html, count } of cases) {
    it(name, () => {
      const crossesLine = /<br>|<\/p><p>/.test(html)
      const body = new DOMParser().parseFromString(highlightFastDocViewSearchMatches(html, query, null, { phrase: true }), 'text/html').body
      expect(body.querySelectorAll('mark.search-match').length).toBe(crossesLine ? 0 : count)
    })
  }
})

describe('searchPhrasePattern (the PDF reader marks with it; the same cases)', () => {
  for (const { name, query, html, count } of cases) {
    if (/[<&]/.test(html)) continue
    it(name, () => {
      const pattern = searchPhrasePattern(query)
      if (!pattern) expect(searchPhraseWords(query).length).toBe(1)
      else expect([...html.normalize('NFD').matchAll(pattern)].length).toBe(count)
    })
  }
  it('reads a phrase over a line end and signs literally', () => {
    expect([...'a (b) c.d\ne'.matchAll(searchPhrasePattern('(b) c.d e')!)].map((m) => m[0])).toEqual(['(b) c.d\ne'])
  })
})

it('finds the line breaks of a big table in one pass', () => {
  const html = '<table>' + '<tr><td>אמר</td><td>רב</td></tr>'.repeat(5000) + '</table>'
  const started = performance.now()
  highlightSearchPhrase(html, 'אמר רב')
  expect(performance.now() - started).toBeLessThan(2000)
})

describe('hasSearchOperators', () => {
  it('reads plain text, abbreviations and a closing question mark as they stand', () => {
    for (const text of ['אמר רב', 'אמר רש"י', 'מאי קאמר?', 'רש"י ורמב"ם']) expect(hasSearchOperators(text)).toBe(false)
  })
  it('reads operators and quoted phrases as the query language', () => {
    for (const text of ['אמר*', 'שלו?ם', '%אמר רב', 'אמר|רב', '"אמר רב"', 'כי "אמר רב"']) expect(hasSearchOperators(text)).toBe(true)
  })
})
