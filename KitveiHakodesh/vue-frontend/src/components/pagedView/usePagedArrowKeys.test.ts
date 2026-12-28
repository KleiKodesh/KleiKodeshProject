// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

const pane = { takesKeys: true, activeTabId: 'a', openTargetTabId: 'a' }
vi.mock('@/composables/usePaneNavigation', () => ({ usePaneNavigation: () => pane }))
vi.mock('@/composables/detachedWindow/hostWindow', () => ({ useHostWindow: () => window }))
import { usePagedArrowKeys } from './usePagedArrowKeys'

describe('usePagedArrowKeys', () => {
  let scope: EffectScope, element: HTMLElement
  const turnPage = vi.fn()
  const state = { isEditable: false, isNextLeft: true, isPageFit: false }

  beforeEach(() => {
    vi.useFakeTimers()
    turnPage.mockReset()
    Object.assign(state, { isEditable: false, isNextLeft: true, isPageFit: false })
    Object.assign(pane, { takesKeys: true, activeTabId: 'a', openTargetTabId: 'a' })
    element = document.createElement('div')
    element.tabIndex = 0
    element.innerHTML = '<p>text</p><input>'
    document.body.append(element)
    element.focus()
    scope = effectScope()
    scope.run(() => usePagedArrowKeys(ref(element), {
      isEditable: () => state.isEditable, isNextLeft: () => state.isNextLeft, isPageFit: () => state.isPageFit, turnPage,
    }))
  })
  afterEach(() => { scope.stop(); element.remove(); vi.useRealTimers() })

  function press(code: string, init: KeyboardEventInit = {}, meanwhile?: () => void) {
    const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init })
    ;(document.activeElement ?? document.body).dispatchEvent(event)
    meanwhile?.()
    vi.runAllTimers()
    return event
  }
  const overflow = () => {
    Object.defineProperty(element, 'scrollWidth', { value: 900 })
    Object.defineProperty(element, 'clientWidth', { value: 500 })
  }

  it('goes on to the left, and to the right where the next page is there', () => {
    press('ArrowLeft'); press('ArrowRight')
    state.isNextLeft = false
    press('ArrowLeft'); press('ArrowRight')
    expect(turnPage.mock.calls).toEqual([[1], [-1], [-1], [1]])
  })
  it('leaves the arrows to the caret while editing, in a field, and with another key held', () => {
    for (const held of ['ctrlKey', 'shiftKey', 'altKey'] as const) press('ArrowLeft', { [held]: true })
    element.querySelector('input')!.focus()
    press('ArrowLeft')
    element.focus()
    state.isEditable = true
    press('ArrowLeft')
    expect(turnPage).not.toHaveBeenCalled()
  })
  it('leaves the key to caret browsing when the caret moved', () => {
    const text = element.querySelector('p')!.firstChild!
    window.getSelection()!.collapse(text, 1)
    press('ArrowLeft', {}, () => window.getSelection()!.collapse(text, 2))
    expect(turnPage).not.toHaveBeenCalled()
  })
  it('scrolls pages wider than the view, unless the whole page is fitted', () => {
    overflow()
    expect(press('ArrowLeft').defaultPrevented).toBe(false)
    expect(turnPage).not.toHaveBeenCalled()
    state.isPageFit = true
    expect(press('ArrowLeft').defaultPrevented).toBe(true)
    expect(turnPage.mock.calls).toEqual([[1]])
  })
  it('without focus anywhere, answers only in the pane the reader is in', () => {
    vi.spyOn(element, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    element.blur()
    press('ArrowLeft')
    expect(turnPage).toHaveBeenCalledTimes(1)
    pane.takesKeys = false
    press('ArrowLeft')
    Object.assign(pane, { takesKeys: true, activeTabId: 'side-panel' })
    press('ArrowLeft')
    expect(turnPage).toHaveBeenCalledTimes(1)
  })
})
