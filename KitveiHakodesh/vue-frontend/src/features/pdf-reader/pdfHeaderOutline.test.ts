import { describe, expect, it } from 'vitest'
import { analyzeHeaders } from './pdfHeaderOutline'

/** `pages` header pages per chapter, laid out as in print: "<page> <book> perek X <book>". */
function book(chapters: [name: string, pages: number][], before: (string | null)[] = []): (string | null)[] {
  const headers = [...before]
  for (const [name, pages] of chapters)
    for (let i = 0; i < pages; i++) headers.push(headers.length % 2 ? `שפד ארחות פרק ${name} שבת` : `ארחות פרק ${name} שבת שפה`)
  return headers
}
const titles = (headers: (string | null)[], ocr = true) => {
  const { entries, sure } = analyzeHeaders(headers, true, ocr)
  expect(sure).toBe(true)
  return entries.map((e) => e.title.replace(/^פרק /, ''))
}

const ORCHOT = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'ששי', 'שביעי', 'שמיני', 'תשיעי', 'עשירי', 'אחד עשר', 'שנים עשר', 'שלשה עשר', 'ארבעה עשר', 'חמשה עשר']
// The page counts of the reported book: chapter 4 is over three times as long as chapter 7.
const ORCHOT_PAGES = [61, 64, 61, 28, 10, 30, 8, 37, 25, 18, 23, 18, 31, 16, 20]
const orchot = () => ORCHOT.map((name, i): [string, number] => [name, ORCHOT_PAGES[i]!])

describe('chapter numbers written in words', () => {
  it('keeps the whole number and every chapter of the reported book', () => {
    expect(titles(book(orchot()))).toEqual(ORCHOT)
    expect(titles(book(orchot()), false)).toEqual(ORCHOT)
  })

  it('starts each chapter on its first page', () => {
    const { entries } = analyzeHeaders(book(orchot()), true, true)
    expect(entries[12]).toEqual({ title: 'פרק שלשה עשר', pageIndex: ORCHOT_PAGES.slice(0, 12).reduce((a, b) => a + b) })
  })

  it('drops misread chapters and stray lines', () => {
    const headers = book(orchot(), ['פרק טז', null, null])
    const eleven = headers.findIndex((h) => h?.includes('אחד עשר'))
    headers[eleven + 4] = 'ארחות פרק אחר עשר שבת'
    headers[eleven + 6] = 'ארחות פרק אחר שבת'
    headers[eleven + 8] = 'ארחות פרק אחד שבת'
    expect(titles(headers)).toEqual(ORCHOT)
  })

  it('reads numbers above twenty in either order, and hyphens', () => {
    const names = ['תשעה-עשר', 'עשרים', 'עשרים ואחד', 'שנים ועשרים', 'עשרים ושלשה']
    expect(titles(book(names.map((n) => [n, 8])))).toEqual(['תשעה עשר', ...names.slice(1)])
  })

  it('reads numbers above a hundred', () => {
    const names = ['תשעים ותשעה', 'מאה', 'מאה ואחד', 'מאה ועשרים ושתיים', 'שלש מאות עשרים ואחד']
    expect(titles(book(names.map((n) => [n, 8])))).toEqual(names)
  })

  it('keeps chapters that start again in the next part', () => {
    const part = ['ראשון', 'שני', 'שלישי', 'רביעי']
    expect(titles(book([...part, ...part].map((n) => [n, 8])))).toEqual([...part, ...part])
  })

  it('titles a page with two chapters by the later one', () => {
    const headers = book([['ראשון', 8], ['ראשון-שני', 1], ['שני', 8], ['שלישי', 8]])
    expect(titles(headers)).toEqual(['ראשון', 'שני', 'שלישי'])
  })
})

describe('other headers stay as they were', () => {
  it('letter numbers', () => {
    expect(titles(book(['א', 'ב', 'ג', 'ד', 'יג', 'טו'].map((n) => [n, 8])))).toEqual(['א', 'ב', 'ג', 'ד', 'יג', 'טו'])
  })
  it('a name after the section word takes one word', () => {
    const headers = ['שבת', 'עירובין', 'מילה'].flatMap((n) => Array<string>(20).fill(`משנה תורה הלכות ${n} עשר`))
    expect(analyzeHeaders(headers, true).entries.map((e) => e.title)).toEqual(['הלכות שבת', 'הלכות עירובין', 'הלכות מילה'])
  })
})
