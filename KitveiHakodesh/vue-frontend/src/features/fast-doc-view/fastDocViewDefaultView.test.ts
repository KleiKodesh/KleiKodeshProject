import { describe, expect, it } from 'vitest'
import { isDefaultLook, lookAsTabState, openingLook, type FastDocViewLook } from './fastDocViewDefaultView'

const CONTINUOUS: FastDocViewLook = { pagesView: false, zoom: 130, notesZoom: 110, pagesFit: null, pagesScroll: 'vertical', pagesSpread: 'none' }

describe('the look a document opens in', () => {
  it('is pages fitted to the window until a default is set', () => {
    expect(openingLook(null, null)).toMatchObject({ pagesView: true, zoom: 100, pagesFit: 'auto' })
  })
  it('is the default in a new tab, and the tab\'s own choices win over it', () => {
    expect(openingLook(null, CONTINUOUS)).toEqual(CONTINUOUS)
    expect(openingLook({ fastDocViewZoom: 100, fastDocViewPagesFit: 'manual' }, CONTINUOUS)).toEqual({ ...CONTINUOUS, zoom: 100 })
  })
  it('comes back from the tab as it was', () => {
    const fitted: FastDocViewLook = { ...CONTINUOUS, pagesView: true, pagesFit: 'auto' }
    for (const look of [CONTINUOUS, fitted]) expect(openingLook(lookAsTabState(look), null)).toEqual(look)
  })
  it('knows when it is the default already', () => {
    expect(isDefaultLook(openingLook(null, null), null)).toBe(true)
    expect(isDefaultLook(CONTINUOUS, null)).toBe(false)
    expect(isDefaultLook(CONTINUOUS, CONTINUOUS)).toBe(true)
    expect(isDefaultLook({ ...CONTINUOUS, zoom: 120 }, CONTINUOUS)).toBe(false)
    // pages that fit the window: the zoom follows the window and is no choice of the reader
    expect(isDefaultLook({ ...openingLook(null, null), zoom: 73 }, null)).toBe(true)
  })
})
