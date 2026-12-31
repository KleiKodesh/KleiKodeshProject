// @vitest-environment jsdom
/** A panel's single mode: where the commentary opens, how it follows the text, what is saved (useSingleCommentary). */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, shallowRef } from 'vue'
import type { PinnedCommentaryGroup } from '../bookViewTypes'
import type { ReaderSearchOptions } from '@/composables/useReaderSearchOptions'

const api = vi.hoisted(() => ({ resolve: vi.fn(), open: vi.fn() }))
vi.mock('@/webview-host/seforimApi', async (original) => {
  const real = await original<Record<string, unknown>>()
  const stubs = Object.fromEntries(Object.entries(real).map(([name, value]) => [name, typeof value === 'function' ? vi.fn(async () => []) : value]))
  return { ...stubs, resolveParallelPlace: api.resolve, getBookOpen: api.open }
})

import { detailedGroup, type CommentaryGroup } from './useCommentary'
import { useSingleCommentary } from './useSingleCommentary'

const settle = async () => { for (let i = 0; i < 30; i++) { await nextTick(); await Promise.resolve() } }
const listed = (bookId: number, sectionLabel = 'a') => detailedGroup({ bookId, bookTitle: `c${bookId}`, fullTitle: '', path: '', category: '', connectionTypes: [], sectionLabel, subSectionLabel: null })
const pin = (bookId: number): PinnedCommentaryGroup => ({ bookId, sectionLabel: '', subSectionLabel: '' })

function mount(start: { pinned?: number | null; line?: number | null; groups?: CommentaryGroup[] } = {}) {
  const isOn = ref(false)
  const visible = ref(true)
  const pinned = ref<PinnedCommentaryGroup | null>(start.pinned === null ? null : pin(start.pinned ?? 20))
  const line = ref<number | null>(start.line === undefined ? 100 : start.line)
  const scrollToLine = vi.fn()
  const openingLineIds = new Set<number>()
  let single!: ReturnType<typeof useSingleCommentary>
  createApp({ setup() { single = useSingleCommentary({
    isOn, visible, pinned,
    isPinSettled: () => true,
    pinExplicitly: (id) => { pinned.value = pin(id) },
    anchor: () => (line.value == null ? null : { bookId: 1, lineId: line.value }),
    readerPlace: () => ({ bookId: 1, lineId: 50 }),
    commentaries: { groups: shallowRef(start.groups ?? [listed(20), listed(30), listed(20, 'b')]), loaded: ref(true), ensure: async () => undefined },
    openingLineIds,
    searchOptions: { read: (text: string) => ({ text, language: null }), version: ref(0) } as unknown as ReaderSearchOptions,
  }); return () => null } }).mount(document.createElement('div'))
  const draw = () => single.attachText({ scrollToLine, retainedLineRanges: () => [], onLinesTextEvicted: () => undefined })
  return { single, isOn, visible, pinned, line, scrollToLine, draw, openingLineIds }
}

describe('a commentary panel in single mode', () => {
  beforeEach(() => {
    // The matching place of line N is N + the commentary's id; none from line 900 on.
    api.resolve.mockReset().mockImplementation(async (from: { readerLineId: number }, target: number) =>
      ({ targetLineIndex: from.readerLineId < 900 ? from.readerLineId + target : null, method: 'x' }))
    api.open.mockReset().mockImplementation(async (id: number) => ({
      book: { id, title: `c${id}`, totalLines: 5000 }, hasVersions: false, window: { rows: [], anchors: [], notes: [], userNotes: [], userHighlights: [] }, talmudPdfPath: null, talmudPdfDownloadable: false,
    }))
  })

  it('reads nothing while off; opens at the line\'s matching place', async () => {
    const { single, isOn } = mount()
    await settle()
    expect(api.open).not.toHaveBeenCalled()
    isOn.value = true
    await settle()
    expect(single.ready.value).toBe(true)
    expect(single.openingPlace()).toEqual({ bookId: 20, lineIndex: 120, offsetPx: 0 })
  })

  it('no line picked: opens at the reader\'s place', async () => {
    const { single, isOn } = mount({ line: null })
    isOn.value = true
    await settle()
    expect(single.openingPlace()?.lineIndex).toBe(70)
  })

  it('goes to the place of each new line, and stays where there is none', async () => {
    const { isOn, line, scrollToLine, draw } = mount()
    isOn.value = true
    await settle()
    draw()
    line.value = 200
    await settle()
    expect(scrollToLine.mock.calls).toEqual([[220]])
    line.value = 950
    await settle()
    expect(scrollToLine).toHaveBeenCalledTimes(1)
  })

  it('an answer that arrives after a newer line\'s is dropped', async () => {
    const { isOn, line, scrollToLine, draw } = mount()
    isOn.value = true
    await settle()
    draw()
    let late!: (value: unknown) => void
    api.resolve.mockImplementationOnce(() => new Promise((done) => { late = done }))
    line.value = 200
    await settle()
    line.value = 300
    await settle()
    late({ targetLineIndex: 1 })
    await settle()
    expect(scrollToLine.mock.calls).toEqual([[320]])
  })

  it('back on the line followed before another line\'s answer: stays', async () => {
    const { isOn, line, scrollToLine, draw } = mount()
    isOn.value = true
    await settle()
    draw()
    let late!: (value: unknown) => void
    api.resolve.mockImplementationOnce(() => new Promise((done) => { late = done }))
    line.value = 200
    await settle()
    line.value = 100
    await settle()
    late({ targetLineIndex: 1 })
    await settle()
    expect(scrollToLine).not.toHaveBeenCalled()
  })

  it('another commentary picked: no view of it before its own place is known', async () => {
    const { single, isOn, pinned } = mount()
    isOn.value = true
    await settle()
    pinned.value = pin(30)
    expect(single.ready.value).toBe(false)
    await settle()
    expect(single.ready.value).toBe(true)
  })

  it('restored with scroll sync: the lines of the opening leave the saved place, the reader\'s next line does not', async () => {
    const { single, line, scrollToLine, draw, openingLineIds } = mount({ line: null })
    single.restore({ place: { bookId: 20, lineIndex: 777, offsetPx: 5 }, followedLineId: 200 }, { selectedLineId: 10, atSamePlace: true })
    line.value = 10
    await settle()
    draw()
    openingLineIds.add(199)
    line.value = 199
    await settle()
    expect(single.openingPlace()).toEqual({ bookId: 20, lineIndex: 777, offsetPx: 5 })
    expect(scrollToLine).not.toHaveBeenCalled()
    line.value = 300
    await settle()
    line.value = 199
    await settle()
    expect(scrollToLine.mock.calls).toEqual([[320], [219]])
  })

  it('another commentary opens at the same line\'s place in it', async () => {
    const { single, isOn, pinned } = mount()
    isOn.value = true
    await settle()
    pinned.value = pin(30)
    await settle()
    expect(single.bookId.value).toBe(30)
    expect(single.openingPlace()).toEqual({ bookId: 30, lineIndex: 130, offsetPx: 0 })
  })

  it('closed and reopened on the same line: where the reader left it', async () => {
    const { single, isOn, visible } = mount()
    isOn.value = true
    await settle()
    single.onScrolled(777, 5, 778)
    visible.value = false
    await settle()
    expect(single.bookId.value).toBeUndefined()
    visible.value = true
    await settle()
    expect(single.openingPlace()).toEqual({ bookId: 20, lineIndex: 777, offsetPx: 5 })
  })

  it('restored: its saved place, the same line picked again after it included', async () => {
    const before = mount()
    before.isOn.value = true
    await settle()
    before.single.onScrolled(777, 5, 778)
    const saved = structuredClone(before.single.persistState())

    const after = mount({ line: null })
    after.single.restore(saved)
    await settle()
    after.draw()
    after.line.value = 100
    await settle()
    expect(after.single.openingPlace()).toEqual({ bookId: 20, lineIndex: 777, offsetPx: 5 })
    expect(after.scrollToLine).not.toHaveBeenCalled()
  })

  it('offers each of the book\'s commentaries once, and one shown from outside them; none known: the first', async () => {
    const { single, isOn, pinned } = mount({ pinned: null })
    isOn.value = true
    await settle()
    expect(pinned.value?.bookId).toBe(20)
    expect(single.groups.value.map((group) => group.bookId)).toEqual([20, 30])
    pinned.value = pin(40)
    expect(single.groups.value.map((group) => group.bookId)).toEqual([40, 20, 30])
  })
})
