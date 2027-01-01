// @vitest-environment jsdom
import { createPinia } from 'pinia'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PagedDocumentSource } from '@fast-doc-view-paged'
import type { PagedLayoutStore } from '@/components/pagedView/PagedViewHost.vue'

/** The pages' host: what this view gives it, and when it says that every page is laid out by the file as it is now. */
const host = vi.hoisted(() => ({ given: null as unknown as { openSource: () => Promise<PagedDocumentSource>; layoutStore?: PagedLayoutStore }, laidOut: [] as (() => void)[] }))
vi.mock('@/components/pagedView/PagedViewHost.vue', async () => {
  const { defineComponent } = await import('vue')
  return { default: defineComponent({
    inheritAttrs: false, props: ['openSource', 'layoutStore'],
    setup(given, { expose }) {
      host.given = given as typeof host.given
      expose({
        blocksRefetched: async () => {}, headersChanged: async () => {}, blocksChanged: async () => {}, laidOutAnew: () => new Promise<void>((resolve) => { host.laidOut.push(resolve) }),
        saveLayout: () => host.given.layoutStore?.save('v1', new Uint8Array(1)),
      })
      return () => null
    },
  }) }
})
// (it exports a `then`: a module the test runner waits for like a promise)
vi.mock('./fastDocViewShapeText', () => ({ layoutShapeText: () => {} }))
import FastDocViewPagedView from './FastDocViewPagedView.vue'
import type { FastDocViewApi, FastDocViewBlock } from '@/webview-host/fastDocViewApi'

const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('the Pages view while the file is read again', () => {
  const freed: string[] = [], saved: string[] = []
  let made = 0
  beforeEach(() => { freed.length = saved.length = made = 0; host.laidOut = []; URL.revokeObjectURL = (url) => { freed.push(url) } })
  async function open() {
    const block = { index: 0, html: '<p><img data-word-picture="p:1"></p>', notes: [] } as unknown as FastDocViewBlock
    const api = { weights: async () => new Int32Array(1), pageSections: async () => [], noteKinds: async () => new Uint8Array(0), pictureSource: async () => `blob:${++made}`,
      pagedLayout: async () => new Uint8Array(0), savePagedLayout: async (id: string) => { saved.push(id) } } as unknown as FastDocViewApi
    const summary = ref({ documentId: 'first', knownBlockCount: 1, blockCount: 1, isIndexComplete: true }), view = ref<InstanceType<typeof FastDocViewPagedView> | null>(null)
    const app = createApp(defineComponent(() => () => h(FastDocViewPagedView as never, { ref: view, api, summary: summary.value, readBlocks: async () => [block], readNotes: async () => [], notesOfBlocks: async () => new Map(), filePath: 'a.docx', zoom: 100, initialBlock: 0, scopeId: 's' } as never)))
    app.use(createPinia()).mount(document.createElement('div'))
    const source = await host.given.openSource()
    const shown = async () => /blob:\d+/.exec((await source.renderBlocks(0, 1))[0]!.html)?.[0]
    return { app, summary, view: view.value!, shown }
  }
  it('the pictures of the file before are let go once no page shows them, and a block read as before has the new ones', async () => {
    const t = await open()
    expect(await t.shown()).toBe('blob:1')
    for (const time of [1, 2]) {
      t.view.readAgain()
      await settled()
      expect(await t.shown()).toBe(`blob:${time + 1}`)
      expect(freed).toHaveLength(time - 1)      // (pages not laid out anew yet may be drawn with them)
      host.laidOut.splice(0).forEach((tell) => tell())
      await settled()
      expect(freed).toEqual(['blob:1', 'blob:2'].slice(0, time))
    }
    t.app.unmount()
    await settled()
    expect(freed).toEqual(['blob:1', 'blob:2', 'blob:3'])
  })
  it('the page breaks are kept as the new file\'s once all pages are laid out by it, not before, and not when it is edited meanwhile', async () => {
    const t = await open()
    const save = () => host.given.layoutStore!.save('v1', new Uint8Array(1))
    t.summary.value = { ...t.summary.value, documentId: 'second' }
    await nextTick()
    t.view.readAgain()
    void t.view.blocksChanged(0, 0, 0, {})      // (what the file has more, told with it)
    await settled()
    await save()      // (the first layout ends in the middle of it)
    expect(saved).toEqual([])
    host.laidOut.splice(0).forEach((tell) => tell())
    await settled()
    expect(saved).toEqual(['second'])
    t.view.readAgain()
    await settled()
    await t.view.blocksChanged(0, 0, 0, {})
    host.laidOut.splice(0).forEach((tell) => tell())
    await settled()
    expect(saved).toEqual(['second'])
    t.app.unmount()
  })
})
