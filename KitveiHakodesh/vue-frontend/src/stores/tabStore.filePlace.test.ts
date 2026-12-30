// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/webview-host/bridge', () => ({
  hasNativeChromeTabs: true,
  isVstoEnvironment: false,
  navigatesDestinationsInPlace: false,
  disposeLocalFileHost: vi.fn(),
  getCaptionAreas: vi.fn(() => Promise.resolve([])),
  getHbLocalFolderFromRegistry: vi.fn(async () => null),
  setHbLocalFolderInRegistry: vi.fn(async () => undefined),
}))
vi.mock('@/webview-host/seforimApi', () => ({ getWordLinkTargetsForBook: vi.fn(async () => null) }))
vi.mock('./localFileStore', () => ({
  useLocalFileStore: () => ({ restoreTab: vi.fn(async () => undefined), releaseTabFile: vi.fn() }),
}))
vi.mock('@/utils/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/persistence')>()),
  idbTabsGet: async () => null,
  idbTabsSet: async () => undefined,
  idbTabsDelete: async () => undefined,
  idbTabsDeleteByPrefix: async () => undefined,
  dbGet: async () => null,
  dbSet: async () => undefined,
  dbDelete: async () => undefined,
  dbCount: async () => 0,
  dbListEntries: async () => [],
}))

import { useTabStore } from './tabStore'

const A = 'C:\\files\\a.docx'
const B = 'C:\\files\\b.docx'
const ANCHOR = { block: 40, offset: 0, delta: 12 }

/** Back and the recents rows return to where the reader stopped in a FILE, as they do in a book. */
describe('tabStore: the place in a file', () => {
  beforeEach(() => { localStorage.clear(); setActivePinia(createPinia()) })

  function readAThenOpenB() {
    const store = useTabStore()
    const tab = store.openTab({ route: '/fast-doc-view', title: 'a', localFilePath: A })
    void store.setTabViewState(tab.id, { fastDocViewFile: A, fastDocViewBlockIndex: 40, fastDocViewBlockOffset: 12, fastDocViewPagedAnchor: ANCHOR })
    store.updateTab(tab.id, { route: '/fast-doc-view', title: 'b', localFilePath: B })
    return { store, id: tab.id, tab: () => store.tabs.find((t) => t.id === tab.id)! }
  }
  const PLACE_A = { documentBlock: 40, documentBlockOffset: 12, documentPagedAnchor: ANCHOR }

  it('Back to a document carries its place, though the tab state is now the other file\'s', () => {
    const { store, id, tab } = readAThenOpenB()
    expect(tab().openFilePlace).toBeUndefined()
    void store.setTabViewState(id, { fastDocViewFile: B, fastDocViewBlockIndex: 3, fastDocViewBlockOffset: 0 })
    store.goHistory(id, -1)
    expect(tab().localFilePath).toBe(A)
    expect(tab().openFilePlace).toEqual(PLACE_A)
    store.goHistory(id, 1)
    expect(tab().openFilePlace).toEqual({ documentBlock: 3, documentBlockOffset: 0, documentPagedAnchor: undefined })
  })

  it('a late save of the file just left is not taken as the place of the file shown', () => {
    const { store, id, tab } = readAThenOpenB()
    void store.setTabViewState(id, { fastDocViewFile: A, fastDocViewBlockIndex: 41 })
    store.goHistory(id, -1)
    store.goHistory(id, 1)
    expect(tab().localFilePath).toBe(B)
    expect(tab().openFilePlace).toBeUndefined()
  })

  it('a recents row opens the document at its place', () => {
    const { store } = readAThenOpenB()
    const row = store.recentLocations.find((l) => l.localFilePath === A)!
    expect(store.locationPatch(row.id)!.openFilePlace).toEqual(PLACE_A)
  })

  it('a row of the document already shown leaves no place behind on the tab', () => {
    const { store, id, tab } = readAThenOpenB()
    void store.setTabViewState(id, { fastDocViewFile: B, fastDocViewBlockIndex: 3 })
    const row = store.recentLocations.find((l) => l.localFilePath === B)!
    store.updateTab(id, store.locationPatch(row.id)!)
    expect(tab().openFilePlace).toBeUndefined()
  })

  it('a text file keeps its own scroll, and the next file does not take it', () => {
    const store = useTabStore()
    const t = store.openTab({ route: '/html-view', title: 'a', localFilePath: 'C:\\files\\a.txt' })
    const tab = () => store.tabs.find((x) => x.id === t.id)!
    void store.setTabViewState(t.id, { htmlViewFile: 'C:\\files\\a.txt', htmlViewScrollTop: 900 })
    store.updateTab(t.id, { route: '/html-view', title: 'b', localFilePath: 'C:\\files\\b.txt' })
    store.goHistory(t.id, -1)
    expect(tab().openFilePlace).toEqual({ htmlViewScrollTop: 900 })
    store.goHistory(t.id, 1)
    expect(tab().openFilePlace).toBeUndefined()
  })
})
