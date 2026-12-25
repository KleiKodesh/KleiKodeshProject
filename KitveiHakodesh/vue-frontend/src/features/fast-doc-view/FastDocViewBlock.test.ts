// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, shallowRef } from 'vue'

// jsdom has none (the tab spans measure with it)
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

// its exported `then` makes the module's import() a promise that calls it; the shapes play no part here
vi.mock('./fastDocViewShapeText', () => ({ vFastDocViewShapeText: {} }))

import FastDocViewBlock from './FastDocViewBlock.vue'
import { rootTypedInto } from './fastDocViewTypedRoots'

/** The block mounted, its text element, and what the page gives it: `read` is a read from the file, `moved` a block to be read again that an edit above moved. */
function mounted(html: string) {
  const given = shallowRef<{ html: string; block?: object }>({ html, block: {} })
  const host = document.createElement('div')
  createApp(defineComponent({ render: () => h(FastDocViewBlock, { html: given.value.html, block: given.value.block, editable: true }) })).mount(host)
  const text = () => host.querySelector('.fast-doc-view-block-text')!
  const moved = async () => { given.value = { html: given.value.html }; await nextTick(); await nextTick() }
  const read = async (now: string) => { given.value = { html: now, block: {} }; await nextTick(); await nextTick() }
  /** The browser's typing: the element's text alone; `held`: the editor holds it. */
  const typed = (now: string, held: { value: boolean }) => { rootTypedInto(text(), () => held.value); text().querySelector('p')!.firstChild!.nodeValue = now }
  return { text, read, moved, typed }
}

describe('a block drawn again from the file', () => {
  it("shows the file's text when its HTML is the very one before the browser typed in it", async () => {
    const { text, read, typed } = mounted('<p>abc</p>')
    typed('abxc', { value: false })      // undone before it was read back
    await read('<p>abc</p>')
    expect(text().textContent).toBe('abc')
  })

  it('leaves letters the editor still holds, until they are let go', async () => {
    const { text, read, typed } = mounted('<p>abc</p>')
    const held = { value: true }
    typed('abxyzc', held)
    const root = text()
    await read('<p>abc</p>')
    expect(text()).toBe(root)
    expect(text().textContent).toBe('abxyzc')
    held.value = false
    await read('<p>abc</p>')
    expect(text().textContent).toBe('abc')
  })

  it('keeps its elements, and looks no further, when it shows the text read', async () => {
    const { text, read, typed } = mounted('<p>abc</p>')
    const root = text()
    typed('abc', { value: false })      // a letter typed and taken back
    await read('<p>abc</p>')
    const compared = vi.spyOn(DocumentFragment.prototype, 'isEqualNode')
    await read('<p>abc</p>')
    expect(text()).toBe(root)
    expect(compared).not.toHaveBeenCalled()
    compared.mockRestore()
  })

  it("shows the file's formatting when the letters are the same", async () => {
    const { text, read } = mounted('<p>a<b>b</b>c</p>')
    rootTypedInto(text(), () => false)
    text().innerHTML = '<p>abc</p>'      // the bold letter deleted and typed again in the run before it, then both undone
    await read('<p>a<b>b</b>c</p>')
    expect(text().innerHTML).toBe('<p>a<b>b</b>c</p>')
  })

  it('keeps its elements when the browser only cut a text in two', async () => {
    const { text, read } = mounted('<p>a<b>b</b>cd</p>')
    const root = text()
    rootTypedInto(root, () => false)
    ;(root.querySelector('p')!.lastChild as Text).splitText(1)
    await read('<p>a<b>b</b>cd</p>')
    expect(text()).toBe(root)
  })

  it('keeps a letter in the file already while its block is still to be read again', async () => {
    const { text, moved, read, typed } = mounted('<p>abc</p>')
    typed('abxc', { value: false })
    await moved()                        // an Enter above: the old HTML, the letter not in it yet
    expect(text().textContent).toBe('abxc')
    await read('<p>abxc</p>')
    expect(text().textContent).toBe('abxc')
  })

  it('takes another HTML as before, in the same element', async () => {
    const { text, read, typed } = mounted('<p>abc</p>')
    const root = text()
    typed('abxc', { value: false })
    await read('<p>abxc</p>')
    expect(text()).toBe(root)
    expect(text().innerHTML).toBe('<p>abxc</p>')
  })
})

describe('an IME composing in a block (it ends when our code replaces its nodes)', () => {
  it('is told when the HTML is written anew and when the row goes, not when the browser takes nodes out', async () => {
    const given = shallowRef<string | null>('<p>abc</p>')
    const host = document.createElement('div')
    createApp(defineComponent({ render: () => given.value === null ? null : h(FastDocViewBlock, { html: given.value, block: {}, editable: true }) })).mount(host)
    const root = host.querySelector('.fast-doc-view-block-text')!
    const replaced = vi.fn()
    rootTypedInto(root, () => true, replaced)
    root.querySelector('p')!.replaceChildren('x')
    await nextTick()
    expect(replaced).not.toHaveBeenCalled()
    given.value = '<p>abcd</p>'
    await nextTick()
    expect(replaced).toHaveBeenCalledTimes(1)
    rootTypedInto(root, () => true, replaced)
    given.value = null
    await nextTick()
    expect(replaced).toHaveBeenCalledTimes(2)
  })
})
