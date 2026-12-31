// @vitest-environment jsdom
// What an edit reaches beside its own blocks (the numbers after the first letter of a list paragraph that ends a section): the page typed into is not drawn again under the caret.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { useFastDocViewPagedEditing } from './useFastDocViewPagedEditing'

type Options = Parameters<typeof useFastDocViewPagedEditing>[0]
type BlocksChanged = Parameters<Options['onBlocksChanged']>[0]

let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null; document.body.innerHTML = '' })

/** The items of list 1 in [first, end) count otherwise. */
const numbers = (first: number, end: number) => ({ renumbered: [{ list: 1, levels: 1, first, end }] })
const told = (reach: ReturnType<typeof numbers> | object) => 'renumbered' in reach && reach.renumbered ? ` numbers ${reach.renumbered.map(({ first, end }) => `${first}-${end}`).join()}` : ''

function opened() {
  const host = document.createElement('div')
  host.innerHTML = '<div class="paged-page"><div class="paged-page-body"><div class="paged-block" data-block="4" data-fast-doc-view-text-root><p>x</p></div></div></div>'
  document.body.append(host)
  const held = new Set<number>(), file = { isBehind: false }
  const calls: string[] = []
  const pages = {
    blocksChanged: vi.fn(async (first: number, oldLast: number, newLast: number, reach: object) => { calls.push(`changed ${first} ${oldLast} ${newLast}${told(reach)}`); return null }),
    blocksChangedInPlace: vi.fn(async (pairs: readonly number[], reach: object) => { calls.push(`in place ${pairs.join(' ')}${told(reach)}`); return null }),
    blocksRefetched: vi.fn(async (first: number, last: number) => { calls.push(`refetched ${first} ${last}`); return null }),
    typedInto: vi.fn(),
  }
  let tell: BlocksChanged = () => {}
  const editor = { isBlockHeld: (index: number) => held.has(index), typedCopy: (): { block: number; text: string; root: HTMLElement } | null => null, keepCaret: () => {}, caretShown: () => {}, composedBlock: () => null, composedRoot: () => null }
  scope = effectScope()
  const editing = scope.run(() => useFastDocViewPagedEditing({
    host: ref(host), editor: () => editor, pages: () => pages, onBlocksChanged: (listener: BlocksChanged) => { tell = listener; return () => {} }, isFileBehind: () => file.isBehind, blockHtml: () => undefined,
  } as unknown as Options))!
  /** The browser drew a key in block 4 and the editor holds it. */
  const type = () => {
    held.add(4)
    getSelection()!.collapse(host.querySelector('p')!.firstChild!, 1)
    host.querySelector('p')!.dispatchEvent(new InputEvent('input', { bubbles: true }))
    calls.length = 0
  }
  return { host, editor, held, file, calls, type, pages, editing, edit: (first: number, oldLast: number, newLast: number, { typedHere = false, refetchOnly = false, blocks = undefined as number[] | undefined, reach = {}, isDrawnHere = false } = {}) => tell(first, oldLast, newLast, typedHere, refetchOnly, blocks, reach, isDrawnHere) }
}

describe('the pages behind an edit, in the Pages view', () => {
  it('an Enter: the blocks from it on wait for its layout, those before it do not; two edits: for both', async () => {
    const { pages, editing, edit } = opened()
    const layouts: (() => void)[] = []
    pages.blocksChanged.mockImplementation(() => new Promise((resolve) => { layouts.push(() => resolve(null)) }))
    expect(editing.renumbered(4)).toBeNull()
    edit(4, 4, 5)
    expect(editing.renumbered(3)).toBeNull()
    let isTold = false
    void editing.renumbered(4)!.then(() => { isTold = true })
    edit(5, 5, 6)
    layouts[0]!()
    await new Promise((resolve) => setTimeout(resolve))
    expect(isTold).toBe(true)              // block 4 is before the second edit
    expect(editing.blockElement(4)).not.toBeNull()
    void editing.renumbered(6)!.then(() => { isTold = false })
    layouts[1]!()
    await new Promise((resolve) => setTimeout(resolve))
    expect(isTold).toBe(false)
    expect(editing.renumbered(6)).toBeNull()
  })
})

describe('the blocks drawn, told with an edit', () => {
  it('the pages read, not the page of a caret far from them; a paragraph over two pages counts once', () => {
    const { editing } = opened()
    expect(editing.drawnRange()).toEqual([4, 5])
    for (const blocks of [[20, 21, 22], [22, 23], [90]])
      document.querySelector('.paged-page')!.insertAdjacentHTML('afterend', `<div class="paged-page">${blocks.map((block) => `<div class="paged-block" data-block="${block}"></div>`).join('')}</div>`)
    // (put in after the first page: 90, 22 23, 20 21 22)
    expect(editing.drawnRange()).toEqual([20, 23])
    document.querySelectorAll('.paged-page')[2]!.before(document.querySelectorAll('.paged-page')[3]!)
    expect(editing.drawnRange()).toEqual([20, 24])
  })
})

describe('a page drawn again around the blocks that stand', () => {
  it('only the new ones are made ready; the line of a break alone is not put in twice', () => {
    const { editing } = opened()
    const page = document.querySelector<HTMLElement>('.paged-page')!, body = page.firstElementChild!
    body.innerHTML = '<div class="paged-block paged-break-only" data-block="4"><p><span class="page-break"></span></p></div>'
    editing.pageFilled(page)
    const first = body.innerHTML
    expect(body.querySelectorAll('.paged-mark-line')).toHaveLength(1)
    body.insertAdjacentHTML('beforeend', '<div class="paged-block" data-block="5"><p>y</p></div>')
    editing.pageFilled(page)
    expect(body.innerHTML.startsWith(first)).toBe(true)
    expect(body.lastElementChild!.hasAttribute('data-fast-doc-view-text-root')).toBe(true)
  })
  it('the view is told of the block the browser typed into, a letter being composed too', () => {
    const { pages, type } = opened()
    type()
    expect(pages.typedInto).toHaveBeenLastCalledWith(document.querySelector('p')!.firstChild)
    document.querySelector('p')!.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
    expect(pages.typedInto).toHaveBeenCalledTimes(2)
  })
})

describe('this view\'s own Enters in the file, in the Pages view', () => {
  it('nothing is laid out for them while Enters go on; once the input rests they are read again together, where they are by then', () => {
    vi.useFakeTimers()
    try {
      const { calls, edit } = opened()
      edit(4, 4, 5)
      edit(4, 5, 5, { isDrawnHere: true })
      edit(5, 5, 6)
      edit(5, 6, 6, { isDrawnHere: true })
      edit(1, 1, 2)
      expect(calls).toEqual(['changed 4 4 5', 'changed 5 5 6', 'changed 1 1 2'])
      calls.length = 0
      vi.advanceTimersByTime(199)
      expect(calls).toEqual([])
      vi.advanceTimersByTime(1)
      expect(calls).toEqual(['in place 5 7'])
    } finally { vi.useRealTimers() }
  })
  it('an answer that takes longer than the rest: nothing is read while Enters go on or the file has not all of them', () => {
    vi.useFakeTimers()
    try {
      const { file, calls, edit } = opened()
      file.isBehind = true
      edit(4, 4, 5)
      edit(4, 5, 5, { isDrawnHere: true })
      for (let press = 5; press < 15; press++) { vi.advanceTimersByTime(33); edit(press, press, press + 1) }
      vi.advanceTimersByTime(1000)
      expect(calls.filter((call) => !call.startsWith('changed'))).toEqual([])
      file.isBehind = false
      edit(5, 15, 15, { isDrawnHere: true })
      vi.advanceTimersByTime(200)
      expect(calls.at(-1)).toBe('in place 4 15')
    } finally { vi.useRealTimers() }
  })
  it('one typed into then: once the editor lets it go', () => {
    vi.useFakeTimers()
    try {
      const { held, calls, type, edit } = opened()
      edit(3, 4, 4, { isDrawnHere: true, reach: numbers(9, 20) })
      type()
      vi.advanceTimersByTime(200)
      expect(calls).toEqual([])
      held.delete(4)
      edit(4, 4, 4)
      expect(calls).toEqual(['changed 4 4 4', 'in place 3 4 numbers 9-20'])
    } finally { vi.useRealTimers() }
  })
})

describe('what an edit reaches, in the Pages view', () => {
  it('a letter that changes numbers after it, the typed block held: they are read once it is let go', () => {
    const { held, calls, type, edit } = opened()
    type()
    edit(4, 4, 4, { typedHere: true, reach: numbers(5, 100) })
    expect(calls).toEqual(['changed 4 4 4'])
    held.delete(4)
    edit(4, 4, 4)          // the editor's release: the typed block from the file
    edit(4, 4, 4)
    expect(calls).toEqual(['changed 4 4 4', 'changed 4 4 4', 'in place  numbers 5-100', 'changed 4 4 4'])
  })
  it('the typed block not held any more: at once', () => {
    const { held, calls, type, edit } = opened()
    type()
    held.delete(4)
    edit(4, 4, 4, { typedHere: true, reach: numbers(5, 100) })
    expect(calls).toEqual(['changed 4 4 4 numbers 5-100'])
  })
  it('an Enter made meanwhile moves what waits', () => {
    const { held, calls, type, edit } = opened()
    type()
    edit(4, 4, 4, { typedHere: true, reach: numbers(5, 100) })
    held.delete(4)
    held.add(5)          // the editor moved its hold with the Enter, before the pages are told (onSpliced)
    edit(2, 2, 3)
    expect(calls).toEqual(['changed 4 4 4', 'changed 2 2 3'])
    held.clear()
    edit(5, 5, 5)
    expect(calls).toEqual(['changed 4 4 4', 'changed 2 2 3', 'changed 5 5 5', 'in place  numbers 6-101'])
  })
  it('another view\'s edit in place that reaches the page typed into: its own blocks now, the others once the typed one is let go', () => {
    const { held, calls, type, edit } = opened()
    type()
    edit(1, 2, 2, { blocks: [2, 2], reach: numbers(3, 100) })
    expect(calls).toEqual(['in place 2 2'])
    held.clear()
    edit(4, 4, 4)
    expect(calls).toEqual(['in place 2 2', 'changed 4 4 4', 'in place  numbers 3-100'])
  })
  it('an Enter in the file, its own half held: drawn from the file with what it reaches', () => {
    const { calls, type, edit } = opened()
    type()
    edit(3, 4, 4, { reach: numbers(5, 100) })
    expect(calls).toEqual(['changed 3 4 4 numbers 5-100'])
  })
  it('blocks only read again: after the typing too, with the typed one among them', () => {
    const { held, calls, type, edit } = opened()
    type()
    edit(2, 99, 99, { refetchOnly: true })
    expect(calls).toEqual([])
    held.delete(4)
    edit(4, 4, 4)
    expect(calls).toEqual(['changed 4 4 4', 'in place 2 99'])
  })
  it('nothing typed: read again at once; an edit that changed no block of this view, only what it reaches', () => {
    const { calls, edit } = opened()
    edit(5, 99, 99, { refetchOnly: true })
    edit(0, -1, -1)
    edit(0, -1, -1, { reach: numbers(5, 100) })
    expect(calls).toEqual(['refetched 5 99', 'in place  numbers 5-100'])
  })
})

describe('a paragraph drawn anew from what was read before the letters typed into it', () => {
  const drawn = (text: string, of = 'xyz') => {
    const t = opened(), root = t.host.querySelector<HTMLElement>('.paged-block')!, page = t.host.querySelector<HTMLElement>('.paged-page')!
    root.querySelector('p')!.textContent = 'xyz'
    t.editor.typedCopy = () => ({ block: 4, text: of, root })
    const fresh = root.cloneNode(true) as HTMLElement
    fresh.querySelector('p')!.textContent = text
    root.replaceWith(fresh)
    t.editing.pageFilled(page)
    return { root, fresh, shown: page.querySelector('.paged-block') }
  }
  it('the copy typed into stays, wherever the selection is and though the file has the letters', () => {
    const { root, shown } = drawn('')
    expect(shown).toBe(root)
  })
  it('one that says what the paragraph says now is shown, and so is any where the copy typed into is the old one', () => {
    const same = drawn('xyz'), undone = drawn('x', 'x')
    expect([same.shown, undone.shown]).toEqual([same.fresh, undone.fresh])
  })
})
