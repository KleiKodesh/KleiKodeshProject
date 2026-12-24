// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, h, nextTick, shallowRef } from 'vue'
import FastDocViewBlock from './FastDocViewBlock.vue'

/** The block mounted, its text element, and what the page gives it: `read` is a read from the file. */
function mounted(html: string, editable = true) {
  const given = shallowRef({ html, block: {} })
  const host = document.createElement('div')
  createApp(defineComponent({ render: () => h(FastDocViewBlock, { html: given.value.html, block: given.value.block, editable }) })).mount(host)
  const text = () => host.querySelector('.fast-doc-view-block-text')!
  const read = async (now: string) => { given.value = { html: now, block: {} }; await nextTick(); await nextTick() }
  return { text, read }
}

describe('a block drawn again from the file', () => {
  it('shows the file\'s text when its HTML is the very one before the browser typed in it', async () => {
    const { text, read } = mounted('<p>abc</p>')
    text().querySelector('p')!.firstChild!.nodeValue = 'abxc'      // the browser's typing, undone before it was read back
    await read('<p>abc</p>')
    expect(text().textContent).toBe('abc')
  })

  it('keeps its elements when it shows the text read', async () => {
    const { text, read } = mounted('<p>abc</p>')
    const drawn = text().firstChild
    await read('<p>abc</p>')
    expect(text().firstChild).toBe(drawn)
  })

  it('takes another HTML as before', async () => {
    const { text, read } = mounted('<p>abc</p>')
    const root = text()
    await read('<p>abd</p>')
    expect(text()).toBe(root)
    expect(text().textContent).toBe('abd')
  })
})
