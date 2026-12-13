import { describe, expect, it } from 'vitest'
import { revealScroll } from './fastDocViewReveal'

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
