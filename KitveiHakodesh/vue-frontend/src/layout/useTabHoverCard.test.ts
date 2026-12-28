// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { hoverCardDelay, useTabHoverCard } from './useTabHoverCard'
import { previewSize } from './tabPreviews'

/** Chromium's rules (tab_hover_card_controller.cc), on two full-width tabs. */
describe('tab hover card', () => {
  let scope: EffectScope
  let card: ReturnType<typeof useTabHoverCard>
  let strip: HTMLElement
  const blocked = ref(false)
  const FULL = 1300

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    strip = document.createElement('div')
    for (const id of ['a', 'b']) {
      const tab = document.createElement('div')
      tab.id = id
      tab.tabIndex = 0
      tab.getBoundingClientRect = () => ({ left: id === 'a' ? 0 : 244, right: id === 'a' ? 240 : 484, bottom: 32, width: 240 }) as DOMRect
      strip.append(tab)
    }
    document.body.append(strip)
    blocked.value = false
    scope = effectScope()
    card = scope.run(() => useTabHoverCard({
      hostWindow: window as never,
      tabsEl: ref(strip),
      tabElement: (id) => strip.querySelector(`#${id}`),
      blocked: () => blocked.value,
    }))!
  })
  afterEach(() => {
    scope.stop()
    strip.remove()
    vi.useRealTimers()
  })
  const showOnA = () => {
    card.update('a', 'hover')
    vi.advanceTimersByTime(FULL)
  }

  it('waits longer the wider the tab', () => {
    expect(hoverCardDelay(36)).toBe(300)
    expect(hoverCardDelay(240)).toBe(1300)
    expect(hoverCardDelay(100)).toBeGreaterThan(300)
    expect(hoverCardDelay(100)).toBeLessThan(hoverCardDelay(200))
  })

  it('shows after the delay, moves at once to the next tab, fades out on leaving', () => {
    card.update('a', 'hover')
    vi.advanceTimersByTime(FULL - 1)
    expect(card.phase.value).toBe('none')
    vi.advanceTimersByTime(1)
    expect([card.phase.value, card.cardTabId.value, card.fadeIn.value]).toEqual(['shown', 'a', true])
    card.update('b', 'hover')
    expect([card.phase.value, card.cardTabId.value, card.anchor.value.left]).toEqual(['shown', 'b', 244])
    card.update(null, 'hover')
    expect(card.phase.value).toBe('leaving')
    vi.advanceTimersByTime(150)
    expect(card.phase.value).toBe('none')
  })

  it('never shows when the pointer left, or the tab was pressed, before the delay', () => {
    card.update('a', 'hover')
    vi.advanceTimersByTime(500)
    card.update(null, 'event')
    vi.advanceTimersByTime(5000)
    expect(card.phase.value).toBe('none')
  })

  it('a tab entered while it fades out takes it over, and it stays', () => {
    showOnA()
    card.update(null, 'hover')
    vi.advanceTimersByTime(100)
    card.update('b', 'hover')
    vi.advanceTimersByTime(1000)
    expect([card.phase.value, card.cardTabId.value]).toEqual(['shown', 'b'])
  })

  it('back within 300 ms of leaving: no delay; later: the delay again', () => {
    showOnA()
    card.update(null, 'hover')
    vi.advanceTimersByTime(250)
    card.update('b', 'hover')
    expect([card.phase.value, card.fadeIn.value]).toEqual(['shown', false])
    card.update(null, 'hover')
    vi.advanceTimersByTime(400)
    card.update('a', 'hover')
    expect(card.phase.value).toBe('none')
  })

  it('keyboard focus shows it at once; arrows keep it, Escape and a press hide it', () => {
    const press = (type: string, init = {}) => window.dispatchEvent(type.startsWith('key') ? new KeyboardEvent(type, init) : new Event(type))
    strip.querySelector<HTMLElement>('#a')!.focus()
    card.update('a', 'focus')
    expect(card.phase.value).toBe('shown')
    press('keydown', { key: 'ArrowLeft' })
    expect(card.phase.value).toBe('shown')
    press('keydown', { key: 'Escape' })
    expect(card.phase.value).toBe('leaving')
    card.update('b', 'focus')
    press('pointerdown')
    expect(card.phase.value).toBe('leaving')
  })

  it('a menu opened during the delay: no card', () => {
    card.update('a', 'hover')
    vi.advanceTimersByTime(500)
    blocked.value = true
    vi.advanceTimersByTime(5000)
    expect(card.phase.value).toBe('none')
  })

  it('never lands on a tab that is still sliding: focus shows none, a hover waits', () => {
    card.tabsMoved()
    card.update('b', 'focus')
    expect(card.phase.value).toBe('none')
    vi.advanceTimersByTime(FULL)
    expect(card.phase.value).toBe('none')
    card.tabsMoved()
    card.update('b', 'hover')
    vi.advanceTimersByTime(FULL)
    expect(card.phase.value).toBe('shown')
  })

  it('keeps the smallest picture that fills the card, never enlarged', () => {
    expect(previewSize(1000, 700, 1)).toEqual({ width: 384, height: 269 })
    expect(previewSize(300, 200, 1)).toEqual({ width: 300, height: 200 })
  })
})
