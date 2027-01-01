import { describe, expect, it } from 'vitest'
import { BlockNotDeliveredError, PagedBlockCache } from '../../../../FastDocView/paged-view/src/pagedBlockCache'
import { shortenFlow, type BlockHeight } from '../../../../FastDocView/paged-view/src/pagedKeptHeights'
import type { PagedBlock, PagedDocumentSource } from '../../../../FastDocView/paged-view/src/pagedDocumentSource'

/** A source whose fetches answer only when the test lets them (each answer with the HTML of its version). */
function heldSource() {
  const waiting: { first: number; count: number; resolve: (blocks: PagedBlock[]) => void }[] = []
  let version = 'old'
  let calls = 0
  const source = {
    knownBlockCount: () => 100,
    renderBlocks: (first: number, count: number) => { calls++; return new Promise<PagedBlock[]>((resolve) => { waiting.push({ first, count, resolve }) }) },
  } as unknown as PagedDocumentSource
  const answer = () => {
    const fetch = waiting.shift()!
    fetch.resolve(Array.from({ length: fetch.count }, (_, i) => ({ index: fetch.first + i, kind: 'paragraph', html: `${version} ${fetch.first + i}` }) as unknown as PagedBlock))
  }
  return { source, waiting, answer, setVersion: (v: string) => { version = v }, calls: () => calls }
}

const ticks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

describe('PagedBlockCache: splice', () => {
  const block = (index: number, more: Partial<PagedBlock> = {}): PagedBlock => ({ index, html: `block ${index}`, ...more })
  const filled = (count: number, more: (index: number) => Partial<PagedBlock> = () => ({})) => {
    const cache = new PagedBlockCache({ knownBlockCount: () => count } as unknown as PagedDocumentSource)
    for (let index = 0; index < count; index++) cache.store(block(index, more(index)))
    return cache
  }

  it('the blocks after an edit stay, under their new number; the edited ones go', () => {
    const cache = filled(10)
    expect(cache.splice(3, 4, 6, {})).toEqual([])
    expect([3, 4, 5, 6].map((index) => cache.peek(index))).toEqual([undefined, undefined, undefined, undefined])
    expect(cache.peek(2)).toEqual(block(2))
    expect(cache.peek(7)).toEqual({ index: 7, html: 'block 5' })
    expect(cache.peek(11)).toEqual({ index: 11, html: 'block 9' })
    cache.splice(3, 8, 3, {})
    expect(cache.peek(4)).toEqual({ index: 4, html: 'block 7' })
  })
  it('more blocks pasted than a call takes as arguments', () => {
    const cache = filled(10)
    cache.splice(3, 3, 200_003, {})
    expect(cache.peek(200_004)).toEqual({ index: 200_004, html: 'block 4' })
    expect(cache.has(3, 1)).toBe(false)
  })
  it('the blocks an edit reaches go: named by a range, or reading other blocks when the count changed', () => {
    const cache = filled(10, (index) => index === 8 ? { readsOtherBlocks: true } : {})
    expect(cache.splice(3, 3, 3, {})).toEqual([])
    expect(cache.splice(3, 3, 4, {})).toEqual([9])
    expect(cache.splice(0, 0, 0, { beside: [5, 6] })).toEqual([5, 6])
    expect(cache.peek(7)).toEqual({ index: 7, html: 'block 6' })
  })
  it('only the counted fields inside the told range go, wherever the edit is', () => {
    const cache = filled(20, (index) => index % 5 === 0 ? { showsCounter: true } : {})
    expect(cache.splice(3, 3, 3, { counted: { first: 4, end: 15 } })).toEqual([5, 10])
    expect(cache.peek(6)).toEqual({ index: 6, html: 'block 6' })
    expect(cache.peek(15)).toEqual({ index: 15, html: 'block 15', showsCounter: true })
  })
  it('over its bound the block read longest ago goes first, moved ones as the others', async () => {
    const source = { knownBlockCount: () => 100, renderBlocks: async (first: number) => [{ index: first, html: 'x'.repeat(40) }] } as unknown as PagedDocumentSource
    const cache = new PagedBlockCache(source, 100, 1)
    await cache.get(5, 1)
    await cache.get(6, 1)
    cache.splice(0, 0, 1, {})
    cache.peek(6)                          // block 5 before the edit
    await cache.get(20, 1)
    expect([cache.has(6, 1), cache.has(7, 1), cache.has(20, 1)]).toEqual([true, false, true])
  })
})

describe('kept heights', () => {
  const height = (more: Partial<BlockHeight> = {}): BlockHeight => ({ key: 'a4', units: 640, isExact: true, isBeside: false, keepsNext: false, turnsPage: false, ...more })
  const measured = (count: number) => {
    const cache = new PagedBlockCache({ knownBlockCount: () => count } as unknown as PagedDocumentSource)
    for (let index = 0; index < count; index++) cache.store({ index, html: `block ${index}` })
    for (let index = 0; index < count; index++) cache.keepHeight(index, height())
    return cache
  }
  const near = (cache: PagedBlockCache, count: number) => Array.from({ length: count }, (_, index) => index).filter((index) => !cache.heightOf(index)?.isExact)

  it('an edit leaves its own blocks and one to each side without an exact height, the others move with theirs', () => {
    const cache = measured(10)
    cache.splice(4, 4, 5, {})
    expect(near(cache, 11)).toEqual([3, 4, 5, 6])
    expect(cache.heightOf(3)).toEqual(height({ isExact: false }))
    expect(cache.heightOf(4)).toBeUndefined()
    // a pass that read block 5 before the edit has it under another number now
    expect([cache.isHeldAs(5, 'block 5'), cache.isHeldAs(6, 'block 5')]).toEqual([false, true])
  })
  it('so do a block typed into, one drawn again and one evicted; the same HTML again changes nothing', () => {
    const cache = measured(10)
    cache.store({ index: 2, html: 'block 2' })
    expect(near(cache, 10)).toEqual([])
    cache.store({ index: 2, html: 'block 2 typed' })
    expect(near(cache, 10)).toEqual([1, 2, 3])
    cache.dropRange(7, 8)
    expect(near(cache, 10)).toEqual([1, 2, 3, 6, 7, 8, 9])
  })
  it('an exact height stays when a later flow saw the block only in part, not at another page size', () => {
    const cache = measured(1)
    cache.keepHeight(0, height({ units: 600, isExact: false }))
    expect(cache.heightOf(0)).toEqual(height())
    cache.keepHeight(0, height({ key: 'a5', isExact: false }))
    expect(cache.heightOf(0)?.key).toBe('a5')
  })

  const flow = (heights: (BlockHeight | undefined)[]) => shortenFlow({
    items: heights.map((_, index) => ({ index, html: `${index}` })), start: { block: 0, offset: 0, y0: 0 }, bodyHeight: 100, unitsPerPixel: 64,
    heightOf: (index) => heights[index], estimate: () => 10, isFirstOfSection: (index) => index === 0, real: [],
  }).map((item) => item.kept ? [item.index, item.kept.last] : item.index)
  it('with no height known every block is laid out itself', () => {
    expect(flow(new Array(30).fill(undefined))).toEqual(Array.from({ length: 30 }, (_, index) => index))
  })
  it('the blocks between two page ends stand as one box; two before to three after an end are laid out', () => {
    expect(flow(new Array(26).fill(height()))).toEqual([0, [1, 7], 8, 9, 10, 11, 12, 13, [14, 17], 18, 19, 20, 21, 22, 23, 24, 25])
  })
  it('a chain of blocks that stay together is laid out whole where a page ends in it', () => {
    const heights = new Array(26).fill(height())
    for (let index = 6; index < 10; index++) heights[index] = height({ keepsNext: true })
    expect(flow(heights).slice(0, 10)).toEqual([0, [1, 3], 4, 5, 6, 7, 8, 9, 10, 11])
  })
})

describe('PagedBlockCache: dropRange during a get()', () => {
  it('a block dropped while its fetch is out is fetched again and delivered on the 2nd attempt', async () => {
    const { source, waiting, answer, setVersion, calls } = heldSource()
    const cache = new PagedBlockCache(source, 1_000_000, 10)
    const read = cache.get(5, 1)
    await ticks()
    cache.dropRange(5, 5)                  // the file changed after the fetch began
    answer()                               // the old HTML: not stored
    await ticks()
    expect(waiting).toHaveLength(1)        // asked again
    setVersion('new')
    answer()
    const [block] = await read
    expect(block!.html).toBe('new 5')
    expect(calls()).toBe(2)
  })

  it('a block dropped on every attempt fails as not delivered after 3 attempts', async () => {
    const { source, waiting, answer, calls } = heldSource()
    const cache = new PagedBlockCache(source, 1_000_000, 10)
    const read = cache.get(5, 1).then(() => null, (error: unknown) => error)
    for (let attempt = 0; attempt < 10 && waiting.length; attempt++) {
      cache.dropRange(5, 5)
      answer()
      await ticks()
    }
    expect(await read).toBeInstanceOf(BlockNotDeliveredError)
    expect(calls()).toBe(4)                // renderBlocks: the first fetch, then 3 attempts
  })
})
