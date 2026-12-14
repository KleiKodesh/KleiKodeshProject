// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { matchesIn } from './useFastDocViewFindReplace'

// as DocxParagraphFind.SpansMark (FastDocView): "אב", a custom mark "גד" at [2, 4), then "הו"
const text = 'אבגדהו'
const custom: [number, number][] = [[2, 4]]
const find = (query: string, marks: [number, number][]) => matchesIn(new RegExp(query, 'giu'), text, false, marks)

describe('find over note marks (the page counts as the service does)', () => {
  it('never takes part of a custom mark', () => {
    expect(find('בג', custom)).toEqual([])
    expect(find('ג', custom)).toEqual([])
    expect(find('דה', custom)).toEqual([])
  })
  it('the whole custom mark, alone or with text, is a match', () => {
    expect(find('גד', custom)).toEqual([[2, 4]])
    expect(find('בגדה', custom)).toEqual([[1, 5]])
    expect(find('אב', custom)).toEqual([[0, 2]])
  })
  it('a numbered mark (no length): never strictly inside a match; a match ending at it counts', () => {
    expect(find('בג', [[2, 2]])).toEqual([])
    expect(find('אב', [[2, 2]])).toEqual([[0, 2]])
  })
  it('a regex over a whole custom mark counts, over part of it not', () => {
    expect(find('ב.+ה', custom)).toEqual([[1, 5]])
    expect(find('ג.', custom)).toEqual([[2, 4]])
    expect(find('ד.', custom)).toEqual([])
    expect(find('.+', custom)).toEqual([[0, 6]])
  })
  it('whole word: a custom mark that is a word is found whole, never in part', () => {
    const spaced = 'אב גד הו'
    const marks: [number, number][] = [[3, 5]]
    expect(matchesIn(/גד/giu, spaced, true, marks)).toEqual([[3, 5]])
    expect(matchesIn(/ג/giu, spaced, true, marks)).toEqual([])
  })
})
