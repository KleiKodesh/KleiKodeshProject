// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { useLinkPreviewTooltip } from './useWordLinkTooltip'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

it('a link broken over two lines: the preview opens at the piece under the pointer, not in the middle of the page (#393)', async () => {
  document.body.innerHTML = '<div class="page">a <a data-wl="1">link over two lines</a> b</div>'
  const page = document.querySelector<HTMLElement>('.page')!, link = page.querySelector('a')!
  // right to left: the line ends on the left, the link goes on at the right of the next line
  const pieces = [new DOMRect(0, 100, 80, 20), new DOMRect(700, 120, 100, 20)]
  link.getClientRects = () => pieces as unknown as DOMRectList
  link.getBoundingClientRect = () => new DOMRect(0, 100, 800, 40)
  const scope = effectScope()
  const { wordLinkTooltip } = scope.run(() => useLinkPreviewTooltip(ref(page), {
    selector: 'a', linkKey: (el) => el.getAttribute('data-wl'), preview: async () => ({ title: 't', html: 'h' }) as never, activate: () => {},
  }))!
  const anchorAt = async (x: number, y: number) => {
    link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: x, clientY: y }))
    await vi.advanceTimersByTimeAsync(2000)
    const rect = wordLinkTooltip.value?.anchorRect
    link.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(2000)
    expect(wordLinkTooltip.value).toBeNull()
    return rect
  }
  expect(await anchorAt(750, 130)).toBe(pieces[1])
  expect(await anchorAt(40, 110)).toBe(pieces[0])
  scope.stop()
})
