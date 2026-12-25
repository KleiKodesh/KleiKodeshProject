// @vitest-environment jsdom
// Numbers changed by typing (the first letter of a list paragraph that ends a section): the page typed into is not drawn again under the caret.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { useFastDocViewPagedEditing } from './useFastDocViewPagedEditing'

type Options = Parameters<typeof useFastDocViewPagedEditing>[0]
type BlocksChanged = Parameters<Options['onBlocksChanged']>[0]

let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null; document.body.innerHTML = '' })

function opened() {
  const host = document.createElement('div')
  host.innerHTML = '<div class="paged-page"><div class="paged-page-body"><div class="paged-block" data-block="4" data-fast-doc-view-text-root><p>x</p></div></div></div>'
  document.body.append(host)
  const held = new Set<number>()
  const calls: string[] = []
  const pages = {
    blocksChanged: vi.fn(async (first: number, oldLast: number, newLast: number) => { calls.push(`changed ${first} ${oldLast} ${newLast}`); return null }),
    blocksRefetched: vi.fn(async (first: number, last: number) => { calls.push(`refetched ${first} ${last}`); return null }),
  }
  let tell: BlocksChanged = () => {}
  const editor = { isBlockHeld: (index: number) => held.has(index), typedText: () => null, keepCaret: () => {}, composedBlock: () => null, composedRoot: () => null }
  scope = effectScope()
  scope.run(() => useFastDocViewPagedEditing({
    host: ref(host), editor: () => editor, pages: () => pages, onBlocksChanged: (listener: BlocksChanged) => { tell = listener; return () => {} },
  } as unknown as Options))
  /** The browser drew a key in block 4 and the editor holds it. */
  const type = () => {
    held.add(4)
    getSelection()!.collapse(host.querySelector('p')!.firstChild!, 1)
    host.querySelector('p')!.dispatchEvent(new InputEvent('input', { bubbles: true }))
    calls.length = 0
  }
  return { held, calls, type, tell: (...change: Parameters<BlocksChanged>) => tell(...change) }
}

describe('numbers changed by typing, in the Pages view', () => {
  it('while the editor holds the typed block: read again once it lets go', () => {
    const { held, calls, type, tell } = opened()
    type()
    tell(4, 4, 4, true, false)
    tell(5, 99, 99, false, true)
    expect(calls).toEqual(['changed 4 4 4'])
    held.delete(4)
    tell(4, 4, 4, false, false)          // the editor's release: the typed block from the file
    expect(calls.filter((call) => call.startsWith('refetched'))).toEqual(['refetched 5 99'])
    tell(4, 4, 4, false, false)
    expect(calls.filter((call) => call.startsWith('refetched'))).toHaveLength(1)
  })
  it('an Enter made meanwhile moves the blocks waiting', () => {
    const { held, calls, type, tell } = opened()
    type()
    tell(4, 4, 4, true, false)
    tell(5, 99, 99, false, true)
    tell(2, 2, 3, false, false)
    held.clear()
    tell(5, 5, 5, false, false)
    expect(calls.filter((call) => call.startsWith('refetched'))).toEqual(['refetched 6 100'])
  })
  it('the typed block among the ones read again: the page typed into waits as well', () => {
    const { held, calls, type, tell } = opened()
    type()
    tell(2, 99, 99, false, true)
    expect(calls).toEqual([])
    held.delete(4)
    tell(4, 4, 4, false, false)
    expect(calls).toEqual(['changed 4 4 4', 'refetched 2 99'])
  })
  it('the typed block after the ones read again: they wait too', () => {
    const { held, calls, type, tell } = opened()
    type()
    tell(1, 3, 3, false, true)
    expect(calls).toEqual([])
    held.delete(4)
    tell(4, 4, 4, false, false)
    expect(calls).toEqual(['changed 4 4 4', 'refetched 1 3'])
  })
  it('the typed block let go before: read again at once', () => {
    const { held, calls, type, tell } = opened()
    type()
    held.delete(4)
    tell(2, 99, 99, false, true)
    expect(calls).toEqual(['refetched 2 99'])
  })
  it('nothing typed: read again at once', () => {
    const { calls, tell } = opened()
    tell(5, 99, 99, false, true)
    expect(calls).toEqual(['refetched 5 99'])
  })
})
