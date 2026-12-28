import { describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, shallowRef } from 'vue'
import type { TocEntry } from '@/webview-host/queries.types'
import { createCommentarySyncFollower, createCommentarySyncRegistry, useBookViewScrollSync } from './useBookViewScrollSync'
import type { LinesTable } from './lines/linesTable'

const tab = vi.hoisted(() => ({ tocPath: undefined as string | undefined }))
vi.mock('@/composables/usePaneNavigation', () => ({
  usePaneNavigation: () => ({ updateActiveTab: (patch: object) => Object.assign(tab, patch) }),
}))

const entry = (id: number, lineIndex: number): TocEntry =>
  ({ id, parentId: null, level: 0, lineId: lineIndex + 1, lineIndex, hasChildren: 0, text: `chapter ${id}` }) as unknown as TocEntry
const TOC = [entry(1, 0), entry(2, 100), entry(3, 200)]

function openView(openingLine: number | undefined) {
  tab.tocPath = undefined
  const toc = shallowRef<TocEntry[]>([])
  const opening = ref(openingLine)
  const active = ref<number | undefined>()
  const live = { line: null as number | null }
  const scope = effectScope()
  const sync = scope.run(() => {
    const registry = createCommentarySyncRegistry()
    const follower = createCommentarySyncFollower(registry, () => 'off', ref(null))
    const result = useBookViewScrollSync(
      () => ({ length: 300, at: () => undefined }) as unknown as LinesTable,
      active, ref(), registry, follower,
      (line) => toc.value.filter((e) => e.lineIndex! <= line).at(-1) ?? null,
      (id) => toc.value.find((e) => e.id === id) ?? null,
      () => null,
      (e) => e.text,
      () => (live.line == null ? null : { lineIndex: live.line, fullLineIndex: live.line }),
      () => toc.value,
    )
    result.syncOpeningPlace(() => opening.value)
    return result
  })!
  const land = (line: number) => { live.line = line; sync.onLinesScrolled(line, line, false); sync.onLinesMoveEnd() }
  return { toc, opening, active, live, sync, scope, land }
}

describe('the breadcrumb of the opening place', () => {
  it('opened at a line (search result, link): shown when the TOC comes after the landing', async () => {
    const view = openView(150)
    view.land(150)
    expect(tab.tocPath).toBeUndefined()
    view.toc.value = TOC
    await nextTick()
    expect(tab.tocPath).toBe('chapter 2')
    expect(view.active.value).toBe(2)
  })

  it('opened at the top: shown though nothing scrolls, whichever of the place and the TOC comes last', async () => {
    const view = openView(undefined)
    view.live.line = 0
    view.sync.onLinesMoveEnd()
    view.toc.value = TOC
    await nextTick()
    expect(tab.tocPath).toBeUndefined()
    view.opening.value = 0
    await nextTick()
    expect(tab.tocPath).toBe('chapter 1')
  })

  it('a landing with the TOC there syncs where it rests', () => {
    const view = openView(150)
    view.toc.value = TOC
    view.land(220)
    expect(tab.tocPath).toBe('chapter 3')
  })

  it('the Pages view reports the first line of the page and no moveend: the target line decides', async () => {
    const view = openView(100)
    view.live.line = 95
    view.sync.onLinesScrolled(95, 95, false)
    view.toc.value = TOC
    await nextTick()
    expect(tab.tocPath).toBe('chapter 2')
  })

  it('a short book that cannot scroll to the opening line: the line asked for', async () => {
    const view = openView(100)
    view.live.line = 0
    view.sync.onLinesMoveEnd()
    view.toc.value = TOC
    await nextTick()
    expect(tab.tocPath).toBe('chapter 2')
  })

  it('the reader scrolled on while the TOC loaded: their place, not the opening line', async () => {
    const view = openView(0)
    view.live.line = 250
    view.sync.onLinesScrolled(250, 250, true)
    view.toc.value = TOC
    await nextTick()
    expect(tab.tocPath).toBe('chapter 3')
  })

  it('a chosen TOC entry stays when a child starts on the same line', async () => {
    const view = openView(100)
    view.active.value = 9
    view.toc.value = [entry(1, 0), entry(9, 100), entry(2, 100)]
    await nextTick()
    expect(view.active.value).toBe(9)
  })

  it('does nothing after the view is gone', async () => {
    const view = openView(150)
    view.scope.stop()
    view.toc.value = TOC
    await nextTick()
    expect(tab.tocPath).toBeUndefined()
  })
})
