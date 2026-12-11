// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const protectionLevel = { value: 0 }
vi.mock('@/webview-host/seforimApi', () => ({
  resolveCatalogBook: async (id: number | null, title: string | null) =>
    title === 'אין' ? null : { id: id ?? (title === 'מוגן' ? 9 : 7), title: title ?? 'ספר', categoryPath: ['א'] },
  getBookById: async (id: number) => ({
    totalLines: 3,
    protection: id === 9 ? { level: 1, allowsEditableExport: false, allowsPdfExport: true, maxCopyLines: 40, maxPrintLines: null }
    : protectionLevel.value > 0
      ? { level: protectionLevel.value, allowsEditableExport: false, allowsPdfExport: protectionLevel.value < 2, maxCopyLines: 40, maxPrintLines: protectionLevel.value >= 2 ? 40 : null }
      : null,
  }),
  getLinesPaged: async () => [{ content: 'שורה א' }, { content: 'שורה ב' }],
  getAllTocEntries: async () => [],
  findCatalogBooks: async () => [],
  getCatalogTree: async () => null,
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({}) }))
vi.mock('./otzariaAddinStorage', () => ({}))

const { routeDataQueryCall } = await import('./otzariaAddinDataQueryApi')

describe('addin data API: publisher-restricted books (as Otzaria plugin_bridge_adapter)', () => {
  beforeEach(() => { protectionLevel.value = 0 })

  it('gives the text of an unrestricted book', async () => {
    expect(await routeDataQueryCall('library.getBookContent', { id: 7 }, 'a')).toBe('שורה א\nשורה ב')
  })

  it('refuses the text of a restricted book with FORBIDDEN', async () => {
    for (const level of [1, 2]) {
      protectionLevel.value = level
      await expect(routeDataQueryCall('library.getBookContent', { id: 7 }, 'a')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    }
  })

  it('metadata carries the limits in Otzaria\'s shape', async () => {
    expect((await routeDataQueryCall('library.getBookMetadata', { id: 7 }, 'a') as { protection: unknown }).protection)
      .toEqual({ level: 0, textAvailable: true, editableExport: true, pdfExport: true, copyLimit: null, printLimit: null })
    protectionLevel.value = 2
    expect((await routeDataQueryCall('library.getBookMetadata', { id: 7 }, 'a') as { protection: unknown }).protection)
      .toEqual({ level: 2, textAvailable: false, editableExport: false, pdfExport: false, copyLimit: 40, printLimit: 40 })
  })

  it('getBookProtections: many books in order, null for one not found', async () => {
    const free = { level: 0, textAvailable: true, editableExport: true, pdfExport: true, copyLimit: null, printLimit: null }
    const one = { level: 1, textAvailable: false, editableExport: false, pdfExport: true, copyLimit: 40, printLimit: null }
    expect(await routeDataQueryCall('library.getBookProtections', {
      items: [{ bookUid: 'id:9' }, { title: 'מוגן', categoryId: 12 }, { bookId: 'אין' }, { id: 7 }, {}],
    }, 'a')).toEqual([one, one, null, free, null])
  })

  it('getBookProtections: rejects a bad items list', async () => {
    for (const items of [undefined, 'x', new Array(501).fill({ id: 7 }), [3]])
      await expect(routeDataQueryCall('library.getBookProtections', { items }, 'a')).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
  })
})
