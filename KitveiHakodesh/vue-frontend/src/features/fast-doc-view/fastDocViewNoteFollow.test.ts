// @vitest-environment jsdom
// The field over a note looks where the note is only after something that may have moved it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'

let resized: () => void
let moved: (seen: { intersectionRatio: number }[]) => void
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IntersectionObserver', class { constructor(callback: typeof moved) { moved = callback } observe() { moved([{ intersectionRatio: 1 }]) } disconnect() {} })
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback } observe() {} disconnect() {} })
})
let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null; vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = '' })

import { useWhenPlacesMove } from './useWhenPlacesMove'

it('nothing moves: no frame; each cause: a frame, and more while it moves', async () => {
  const view = document.createElement('div'), note = document.createElement('p')
  view.append(note)
  document.body.append(view)
  view.getBoundingClientRect = () => new DOMRect(10, 10, 100, 100)
  let moving = 0
  const follow = vi.fn(() => moving-- > 0)
  scope = effectScope()
  const places = scope.run(() => useWhenPlacesMove(follow))!
  places.watchThese([note, view], view)
  places.look()
  const frames = async () => { follow.mockClear(); await vi.advanceTimersByTimeAsync(1000); return follow.mock.calls.length }
  await frames()
  expect(await frames()).toBe(0)
  const causes: [string, () => void][] = [
    ['scroll', () => view.dispatchEvent(new Event('scroll'))],
    ['window', () => window.dispatchEvent(new Event('resize'))],
    ['size', () => resized()],
    ['drawn again', () => view.append(document.createElement('p'))],
    ['zoom', () => { view.style.zoom = '1.5' }],
    ['theme', () => { document.documentElement.className = 'dark' }],
    ['its view moved, no size changed', () => moved([{ intersectionRatio: 0.9 }])],
    ['transition', () => view.dispatchEvent(new Event('transitionend', { bubbles: true }))],
  ]
  for (const [name, cause] of causes) { cause(); expect(await frames(), name).toBe(1) }
  moving = 5
  places.look()
  expect(await frames()).toBe(6)
  // the other view is shown instead: looked for again once anything is drawn
  places.watchForDrawing()
  await frames()
  expect(await frames()).toBe(0)
  document.body.append(document.createElement('main'))
  expect(await frames()).toBe(1)
  // typing elsewhere, a menu's class: not looked for
  view.className = 'typing'
  note.style.color = 'red'
  expect(await frames()).toBe(0)
  // there, in the view that is not shown: only its size, or its row drawn anew, brings it
  places.watchForDrawing(note)
  await frames()
  document.body.append(document.createElement('main'))
  expect(await frames()).toBe(0)
  resized()
  expect(await frames()).toBe(1)
  note.remove()
  expect(await frames()).toBe(1)
  scope.stop()
  view.dispatchEvent(new Event('scroll'))
  expect(await frames()).toBe(0)
})
