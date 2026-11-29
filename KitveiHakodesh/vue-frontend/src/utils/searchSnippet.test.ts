// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { snippetFromMarkedHtml } from './searchSnippet'
import { highlightSearchMatches } from './searchMatchHighlight'

describe('snippetFromMarkedHtml', () => {
  it('cuts the text at the nth marked match', () => {
    const marked = highlightSearchMatches('<b>alpha</b> beta gamma beta delta', 'beta')
    expect(snippetFromMarkedHtml(marked, 1)).toEqual({ before: 'alpha beta gamma ', match: 'beta', after: ' delta' })
  })
  it('is null when there is no such match', () => {
    expect(snippetFromMarkedHtml(highlightSearchMatches('one two', 'two'), 3)).toBeNull()
  })
})
