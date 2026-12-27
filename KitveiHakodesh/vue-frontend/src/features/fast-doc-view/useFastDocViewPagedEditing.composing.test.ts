// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { rootTypedInto } from './fastDocViewTypedRoots'
import { useFastDocViewPagedEditing } from './useFastDocViewPagedEditing'

/** Two pages of a paragraph each, the caret in the first one's; `composed`: the block an IME composes in. */
function setUp(block: number | null) {
  let composed = block
  const host = document.createElement('div')
  host.innerHTML = [0, 1].map((block) => `<div class="paged-view-layer"><div class="paged-page"><div class="paged-page-body"><div class="paged-block" data-block="${block}" data-fast-doc-view-text-root>abc</div></div></div></div>`).join('')
  document.body.append(host)
  getSelection()!.collapse(host.querySelector('.paged-block')!.firstChild, 1)
  type Listener = Parameters<Parameters<typeof useFastDocViewPagedEditing>[0]['onBlocksChanged']>[0]
  let changed: Listener | null = null
  const blocksChanged = vi.fn(async () => null), blocksChangedInPlace = vi.fn(async () => null)
  const root = host.querySelector('.paged-block')
  const scope = effectScope()
  const editing = scope.run(() => useFastDocViewPagedEditing({
    host: ref(host),
    editor: () => ({ keepCaret: () => {}, caretShown: () => {}, isBlockHeld: () => false, composedBlock: () => composed, composedRoot: () => composed === null ? null : root, typedText: () => null }),
    pages: () => ({ blocksChanged, blocksRefetched: vi.fn(async () => null), blocksChangedInPlace, typedInto: vi.fn() }),
    blockHtml: () => undefined,
    isFileBehind: () => false,
    onBlocksChanged: (listener) => { changed = listener; return () => {} },
  }))!
  return { editing, host, root: root!, page: host.querySelector<HTMLElement>('.paged-page')!, changed: changed as unknown as Listener, blocksChanged, blocksChangedInPlace, composes: (now: number | null) => { composed = now }, stop: () => { scope.stop(); host.remove() } }
}

it('an undo that comes back while an IME composes leaves the page composed into as it is', () => {
  const t = setUp(0)
  t.changed(0, 0, 0, false, false, undefined, {}, false)
  expect(t.blocksChanged).toHaveBeenLastCalledWith(0, 0, 0, {}, t.page, undefined, undefined)
  t.changed(1, 1, 1, false, false, undefined, {}, false)      // another paragraph of the document: that page stays too
  expect(t.blocksChanged).toHaveBeenLastCalledWith(1, 1, 1, {}, t.page, undefined, undefined)
  t.changed(0, 0, 1, false, false, undefined, {}, false)      // a paragraph more: the page's numbers are old, it is drawn again
  expect(t.blocksChanged).toHaveBeenLastCalledWith(0, 0, 1, {}, null, undefined, undefined)
  t.stop()
})

it('with no IME composing the page is drawn again from the file', () => {
  const t = setUp(null)
  t.changed(0, 0, 0, false, false, undefined, {}, false)
  expect(t.blocksChanged).toHaveBeenLastCalledWith(0, 0, 0, {}, null, undefined, undefined)
  t.stop()
})

it('an IME ends when PagedView takes its page out or moves it to another row, not when the browser takes its paragraph out', () => {
  const composing = () => {
    const t = setUp(0), replaced = vi.fn()
    t.editing.pageFilled(t.page)
    rootTypedInto(t.root, () => true, replaced)
    return { ...t, replaced }
  }
  const kept = composing()
  kept.editing.rowDrawn()
  kept.editing.pageFilled(kept.page)      // told again: the page it replaced is gone
  kept.root.remove()                      // the browser's: the IME goes on in what is left
  kept.editing.rowDrawn()
  expect(kept.replaced).not.toHaveBeenCalled()
  kept.stop()

  const taken = composing()
  taken.page.remove()
  taken.editing.rowDrawn()
  expect(taken.replaced).toHaveBeenCalledTimes(1)
  taken.stop()

  const moved = composing()
  moved.host.lastElementChild!.append(moved.page)
  moved.editing.pageFilled(moved.page)
  expect(moved.replaced).toHaveBeenCalledTimes(1)
  moved.stop()
})

/** Block `block` drawn anew at the end of `page`. */
function drawAnew(page: HTMLElement, block: number) {
  const fresh = document.createElement('div')
  fresh.className = 'paged-block'
  fresh.dataset.block = String(block)
  fresh.textContent = 'abc'
  page.firstElementChild!.append(fresh)
}

it('an IME ends when its paragraph is drawn anew in the page that stands, not when another one is', () => {
  const t = setUp(0), replaced = vi.fn()
  rootTypedInto(t.root, () => true, replaced)
  drawAnew(t.page, 1)
  t.editing.pageFilled(t.page)
  expect(replaced).not.toHaveBeenCalled()
  t.root.remove()
  drawAnew(t.page, 0)
  t.editing.pageFilled(t.page)
  expect(replaced).toHaveBeenCalledTimes(1)
  t.stop()
})

it('an IME ends when its paragraph, carried to another page with its typing, is drawn anew there', () => {
  const t = setUp(0), replaced = vi.fn(), next = t.host.querySelectorAll<HTMLElement>('.paged-page')[1]!
  t.editing.pageFilled(t.page)
  next.firstElementChild!.replaceChildren(t.root)      // (adoptTypedCopy)
  t.editing.pageFilled(next)
  rootTypedInto(t.root, () => true, replaced)
  t.root.remove()
  drawAnew(next, 0)
  t.editing.pageFilled(next)
  expect(replaced).toHaveBeenCalledTimes(1)
  t.stop()
})

it('an IME ends when its paragraph goes over to the next page, nothing drawn anew on its own', () => {
  const t = setUp(0), replaced = vi.fn(), next = t.host.querySelectorAll<HTMLElement>('.paged-page')[1]!
  getSelection()!.removeAllRanges()      // (jsdom measures no caret)
  t.editing.pageFilled(t.page)
  rootTypedInto(t.root, () => true, replaced)
  drawAnew(next, 0)
  t.editing.pageFilled(next)
  expect(replaced).not.toHaveBeenCalled()
  t.root.remove()
  t.editing.pageFilled(t.page)
  expect(replaced).toHaveBeenCalledTimes(1)
  t.stop()
})

it('this view\'s own Enters are not read again while an IME composes: once its word is in', () => {
  vi.useFakeTimers()
  try {
    const t = setUp(0)
    t.changed(0, 1, 1, false, false, undefined, {}, true)
    vi.advanceTimersByTime(1000)
    expect(t.blocksChangedInPlace).not.toHaveBeenCalled()
    t.composes(null)
    vi.advanceTimersByTime(200)
    expect(t.blocksChangedInPlace).toHaveBeenCalledTimes(1)
    expect(t.blocksChangedInPlace).toHaveBeenCalledWith([0, 1], {}, false)
    t.stop()
  } finally { vi.useRealTimers() }
})
