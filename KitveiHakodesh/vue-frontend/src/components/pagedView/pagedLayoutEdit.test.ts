import { describe, expect, it } from 'vitest'
import { PagedLayout, type PagedRun } from '../../../../FastDocView/paged-view/src/pagedLayout'
import { PagedBlockCache } from '../../../../FastDocView/paged-view/src/pagedBlockCache'
import type { PagedDocumentSource } from '../../../../FastDocView/paged-view/src/pagedDocumentSource'
import type { MeasuredPass, PagedMeasurer } from '../../../../FastDocView/paged-view/src/pagedMeasurer'
import type { PageStart } from '../../../../FastDocView/paged-view/src/pagedFlow'

/**
 * PagedLayout's edit planning over a stand-in measurer (the real one is Chromium's multi-column layout): a page holds
 * LINES_PER_PAGE lines, a paragraph is never split, and a paragraph marked keep-with-next goes to the next page with the
 * paragraph after it when that one does not fit beside it (Word's keepNext; LibreOffice sw/source/core/layout/flowfrm.cxx).
 */
const LINES_PER_PAGE = 10

interface Paragraph { lines: number; keepNext?: boolean }
const html = (p: Paragraph) => `<p data-lines="${p.lines}"${p.keepNext ? ' data-keep="1"' : ''}>x</p>`
const linesOf = (h: string) => Number(/data-lines="(\d+)"/.exec(h)![1])
const keeps = (h: string) => h.includes('data-keep="1"')

function setUp(paragraphs: Paragraph[]) {
  const doc = paragraphs.map(html)
  const source: PagedDocumentSource = {
    knownBlockCount: () => doc.length,
    isIndexComplete: () => true,
    scan: async () => doc.length,
    stylesheet: '',
    isRightToLeft: false,
    sections: [],
    weights: new Int32Array(doc.length).fill(50),
    renderBlocks: async (first, count) => doc.slice(first, first + count).map((h, i) => ({ index: first + i, html: h })),
  }
  const measuredBlocks: number[] = []
  const measurer = {
    unitsPerPixel: () => 64,
    measured: new Array(6).fill(0) as number[],
    measuredColumns: new Array(6).fill(0) as number[],
    tableShapes: new Map(),
    // (a page never begins inside a paragraph here)
    isStandingAt: () => false,
    measure(_geometry: unknown, _sections: unknown, start: PageStart, items: { index: number; html: string }[], isEnd: boolean): MeasuredPass {
      const starts: PageStart[] = [{ block: start.block, offset: 0, y0: 0 }]
      let used = 0
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!
        measuredBlocks.push(item.index)
        const lines = linesOf(item.html)
        const next = items[i + 1]
        const together = keeps(item.html) && next ? lines + linesOf(next.html) : lines
        if (used > 0 && (used + lines > LINES_PER_PAGE || (together <= LINES_PER_PAGE && used + together > LINES_PER_PAGE))) {
          starts.push({ block: item.index, offset: 0, y0: 0 })
          used = 0
        }
        used += lines
      }
      return { starts, footnotes: new Map(), isCutByRow: false, isComplete: isEnd, trailingBlanks: 0, milliseconds: 0, laidOutHeight: 0, laidOutColumnsHeight: 0 }
    },
  } as unknown as PagedMeasurer
  const cache = new PagedBlockCache(source)
  const layout = new PagedLayout(source, cache, measurer)
  return { doc, source, cache, layout, measuredBlocks }
}

async function layOutWhole(layout: PagedLayout) {
  ;(await layout.planStart())?.()
  for (;;) {
    const first = layout.regions[0]
    if (first?.kind !== 'run' || first.run.next === null) break
    const change = await layout.planExtend(first.run)
    if (!change || !change()) break
  }
}

const startsOf = (layout: PagedLayout) => {
  expect(layout.regions.length).toBe(1)
  const run = (layout.regions[0] as { kind: 'run'; run: PagedRun }).run
  return Array.from({ length: run.pages.length }, (_, i) => run.pages.startAt(i).block)
}

/** Paragraphs of 1-5 lines (a fixed pseudo-random sequence), as real text: a moved break meets the old ones again a few pages on. */
const pattern = (count: number): Paragraph[] => {
  let seed = 12345
  return Array.from({ length: count }, () => { seed = (seed * 1103515245 + 12345) % 2147483648; return { lines: 1 + (seed >> 16) % 5 } })
}

/** Random text with a stretch of full pages (two 5-line paragraphs each) after `at`: a line added before it moves every break of
 * the stretch, more than one measuring pass, before the breaks meet the old ones in the text after it. */
const withFullPages = (count: number, at: number, pages: number): Paragraph[] => {
  const paragraphs = pattern(count)
  paragraphs[at - 1] = { lines: 10 }                                   // a full page: `at` always starts the next one
  paragraphs[at] = { lines: 10 }                                       // a page of its own too, before the stretch
  for (let i = 1; i <= 2 * pages; i++) paragraphs[at + i] = { lines: 5 }
  return paragraphs
}

async function expectedStarts(paragraphs: Paragraph[]) {
  const fresh = setUp(paragraphs)
  await layOutWhole(fresh.layout)
  return startsOf(fresh.layout)
}

describe('PagedLayout: a changed paragraph is laid out again only until its page starts meet the kept ones', () => {
  it('a line added in a range after the shown pages: measured until the starts meet, never to the end', async () => {
    const paragraphs = withFullPages(3000, 2000, 40)
    const { doc, cache, layout, measuredBlocks } = setUp(paragraphs)
    await layOutWhole(layout)
    const changed = 2000
    paragraphs[changed] = { lines: 5 }                                   // half a page: every break of the stretch moves by a paragraph
    doc[changed] = html(paragraphs[changed]!)
    cache.dropRange(changed, changed)
    measuredBlocks.length = 0
    const shownEnd: PageStart = { block: 40, offset: 0, y0: 0 }          // the shown pages end long before the change
    const change = await layout.planBlocksChanged(changed, changed, changed, shownEnd, () => true, true)
    expect(change).not.toBeNull()
    expect(change!()).toBe(true)
    expect(layout.lastEditPages).not.toBeNull()                          // joined to the kept pages: nothing left to the pump
    expect(startsOf(layout)).toEqual(await expectedStarts(paragraphs))
    expect(Math.max(...measuredBlocks)).toBeGreaterThan(changed + 80)     // past the stretch: more than one pass
    expect(Math.max(...measuredBlocks)).toBeLessThan(changed + 200)       // but not to the document's end (3000)
  })

  it('without untilJoined (an edit of the shown pages only) the pass past the shown pages stops there', async () => {
    const paragraphs = withFullPages(3000, 2000, 40)
    const { doc, cache, layout } = setUp(paragraphs)
    await layOutWhole(layout)
    const changed = 2000
    paragraphs[changed] = { lines: 5 }
    doc[changed] = html(paragraphs[changed]!)
    cache.dropRange(changed, changed)
    const change = await layout.planBlocksChanged(changed, changed, changed, { block: 40, offset: 0, y0: 0 }, () => true, false)
    change!()
    expect(layout.regions.length).toBeGreaterThan(1)                     // the kept pages stand beside the new ones; the layout goes on from the new to them
  })

  it('keep-with-next: the paragraph before a grown paragraph goes to the next page with it', async () => {
    const paragraphs: Paragraph[] = []
    for (let page = 0; page < 40; page++) paragraphs.push({ lines: 3 }, { lines: 2 }, { lines: 2, keepNext: true }, { lines: 2 })
    const { doc, cache, layout } = setUp(paragraphs)
    await layOutWhole(layout)
    const kept = 4 * 20 + 2, grown = kept + 1                            // page 21: 3 + 2 + [2 keep-with-next] + 2 = 9 lines
    expect(startsOf(layout)).toContain(4 * 20)
    paragraphs[grown] = { lines: 5 }                                    // 3 + 2 + 2 + 5 = 12: the grown one moves on
    doc[grown] = html(paragraphs[grown]!)
    cache.dropRange(grown, grown)
    const change = await layout.planBlocksChanged(grown, grown, grown, { block: 8, offset: 0, y0: 0 }, () => true, true)
    change!()
    const starts = startsOf(layout)
    expect(starts).toContain(kept)                                      // the kept paragraph starts the next page with it
    expect(starts).not.toContain(grown)
    expect(starts).toEqual(await expectedStarts(paragraphs))
  })
})

/** The blocks an edit changed weigh what their text is long once they are laid out, in place or not; the others keep the index's weight. */
describe('PagedLayout: the weights after an edit', () => {
  const text = (length: number) => `<p data-lines="1">${'x'.repeat(length - 1)}&amp;</p>`
  /** Without what each block adds beside its text. */
  const textWeight = (layout: PagedLayout, first: number, end = first + 1) => layout.weight(first, end) - (end - first) * 40
  it('two blocks pasted, a paragraph typed into and one changed in place: each its own', async () => {
    const { doc, cache, layout } = setUp(pattern(200))
    await layOutWhole(layout)
    doc.splice(100, 1, text(7), text(900))
    cache.splice(100, 100, 101, {})
    layout.blocksEdited(100, 100, 101)
    layout.refreshBlockCount()
    ;(await layout.planBlocksChanged(100, 100, 101, { block: 130, offset: 0, y0: 0 }, () => true, false))!()
    expect([99, 100, 101, 102].map((block) => textWeight(layout, block))).toEqual([50, 7, 900, 50])
    doc[60] = text(400)
    doc[62] = text(300)
    for (const block of [60, 62]) cache.dropRange(block, block)
    layout.blocksEdited(60, 60, 60)
    layout.blocksChangedInPlace([62, 62])
    ;(await layout.planBlocksChanged(60, 62, 62, { block: 130, offset: 0, y0: 0 }, () => true, true))!()
    expect([59, 60, 61, 62, 63].map((block) => textWeight(layout, block))).toEqual([50, 400, 1, 300, 50])
  })
  it('new endnotes weigh their estimate, not the last paragraph', () => {
    const { layout, source } = setUp(pattern(100))
    const weights = new Int32Array(100).fill(10)
    weights[99] = 3_000
    let count = 103
    Object.assign(source, { weights, weightPast: 240, weighedBlockCount: () => 100, knownBlockCount: () => count })
    layout.refreshBlockCount()
    expect(textWeight(layout, 100, 103)).toBe(720)
    count = 104
    layout.blocksEdited(99, 102, 103)
    layout.refreshBlockCount()
    expect(textWeight(layout, 99)).toBe(3_000)
    expect(textWeight(layout, 100, 104)).toBe(960)
  })
})
