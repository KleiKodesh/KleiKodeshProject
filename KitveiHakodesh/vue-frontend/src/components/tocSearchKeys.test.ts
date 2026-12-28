// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, type App } from 'vue'

vi.mock('@/composables/useHostResizeObserver', () => ({
  useHostResizeObserver: () => {},
  useHostElementSize: () => ({ width: ref(0), height: ref(0) }),
}))

import { i18n } from '@/i18n'
import type { TreeNodeItem } from './treeTypes'
import TocTreeLayout from './TocTreeLayout.vue'
import TocTreeSection from './TocTreeSection.vue'

/** The table-of-contents panels (book, PDF, document): the arrows in the search box move the tree's highlight, the box keeps the focus. */
const node = (id: number, text: string, parentId: number | null = null, hasChildren = false): TreeNodeItem =>
  ({ id, text, parentId, level: parentId == null ? 0 : 1, hasChildren }) as TreeNodeItem

const TREE = [node(1, 'alef', null, true), node(2, 'alef one', 1), node(3, 'bet'), node(4, 'gimel')]

let app: App
let input: HTMLInputElement
let section: InstanceType<typeof TocTreeSection>
let state: { query: string; nodes: TreeNodeItem[] }
let selected: number[]

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})

beforeEach(async () => {
  selected = []
  state = reactive({ query: '', nodes: TREE })
  const host = document.body.appendChild(document.createElement('div'))
  app = createApp({
    render: () => h(TocTreeLayout, {
      query: state.query,
      'onUpdate:query': (value: string) => { state.query = value },
      onSearchKeydown: (event: KeyboardEvent) => section.onSearchKeydown(event),
      onFocusList: () => section.containerRef()?.focus(),
    }, () => h(TocTreeSection, {
      ref: (el: unknown) => { if (el) section = el as typeof section },
      title: null, entries: state.nodes, filter: state.query, nodesUpdateInPlace: true,
      onSelect: (item: TreeNodeItem) => selected.push(item.id),
    })),
  })
  app.use(i18n).mount(host)
  await nextTick()
  await nextTick()
  input = host.querySelector('input')!
  input.focus()
})
afterEach(() => { app.unmount(); document.body.innerHTML = '' })

async function press(code: string, modifiers: KeyboardEventInit = {}) {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, ...modifiers }))
  await nextTick()
}
const highlighted = () => section.highlightedNode()?.id

describe('arrow keys in a table of contents search box', () => {
  it('move the highlight and Enter opens it, with the focus still in the box', async () => {
    await press('ArrowDown')
    expect(highlighted()).toBe(1)
    await press('ArrowDown')
    expect(highlighted()).toBe(3)
    await press('ArrowUp')
    await press('ArrowDown')
    await press('Enter')
    expect(selected).toEqual([3])
    expect(document.activeElement).toBe(input)
  })

  it('drop the highlight when the query changes', async () => {
    await press('ArrowDown')
    state.query = 'gimel'
    await nextTick()
    expect(highlighted()).toBeUndefined()
    await press('ArrowDown')
    expect(highlighted()).toBe(4)
    expect(document.activeElement).toBe(input)
  })

  it('keep the highlight on its row when rows open above it, and on the folder that hides it', async () => {
    await press('ArrowDown')
    await press('ArrowDown')
    section.expandNode(1)
    await nextTick()
    expect(highlighted()).toBe(3)
    await press('ArrowUp')
    expect(highlighted()).toBe(2)
    section.setExpanded([])
    await nextTick()
    expect(highlighted()).toBe(1)
  })

  it('go to the row that took a deleted row\'s place', async () => {
    await press('ArrowDown')
    await press('ArrowDown')
    state.nodes = TREE.filter((n) => n.id !== 3)
    await nextTick()
    expect(highlighted()).toBe(4)
  })

  it('leave Tab to move the focus into the tree, which goes on from the highlighted row', async () => {
    await press('ArrowDown')
    await press('ArrowDown')
    // Vue's .tab modifier reads `key`.
    await press('Tab', { key: 'Tab' })
    expect(document.activeElement).toBe(section.containerRef())
    expect(section.focusedNode()?.id).toBe(3)
    expect(highlighted()).toBeUndefined()
    await press('ArrowDown')
    expect(section.focusedNode()?.id).toBe(4)
  })
})
