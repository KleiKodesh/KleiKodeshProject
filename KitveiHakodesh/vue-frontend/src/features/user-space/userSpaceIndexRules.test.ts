import { describe, expect, it } from 'vitest'
import { indexesToAdopt, indexesUnusedWithout, filterRootsOf } from './userSpaceIndexRules'

const index = (folder: string, more = {}) => ({ folder, phase: 'ready' as const, lastPassUtcMs: 1, connected: true, ...more })
const never = () => false

describe('indexed folders join the catalog', () => {
  it('adds an index-only folder, not one already there (any case, trailing slash)', () => {
    expect(indexesToAdopt([index('D:\\Books'), index('D:\\Notes')], ['d:\\notes\\'], never)).toEqual(['D:\\Books'])
  })
  it('a catalog folder inside the indexed one does not stand for it', () => {
    expect(indexesToAdopt([index('D:\\Books')], ['D:\\Books\\A'], never)).toEqual(['D:\\Books'])
  })
  it('leaves out HebrewBooks, a missing drive and an index that never opened', () => {
    expect(indexesToAdopt([index('D:\\HB', { isHebrewBooks: true }), index('E:\\X', { connected: false }), index('D:\\Bad', { phase: 'failed', lastPassUtcMs: 0 })], [], never)).toEqual([])
  })
  it('a removed folder whose index an inner catalog folder still uses does not come back', () => {
    expect(indexesToAdopt([index('D:\\Books')], ['D:\\Books\\A'], () => true)).toEqual([])
  })
})

describe('removing a catalog folder', () => {
  it('its index goes with it', () => {
    expect(indexesUnusedWithout('D:\\Books', ['D:\\Notes'], [index('D:\\Books'), index('D:\\Notes')])).toEqual(['D:\\Books'])
  })
  it('stays while an inner folder needs it, and goes with that one', () => {
    expect(indexesUnusedWithout('D:\\Books', ['D:\\Books\\A'], [index('D:\\Books')])).toEqual([])
    expect(indexesUnusedWithout('D:\\Books\\A', [], [index('D:\\Books')])).toEqual(['D:\\Books'])
  })
  it('goes when the inner folder has an index of its own', () => {
    expect(indexesUnusedWithout('D:\\Books', ['D:\\Books\\A'], [index('D:\\Books'), index('D:\\Books\\A')])).toEqual(['D:\\Books'])
  })
  it('an inner folder removed from an indexed one that stays: nothing goes', () => {
    expect(indexesUnusedWithout('D:\\Books\\A', ['D:\\Books'], [index('D:\\Books')])).toEqual([])
  })
  it('never the HebrewBooks index', () => {
    expect(indexesUnusedWithout('D:\\HB', [], [index('D:\\HB', { isHebrewBooks: true })])).toEqual([])
  })
})

describe('the search filter lists', () => {
  const shown = (roots: (string | undefined)[], indexed: string[]) => filterRootsOf(roots, (r) => r, indexed)
  it('every computer folder, indexed or not, no categories', () => {
    expect(shown(['D:\\Books', undefined, 'D:\\Notes'], ['D:\\Notes'])).toEqual(['D:\\Books', 'D:\\Notes'])
  })
  it('a folder inside another listed one is no row of its own', () => {
    expect(shown(['D:\\Books\\A', 'D:\\Books'], ['D:\\Books'])).toEqual(['D:\\Books'])
  })
  it('an indexed folder inside one without an index keeps its own row; one without an index does not', () => {
    expect(shown(['D:\\Books', 'D:\\Books\\A'], ['D:\\Books\\A'])).toEqual(['D:\\Books', 'D:\\Books\\A'])
    expect(shown(['D:\\Books', 'D:\\Books\\A'], [])).toEqual(['D:\\Books'])
  })
  it('the same folder twice is listed once', () => {
    expect(shown(['D:\\A', 'd:\\a\\'], ['D:\\A'])).toEqual(['D:\\A'])
  })
})
