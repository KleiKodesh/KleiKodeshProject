// @vitest-environment jsdom
// What one caret move costs: the page measured only for a block drawn more than once.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

import { useFastDocViewPagedEditing } from './useFastDocViewPagedEditing'

let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null; document.body.innerHTML = ''; vi.restoreAllMocks() })
const told = () => new Promise((resolve) => setTimeout(resolve, 20))

/** Two pages; each block drawn on the pages named, its text shown on the last of them only. */
function pages(...blocks: number[][]): HTMLElement {
  const host = document.createElement('div')
  host.tabIndex = 0
  host.contentEditable = 'true'
  host.innerHTML = [0, 1].map((page) => `<div class="paged-page"><div class="paged-page-body">${blocks.map((on, block) => on.includes(page)
    ? `<div class="paged-block" data-block="${block}" data-hidden="${page !== on.at(-1)}" data-fast-doc-view-text-root><p>אבג</p></div>` : '').join('')}</div></div>`).join('')
  document.body.append(host)
  return host
}
const text = (host: HTMLElement, block: number, copy = 0) => host.querySelectorAll(`[data-block="${block}"] p`)[copy]!.firstChild!

describe('a caret move in the Pages view', () => {
  function opened(host: HTMLElement) {
    const measured = vi.fn(function (this: Range) {
      const isHidden = this.startContainer.parentElement!.closest<HTMLElement>('[data-hidden]')!.dataset.hidden === 'true'
      return [new DOMRect(isHidden ? 500 : 10, 10, 1, 10)]
    })
    Object.assign(Range.prototype, { getClientRects: measured })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
    scope = effectScope()
    scope.run(() => useFastDocViewPagedEditing({ host: ref(host), editor: () => null, pages: () => null, onBlocksChanged: () => () => {} }))
    return measured
  }

  it('in a block on one page: nothing is measured', async () => {
    const host = pages([0], [0, 1])
    const measured = opened(host)
    getSelection()!.collapse(text(host, 0), 1)
    await told()
    expect(measured).not.toHaveBeenCalled()
  })

  it('in the hidden part of a block cut over two pages: goes to the copy that shows it', async () => {
    const host = pages([0], [0, 1])
    opened(host)
    getSelection()!.collapse(text(host, 1), 2)
    await told()
    expect(getSelection()!.anchorNode).toBe(text(host, 1, 1))
    expect(getSelection()!.anchorOffset).toBe(2)
  })
})
