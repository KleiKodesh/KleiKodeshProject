// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWheelSwipeHandler } from './useTabSwipeNavigation'

const FITS = 800
const ZOOMED = 1200
let page: HTMLElement
let contentWidth = FITS
let fired: string[]
let handle: (event: WheelEvent) => void

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  document.body.innerHTML = '<div style="overflow-x: auto"><p></p></div>'
  const scroller = document.body.firstElementChild as HTMLElement
  Object.defineProperty(scroller, 'clientWidth', { get: () => FITS })
  Object.defineProperty(scroller, 'scrollWidth', { get: () => contentWidth })
  scroller.scrollBy = vi.fn() as never
  page = scroller.firstElementChild as HTMLElement
  contentWidth = FITS
  fired = []
  handle = createWheelSwipeHandler((direction) => fired.push(direction))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const wait = (ms: number) => vi.advanceTimersByTime(ms)
function wheel(init: WheelEventInit, target: EventTarget = page) {
  wait(16)
  const event = new WheelEvent('wheel', init)
  Object.defineProperty(event, 'target', { value: target })
  // jsdom's WheelEvent does not take the modifier keys on every version.
  Object.defineProperty(event, 'ctrlKey', { value: init.ctrlKey ?? false })
  handle(event)
}
const pan = (target?: EventTarget) => { for (let i = 0; i < 20; i++) wheel({ deltaX: 30 }, target) }
/** Each pinch event widens the page AFTER it is handled, as the PDF viewer does; `drift` adds sideways finger travel. */
function pinch(step: number, drift?: WheelEventInit) {
  for (let i = 0; i < 20; i++) {
    wheel({ ctrlKey: true, deltaY: step > 0 ? -5 : 5 })
    contentWidth += step
    if (drift) wheel(drift)
  }
}

describe('a sideways touchpad swipe', () => {
  it('goes back once on a page that fits the window', () => {
    pan()
    expect(fired).toEqual(['previous'])
  })

  it('only scrolls a page wider than the window', () => {
    contentWidth = ZOOMED
    pan()
    expect(fired).toEqual([])
  })
})

describe('a pinch zoom', () => {
  it.each([50, 120, 200, 300])('followed by a sideways drag after %i ms never navigates', (ms) => {
    pinch(20)
    wait(ms)
    pan()
    expect(fired).toEqual([])
  })

  it('with sideways finger drift never navigates, zooming in or out', () => {
    pinch(20, { deltaX: 12 })
    pinch(20, { ctrlKey: true, deltaX: 30 })
    wait(500)
    contentWidth = FITS
    pinch(-1, { deltaX: 12 })
    expect(fired).toEqual([])
  })

  it('that begins in the middle of a scroll never navigates', () => {
    for (let i = 0; i < 10; i++) wheel({ deltaY: 30 })
    pinch(20)
    pan()
    expect(fired).toEqual([])
  })

  it('leaves the swipe working after a pause on a page that still fits', () => {
    pinch(0)
    wait(200)
    pan()
    expect(fired).toEqual(['previous'])
  })
})

describe('a swipe the desktop host forwards (its target is the document)', () => {
  const hover = (...elements: Element[]) =>
    vi.spyOn(document, 'querySelectorAll').mockReturnValue(elements as never)

  it('scrolls the zoomed page under the pointer instead of navigating', () => {
    contentWidth = ZOOMED
    hover(document.body, page.parentElement!, page)
    pan(document)
    expect(fired).toEqual([])
    expect(page.parentElement!.scrollBy).toHaveBeenCalledTimes(20)
    expect(page.parentElement!.scrollBy).toHaveBeenLastCalledWith({ left: 30 })
  })

  it('still navigates over a page that fits, and with the pointer outside the page', () => {
    hover(document.body, page.parentElement!, page)
    pan(document)
    wait(500)
    hover()
    pan(document)
    expect(fired).toEqual(['previous', 'previous'])
  })

  it('a swipe the page itself received is not scrolled a second time', () => {
    contentWidth = ZOOMED
    pan()
    expect(page.parentElement!.scrollBy).not.toHaveBeenCalled()
  })
})
