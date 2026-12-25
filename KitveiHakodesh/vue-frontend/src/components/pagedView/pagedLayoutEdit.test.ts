import { describe, expect, it } from 'vitest'
import { PagedLayout, type PagedRun } from '../../../../FastDocView/paged-view/src/pagedLayout'
import { PagedBlockCache } from '../../../../FastDocView/paged-view/src/pagedBlockCache'
import { DEFAULT_SECTION } from '../../../../FastDocView/paged-view/src/pagedGeometry'
import type { PagedDocumentSource } from '../../../../FastDocView/paged-view/src/pagedDocumentSource'
import type { MeasuredPass, PagedMeasurer } from '../../../../FastDocView/paged-view/src/pagedMeasurer'
import { compareStarts, isTextOffset, keepsWithNext, placeOffset, type PageStart } from '../../../../FastDocView/paged-view/src/pagedFlow'

/**
 * PagedLayout's edit planning over a stand-in measurer (the real one is Chromium's multi-column layout): a page holds
 * LINES_PER_PAGE lines, a paragraph is never split, and a paragraph marked keep-with-next goes to the next page with the
 * paragraph after it when that one does not fit beside it (Word's keepNext; LibreOffice sw/source/core/layout/flowfrm.cxx).
 */
const LINES_PER_PAGE = 10

interface Paragraph { lines: number; keepNext?: boolean; table?: boolean }
/** A table block: one row whose first cell's paragraph keeps with the next (PagedLayout keepsWithNext reads it as Word does). */
const html = (p: Paragraph) => p.table
  ? `<table data-lines="${p.lines}"><tr${p.keepNext ? ' data-row-keep' : ''}><td><p>x</p></td></tr></table>`
  : `<p data-lines="${p.lines}"${p.keepNext ? ' data-keep-next' : ''}>x</p>`
const linesOf = (h: string) => Number(/data-lines="(\d+)"/.exec(h)![1])
/** As buildFlow gives the keep class: a paragraph with data-keep-next, a table whose rows keep as Word's (keepsWithNext). */
const keeps = keepsWithNext

function setUp(paragraphs: Paragraph[], pagesPerPass?: number) {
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
  /** Each measure call's first block and the block after its last item. */
  const calls: { from: number; end: number }[] = []
  const measurer = {
    measured: new Array(6).fill(0) as number[],
    measuredColumns: new Array(6).fill(0) as number[],
    /** An edit drops the table laid out for the passes in it; this measurer holds none. */
    forgetTable(): void {},
    measure(geometry: { bodyHeight: number } | undefined, _sections: unknown, start: PageStart, items: { index: number; html: string }[], isEnd: boolean): MeasuredPass {
      calls.push({ from: start.block, end: items.length > 0 ? items[items.length - 1]!.index + 1 : start.block })
      const starts: PageStart[] = [{ block: start.block, offset: 0, y0: 0 }]
      let used = 0
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!
        measuredBlocks.push(item.index)
        const lines = linesOf(item.html)
        // a keep-with-next chain goes as one troop with the paragraph after it (LibreOffice SwFlowFrame::CheckKeep): its lines from
        // here to the first paragraph that does not keep, inclusive - as far as the items given reach
        let together = lines
        for (let k = i; keeps(items[k]!.html) && items[k + 1]; k++) together += linesOf(items[k + 1]!.html)
        const startsChain = i === 0 || !keeps(items[i - 1]!.html)
        if (used > 0 && (used + lines > LINES_PER_PAGE || (startsChain && together <= LINES_PER_PAGE && used + together > LINES_PER_PAGE))) {
          starts.push({ block: item.index, offset: 0, y0: 0 })
          used = 0
        }
        used += lines
      }
      return { starts, footnotes: new Map(), isComplete: isEnd, trailingBlanks: 0, milliseconds: 0, laidOutHeight: 0, laidOutColumnsHeight: 0, bodyHeight: geometry?.bodyHeight ?? 0 }
    },
  } as unknown as PagedMeasurer
  const cache = new PagedBlockCache(source)
  const layout = new PagedLayout(source, cache, measurer, pagesPerPass)
  return { doc, cache, layout, measuredBlocks, measurer, calls, source }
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

  it('a paper change with the pages the reader is at laid out first: the pages after them meet the ones before, as one measure of the whole', async () => {
    // two paragraphs a page; on the new paper the first fills a page alone, so every break after it moves by one
    const before = Array.from({ length: 60 }, () => ({ lines: 5 })), after = before.map((p, i) => i === 0 ? { lines: 10 } : p)
    const { doc, cache, layout } = setUp(before, 3)
    await layOutWhole(layout)
    doc[0] = html(after[0]!); cache.splice(0, 0, 0, {})
    // the blocks not laid out on the new paper yet, as PagedView.reflowing: a step's own are taken out before it is measured
    let old = after.map((_, i) => i)
    const step = async (first: number, last: number) => {
      old = old.filter(block => block < first || block > last)
      ;(await layout.planBlocksChanged(first, last, last, null, () => true, false, block => old.includes(block)))!()
    }
    await step(20, 31)                                                   // the shown pages, from where the old page there starts
    for (const [first, last] of [[0, 9], [10, 19], [32, 39], [40, 59]] as const) await step(first, last)
    expect(startsOf(layout)).toEqual(await expectedStarts(after))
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

  /** The page starts of one measure over the whole document (the stand-in's own breaks, no passes): what the passes must give. */
  const wholeStarts = (paragraphs: Paragraph[]) => {
    const { measurer } = setUp(paragraphs)
    const items = paragraphs.map((p, index) => ({ index, html: html(p) }))
    return measurer.measure(undefined as never, [], { block: 0, offset: 0, y0: 0 }, items, true, undefined, undefined).starts.map(start => start.block)
  }

  it('keep-with-next chains of a page or less across pass ends: the same pages as one measure of the whole document', async () => {
    // runs of 2-4 one-line paragraphs keeping with the next, every few paragraphs: some cross the end of a pass
    const paragraphs = pattern(2000).map((p, i) => (i % 9 < 3 ? { lines: 1, keepNext: true } : p))
    const { layout } = setUp(paragraphs)
    await layOutWhole(layout)
    expect(startsOf(layout)).toEqual(wholeStarts(paragraphs))
  })

  it('a keep-with-next run longer than a page: laid out to the end, never a page given up again and again', async () => {
    // 400 one-line paragraphs that all keep with the next (40 pages of one chain) inside ordinary text
    const paragraphs = pattern(1200)
    for (let i = 300; i < 700; i++) paragraphs[i] = { lines: 1, keepNext: true }
    const { layout, measuredBlocks } = setUp(paragraphs)
    await layOutWhole(layout)
    const run = (layout.regions[0] as { kind: 'run'; run: PagedRun }).run
    expect(run.next).toBeNull()
    // measured: each block about once per pass that reaches it (a pass lays out a page past its aim) - a pass starting inside the
    // chain that gave up a page each time would measure the chain's blocks over and over
    expect(measuredBlocks.length).toBeLessThan(paragraphs.length * 3)
    expect(startsOf(layout).length).toBeGreaterThan(40)
  })

  /**
   * A keep chain at the end of the first background pass (blocks E-3..E-1, E the block after the pass's last one) that fits on
   * its page as far as the pass sees it, but not with block E (5 lines) - the whole document moves the chain to the next page.
   * E is found from the measure calls (the pass ends by block weight, which the content does not change; the lines of block 1
   * shift every later block so the chain's page holds 3-7 lines before it). Returns the document, E and the pass's start.
   */
  async function chainAtPassEnd(pagesPerPass: number, table: boolean) {
    const build = (pad: number, end: number | null): Paragraph[] => {
      const paragraphs: Paragraph[] = Array.from({ length: 600 }, () => ({ lines: 1 }))
      paragraphs[1] = { lines: 1 + pad }
      if (end !== null) {
        for (let k = end - 3; k < end; k++) paragraphs[k] = { lines: 1, keepNext: true, table: table && k === end - 3 }
        paragraphs[end] = { lines: 5 }
      }
      return paragraphs
    }
    const passEnd = async (paragraphs: Paragraph[]) => {
      const { layout, calls } = setUp(paragraphs, pagesPerPass)
      await layOutWhole(layout)
      const pass = calls.find(call => call.from > 0)!
      return pass
    }
    for (let pad = 0; pad < 8; pad++) {
      const { end } = await passEnd(build(pad, null))
      const paragraphs = build(pad, end)
      const pass = await passEnd(paragraphs)
      if (pass.end !== end) continue                                       // the chain moved the pass's end: another pad
      const whole = wholeStarts(paragraphs)
      if (!whole.includes(end - 3)) continue                               // the whole document does not move the chain: another pad
      return { paragraphs, end, from: pass.from }
    }
    throw new Error('no layout puts a chain at a pass end')
  }

  // A chain that fits on a page lies whole on the page a pass drops (the layout never breaks it), so the next pass lays it out
  // with its end: no cut at the pass's end is needed (PagedLayout.measurePass).
  it('a keep chain at a pass end, not on the pass\'s first page: laid out again by the next pass, the chain moves whole', async () => {
    const { paragraphs, end, from } = await chainAtPassEnd(3, false)
    const { layout } = setUp(paragraphs, 3)
    await layOutWhole(layout)
    const starts = startsOf(layout)
    const passPages = starts.filter(block => block >= from && block < end)
    expect(passPages[0]).toBeLessThan(end - 3)                             // not on the pass's first page
    expect(starts).toContain(end - 3)
    expect(starts).toEqual(wholeStarts(paragraphs))
  })

  it('a keep chain at a pass end with passes of one page: laid out again by the next pass, the chain moves whole', async () => {
    const { paragraphs } = await chainAtPassEnd(1, false)
    const { layout } = setUp(paragraphs, 1)
    await layOutWhole(layout)
    expect(startsOf(layout)).toEqual(wholeStarts(paragraphs))
  })

  it('a table whose rows keep with the next heads a keep chain at a pass end: moved with it, as Word does', async () => {
    const { paragraphs, end } = await chainAtPassEnd(3, true)
    const { layout } = setUp(paragraphs, 3)
    await layOutWhole(layout)
    expect(startsOf(layout)).toContain(end - 3)
    expect(startsOf(layout)).toEqual(wholeStarts(paragraphs))
  })

  it('a table whose rows keep with the next goes to the next page with the paragraph after it', async () => {
    const paragraphs: Paragraph[] = [{ lines: 6 }, { lines: 2, keepNext: true, table: true }, { lines: 4 }, ...pattern(40)]
    expect(wholeStarts(paragraphs)).toContain(1)                          // 6 + 2 fit, 6 + 2 + 4 do not: the table moves on
    const { layout } = setUp(paragraphs)
    await layOutWhole(layout)
    expect(startsOf(layout)).toContain(1)
    expect(startsOf(layout)).toEqual(wholeStarts(paragraphs))
  })
})

describe('PagedLayout: every page start is after the one before it', () => {
  /** A measurer whose first `stuck` tries of block 2 start the next page where that page starts. */
  function stuckAt(stuck: number, height: number) {
    const { layout, measurer } = setUp(Array.from({ length: 6 }, () => ({ lines: 10 })))
    const plain = measurer.measure.bind(measurer), tries: PageStart[] = []
    let isFirst = true
    Object.assign(measurer, {
      measure(...args: Parameters<PagedMeasurer['measure']>) {
        const start = args[2], pass = plain(...args)
        if (start.block === 0 && isFirst) { isFirst = false; pass.starts[2] = { block: 2, offset: 5, y0: 0, repeatsHeader: true }; pass.starts.length = 3; pass.isComplete = false }
        pass.starts[0] = start
        if (start.block !== 2 || !isTextOffset(start.offset)) return pass
        tries.push(start)
        if (tries.length <= stuck) { pass.starts[1] = { ...start }; pass.starts.length = 2; pass.isComplete = false }
        return pass
      },
      withoutHeader: ({ block, offset }: PageStart) => ({ block, offset, y0: 40 }),
      blockHeight: () => height,
    })
    return { layout, tries }
  }
  const all = (layout: PagedLayout) => { const { pages } = (layout.regions[0] as { kind: 'run'; run: PagedRun }).run; return Array.from({ length: pages.length }, (_, i) => pages.startAt(i)) }

  it('a page that makes no progress goes without its repeated header rows', async () => {
    const { layout, tries } = stuckAt(1, 0)
    await layOutWhole(layout)
    expect(tries.length).toBe(2)
    expect(all(layout).map(start => start.block)).toEqual([0, 1, 2, 3, 4, 5])
    expect(all(layout)[2]).toEqual({ block: 2, offset: 5, y0: 40 })
  })

  it('then breaks wherever it is full', async () => {
    const { layout, tries } = stuckAt(2, 0)
    await layOutWhole(layout)
    expect(tries.length).toBe(3)
    expect(all(layout)[2]).toEqual({ block: 2, offset: 5, y0: 40, breaksAnywhere: true })
    expect(all(layout).map(start => start.block)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('at last cuts the block at the page height, and the next page goes on from the cut', async () => {
    const { layout } = stuckAt(1000, 100_000)
    await layOutWhole(layout)
    const starts = all(layout)
    expect(starts[3]!.block).toBe(2)
    expect(starts[3]!.offset).toBe(placeOffset(6, starts[3]!.y0))
    expect(starts[3]!.y0).toBeGreaterThan(40)
    for (let i = 1; i < starts.length; i++) expect(compareStarts(starts[i]!, starts[i - 1]!)).toBeGreaterThan(0)
    expect(starts.at(-1)!.block).toBe(5)
  })
})

describe('PagedLayout.repaper: the new paper on the pages of the changed sections, whatever edits were announced since', () => {
  const section = (firstBlockIndex: number, pageWidthTwips: number) => ({ ...DEFAULT_SECTION, firstBlockIndex, pageWidthTwips })
  const widths = (layout: PagedLayout) => { const { pages } = (layout.regions[0] as { kind: 'run'; run: PagedRun }).run; return Array.from({ length: pages.length }, (_, i) => Math.round(pages.geometryAt(i).pageWidth)) }

  it('uses the ranges and sections of the change, not the ones an edit after it renumbered', async () => {
    const { layout, source } = setUp(Array.from({ length: 40 }, () => ({ lines: 10 })))
    source.sections = [section(0, 12000), section(20, 12000)]
    await layOutWhole(layout)
    const changed = [section(0, 12000), section(20, 15000)]
    // 10 blocks put in before the change's turn: the source is numbered by them already, the pages not yet
    source.sections = [section(0, 12000), section(30, 15000)]
    layout.repaper([{ first: 20, last: 39 }], changed)
    expect(widths(layout)).toEqual(Array.from({ length: 40 }, (_, i) => i < 20 ? 800 : 1000))
  })

  it('counts the blocks of an edit before the change that is not laid out yet', async () => {
    const { layout, source } = setUp(Array.from({ length: 40 }, () => ({ lines: 10 })))
    source.sections = [section(0, 12000), section(20, 12000)]
    await layOutWhole(layout)
    // the edit put 5 blocks after block 2: the section's first block is 25 where the pages still say 20
    layout.repaper([{ first: 25, last: 44 }], [section(0, 12000), section(25, 15000)], block => block > 2 ? block + 5 : block)
    expect(widths(layout)).toEqual(Array.from({ length: 40 }, (_, i) => i < 20 ? 800 : 1000))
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
