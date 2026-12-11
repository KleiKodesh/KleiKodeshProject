/**
 * The book view's whole-TOC lookups moved to the service (Core SeforimDbBookTocLookups.cs).
 * This golden file pins what the page's own functions returned, on random TOC trees; the C#
 * ports are checked against the same file (KitveiHakodeshService.Tests
 * --book-toc-consumers-selftest), so both sides answer the same.
 *
 * The page functions that were exported are imported; those that lived inside a composable or
 * a component are copied here verbatim (each names its source) - they are the reference.
 *
 * Regenerate (only when the page's own functions change): UPDATE_TOC_GOLDEN=1 npm test -- bookTocConsumersGolden
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { stripTocTitleRoots } from './tocSearchUtils'
import { sortByPreference } from './altTocPreference'
import { mergedAltTocSections } from './mergedAltTocSections'
import { buildAltTocLineLabels, sampleNumberedLeaves, printsOwnNumbering, altTocLabelNumber } from './altTocTextLabels'
import { SegmentSearchTree } from '@/utils/segmentSearchTree'
import type { AltTocSection } from './useBookViewToc'
import type { TocEntry, AltTocStructure } from '@/webview-host/queries.types'

const GOLDEN = fileURLToPath(new URL('./bookTocConsumers.golden.json', import.meta.url))

// ── The page's functions (copies of the non-exported ones) ───────────────────

/** useBookViewToc.ts getActiveTocEntry. */
function getActiveTocEntry(entries: TocEntry[], lineIndex: number): TocEntry | null {
  if (!entries.length) return null
  let lo = 0
  let hi = entries.length - 1
  let result: TocEntry | null = null
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const e = entries[mid]!
    if (e.lineIndex == null) {
      let found = false
      for (let i = mid - 1; i >= lo; i--) {
        if (entries[i]!.lineIndex != null) { hi = i; found = true; break }
      }
      if (!found) lo = mid + 1
      continue
    }
    if (e.lineIndex <= lineIndex) { result = e; lo = mid + 1 } else { hi = mid - 1 }
  }
  return result
}

/** useBookViewScrollSync.ts sectionAt (anchor and followed level resolved by the caller). */
function sectionAt(entries: TocEntry[], lineIndex: number, anchorId: number | null, followedLevel: number | null): { entry: TocEntry; level: number } | null {
  const anchor = anchorId == null ? undefined : entries.find((e) => e.lineId === anchorId)
  const level = anchor ? (followedLevel ?? anchor.level) : getActiveTocEntry(entries, lineIndex)?.level
  if (level == null) return null
  let found: TocEntry | null = null
  for (const e of entries) {
    if (e.lineIndex == null || e.lineIndex > lineIndex) continue
    if (e.level <= level) found = e
  }
  return found ? { entry: found, level } : null
}

/** useBookViewLineSelection.ts headingSectionRange (the book's end as -1). */
function headingSectionRange(entries: TocEntry[], lineId: number): [number, number] | null {
  const tocEntry = entries.find((e) => e.lineId === lineId)
  if (!tocEntry || tocEntry.lineIndex == null) return null
  const index = entries.indexOf(tocEntry)
  const nextEntry = entries.slice(index + 1).find((e) => e.lineIndex != null && e.level <= tocEntry.level)
  return [tocEntry.lineIndex, nextEntry?.lineIndex ?? -1]
}

/** useBookViewTocNavigation.ts navigateToAdjacentTocSection, the candidate search. */
function adjacent(entries: TocEntry[], effectiveEntryId: number | null, direction: 'next' | 'previous'): TocEntry | null {
  const activeEntry = entries.find((e) => e.id === effectiveEntryId) ?? null
  const currentIndex = activeEntry != null ? entries.indexOf(activeEntry) : -1
  if (direction === 'next') {
    for (let i = currentIndex + 1; i < entries.length; i++) {
      const candidate = entries[i]!
      if (candidate.lineId != null && candidate.lineIndex != null) return candidate
    }
    return null
  }
  const currentLineIndex = activeEntry?.lineIndex ?? null
  for (let i = currentIndex - 1; i >= 0; i--) {
    const candidate = entries[i]!
    if (candidate.lineId != null && candidate.lineIndex != null && (currentLineIndex == null || candidate.lineIndex < currentLineIndex)) return candidate
  }
  return null
}

/** commentaryNavigation.ts getSectionEnd + the candidate lists of findNext/PrevTocCommentarySection. */
function getSectionEnd(tocEntry: TocEntry, allEntries: TocEntry[]): number {
  const idx = allEntries.indexOf(tocEntry)
  const next = allEntries.slice(idx + 1).find((e) => e.lineIndex != null && e.level <= tocEntry.level)
  return next?.lineIndex ?? 999999999
}
function commentaryCandidates(allEntries: TocEntry[], lineId: number, direction: 'next' | 'previous'): [number, number][] | null {
  const currentTocEntry = allEntries.find((e) => e.lineId === lineId)
  if (!currentTocEntry) return null
  const idx = allEntries.indexOf(currentTocEntry)
  const candidates = direction === 'next'
    ? allEntries.slice(idx + 1).filter((e) => e.level === currentTocEntry.level && e.lineIndex != null)
    : allEntries.slice(0, idx).filter((e) => e.level === currentTocEntry.level && e.lineIndex != null).reverse()
  return candidates.map((e) => [e.id, getSectionEnd(e, allEntries)])
}

/** BookViewLinesContent.vue tocLandmarkTiers. */
function landmarkTiers(entries: TocEntry[]): number[][] {
  const byLevel = new Map<number, number[]>()
  for (const entry of entries) {
    if (entry.lineIndex == null) continue
    let tier = byLevel.get(entry.level)
    if (!tier) byLevel.set(entry.level, (tier = []))
    tier.push(entry.lineIndex)
  }
  return [...byLevel.entries()].sort(([a], [b]) => a - b).map(([, tier]) => tier.sort((a, b) => a - b))
}

/** useAppTitleBarTocBreadcrumb.ts resolveTocSegments (entries as ids) and rootTocEntries. */
function resolveTocSegments(entries: TocEntry[], labels: string[]): [string, number | null, number[], number[], boolean][] {
  if (!entries.length || !labels.length) return []
  const childrenByParentId = new Map<number | null, TocEntry[]>()
  for (const entry of entries) {
    const key = entry.parentId ?? null
    if (!childrenByParentId.has(key)) childrenByParentId.set(key, [])
    childrenByParentId.get(key)!.push(entry)
  }
  const segments: [string, number | null, number[], number[], boolean][] = []
  let currentParentId: number | null = null
  for (let segmentIndex = 0; segmentIndex < labels.length; segmentIndex++) {
    const label = labels[segmentIndex]!
    const siblings: TocEntry[] = childrenByParentId.get(currentParentId) ?? []
    const matched: TocEntry | null = siblings.find((entry: TocEntry) => entry.text === label) ?? null
    const children = matched ? (childrenByParentId.get(matched.id) ?? []) : []
    segments.push([label, matched?.id ?? null, siblings.map((e) => e.id), children.map((e) => e.id), segmentIndex === labels.length - 1])
    if (matched == null) break
    currentParentId = matched.id
  }
  return segments
}

/** BookViewScannedPdf.vue titleKey / sameTitle / matchedIds, as entry per outline row. */
function titleKey(text: string): string {
  return text.replace(/[^א-ת.:]/g, '')
}
function sameTitle(a: string, b: string): boolean {
  if (!a || !b) return false
  return a === b || (b.length >= 2 && a.endsWith(b)) || (a.length >= 2 && b.endsWith(a))
}
function scannedMatch(entries: TocEntry[], outline: string[]): (number | null)[] | null {
  if (!outline.length || !entries.length) return null
  const nodeKeys = outline.map((text) => titleKey(text))
  const ids: (number | null)[] = []
  let next = 0
  let found = 0
  for (const entry of entries) {
    const key = titleKey(entry.text)
    let hit = -1
    for (let k = next; k < Math.min(outline.length, next + 6); k++) {
      if (sameTitle(nodeKeys[k]!, key)) { hit = k; break }
    }
    if (hit < 0) { ids.push(null); continue }
    ids.push(hit)
    next = hit + 1
    found++
  }
  if (!(found >= 0.9 * Math.min(entries.length, outline.length))) return null
  // currentEntry's inverse: the entry each outline row is.
  return outline.map((_, row) => { const i = ids.indexOf(row); return i < 0 ? null : entries[i]!.id })
}

/** useBookViewToc.ts findStructuresPrintingNumbers over the label sections, then buildAltTocLineLabels. */
function labels(sections: AltTocSection[], contents: Map<number, string>): [number, string[], string[]][] {
  const printing = new Set<number>()
  for (const s of sections) if (printsOwnNumbering(sampleNumberedLeaves(s.entries), contents)) printing.add(s.structure.id)
  const map = buildAltTocLineLabels(sections, printing)
  return [...map].sort(([a], [b]) => a - b).map(([line, l]) => [line, l.breaks, l.inlines])
}

// ── Random books ─────────────────────────────────────────────────────────────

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
const HEADS = ['פרק', 'פסוק', 'סימן', 'סעיף', 'הלכות', 'דף', 'משנה', 'הקדמה', 'רש"י', '(', 'שער', 'שני', 'ויצא']
const pick = <T,>(r: () => number, a: T[]) => a[Math.floor(r() * a.length)]!

function makeText(r: () => number): string {
  const kind = r()
  if (kind < 0.5) return `${pick(r, HEADS)} ${pick(r, LETTERS)}`
  if (kind < 0.65) return `דף ${pick(r, LETTERS)}${r() < 0.5 ? '.' : ':'}`
  if (kind < 0.8) return `(${pick(r, LETTERS)})`
  if (kind < 0.9) return pick(r, LETTERS)
  return r() < 0.5 ? '  ' : `${pick(r, HEADS)} - ${pick(r, ['ברכות', 'שבת', 'שני', 'ראשון'])}`
}

function makeTree(r: () => number, firstId: number, count: number, maxDepth: number, lineBase: number): TocEntry[] {
  const rows: TocEntry[] = []
  const open: TocEntry[] = []
  let line = lineBase
  for (let i = 0; i < count; i++) {
    while (open.length && (open.length > maxDepth || r() < 0.3)) open.pop()
    const parent = open[open.length - 1] ?? null
    line += Math.floor(r() * 4)
    const hasLine = r() > 0.08
    const e: TocEntry = {
      id: firstId + i, parentId: parent ? parent.id : null, level: open.length, text: makeText(r),
      lineId: hasLine ? 100000 + line : null, lineIndex: hasLine ? line : null, hasChildren: false,
    }
    if (parent) parent.hasChildren = true
    rows.push(e)
    if (r() < 0.45) open.push(e)
  }
  return rows
}

interface GoldenStructure { structure: AltTocStructure; entries: TocEntry[] }
interface GoldenCase {
  bookId: number
  bookTitle: string
  main: TocEntry[]
  alt: GoldenStructure[]
  contents: [number, string][]
  sectionAt: { line: number; anchor: number | null; followed: number | null; expected: [number, number] | null }[]
  heading: { lineId: number; expected: [number, number] | null }[]
  adjacent: { id: number | null; direction: 'next' | 'previous'; expected: number | null }[]
  byLineId: { lineId: number; expected: number | null }[]
  commentary: { lineId: number; direction: 'next' | 'previous'; expected: [number, number][] | null }[]
  landmarks: number[][]
  breadcrumb: { labels: string[]; expected: [string, number | null, number[], number[], boolean][] }[]
  roots: number[]
  labels: [number, string[], string[]][]
  scanned: { outline: string[]; expected: (number | null)[] | null }[]
  paths: { id: number; expected: string | null }[]
}

function viewMain(c: GoldenCase): TocEntry[] {
  return stripTocTitleRoots(c.main.map((e) => ({ ...e })), c.bookTitle, { singleRootOnly: true, bookId: c.bookId, inPlace: true })
}

function compute(c: GoldenCase): void {
  const main = viewMain(c)
  const alt = sortByPreference(c.alt.map((s) => ({ structure: s.structure, entries: s.entries, searchTree: null })) as AltTocSection[])
  const sections = [...alt, ...mergedAltTocSections(main)]
  const contents = new Map(c.contents)
  for (const q of c.sectionAt) { const s = sectionAt(main, q.line, q.anchor, q.followed); q.expected = s ? [s.entry.id, s.level] : null }
  for (const q of c.heading) q.expected = headingSectionRange(main, q.lineId)
  for (const q of c.adjacent) q.expected = adjacent(main, q.id, q.direction)?.id ?? null
  for (const q of c.byLineId) q.expected = main.find((e) => e.lineId === q.lineId)?.id ?? null
  for (const q of c.commentary) q.expected = commentaryCandidates(main, q.lineId, q.direction)
  c.landmarks = landmarkTiers(main)
  for (const q of c.breadcrumb) q.expected = resolveTocSegments(main, q.labels)
  c.roots = main.filter((e) => e.parentId == null).map((e) => e.id)
  c.labels = labels(sections, contents)
  for (const q of c.scanned) q.expected = scannedMatch(main, q.outline)
  const tree = new SegmentSearchTree(main)
  for (const q of c.paths) q.expected = tree.displayPaths.get(q.id) ?? null
}

function generate(): GoldenCase[] {
  const cases: GoldenCase[] = []
  const keys = ['Daf', 'Parasha', 'Topic', 'Letter', 'Other', 'Chapter']
  for (let n = 0; n < 20; n++) {
    const r = rng(7000 + n)
    const bookTitle = n % 4 === 0 ? 'הלכות שבת' : 'ספר בדיקה'
    let main = makeTree(r, 1, 40 + Math.floor(r() * 160), 1 + Math.floor(r() * 3), 0)
    if (n % 4 === 0) {
      main = [{ id: 90000, parentId: null, level: 0, text: bookTitle, lineId: 100000, lineIndex: 0, hasChildren: true },
        ...main.map((e) => ({ ...e, parentId: e.parentId ?? 90000, level: e.level + 1 }))]
    }
    // Merged seifim: numbered leaves under some main rows, carrying the structure's id.
    if (n % 3 === 1) {
      const parents = main.filter((e) => r() < 0.2 && e.lineIndex != null)
      let id = 60000
      const merged: TocEntry[] = []
      for (const p of parents) {
        for (let k = 0; k < 1 + Math.floor(r() * 4); k++) {
          merged.push({ id: id++, parentId: p.id, level: p.level + 1, text: `סעיף ${LETTERS[k]}`, lineId: p.lineId! + k, lineIndex: p.lineIndex! + k, hasChildren: false, altStructureId: 500 + n })
        }
        p.hasChildren = true
      }
      for (const m of merged) main.splice(main.findIndex((e) => e.id === m.parentId) + 1 + merged.filter((x) => x.parentId === m.parentId && x.id < m.id).length, 0, m)
    }
    const alt: GoldenStructure[] = []
    for (let s = 0; s < (n % 5 === 4 ? 0 : 1 + Math.floor(r() * 3)); s++) {
      alt.push({
        structure: { id: 10 + n * 5 + s, key: keys[(n + s) % keys.length]!, title: null, heTitle: null } as unknown as AltTocStructure,
        entries: makeTree(r, 5000 + s * 1000, 20 + Math.floor(r() * 80), 2, 0),
      })
    }
    // Line contents for the printed-numbering check: a numbered leaf's line opens with its number half the time (or always, per book).
    const contents: [number, string][] = []
    const always = n % 2 === 0
    for (const e of [...main, ...alt.flatMap((s) => s.entries)]) {
      if (e.lineId == null) continue
      const num = altTocLabelNumber(e.text)
      const opens = num != null && (always || r() < 0.5)
      contents.push([e.lineId, opens ? `<b>${r() < 0.5 ? '(' + num + ')' : num + '.'}</b> טקסט` : `<p>טקסט ${e.text}</p>`])
    }
    const uniqueContents = [...new Map(contents)]
    const viewRows = viewMain({ bookId: 50 + n, bookTitle, main } as GoldenCase)
    const lineIds = viewRows.flatMap((e) => (e.lineId != null ? [e.lineId] : []))
    const maxLine = Math.max(0, ...viewRows.map((e) => e.lineIndex ?? 0))
    const anyLineId = () => (r() < 0.15 ? 999999 : pick(r, lineIds))
    const c: GoldenCase = {
      bookId: 50 + n, bookTitle, main, alt, contents: uniqueContents,
      sectionAt: Array.from({ length: 30 }, () => ({
        line: Math.floor(r() * (maxLine + 5)) - 1,
        anchor: r() < 0.4 ? null : anyLineId(),
        followed: r() < 0.6 ? null : Math.floor(r() * 4),
        expected: null,
      })),
      heading: Array.from({ length: 20 }, () => ({ lineId: anyLineId(), expected: null })),
      adjacent: Array.from({ length: 20 }, () => ({
        id: r() < 0.1 ? null : r() < 0.1 ? 777777 : pick(r, viewRows).id,
        direction: r() < 0.5 ? 'next' : 'previous',
        expected: null,
      })),
      byLineId: Array.from({ length: 10 }, () => ({ lineId: anyLineId(), expected: null })),
      commentary: Array.from({ length: 12 }, () => ({ lineId: anyLineId(), direction: r() < 0.5 ? 'next' : 'previous', expected: null })),
      landmarks: [],
      breadcrumb: Array.from({ length: 10 }, () => {
        const tree = new SegmentSearchTree(viewRows)
        const path = (tree.displayPaths.get(pick(r, viewRows).id) ?? '').split(' · ').filter((l) => l !== '')
        if (r() < 0.3 && path.length) path[Math.floor(r() * path.length)] = 'לא קיים'
        return { labels: path, expected: [] }
      }),
      roots: [],
      labels: [],
      scanned: [0, 1, 2].map((k) => {
        let outline = viewRows.map((e) => (k === 1 ? `מסכת ${e.text}` : e.text))
        if (k === 2) outline = outline.filter(() => r() < 0.7)
        if (k === 0 && outline.length > 3) outline.splice(2, 0, 'שער השער')
        return { outline, expected: null }
      }),
      paths: Array.from({ length: 10 }, () => ({ id: r() < 0.1 ? 888888 : pick(r, viewRows).id, expected: null })),
    }
    cases.push(c)
  }
  for (const c of cases) compute(c)
  return cases
}

describe('book TOC consumers golden', () => {
  it('the page functions still give the golden answers', () => {
    if (process.env.UPDATE_TOC_GOLDEN || !existsSync(GOLDEN)) writeFileSync(GOLDEN, JSON.stringify(generate()))
    const cases = JSON.parse(readFileSync(GOLDEN, 'utf8')) as GoldenCase[]
    for (const c of cases) {
      const expected = JSON.stringify(c)
      compute(c)
      expect(JSON.stringify(c), `book ${c.bookId}`).toBe(expected)
    }
    expect(cases.some((c) => c.labels.length > 0)).toBe(true)
  })
})
