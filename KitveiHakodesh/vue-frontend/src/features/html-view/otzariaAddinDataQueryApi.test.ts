// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const protectionLevel = { value: 0 }
vi.mock('@/webview-host/seforimApi', () => ({
  resolveCatalogBook: async (id: number | null) => ({ id: id ?? 7, title: 'ספר', categoryPath: ['א'] }),
  getBookById: async () => ({
    totalLines: 3,
    protection: protectionLevel.value > 0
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
})
