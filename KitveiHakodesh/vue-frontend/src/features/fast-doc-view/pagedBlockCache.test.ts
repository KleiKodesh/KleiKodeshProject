import { describe, expect, it } from 'vitest'
import { BlockNotDeliveredError, PagedBlockCache } from '../../../../FastDocView/paged-view/src/pagedBlockCache'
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
