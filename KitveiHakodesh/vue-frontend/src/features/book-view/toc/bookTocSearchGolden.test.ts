/**
 * The book TOC search moved to the service (Core SeforimDbBookTocView.cs, a port of
 * SegmentSearchTree.searchAcross plus the book view's title-root strip and alt pane). This
 * golden file pins what the view's own search returned, on random TOC trees: the C# port is
 * checked against the same file (KitveiHakodeshService.Tests --book-toc-selftest), so both
 * sides give the same results.
 *
 * Regenerate (only when the view's search itself changes): UPDATE_TOC_GOLDEN=1 npm test -- bookTocSearchGolden
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SegmentSearchTree } from '@/utils/segmentSearchTree'
import { stripTocTitleRoots } from './tocSearchUtils'
import { sortByPreference } from './altTocPreference'
import type { AltTocSection } from './useBookViewToc'
import type { TocEntry, AltTocStructure } from '@/webview-host/queries.types'

const GOLDEN = fileURLToPath(new URL('./bookTocSearch.golden.json', import.meta.url))

interface GoldenStructure { structure: AltTocStructure; title: string; entries: TocEntry[] }
interface GoldenQuery { q: string; expected: [number, number, string][] }
interface GoldenCase { bookId: number; bookTitle: string; main: TocEntry[]; alt: GoldenStructure[]; queries: GoldenQuery[] }

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const LETTERS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט', 'י', 'יא', 'יב', 'טו', 'טז', 'כ', 'כא', 'ל', 'לא', 'ק', 'קכ']
const HEADS = ['פרק', 'פסוק', 'סימן', 'סעיף', 'הלכות', 'דף', 'משנה', 'הקדמה', 'רש"י', 'תוס\'', 'Chapter', 'Intro', 'שער', 'מאמר']
const WORDS = ['שבת', 'ברכות', 'אבות', 'תפילה', 'קריאת שמע', 'בראשית', 'נח', '(השמטות)', 'עמוד', 'א-ב', 'סוף', 'ספר המצוות', 'הגהות']

function makeText(r: () => number): string {
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]!
  const kind = r()
  if (kind < 0.45) return `${pick(HEADS)} ${pick(LETTERS)}`
  if (kind < 0.6) return `דף ${pick(LETTERS)}${r() < 0.5 ? '.' : ':'}`
  if (kind < 0.8) return `${pick(WORDS)}${r() < 0.4 ? ' ' + pick(LETTERS) : ''}`
  if (kind < 0.9) return `${pick(HEADS)} ${pick(LETTERS)} - ${pick(WORDS)}`
  return pick(LETTERS)
}

function makeTree(r: () => number, firstId: number, count: number, maxDepth: number): TocEntry[] {
  const rows: TocEntry[] = []
  const open: TocEntry[] = []
  let line = 0
  for (let i = 0; i < count; i++) {
    while (open.length && (open.length > maxDepth || r() < 0.3)) open.pop()
    const parent = open[open.length - 1] ?? null
    const e: TocEntry = {
      id: firstId + i, parentId: parent ? parent.id : null, level: open.length, text: makeText(r),
      lineId: r() < 0.1 ? null : 1000 + i, lineIndex: null, hasChildren: false,
    }
    line += Math.floor(r() * 5)
    e.lineIndex = e.lineId == null ? null : line
    if (parent) parent.hasChildren = true
    rows.push(e)
    if (r() < 0.45) open.push(e)
  }
  return rows
}

function makeQueries(r: () => number, rows: TocEntry[]): string[] {
  const byId = new Map(rows.map((e) => [e.id, e]))
  const qs: string[] = []
  for (let k = 0; k < 25; k++) {
    if (!rows.length) break
    let e: TocEntry | undefined = rows[Math.floor(r() * rows.length)]!
    const chain: string[] = []
    while (e) { chain.unshift(e.text); e = e.parentId == null ? undefined : byId.get(e.parentId) }
    const words = chain.join(' ').split(/\s+/).filter(Boolean)
    const n = 1 + Math.floor(r() * Math.min(3, words.length))
    const start = Math.floor(r() * (words.length - n + 1))
    let picked = words.slice(start, start + n)
    if (r() < 0.2) picked = picked.reverse()
    if (r() < 0.3) { const last = picked[picked.length - 1]!; picked[picked.length - 1] = last.slice(0, Math.max(1, last.length - 1)) }
    qs.push((r() < 0.1 ? '  ' : '') + picked.join(r() < 0.1 ? '  ' : ' '))
  }
  qs.push('ד', 'דף ב', 'פרק ל', 'רש', 'CHAPTER', 'zzz')
  return qs
}

/** The view's search as it ran: strip, alt pane, searchAcross (or one tree), 100 rows. */
function viewSearch(c: GoldenCase, query: string): [number, number, string][] {
  const main = stripTocTitleRoots(c.main.map((e) => ({ ...e })), c.bookTitle, { singleRootOnly: true, bookId: c.bookId })
  const sections = sortByPreference(c.alt.map((s) => ({ structure: s.structure, entries: s.entries, searchTree: null })) as AltTocSection[])
  let alt: TocEntry[] | null = null
  if (sections.length === 1) alt = sections[0]!.entries
  else if (sections.length > 1) {
    alt = []
    for (const { structure, entries } of sections) {
      const groupId = -structure.id
      const title = c.alt.find((s) => s.structure.id === structure.id)!.title
      alt.push({ id: groupId, parentId: null, level: -1, hasChildren: entries.length > 0, text: title, lineId: null, lineIndex: null })
      for (const e of entries) alt.push(e.parentId == null ? { ...e, parentId: groupId } : e)
    }
  }
  const parts: { pane: number; tree: SegmentSearchTree; nodes: TocEntry[] }[] = []
  if (main.length) parts.push({ pane: 0, tree: new SegmentSearchTree(main), nodes: main })
  if (alt && (main.length === 0 || parts.length)) parts.push({ pane: 1, tree: new SegmentSearchTree(alt), nodes: alt })
  if (!parts.length) return []
  const hits = SegmentSearchTree.searchAcross(parts.map((p) => ({ tree: p.tree, nodes: p.nodes })), query, 100)
  return hits.map(({ node, part }) => [parts[part]!.pane, node.id, parts[part]!.tree.displayPaths.get(node.id) ?? node.text])
}

function generate(): GoldenCase[] {
  const cases: GoldenCase[] = []
  const keys = ['Daf', 'Seifim', 'Parasha', 'Topic', 'Letter', 'Other']
  for (let c = 0; c < 24; c++) {
    const r = rng(1000 + c)
    const bookTitle = c % 3 === 0 ? 'הלכות שבת' : c % 3 === 1 ? 'ספר בראשית' : 'Intro book'
    let main = c % 8 === 7 ? [] : makeTree(r, 1, 60 + Math.floor(r() * 200), 1 + Math.floor(r() * 4))
    if (c % 4 === 0 && main.length) {
      // A single title root over everything (the strip's case).
      main = [{ id: 100000, parentId: null, level: 0, text: bookTitle, lineId: 1, lineIndex: 0, hasChildren: true },
        ...main.map((e) => ({ ...e, parentId: e.parentId ?? 100000, level: e.level + 1 }))]
    }
    const altCount = c % 3 === 2 ? 0 : 1 + Math.floor(r() * 3)
    const alt: GoldenStructure[] = []
    for (let s = 0; s < altCount; s++) {
      const id = 10 + c * 5 + s
      alt.push({
        structure: { id, key: keys[(c + s) % keys.length]!, title: null, heTitle: null } as unknown as AltTocStructure,
        title: ['דפים', 'סעיפים', 'פרשיות', 'נושאים'][s % 4]!,
        entries: makeTree(r, 5000 + s * 1000, 20 + Math.floor(r() * 80), 2),
      })
    }
    const all = [...main, ...alt.flatMap((s) => s.entries)]
    const queries = makeQueries(r, all).map((q) => ({ q, expected: [] as [number, number, string][] }))
    cases.push({ bookId: c === 5 ? 6036 : 50 + c, bookTitle, main, alt, queries })
  }
  for (const c of cases) for (const q of c.queries) q.expected = viewSearch(c, q.q)
  return cases
}

describe('book TOC search golden', () => {
  it('the view search still gives the golden results', () => {
    if (process.env.UPDATE_TOC_GOLDEN || !existsSync(GOLDEN)) writeFileSync(GOLDEN, JSON.stringify(generate()))
    const cases = JSON.parse(readFileSync(GOLDEN, 'utf8')) as GoldenCase[]
    let nonEmpty = 0
    for (const c of cases) {
      for (const q of c.queries) {
        expect(viewSearch(c, q.q), `${c.bookId} "${q.q}"`).toEqual(q.expected)
        if (q.expected.length) nonEmpty++
      }
    }
    expect(nonEmpty).toBeGreaterThan(300)
  })
})
