import { describe, expect, it } from 'vitest'
import { applyRevealScroll, revealScroll, validRevealDelta } from './fastDocViewReveal'

const view = { top: 0, bottom: 600 }
describe('revealScroll (viewLines.ts CenterIfOutsideViewport)', () => {
  it('no scroll for a box inside the viewport', () => expect(revealScroll(view, { top: 100, bottom: 120 }, () => null)).toBeNull())
  it('centres a box outside the viewport', () => expect(revealScroll(view, { top: 1000, bottom: 1020 }, () => null)).toBe(710))
  it('a tall block: the match inside the viewport is not scrolled to', () =>
    expect(revealScroll(view, { top: -500, bottom: 2000 }, () => ({ top: 300, bottom: 320 }))).toBeNull())
  it('a tall block: a match outside is centred', () =>
    expect(revealScroll(view, { top: -500, bottom: 2000 }, () => ({ top: 1000, bottom: 1020 }))).toBe(710))
  it('a match taller than the viewport goes to its top', () =>
    expect(revealScroll(view, { top: -500, bottom: 3000 }, () => ({ top: 700, bottom: 1500 }))).toBe(700))
})

describe('revealScroll without a match rect', () => {
  it('a tall block with its top outside goes to its top', () => expect(revealScroll(view, { top: 900, bottom: 3000 }, () => null)).toBe(900))
  it('a tall block with its top inside goes to its top too (newScrollTop = boxStartY)', () => expect(revealScroll(view, { top: 100, bottom: 3000 }, () => null)).toBe(100))
})

describe('validRevealDelta (scrollable.ts withScrollPosition)', () => {
  it('kept inside the scroll range', () => expect(validRevealDelta(300, 100, 5000, 600)).toBe(300))
  it('clamped at the end', () => expect(validRevealDelta(300, 4300, 5000, 600)).toBe(100))
  it('clamped at the start', () => expect(validRevealDelta(-300, 20, 5000, 600)).toBe(-20))
})

describe('applyRevealScroll', () => {
  const scrolled = (delta: number) => {
    const asked: ScrollToOptions[] = []
    applyRevealScroll({ scrollTop: 100, scrollHeight: 10_000, clientHeight: 600, scrollTo: (to: ScrollToOptions) => asked.push(to) } as unknown as HTMLElement, delta)
    return asked
  }
  it('goes there at once, however far (VS Code: smoothScrolling is off by default)', () => expect(scrolled(5000)).toEqual([{ top: 5100, behavior: 'instant' }]))
  it('stays where it is when the reveal has nowhere to go', () => expect(scrolled(0)).toEqual([]))
})
