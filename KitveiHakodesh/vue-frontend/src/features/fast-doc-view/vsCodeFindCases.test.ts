import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parseSearch, propertiesOf, ReplacePattern } from './vsCodeFind'
import { EDGES, isTableText, JoinedBlocks, matchesInBlock, type JoinedBlock } from './vsCodeFindPlaces'

/** A text as the file writes it: JSON, ASCII only. */
const quoted = (text: string) => JSON.stringify(text).replace(/[\u007f-\uffff]/g, (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))

const rowsOf = (name: string) => readFileSync(new URL(`../../../../FastDocView/FastDocView.Tests/${name}`, import.meta.url), 'utf8').split(/\r?\n/).filter((row) => row && !row.startsWith('#'))

it.each([['find-cases.txt', 1400], ['find-property-cases.txt', 850]])('finds and makes what the service\'s engine does: the cases of FastDocView\'s %s, its own test\'s too (DocxExpressionFindTest.RunCaseFile)', (name, least) => {
  const rows = rowsOf(name).filter((row) => !row.startsWith('set\t'))
  expect(rows.length).toBeGreaterThan(least)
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

/** A block as that file writes it: a paragraph's text, a table's, null for one without a text, or one with its ends told, and its marks. */
type CaseBlock = string | null | { text: string | null; edges: number; marks?: number[] }
const blockOf = (block: CaseBlock): JoinedBlock =>
  block !== null && typeof block === 'object' ? { marks: null, ...block } : { text: block, marks: null, edges: block === null ? EDGES.none : isTableText(block) ? EDGES.marks : EDGES.paragraph }

it('finds over line ends what the service does: the cases of FastDocView\'s find-joined-cases.txt, its own test\'s too (DocxExpressionFindTest.RunJoinedChecks)', () => {
  const rows = rowsOf('find-joined-cases.txt')
  expect(rows.length).toBeGreaterThan(3000)
  for (const row of rows) {
    const [query, flags, texts, expected] = row.split('\t') as [string, string, string, string]
    const search = parseSearch({ query: JSON.parse(query), isRegex: true, matchCase: !flags.includes('i'), wholeWord: flags.includes('w') })!
    const joined = new JoinedBlocks(search, 0), pattern = ReplacePattern.parse('[$&|$1]')
    for (const block of JSON.parse(texts) as CaseBlock[]) joined.add(blockOf(block))
    const found = joined.matches(true, Infinity).map(({ start, end, groups }) => `${start.block}:${start.offset}-${end.block}:${end.offset}=${pattern.build(groups).replace(/\n/g, '\\n').replace(/\u2028/g, '\\l').replace(/ /g, '_')}`)
    expect([row, found.join(' ')]).toEqual([row, expected])
  }
}, 60_000)

it('tells the service what a Unicode property stands for: the sets its test reads are this engine\'s', () => {
  for (const row of rowsOf('find-property-cases.txt').filter((one) => one.startsWith('set\t'))) {
    const [, property, flags, ranges] = row.split('\t') as [string, string, string, string]
    // scripts and surrogates, which a newer Unicode does not change; the others grow with it
    if (/Hebrew|Gothic|Cs/.test(property)) expect([row, propertiesOf(`a${property}`, flags !== 'i')]).toEqual([row, { propertyNames: [property], propertyRanges: [ranges.split(',').map(Number)] }])
  }
  expect(propertiesOf('\\\\p{L}', true)).toBeNull()
  expect(propertiesOf('[\\p{Nd}\\P{L}]\\p{Nd}', true)!.propertyNames).toEqual(['\\p{Nd}', '\\P{L}'])
})
