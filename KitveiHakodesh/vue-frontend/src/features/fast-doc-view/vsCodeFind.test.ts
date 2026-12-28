import { describe, expect, it } from 'vitest'
import { matchesIn, parseSearch, regexError, ReplacePattern, type VsCodeFindOptions } from './vsCodeFind'

const options = (query: string, more: Partial<VsCodeFindOptions> = {}): VsCodeFindOptions => ({ query, matchCase: false, wholeWord: false, isRegex: false, ...more })
const found = (query: string, text: string, more: Partial<VsCodeFindOptions> = {}) => {
  const search = parseSearch(options(query, more))
  return search ? matchesIn(search, text).map((match) => [match.start, match.length]) : null
}
const replaced = (query: string, text: string, replacement: string, more: Partial<VsCodeFindOptions> = {}, preserveCase = false) => {
  const search = parseSearch(options(query, more))!
  const pattern = more.isRegex ? ReplacePattern.parse(replacement) : ReplacePattern.fromStaticValue(replacement)
  let result = ''
  let last = 0
  for (const match of matchesIn(search, text, true)) {
    result += text.slice(last, match.start) + pattern.build(match.groups, preserveCase)
    last = match.start + match.length
  }
  return result + text.slice(last)
}

describe('VS Code find', () => {
  it('reads the query literally: signs, spaces and marks are text', () => {
    expect(found('a.b', 'axb a.b')).toEqual([[4, 3]])
    expect(found(' ', 'a b c')).toEqual([[1, 1], [3, 1]])
    expect(found('שלום', 'שָׁלוֹם שלום')).toEqual([[8, 4]])
    expect(found('', 'abc')).toBeNull()
  })
  it('matches case only when asked', () => {
    expect(found('AB', 'ab AB')).toEqual([[0, 2], [3, 2]])
    expect(found('AB', 'ab AB', { matchCase: true })).toEqual([[3, 2]])
  })
  it('bounds whole words as LibreOffice does: all but letters and digits part them', () => {
    expect(found('בית', 'בית הבית (בית) בית.', { wholeWord: true })).toEqual([[0, 3], [10, 3], [15, 3]])
    expect(found('בית', 'בית־ספר', { wholeWord: true })).toEqual([[0, 3]])
    expect(found('בית', 'ביתָ', { wholeWord: true })).toEqual([])      // a point goes with its letter
  })
  it('counts empty matches as VS Code does, and stops at the line end', () => {
    expect(found('^', 'abc', { isRegex: true })).toEqual([[0, 0]])
    expect(found('x*', 'ab', { isRegex: true })).toEqual([[0, 0], [1, 0], [2, 0]])
    expect(found('$', 'abc', { isRegex: true })).toEqual([[3, 0]])
    expect(found('^$', '', { isRegex: true })).toEqual([[0, 0]])
  })
  it('reads JavaScript\'s expressions, across lines with \\n', () => {
    expect(found('\\p{Script=Hebrew}+', 'ab גד', { isRegex: true })).toEqual([[3, 2]])
    expect(found('a\\nb', 'a\nb', { isRegex: true })).toEqual([[0, 3]])
    expect(parseSearch(options('\\W', { isRegex: true }))!.multiline).toBe(false)
    expect(parseSearch(options('\\\\n', { isRegex: true }))!.multiline).toBe(false)
  })
  it('finds nothing for an expression that does not parse, and says why', () => {
    expect(found('(', 'a(', { isRegex: true })).toBeNull()
    expect(regexError(options('(', { isRegex: true }))).toBeTruthy()
    expect(regexError(options('('))).toBeNull()
  })
})

describe('VS Code replace', () => {
  it('takes the text literally outside regex mode', () => {
    expect(replaced('a', 'a', '$&\\n')).toBe('$&\\n')
  })
  it('reads groups, escapes and case operators in regex mode', () => {
    const regex = { isRegex: true }
    expect(replaced('(\\w+) (\\w+)', 'one two', '$2 $1', regex)).toBe('two one')
    expect(replaced('(a)', 'a', '$12$0$&$$1\\t\\\\', regex)).toBe('a2aa$1\t\\')
    expect(replaced('(a)', 'a', '$2', regex)).toBe('$2')
    expect(replaced('(hello)', 'hello', '\\u$1 \\U$1 \\u\\u$1', regex)).toBe('Hello HELLO HEllo')
    expect(replaced('(HELLO)', 'HELLO', '\\l$1 \\L$1', regex)).toBe('hELLO hello')
    expect(replaced('a', 'a', 'x\\', regex)).toBe('x\\')
  })
  it('preserves case', () => {
    expect(replaced('abc', 'abc ABC Abc', 'def', {}, true)).toBe('def DEF Def')
    expect(replaced('foo-bar', 'Foo-Bar FOO-BAR', 'one-two', {}, true)).toBe('One-Two ONE-TWO')
    expect(replaced('foo_bar', 'Foo_bar', 'one_two', {}, true)).toBe('One_two')
  })
})
