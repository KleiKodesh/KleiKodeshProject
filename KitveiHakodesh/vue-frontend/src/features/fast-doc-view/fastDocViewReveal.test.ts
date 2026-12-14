import { describe, expect, it } from 'vitest'
import { applyRevealScroll, futureScrollTop, revealScroll, validRevealDelta } from './fastDocViewReveal'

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
  it('a long reveal near the end becomes a short one', () => expect(Math.abs(validRevealDelta(500, 4390, 5000, 600))).toBe(10))
})

describe('applyRevealScroll from the future viewport (getFutureScrollPosition)', () => {
  function fakeViewport() {
    const viewport = {
      scrollTop: 0, scrollHeight: 10_000, clientHeight: 600,
      scrolls: [] as { top: number; behavior: ScrollBehavior }[],
      scrollTo(options: { top: number; behavior: ScrollBehavior }) { this.scrolls.push(options); if (options.behavior === 'instant') this.scrollTop = options.top },
      listenersByType: new Map<string, (() => void)[]>(),
      addEventListener(type: string, listener: () => void, options?: { signal?: AbortSignal }) {
        const list = this.listenersByType.get(type) ?? []
        list.push(listener)
        this.listenersByType.set(type, list)
        options?.signal?.addEventListener('abort', () => { const at = list.indexOf(listener); if (at >= 0) list.splice(at, 1) })
      },
      fire(type: string) { [...(this.listenersByType.get(type) ?? [])].forEach((listener) => listener()) },
      end() { this.fire('scrollend') },
    }
    return viewport
  }

  it('a reveal during a smooth scroll starts from its target; scrollend clears it', () => {
    const viewport = fakeViewport()
    const element = viewport as unknown as HTMLElement
    expect(applyRevealScroll(element, 2000, 20).behavior).toBe('smooth')
    expect(futureScrollTop(element)).toBe(2000)
    viewport.scrollTop = 700                              // the animation under way
    applyRevealScroll(element, 500, 20)
    expect(viewport.scrolls.at(-1)).toEqual({ top: 2500, behavior: 'smooth' })
    viewport.scrollTop = 2500
    viewport.end()
    expect(futureScrollTop(element)).toBe(2500)           // the current position again
  })

  it('one line from the current position: at once', () => {
    const viewport = fakeViewport()
    viewport.scrollTop = 100
    expect(applyRevealScroll(viewport as unknown as HTMLElement, 15, 20)).toEqual({ behavior: 'instant', delta: 15 })
    expect(viewport.scrollTop).toBe(115)
  })
})

describe('a smooth reveal cut off by the user', () => {
  it('a wheel clears the future target (scrollend may not come)', () => {
    const viewport = {
      scrollTop: 0, scrollHeight: 10_000, clientHeight: 600,
      listenersByType: new Map<string, (() => void)[]>(),
      scrollTo() {},
      addEventListener(type: string, listener: () => void) { const list = this.listenersByType.get(type) ?? []; list.push(listener); this.listenersByType.set(type, list) },
    }
    const element = viewport as unknown as HTMLElement
    applyRevealScroll(element, 3000, 20)
    expect(futureScrollTop(element)).toBe(3000)
    viewport.scrollTop = 900
    viewport.listenersByType.get('wheel')!.forEach((listener) => listener())
    expect(futureScrollTop(element)).toBe(900)
  })

  it('a typing key and a click keep the target; a scroll key clears it', () => {
    const viewport = {
      scrollTop: 0, scrollHeight: 10_000, clientHeight: 600,
      listenersByType: new Map<string, ((event?: unknown) => void)[]>(),
      scrollTo() {},
      addEventListener(type: string, listener: (event?: unknown) => void) { const list = this.listenersByType.get(type) ?? []; list.push(listener); this.listenersByType.set(type, list) },
    }
    const element = viewport as unknown as HTMLElement
    applyRevealScroll(element, 3000, 20)
    expect(viewport.listenersByType.has('pointerdown')).toBe(false)
    viewport.scrollTop = 900
    viewport.listenersByType.get('keydown')!.forEach((listener) => listener({ key: 'א' }))
    expect(futureScrollTop(element)).toBe(3000)
    // in the editor a space types, an arrow and Home / End move the caret: the target stays
    for (const key of [' ', 'ArrowDown', 'Home', 'End']) {
      viewport.listenersByType.get('keydown')!.forEach((listener) => listener({ key, target: { isContentEditable: true } }))
      expect(futureScrollTop(element)).toBe(3000)
    }
    viewport.listenersByType.get('keydown')!.forEach((listener) => listener({ key: 'PageDown' }))
    expect(futureScrollTop(element)).toBe(900)
  })

  it('a space in a viewport that is not edited scrolls: it clears the target', () => {
    const viewport = {
      scrollTop: 0, scrollHeight: 10_000, clientHeight: 600,
      listenersByType: new Map<string, ((event?: unknown) => void)[]>(),
      scrollTo() {},
      addEventListener(type: string, listener: (event?: unknown) => void) { const list = this.listenersByType.get(type) ?? []; list.push(listener); this.listenersByType.set(type, list) },
    }
    const element = viewport as unknown as HTMLElement
    applyRevealScroll(element, 3000, 20)
    viewport.scrollTop = 700
    viewport.listenersByType.get('keydown')!.forEach((listener) => listener({ key: ' ', target: { isContentEditable: false } }))
    expect(futureScrollTop(element)).toBe(700)
  })
})
