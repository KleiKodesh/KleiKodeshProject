// @vitest-environment jsdom
import { createPinia } from 'pinia'
import { createApp, h } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The paginator: whether it takes the saved layout it is given (made on a screen of its own scale), and how it tells that all pages are laid out. */
const pages = vi.hoisted(() => ({ takes: true, given: undefined as unknown, tell: (_percent: number | null) => {} }))
vi.mock('@fast-doc-view-paged', () => ({
  PAGED_LAYOUT_VERSION: 1,
  decodePagedLayout: (data: Uint8Array) => { if (data[0] === 0) throw new Error('paged layout: damaged'); return { regions: [{ kind: 'run', run: { next: null } }], made: data[0] } },
  encodePagedLayout: (layout: { made: number }) => new Uint8Array([layout.made]),
  PagedView: class {
    hasSnapshotPosition = false
    constructor(_host: unknown, _source: unknown, options: { snapshot?: unknown; onLayoutProgress: (percent: number | null) => void }) { pages.given = options.snapshot; pages.tell = options.onLayoutProgress }
    laidOutPageCount() { return pages.given && pages.takes ? 1 : 0 }
    snapshot() { return { layout: { made: 9 }, anchor: null } }
    pageInfo() { return { page: 1, total: 1, isExact: true } }
    openingPosition() { return new Promise(() => {}) }             // (no scroller is asked for here)
    viewportResized() {}
    dispose() {}
  },
}))
import PagedViewHost from './PagedViewHost.vue'

const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('the saved page breaks of a document', () => {
  let saved: number[] = []
  beforeEach(() => { saved = []; pages.takes = true; pages.given = undefined })
  async function open(stored: number[]) {
    const app = createApp({ render: () => h(PagedViewHost as never, { openSource: async () => ({}), zoom: 100, initialBlock: 0,
      layoutStore: { load: async () => new Uint8Array(stored), save: async (_key: string, data: Uint8Array) => { saved.push(...data) } } }) })
    app.use(createPinia()).mount(document.createElement('div'))
    await settled()
    expect(saved).toEqual([])                                       // (not before all is laid out)
    pages.tell(null)
    pages.tell(null)
    await settled()
    app.unmount()
  }
  it('taken: not saved again', async () => {
    await open([5])
    expect(pages.given).toMatchObject({ layout: { made: 5 } })
    expect(saved).toEqual([])
  })
  it('made on a screen of another scale, which the view does not take: the new ones are saved in their place, once', async () => {
    pages.takes = false
    await open([5])
    expect(saved).toEqual([9])
  })
  it.each([['none', []], ['damaged', [0]]])('%s: the new ones are saved', async (_name, stored) => {
    await open(stored)
    expect(pages.given).toBeUndefined()
    expect(saved).toEqual([9])
  })
})
