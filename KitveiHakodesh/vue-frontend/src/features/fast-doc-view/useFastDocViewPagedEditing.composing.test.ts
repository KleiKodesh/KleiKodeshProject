// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { useFastDocViewPagedEditing } from './useFastDocViewPagedEditing'

/** Two pages of a paragraph each, the caret in the first one's; `composed`: the block an IME composes in. */
function setUp(composed: number | null) {
  const host = document.createElement('div')
  host.innerHTML = [0, 1].map((block) => `<div class="paged-page"><div class="paged-block" data-block="${block}" data-fast-doc-view-text-root>abc</div></div>`).join('')
  document.body.append(host)
  getSelection()!.collapse(host.querySelector('.paged-block')!.firstChild, 1)
  type Listener = Parameters<Parameters<typeof useFastDocViewPagedEditing>[0]['onBlocksChanged']>[0]
  let changed: Listener | null = null
  const blocksChanged = vi.fn(async () => null)
  const scope = effectScope()
  scope.run(() => useFastDocViewPagedEditing({
    host: ref(host),
    editor: () => ({ keepCaret: () => {}, isBlockHeld: () => false, composedBlock: () => composed, typedText: () => null }),
    pages: () => ({ blocksChanged, blocksRefetched: vi.fn(async () => null), blocksChangedInPlace: vi.fn(async () => null) }),
    onBlocksChanged: (listener) => { changed = listener; return () => {} },
  }))
  return { page: host.querySelector('.paged-page'), changed: changed as unknown as Listener, blocksChanged, stop: () => { scope.stop(); host.remove() } }
}

it('an undo that comes back while an IME composes leaves the page composed into as it is', () => {
  const t = setUp(0)
  t.changed(0, 0, 0, false, false)
  expect(t.blocksChanged).toHaveBeenLastCalledWith(0, 0, 0, t.page)
  t.changed(1, 1, 1, false, false)      // another paragraph of the document: that page stays too
  expect(t.blocksChanged).toHaveBeenLastCalledWith(1, 1, 1, t.page)
  t.changed(0, 0, 1, false, false)      // a paragraph more: the page's numbers are old, it is drawn again
  expect(t.blocksChanged).toHaveBeenLastCalledWith(0, 0, 1, null)
  t.stop()
})

it('with no IME composing the page is drawn again from the file', () => {
  const t = setUp(null)
  t.changed(0, 0, 0, false, false)
  expect(t.blocksChanged).toHaveBeenLastCalledWith(0, 0, 0, null)
  t.stop()
})
