// @vitest-environment jsdom
/** The panels around a PDF / document open on the section the reader is at, their sync off too (useDocumentCommentaryPanels). */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

const BOOK = 7
const toc = [1, 2, 3].map((n) => ({ id: n, parentId: null, level: 1, hasChildren: false, text: `s${n}`, lineId: n * 10, lineIndex: n * 10 }))
const api = vi.hoisted(() => ({ resolve: vi.fn() }))
vi.mock('@/webview-host/seforimApi', async (original) => {
  const real = await original<Record<string, unknown>>()
  const stubs = Object.fromEntries(Object.entries(real).map(([name, value]) => [name, typeof value === 'function' ? vi.fn(async () => []) : value]))
  return {
    ...stubs,
    findBooksByName: vi.fn(async () => [BOOK]),
    getBookById: vi.fn(async () => ({ id: BOOK, title: 'book', totalLines: 100 })),
    getAllTocEntries: vi.fn(async () => toc),
    prepareParallelPlace: vi.fn(async () => ({})),
    getCommentaryWindow: vi.fn(async () => ({ groups: [], window: { details: [], rows: [] }, startRow: 0, startReason: 'top' })),
    resolveParallelPlace: api.resolve,
  }
})

import { useDocumentCommentaryPanels } from './useDocumentCommentaryPanels'

const section = (n: number) => ({ entryId: n, parentId: null, level: 1, text: `s${n}`, lineId: n * 10, lineIndex: n * 10, endIndex: n * 10 + 10 })
const settle = async () => { for (let i = 0; i < 20; i++) { await nextTick(); await Promise.resolve() } }

function mount(place = ref<string[] | null>(['s2'])) {
  const commentary = effectScope().run(() => useDocumentCommentaryPanels({
    tabId: 't', defaultBookName: () => 'book.pdf', hostPlace: () => place.value,
    viewRefs: { bottom: () => null, side: () => null, 'side-left': () => null },
  }))!
  const panel = commentary.panels.bottom
  return { commentary, panel, place, shown: () => panel.linked.value?.entry.value?.id }
}

describe('a document commentary panel opens at the reader\'s place', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    api.resolve.mockReset()
    api.resolve.mockImplementation(async (place: { titlePath: string[] }) => {
      const n = Number(place.titlePath.at(-1)!.slice(1))
      return n <= 3 ? { targetLineId: n * 10, targetLineIndex: n * 10, method: 'toc', section: section(n) } : { targetLineIndex: null, method: 'none' }
    })
  })

  it('sync off: opens there with one lookup, stays while the reader moves, and goes to the new place when reopened', async () => {
    const { panel, place, shown } = mount()
    expect(panel.syncMode.value).toBe('off')
    panel.visible.value = true
    await settle()
    expect(shown()).toBe(2)
    expect(api.resolve).toHaveBeenCalledTimes(1)
    place.value = ['s3']
    await settle()
    expect(shown()).toBe(2)
    panel.visible.value = false
    await settle()
    panel.visible.value = true
    await settle()
    expect(shown()).toBe(3)
  })

  it('waits for a place that is known late, unless the reader picked a section', async () => {
    const late = mount(ref(null))
    late.panel.visible.value = true
    await settle()
    expect(late.shown()).toBe(1)
    late.place.value = ['s3']
    await settle()
    expect(late.shown()).toBe(3)

    const picked = mount(ref(null))
    picked.panel.visible.value = true
    await settle()
    picked.panel.source.loadTocEntry(toc[1]!)
    picked.place.value = ['s3']
    await settle()
    expect(picked.shown()).toBe(2)
  })

  it('no matching section: opens on the first one', async () => {
    const { panel, shown } = mount(ref(['s9']))
    panel.visible.value = true
    await settle()
    expect(shown()).toBe(1)
  })

  it('a restored open panel keeps its saved section', async () => {
    const { commentary, shown } = mount()
    commentary.restore({ bottom: { visible: true, linkedBook: { bookId: BOOK, title: 'book', tocEntryId: 3 } } } as never)
    await settle()
    expect(shown()).toBe(3)
    expect(api.resolve).not.toHaveBeenCalled()
  })
})
