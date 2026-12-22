import { describe, expect, it } from 'vitest'
import { withEndnotes } from '../../../../FastDocView/paged-view/src/pagedEndnotes'
import type { PagedDocumentSource, PagedEndnotes } from '../../../../FastDocView/paged-view/src'

/** The document with its endnotes says how far its sections are final, as the document alone does: the layout stops there. */
describe('withEndnotes: settledBlockCount', () => {
  let isComplete = false
  const source = { weights: new Int32Array(100), knownBlockCount: () => 100, isIndexComplete: () => isComplete, settledBlockCount: () => isComplete ? 100 : 40 } as unknown as PagedDocumentSource
  const endnotes = { count: () => 3 } as unknown as PagedEndnotes

  it('while the index builds: the document\'s own count', () => {
    isComplete = false
    expect(withEndnotes(source, endnotes).settledBlockCount!()).toBe(40)
  })
  it('once it is complete: every block, the endnotes too', () => {
    isComplete = true
    expect(withEndnotes(source, endnotes).settledBlockCount!()).toBe(103)
  })
  it('a document that has none: none', () => {
    expect(withEndnotes({ ...source, settledBlockCount: undefined }, endnotes).settledBlockCount).toBeUndefined()
  })
})
