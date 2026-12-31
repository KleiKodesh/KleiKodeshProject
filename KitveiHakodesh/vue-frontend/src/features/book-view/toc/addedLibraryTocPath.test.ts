/**
 * The TOC path of a book from an additional library, whose TOC ids start at 2^40
 * (SeforimDbLibraryId.ToGlobalLarge): the title bar, the source of a copy and the TOC search.
 */
import { describe, it, expect, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

const texts = ['אורח חיים', 'הלכות נטילת ידים (קנז - קסה)', 'סימן קנח', 'סעיף א']
let base = 0
vi.mock('@/webview-host/seforimApi', () => ({
  getAllTocEntries: async () => texts.map((text, i) => ({
    id: base + i + 1, parentId: i ? base + i : null, text, level: i,
    hasChildren: i < texts.length - 1, lineId: base + i + 1, lineIndex: i,
  })),
  getAltTocForBook: async () => [],
  getLineContents: async () => [],
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({}) }))
vi.mock('@/stores/hostSearchStore', () => ({ useHostSearchStore: () => ({}) }))
vi.mock('@/components/copyOptionsSubmenu', () => ({ copyOptionsSubmenu: () => ({}) }))
vi.mock('@/webview-host/bridge', () => ({ pasteIntoWord: () => {} }))
vi.mock('../lines/BookViewAnnotationMenuRow.vue', () => ({ default: {} }))
vi.mock('../lines/BookViewAddNoteMenuRow.vue', () => ({ default: {} }))

import { useToc } from './useBookViewToc'
import { useBookViewLineCopyMenu } from '../lines/useBookViewLineCopyMenu'
import { useAppTitleBarTocBreadcrumb } from '@/layout/useAppTitleBarTocBreadcrumb'

describe.each([['main library', 0], ['additional library', 2 ** 40], ['last library slot', 41 * 2 ** 40]])('%s', (_name, idBase) => {
  it('keeps every heading above the current one', async () => {
    base = idBase
    const scope = effectScope()
    await scope.run(async () => {
      const toc = useToc(() => 7, () => 'לבוש')
      await vi.waitFor(() => expect(toc.tocLoaded.value).toBe(true))
      await nextTick()
      const path = toc.getTocPath(toc.getActiveTocEntry(9)!)

      const bar = useAppTitleBarTocBreadcrumb(
        () => '/book-view', () => path, () => 'tab',
        () => ({ tocEntries: toc.tocEntries.value }) as never, () => null,
      )
      expect(bar.segments.value.map((s) => s.label)).toEqual(texts)

      const { buildSource } = useBookViewLineCopyMenu({
        scrollerEl: ref(null), lines: () => ({}), isSelectAll: ref(false), bookTitle: 'לבוש',
        getActiveTocEntry: toc.getActiveTocEntry, getTocPath: toc.getTocPath,
      } as never)
      expect(buildSource(9)).toBe(`לבוש, ${texts.join(' ')}`)

      const found = toc.tocSearchTree.value.search(toc.tocEntries.value, 'קנח סעיף א')
      expect(found.map((e) => e.text)).toEqual(['סעיף א'])
    })
    scope.stop()
  })
})
