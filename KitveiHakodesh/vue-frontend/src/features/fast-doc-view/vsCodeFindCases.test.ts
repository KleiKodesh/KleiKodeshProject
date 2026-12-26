import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parseSearch, ReplacePattern } from './vsCodeFind'
import { matchesInBlock } from './vsCodeFindPlaces'

/** A text as the file writes it: JSON, ASCII only. */
const quoted = (text: string) => JSON.stringify(text).replace(/[\u007f-\uffff]/g, (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))

it('finds and makes what the service\'s engine does: the cases of FastDocView\'s find-cases.txt, its own test\'s too (DocxExpressionFindTest.RunCaseFile)', () => {
  const rows = readFileSync(new URL('../../../../FastDocView/FastDocView.Tests/find-cases.txt', import.meta.url), 'utf8').split(/\r?\n/).filter((row) => row && !row.startsWith('#'))
  expect(rows.length).toBeGreaterThan(1400)
  for (const row of rows) {
    const [, query, flags, by, text, marks, expected] = row.split('\t') as [string, string, string, string, string, string, string]
    const isRegex = flags.includes('r')
    const search = parseSearch({ query: JSON.parse(query), isRegex, matchCase: !flags.includes('i'), wholeWord: flags.includes('w') })!
    const pattern = isRegex ? ReplacePattern.parse(JSON.parse(by)) : ReplacePattern.fromStaticValue(JSON.parse(by))
    const found = matchesInBlock(search, 0, { text: JSON.parse(text), marks: marks === '-' ? null : marks.split(',').map(Number) }, 0, Infinity, true, Infinity)
      .map(({ start, end, groups }) => `${start.offset}+${end.offset - start.offset}=${quoted(pattern.build(groups, flags.includes('p')))}`)
    expect([row, found.join(' ') || '-']).toEqual([row, expected])
  }
}, 60_000)
