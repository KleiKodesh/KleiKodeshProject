import { describe, expect, it } from 'vitest'
import { isOnPage } from './isOnPage'

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height })

describe('isOnPage', () => {
  const page = box(100, 100, 600, 900)
  it('tells what stands in the text area from what a page cuts off above, below and beside it', () => {
    expect(isOnPage(box(150, 300, 40, 18), page)).toBe(true)
    expect(isOnPage(box(150, 95, 40, 18), page)).toBe(true)
    expect(isOnPage(box(150, 60, 40, 18), page)).toBe(false)
    expect(isOnPage(box(150, 1010, 40, 18), page)).toBe(false)
    expect(isOnPage(box(1400, 300, 40, 18), page)).toBe(false)
  })
  it('a mark in a row not laid out here is on no page, also where the page covers the corner of the window', () => {
    expect(isOnPage(box(0, 0, 0, 0), page)).toBe(false)
    expect(isOnPage(box(0, 0, 0, 0), box(-300, -500, 1800, 2700))).toBe(false)
  })
})
