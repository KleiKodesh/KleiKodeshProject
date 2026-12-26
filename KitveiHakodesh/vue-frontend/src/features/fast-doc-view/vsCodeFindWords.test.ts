import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseSearch } from './vsCodeFind'
import { matchesInBlock } from './vsCodeFindPlaces'

const places = (query: string, text: string, isRegex: boolean, marks: number[] | null = null) =>
  matchesInBlock(parseSearch({ query, isRegex, matchCase: true, wholeWord: true })!, 0, { text, marks }, 0, Infinity, false, Infinity).map((match) => match.start.offset).join(' ')

describe('whole words', () => {
  it('are the service\'s: the random texts FastDocView\'s own test reads (DocxExpressionFindTest.RunWholeWordChecks)', () => {
    const read = (text: string) => text.replace(/\\u([0-9A-F]{4})/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    const rows = readFileSync(new URL('../../../../FastDocView/FastDocView.Tests/whole-words.txt', import.meta.url), 'utf8').split(/\r?\n/).filter(Boolean)
    expect(rows.length).toBeGreaterThan(1000)
    for (const row of rows) {
      const [query, text, expected] = row.split('\t') as [string, string, string]
      expect([row, places(read(query), read(text), false), places(read(query), read(text), true)]).toEqual([row, expected, expected])
    }
  })
  it('stand beside a note, before it and after it', () => {
    for (const [query, isRegex] of [['one', false], ['on.', true]] as const) {
      expect([places(query, 'one two', isRegex, [3, 3]), places(query, 'two one', isRegex, [4, 4])]).toEqual(['0', '4'])
      expect([places(query, 'onetwo', isRegex, [3, 3]), places(query, 'twoone', isRegex, [3, 3]), places(query, 'onetwo', isRegex)]).toEqual(['0', '3', ''])
    }
  })
})
