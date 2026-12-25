// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { domOffset, domText } from '@/features/notebooks/notebookDomText'
import { selectedDrawing } from './fastDocViewSelectedDrawing'
import { useFastDocViewEditor } from './useFastDocViewEditor'

const BREAK = '<span class="page-break" contenteditable="false"></span>'
// jsdom draws nothing: a range has no boxes
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
let stop = () => {}
afterEach(() => stop())

/** An editor over drawn blocks (jsdom has no dir mapping: directions by style); `kinds` other than paragraphs by block ('': not read yet). */
function setUp(blocks: string[], { paged = false, kinds = {} as Record<number, string>, rootDirection = 'ltr' } = {}) {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.innerHTML = blocks.map((html, i) => paged
    ? `<div class="paged-block" data-block="${i}" data-fast-doc-view-text-root style="direction:${rootDirection}">${html}</div>`
    : `<div data-index="${i}"><div data-fast-doc-view-text-root style="direction:${rootDirection}">${html}</div></div>`).join('')
  document.body.append(host)
  const roots = [...host.querySelectorAll<HTMLElement>('[data-fast-doc-view-text-root]')]
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => domText(roots[block]!)), knownText: () => undefined,
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: (block: number) => block in kinds && !kinds[block] ? undefined : { kind: kinds[block] ?? 'paragraph' }, isBlockFresh: () => true, blockCount: ref(blocks.length),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  scope.run(() => useFastDocViewEditor({ session: session as never, fastDocument: fastDocument as never, host: ref(host), blockElement: paged ? (block: number) => roots[block] ?? null : undefined, copyShowing: paged ? (block: number) => roots[block] ?? null : undefined, revealIndex: () => {}, scrollToIndex: () => {} }))
  stop = () => { scope.stop(); host.remove() }
  const text = (data: string) => {
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node as Text).data === data) return node
    throw new Error(`no text ${data}`)
  }
  const at = () => {
    const { focusNode, focusOffset } = getSelection()!
    const block = roots.findIndex((root) => root.contains(focusNode))
    return [block, domOffset(roots[block]!, focusNode!, focusOffset)]
  }
  /** True when the editor made the move itself (else the browser's own). */
  const press = (key: string, shiftKey = false, ctrlKey = false) => !host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, shiftKey, ctrlKey, bubbles: true, cancelable: true }))
  const input = (inputType: string, target: [Node, number, Node, number]) => {
    const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
    const [startContainer, startOffset, endContainer, endOffset] = target
    Object.assign(event, { getTargetRanges: () => [{ startContainer, startOffset, endContainer, endOffset, collapsed: false }] })
    host.dispatchEvent(event)
  }
  return { host, roots, session, text, at, press, input }
}

describe('Left / Right over a break', () => {
  for (const rootDirection of ['ltr', 'rtl']) for (const direction of ['ltr', 'rtl']) for (const cell of [false, true])
    it(`a ${direction} ${cell ? 'cell paragraph' : 'paragraph'} in a ${rootDirection} block: over it and back`, () => {
      const paragraph = `<p style="direction:${direction}">ab${BREAK}cd</p>`
      const t = setUp([cell ? `<table><tr><td>${paragraph}</td></tr></table>` : paragraph], { rootDirection, kinds: cell ? { 0: 'table' } : {} })
      const [forward, back] = direction === 'ltr' ? ['ArrowRight', 'ArrowLeft'] as const : ['ArrowLeft', 'ArrowRight'] as const
      getSelection()!.collapse(t.text('ab'), 2)
      expect(t.press(back)).toBe(false)
      expect(t.press(forward)).toBe(true)
      expect(t.at()).toEqual([0, 3])
      expect(t.press(forward)).toBe(false)
      expect(t.press(back)).toBe(true)
      expect(t.at()).toEqual([0, 2])
    })
  it('with Shift the selection grows over it', () => {
    const t = setUp([`<p>ab${BREAK}cd</p>`])
    getSelection()!.collapse(t.text('ab'), 2)
    expect(t.press('ArrowRight', true)).toBe(true)
    expect([getSelection()!.anchorOffset, ...t.at()]).toEqual([2, 0, 3])
  })
})

describe('Left / Right at two breaks shown as one', () => {
  const HIDDEN = '<span class="page-break paged-break-joined" contenteditable="false"></span>'
  const walk = (html: string, from: [string, number], key: string) => {
    const t = setUp(['<p>gh</p>', `<p>${html}</p>`, '<p>ij</p>'], { paged: true })
    getSelection()!.collapse(t.text(from[0]), from[1])
    expect(t.press(key)).toBe(true)
    const at = t.at()
    stop()
    return at
  }
  it('one press goes over the hidden one and a letter, or the shown break', () => {
    expect(walk(`ab${BREAK}${HIDDEN}cd`, ['ab', 2], 'ArrowRight')).toEqual([1, 4])
    expect(walk(`ab${BREAK}${HIDDEN}cd`, ['cd', 0], 'ArrowLeft')).toEqual([1, 2])
    expect(walk(`ab${HIDDEN}${BREAK}cd`, ['ab', 2], 'ArrowRight')).toEqual([1, 4])
    expect(walk(`ab${HIDDEN}cd`, ['ab', 2], 'ArrowRight')).toEqual([1, 4])
    expect(walk(`ab${HIDDEN}cd`, ['cd', 0], 'ArrowLeft')).toEqual([1, 1])
  })
  it("only hidden ones to the paragraph's edge: into the paragraph beside", () => {
    expect(walk(`${HIDDEN}cd`, ['cd', 0], 'ArrowLeft')).toEqual([0, 2])
    expect(walk(`ab${HIDDEN}`, ['ab', 2], 'ArrowRight')).toEqual([2, 0])
  })
})

describe("Left / Right from a paragraph's edge", () => {
  it('in the Pages view: the paragraph before or after, over a break alone in its paragraph', () => {
    const t = setUp(['<p>ab</p>', '<p>cd</p>', `<p>${BREAK}</p>`, '<p>ef</p>'], { paged: true })
    t.roots[2]!.classList.add('paged-break-only')
    getSelection()!.collapse(t.text('cd'), 0)
    expect(t.press('ArrowLeft')).toBe(true)
    expect(t.at()).toEqual([0, 2])
    expect(t.press('ArrowRight')).toBe(true)
    expect(t.at()).toEqual([1, 0])
    getSelection()!.collapse(t.text('ef'), 0)
    expect(t.press('ArrowLeft')).toBe(true)
    expect(t.at()).toEqual([2, 0])
    expect(t.press('ArrowRight')).toBe(true)
    expect(t.at()).toEqual([3, 0])
  })
  it("in the continuous view, and inside a paragraph: the browser's", () => {
    const flow = setUp(['<p>ab</p>', '<p>cd</p>'])
    getSelection()!.collapse(flow.text('cd'), 0)
    expect(flow.press('ArrowLeft')).toBe(false)
    stop()
    const pages = setUp(['<p>ab</p>', '<p>cd</p>'], { paged: true })
    getSelection()!.collapse(pages.text('cd'), 1)
    expect(pages.press('ArrowLeft')).toBe(false)
  })
})

describe("over a page's edge in the Pages view", () => {
  it('Ctrl+Shift+Left selects the word before, in the paragraph before', () => {
    const t = setUp(['<p>ab gh</p>', '<p>cd</p>', '<p>ef</p>'], { paged: true })
    getSelection()!.collapse(t.text('cd'), 0)
    expect(t.press('ArrowLeft', true, true)).toBe(true)
    expect(t.at()).toEqual([0, 3])
    expect([getSelection()!.anchorNode, getSelection()!.anchorOffset]).toEqual([t.text('cd'), 0])
  })
  it('Ctrl+Right, also with Shift, over a break alone in its paragraph: its one place, then on', () => {
    for (const extend of [false, true]) {
      const t = setUp(['<p>ab</p>', `<p>${BREAK}</p>`, '<p>ef</p>'], { paged: true })
      t.roots[1]!.classList.add('paged-break-only')
      getSelection()!.collapse(t.text('ab'), 2)
      expect(t.press('ArrowRight', extend, true)).toBe(true)
      expect(t.at()).toEqual([1, 0])
      expect(t.press('ArrowRight', extend, true)).toBe(true)
      expect(t.at()[0]).toBe(2)
      stop()
    }
  })
  for (const known of [true, false])
    it(`Left from a table's first cell, the kind of the block before ${known ? 'known' : 'not known yet'}: the end of the paragraph before`, () => {
      const t = setUp(['<p>ab</p>', '<table><tr><td><p>cd</p></td></tr></table>', '<p>ef</p>'], { paged: true, kinds: known ? { 1: 'table' } : { 0: '', 1: 'table' } })
      getSelection()!.collapse(t.text('cd'), 0)
      expect(t.press('ArrowLeft')).toBe(true)
      expect(t.at()).toEqual([0, 2])
      expect(t.press('ArrowRight')).toBe(true)
      expect(t.at()).toEqual([1, 0])
    })
  it("a selection grown at its end brings that end into view, not its start", () => {
    const t = setUp(['<p>ab</p>', '<p>cd</p>', '<p>ef</p>'], { paged: true })
    // block 0 is 900 px above the window, the others in it
    const drawn = vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      return [new DOMRect(0, t.roots[0]!.contains(this.startContainer) ? -900 : 100, 1, 18)] as unknown as DOMRectList
    })
    t.host.getBoundingClientRect = () => new DOMRect(0, 0, 500, 600)
    t.host.scrollTop = 950
    getSelection()!.setBaseAndExtent(t.text('ab'), 0, t.text('cd'), 2)
    expect(t.press('ArrowRight', true)).toBe(true)
    expect(t.at()).toEqual([2, 0])
    expect(t.host.scrollTop).toBe(950)
    drawn.mockRestore()
  })
})

describe('Backspace and Delete where the browser gives no true range', () => {
  const edited = (t: ReturnType<typeof setUp>) => vi.waitFor(() => { expect(t.session.edit).toHaveBeenCalled(); return (t.session.edit.mock.calls as unknown[][])[0]![0] })
  it('beside a break: the one character', async () => {
    const t = setUp([`<p>ab${BREAK}cd</p>`])
    const p = t.host.querySelector('p')!
    getSelection()!.collapse(t.text('cd'), 0)
    t.input('deleteContentBackward', [p, 2, t.text('cd'), 0])
    expect(await edited(t)).toEqual({ action: 'deleteBeside', block: 0, offset: 3, length: 1, backward: true })
  })
  it('Delete before a break: the one character', async () => {
    const t = setUp([`<p>ab${BREAK}cd</p>`])
    getSelection()!.collapse(t.text('ab'), 2)
    t.input('deleteContentForward', [t.text('ab'), 2, t.host.querySelector('p')!, 1])
    expect(await edited(t)).toEqual({ action: 'deleteBeside', block: 0, offset: 2, length: 1, backward: false })
  })
  it('a picture before the caret: its range is no break, nothing of the text goes', async () => {
    const t = setUp([`<p>ab${BREAK}<img contenteditable="false">cd</p>`])
    getSelection()!.collapse(t.text('cd'), 0)
    t.input('deleteContentBackward', [t.host.querySelector('p')!, 2, t.text('cd'), 0])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(t.session.edit).not.toHaveBeenCalled()
  })
  for (const [what, start] of [['the same paragraph', 1], ['a later paragraph', 2]] as const)
    it(`a range from a hidden copy of ${what}: joined to the paragraph before`, async () => {
      const t = setUp(['<p>ab</p>', '<p>cd</p>', '<p>ef</p>'], { paged: true })
      const node = t.text(start === 1 ? 'cd' : 'ef')
      getSelection()!.collapse(t.text('cd'), 0)
      t.input('deleteContentBackward', [node, 2, t.text('cd'), 0])
      expect(await edited(t)).toEqual(expect.objectContaining({ action: 'join', block: 0 }))
    })
})

describe("a selection over a page's edge inside one paragraph", () => {
  /** The paragraph drawn on two pages, a foot between them; "bcdefg" selected, from the first page's copy to the second's. */
  const select = () => {
    const t = setUp(['<p>abcdefgh</p>'], { paged: true })
    const foot = document.createElement('div'), copy = t.roots[0]!.cloneNode(true) as HTMLElement
    foot.contentEditable = 'false'
    foot.textContent = 'foot'
    t.host.append(foot, copy)
    getSelection()!.setBaseAndExtent(t.text('abcdefgh'), 1, copy.querySelector('p')!.firstChild!, 7)
    return { ...t, foot, copy }
  }
  it('is copied and cut by the service', () => {
    for (const type of ['copy', 'cut']) {
      const t = select()
      const event = new Event(type, { bubbles: true, cancelable: true })
      t.host.querySelector('p')!.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      stop()
    }
  })
  it('is typed over and deleted by the model, never by the browser', () => {
    for (const type of ['insertText', 'deleteContentBackward', 'deleteWordForward']) {
      const t = select()
      const event = new InputEvent('beforeinput', { inputType: type, data: type === 'insertText' ? 'x' : null, bubbles: true, cancelable: true })
      const range = getSelection()!.getRangeAt(0)
      Object.assign(event, { getTargetRanges: () => [range] })
      t.host.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      stop()
    }
  })
  it('is composed over at its start: the page between stays', () => {
    const t = select()
    t.host.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(getSelection()!.isCollapsed).toBe(true)
    expect(t.at()).toEqual([0, 1])
    expect(t.foot.isConnected).toBe(true)
  })
  it('its drawing holds the selected text alone', () => {
    select()
    expect(selectedDrawing(getSelection()!.getRangeAt(0)).textContent).toBe('bcdefg')
  })
})

const FIELD = '<span class="field-object" contenteditable="false"><span class="field-date">1.1.2027</span></span>'

describe('a field that is one character', () => {
  for (const cell of [false, true]) for (const direction of ['ltr', 'rtl'])
    it(`Left / Right go over it in one step, a ${direction} ${cell ? 'cell paragraph' : 'paragraph'}`, () => {
      const paragraph = `<p style="direction:${direction}">ab${FIELD}cd</p>`
      const t = setUp([cell ? `<table><tr><td>${paragraph}</td></tr></table>` : paragraph], cell ? { kinds: { 0: 'table' } } : {})
      const [forward, back] = direction === 'ltr' ? ['ArrowRight', 'ArrowLeft'] as const : ['ArrowLeft', 'ArrowRight'] as const
      getSelection()!.collapse(t.text('ab'), 2)
      expect(t.press(forward)).toBe(true)
      expect(t.at()).toEqual([0, 3])
      expect(t.press(back, true)).toBe(true)
      expect([t.at(), getSelection()!.toString()]).toEqual([[0, 2], '1.1.2027'])
    })
  for (const paged of [false, true])
    it(`a double click on it selects it, a word of its own${paged ? ', on a page' : ''}`, () => {
      const t = setUp([`<p>ab${FIELD}cd</p>`], { paged })
      getSelection()!.collapse(t.text('ab'), 2)
      t.host.querySelector('.field-date')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
      expect([t.at(), getSelection()!.toString()]).toEqual([[0, 3], '1.1.2027'])
      t.host.querySelector('p')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
      expect(getSelection()!.toString()).toBe('1.1.2027')
    })
  it("alone at the line's end: over it, and on into the next paragraph", () => {
    const t = setUp([`<p>ab${FIELD}</p>`, '<p>cd</p>'], { paged: true })
    getSelection()!.collapse(t.text('ab'), 2)
    expect(t.press('ArrowRight')).toBe(true)
    expect(t.at()).toEqual([0, 3])
    expect(t.press('ArrowRight')).toBe(true)
    expect(t.at()).toEqual([1, 0])
  })
  it('Backspace after it and Delete before it take it alone, whatever range the browser says', async () => {
    for (const [type, node, offset] of [['deleteContentBackward', 'cd', 0], ['deleteContentForward', 'ab', 2]] as const) {
      const t = setUp([`<p>ab${FIELD}cd</p>`])
      getSelection()!.collapse(t.text(node), offset)
      t.input(type, [t.text('ab'), 0, t.text('cd'), 0])
      await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalled())
      const backward = type === 'deleteContentBackward'
      expect((t.session.edit.mock.calls as unknown[][])[0]![0]).toEqual({ action: 'deleteBeside', block: 0, offset: backward ? 3 : 2, length: 1, backward })
      stop()
    }
  })
  it('text typed right after it goes through the service, its look the field\'s; before it the page draws it', async () => {
    const t = setUp([`<p>ab${FIELD}cd</p>`])
    getSelection()!.collapse(t.text('cd'), 0)
    const event = new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true })
    Object.assign(event, { getTargetRanges: () => [] })
    expect(t.host.dispatchEvent(event)).toBe(false)
    await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalled())
    expect((t.session.edit.mock.calls as unknown[][])[0]![0]).toMatchObject({ block: 0, offset: 3 })
  })
})

describe('a field that is a range of text', () => {
  const RANGE = '<span class="range-field"><span>cdef</span></span>'
  const edited = async (html: string, type: string, node: string, offset: number, data: string | null = null) => {
    const t = setUp([`<p>${html}</p>`])
    getSelection()!.collapse(t.text(node), offset)
    const event = new InputEvent('beforeinput', { inputType: type, data, bubbles: true, cancelable: true })
    Object.assign(event, { getTargetRanges: () => [] })
    t.host.dispatchEvent(event)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const calls = t.session.edit.mock.calls as unknown[][]
    stop()
    return calls[0]?.[0]
  }
  it('Backspace right after it and Delete right before it take the field, its text stays', async () => {
    const taken = (offset: number, backward: boolean) => ({ action: 'deleteBeside', block: 0, offset, length: 1, backward })
    expect(await edited(`ab${RANGE}gh`, 'deleteContentBackward', 'cdef', 4)).toEqual(taken(6, true))
    expect(await edited(`ab${RANGE}gh`, 'deleteContentBackward', 'gh', 0)).toEqual(taken(6, true))
    expect(await edited(`ab${RANGE}gh`, 'deleteContentForward', 'ab', 2)).toEqual(taken(2, false))
  })
  it('keys typed ahead follow the same rule: x typed after it, then Backspace twice', async () => {
    const t = setUp([`<p>ab${RANGE}gh</p>`])
    // the service: x goes in after the field, the first Backspace takes it, the second the field
    let text = 'abcdefgh', hasField = true
    const after = t.text('gh') as Text
    t.session.paragraphText.mockImplementation(async () => text)
    t.session.edit.mockImplementation((async (action: { action: string; offset: number; length: number; text?: string }) => {
      const fieldRemoved = action.action === 'deleteBeside' && hasField && action.offset === 6
      if (action.action === 'text') text = text.slice(0, action.offset) + action.text + text.slice(action.offset + action.length)
      else if (fieldRemoved) hasField = false
      else text = text.slice(0, action.offset - action.length) + text.slice(action.offset)
      after.data = text.slice(6)      // drawn
      return { canUndo: true, canRedo: false, fieldRemoved, blocksChanged: [] }
    }) as never)
    getSelection()!.collapse(t.text('cdef'), 4)
    for (const [inputType, data] of [['insertText', 'x'], ['deleteContentBackward', null], ['deleteContentBackward', null]] as const) {
      const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
      Object.assign(event, { getTargetRanges: () => [] })
      t.host.dispatchEvent(event)
    }
    await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalledTimes(3), 3000)
    expect((t.session.edit.mock.calls as unknown[][]).map(([action]) => action)).toEqual([
      expect.objectContaining({ action: 'text', offset: 6, length: 0, text: 'x' }),
      { action: 'deleteBeside', block: 0, offset: 7, length: 1, backward: true },
      { action: 'deleteBeside', block: 0, offset: 6, length: 1, backward: true },
    ])
    expect([text, hasField]).toEqual(['abcdefgh', false])
  })
  it('elsewhere the service is asked at the place of the key', async () => {
    for (const [type, node, offset, at] of [['deleteContentBackward', 'cdef', 2, 4], ['deleteContentBackward', 'ab', 2, 2], ['deleteContentForward', 'gh', 0, 6]] as const)
      expect(await edited(`ab${RANGE}gh`, type, node, offset)).toEqual({ action: 'deleteBeside', block: 0, offset: at, length: 1, backward: type === 'deleteContentBackward' })
  })
  it('text typed at its end goes through the service, outside it', async () => {
    expect(await edited(`ab${RANGE}gh`, 'insertText', 'cdef', 4, 'x')).toMatchObject({ block: 0, offset: 6 })
  })
})
