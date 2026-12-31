// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'

// The search page's filter: every folder of the user space is a row; one without a built index is unchecked until it is built.
const w = vi.hoisted(() => ({
  roots: null as any, indexes: null as any, restored: null as any,
  tree: {} as Record<string, string[]>,
  local: new Map<string, any>(), view: new Map<string, any>(),
  panel: null as any, picked: null as string | null, starts: [] as { folders: string[]; skipped: string[] }[], bar: null as any,
}))
const none = vi.hoisted(() => () => ({ default: { render: () => null } }))
vi.mock('@/components/ConfirmDialog.vue', none)
vi.mock('@/features/full-text-search/SearchBanner.vue', none)
vi.mock('@/features/full-text-search/FullTextSearchIndexingOverlay.vue', none)
vi.mock('@/features/full-text-search/SearchStageRow.vue', none)
vi.mock('./FolderTextSearchResultsList.vue', none)
vi.mock('./UserSpaceFolderIndexPanel.vue', none)
vi.mock('@/features/full-text-search/FullTextSearchLayout.vue', () => ({ default: { inheritAttrs: false, render(this: any) { return [this.$slots.bar?.(), this.$slots.filter?.()] } } }))
vi.mock('@/features/full-text-search/FullTextSearchBar.vue', () => ({ default: { inheritAttrs: false, methods: { focus() {} }, render(this: any) { w.bar = this.$attrs; return null } } }))
vi.mock('@/features/full-text-search/FullTextSearchFilterPanel.vue', () => ({ default: { inheritAttrs: false, render(this: any) { w.panel = this.$attrs; return null } } }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
vi.mock('@/i18n', () => ({ t: (k: string) => k }))
vi.mock('@/composables/detachedWindow/hostWindow', () => ({ useHostWindow: () => window }))
vi.mock('@/layout/useNavSidePanel', () => ({ useIsInNavSidePanel: () => false }))
vi.mock('@/composables/usePaneNavigation', () => ({ usePaneNavigation: () => ({ activeTabId: 1, activeTab: { route: '/user-space-search' } }) }))
vi.mock('@/composables/useOpenSearchResult', () => ({ useOpenSearchResult: () => ({ placeFor: () => 'here', openSearchResult: () => true }) }))
vi.mock('@/composables/useTabText', () => ({ useTabText: () => undefined }))
vi.mock('@/composables/useZoom', () => ({ useZoomHandler: () => {}, ZOOM_CONFIG: { DEFAULT: 1 } }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ userSpaceIndexLocationAsked: true }) }))
vi.mock('@/stores/workspaceStore', () => ({ useWorkspaceStore: () => ({ storageId: 's' }) }))
vi.mock('@/stores/localFileStore', () => ({ useLocalFileStore: () => ({}) }))
vi.mock('@/stores/bookSummaries', () => ({ summaryBook: (id: number) => ({ id, title: `book ${id}`, authors: '', parentPath: '' }) }))
vi.mock('@/stores/tabStatePersistence', () => ({ searchPageStateId: () => 'us' }))
vi.mock('@/stores/tabStore', () => ({ useTabStore: () => ({
  tabs: [{ id: 1 }], consumeFreshSearch: () => false, updateTabWithoutHistory: () => {},
  getTabViewState: async (id: string) => w.view.get(id), setTabViewState: async (id: string, v: unknown) => { w.view.set(id, structuredClone(v)) },
}) }))
vi.mock('@/utils/persistence', () => ({
  lsGet: (k: string) => w.local.get(k), lsSet: (k: string, v: unknown) => { w.local.set(k, structuredClone(v)) }, lsDelete: (k: string) => { w.local.delete(k) },
}))
// category 1 holds 5 ("Tanach"), which holds 7 and book 30; 7 holds book 31
vi.mock('@/webview-host/seforimApi', () => ({
  getCategoryContents: async (id: number | null) => id === 5 ? { folders: [{ id: 7, title: 'Torah', bookCount: 1 }], bookIds: [30] }
    : id === 7 ? { folders: [], bookIds: [31] } : id === null ? { folders: [{ id: 1, title: 'Shelf', bookCount: 2 }], bookIds: [] } : { folders: [], bookIds: [] },
  getCategoryChain: async (id: number) => (id === 5 ? [{ id: 1, title: 'Shelf' }, { id: 5, title: 'Tanach' }] : []),
  getBookCategoryChains: async () => [],
}))
vi.mock('@/features/full-text-search/bookHitDestination', () => ({ bookHitDestination: async () => null }))
vi.mock('@/webview-host/bridge', () => ({
  navigatesDestinationsInPlace: false, pickFolder: async () => w.picked, userSpaceSearch: async () => ({ hits: [] }),
  listLocalFolder: async (path: string) => { const folders = w.tree[path] ?? []; return { folders, folderTitles: folders.map(() => ''), files: ['a.txt'], fileTitles: [''], fileDates: [0] } },
}))
vi.mock('@/stores/userSpaceStore', async () => {
  const { ref, reactive } = await import('vue')
  w.roots = ref([])
  const store = reactive({ roots: w.roots, isConnected: () => true, isOffline: () => false, rootTitle: (r: any) => r.path, ensureLoaded: async () => {}, remove: () => {} })
  return { useUserSpaceStore: () => store, userSpaceRootKey: (r: any) => (r.kind === 'computer' ? `computer:${r.path.toLowerCase()}` : `catalog:${r.categoryId ?? 'all'}`) }
})
vi.mock('pinia', async (original) => ({ ...(await original<object>()), storeToRefs: () => ({ roots: w.roots }) }))
vi.mock('@/features/full-text-search/useFullTextSearch', async () => {
  const { ref } = await import('vue')
  return { useFullTextSearch: () => ({ maxWordDistance: ref(1), requireOrdered: ref(false), allWords: ref({}), setAllWords: () => {}, perWord: ref([]), isOptionsActive: ref(false) }) }
})
vi.mock('@/features/full-text-search/useOptionsPanelBinding', () => ({ useOptionsPanelBinding: () => ({}) }))
vi.mock('@/features/full-text-search/queryWordSyntax', () => ({ applyWordOptions: (q: string) => q }))
vi.mock('@/features/full-text-search/useFullTextSearchFilters', () => ({ parseSearchQuery: (q: string) => ({ term: q, atFilters: [] }) }))
vi.mock('@/features/full-text-search/useSearchResultsKeyboard', () => ({ useSearchResultsKeyboard: () => {} }))
vi.mock('@/features/full-text-search/useFullTextSearchPanelsClose', () => ({ useFullTextSearchPanelsClose: () => {} }))
vi.mock('./useFolderIndexProgress', () => ({ useFolderIndexProgress: () => ({ shown: { value: false }, state: { value: null }, stage: { value: null }, count: { value: '' } }) }))
vi.mock('./useUserSpaceIndexes', async () => {
  const { ref } = await import('vue')
  w.indexes = ref([])
  return { useUserSpaceIndexes: () => ({ indexes: w.indexes, userIndexes: w.indexes, loaded: ref(true), refresh: async () => true, adoptIndexedFolders: async () => {} }) }
})
vi.mock('./useFolderTextSearch', async () => {
  const { ref } = await import('vue')
  w.restored = ref(false)
  const r = (v: unknown) => ref(v)
  return { useFolderTextSearch: () => ({
    notices: r([]), unreadableHits: r(0), version: r(0), generation: r(0), placeKeptIn: r(0), running: r(false), error: r(null), query: r(''), filesSearched: r(0), conflict: r(null),
    restored: w.restored, results: r({ totalHits: 0, shownFiles: new Set(), shownHitCount: 0, hitsPerFile: new Map() }),
    setOrder: () => {}, setScope: () => {}, restore: async () => null, admit: async () => true, covers: () => true, extend: async () => {}, clear: () => {}, cancel: () => {},
    start: (_t: string, folders: string[], skipped: string[]) => { w.starts.push({ folders, skipped }) },
  }) }
})

import Page from './UserSpaceSearchPage.vue'
import { categoryCheckStates, withInnerRows } from '@/features/full-text-search/fullTextSearchFilterTree'
import { scopeIncludes } from './folderSearchScope'

const built = (folder: string) => ({ folder, lastPassUtcMs: 1 })
const building = (folder: string) => ({ folder, lastPassUtcMs: 0 })
const wait = async (ms = 0) => { for (let i = 0; i < 8; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)) } if (ms) await new Promise((r) => setTimeout(r, ms)) }
const saved = () => wait(350)   // the filter is saved after 300 ms

let app: App | null = null
async function open() {
  app = createApp({ render: () => h(Page) })
  app.config.globalProperties.$t = ((k: string) => k) as never
  app.mount(document.createElement('div'))
  await wait()
}
function close() { app?.unmount(); app = null }
async function setUp(roots: string[], indexes: unknown[]) {
  w.roots.value = roots.map((path) => ({ kind: 'computer', path }))
  w.indexes.value = indexes
  await open()
}
const rows = () => w.panel.nodes as CategoryNode[]
function node(name: string): CategoryNode {
  const find = (nodes: CategoryNode[]): CategoryNode | undefined => { for (const n of nodes) { const f = n.title === name ? n : find(n.children); if (f) return f } }
  return find(rows())!
}
/** Each row's box: x checked, - partial, '' unchecked. */
function boxes(): Record<string, string> {
  const p = w.panel
  const s = withInnerRows(categoryCheckStates(p.nodes, new Set(), p['checked-file-paths'], p['unchecked-folder-ids'], p['partial-folder-ids']), p['inner-rows'])
  return Object.fromEntries(rows().map((n) => [n.title, s.get(n.id)!.checked ? 'x' : s.get(n.id)!.indet ? '-' : '']))
}
const toggle = async (name: string, on: boolean) => { w.panel.onToggleCategory(node(name), on); await wait() }
const expand = async (name: string) => { await w.panel.onExpandNode(node(name)); await wait() }
const collapse = async (name: string) => { w.panel.onCollapseNode(node(name)); await wait() }
async function searched() { w.bar.onSearch('word'); await wait(); return w.starts.at(-1)! }

beforeEach(() => { w.local.clear(); w.view.clear(); w.starts = []; w.tree = {}; w.restored.value = false })
afterEach(close)

describe('a folder without a built index in the search filter', () => {
  it('is listed unchecked, and checked when its index is built, not when its build starts', async () => {
    await setUp(['D:\\A', 'D:\\W'], [built('D:\\A')])
    expect(boxes()).toEqual({ 'D:\\A': 'x', 'D:\\W': '' })
    expect((await searched()).folders).toEqual(['D:\\A'])
    w.indexes.value = [built('D:\\A'), building('D:\\W')]
    await wait()
    expect(boxes()['D:\\W']).toBe('')
    w.indexes.value = [built('D:\\A'), built('D:\\W')]
    await wait()
    expect(boxes()['D:\\W']).toBe('x')
    expect((await searched()).folders).toEqual(['D:\\A', 'D:\\W'])
    w.indexes.value = [built('D:\\A')]   // its index removed
    await wait()
    expect(boxes()['D:\\W']).toBe('')
  })

  it('is checked at the next open when the index was built with the page closed', async () => {
    await setUp(['D:\\A', 'D:\\W'], [built('D:\\A')])
    await toggle('D:\\A', false)
    await saved()
    close()
    await setUp(['D:\\A', 'D:\\W'], [built('D:\\A'), built('D:\\W')])
    expect(boxes()).toEqual({ 'D:\\A': '', 'D:\\W': 'x' })
  })

  it('checked by the user, stays checked after a reload', async () => {
    await setUp(['D:\\W'], [])
    await toggle('D:\\W', true)
    await saved()
    close()
    await setUp(['D:\\W'], [])
    expect(boxes()).toEqual({ 'D:\\W': 'x' })
  })

  it('unchecked by the user, stays unchecked when its index is built, open or closed', async () => {
    await setUp(['D:\\W'], [])
    await toggle('D:\\W', true)
    await toggle('D:\\W', false)
    await saved()
    w.indexes.value = [built('D:\\W')]
    await wait()
    expect(boxes()).toEqual({ 'D:\\W': '' })
    close()
    await setUp(['D:\\W'], [built('D:\\W')])
    expect(boxes()).toEqual({ 'D:\\W': '' })
  })

  it('an index built while restored results are shown leaves them as they are; the reader\'s own box does not', async () => {
    await setUp(['D:\\A', 'D:\\W'], [built('D:\\A')])
    w.restored.value = true
    w.indexes.value = [built('D:\\A'), built('D:\\W')]
    await wait()
    expect(boxes()['D:\\W']).toBe('x')
    expect(w.restored.value).toBe(true)
    await toggle('D:\\A', false)
    expect(w.restored.value).toBe(false)
  })
})

describe('an indexed folder inside one without an index', () => {
  const O = 'D:\\O', I = 'D:\\O\\X\\I'
  beforeEach(() => { w.tree = { [O]: ['X'], 'D:\\O\\X': ['I'] } })

  it('stays searched when the outer one is opened and closed', async () => {
    await setUp([O, I], [built(I)])
    expect(boxes()).toEqual({ [O]: '-', [I]: 'x' })
    await expand(O)
    await expand('X')
    expect(boxes()).toEqual({ [O]: '-', [I]: 'x' })
    let scope = await searched()
    expect(scope.folders).toEqual([I])
    expect(scopeIncludes(scope, `${I}\\a.txt`)).toBe(true)
    await collapse(O)
    expect(boxes()).toEqual({ [O]: '-', [I]: 'x' })
    scope = await searched()
    expect(scopeIncludes(scope, `${I}\\a.txt`)).toBe(true)
    expect(scopeIncludes(scope, `${O}\\a.txt`)).toBe(false)
  })

  // catches: the two boxes going separate ways while the outer folder has no built index
  it('goes with the outer one\'s box, and with that of a folder between them', async () => {
    await setUp([O, I], [built(I)])
    const included = async () => { const scope = await searched(); return [`${O}\\a.txt`, `${O}\\X\\a.txt`, `${I}\\a.txt`].map((p) => scopeIncludes(scope, p)) }
    await toggle(O, true)
    expect(boxes()).toEqual({ [O]: 'x', [I]: 'x' })
    await toggle(O, false)
    expect(boxes()).toEqual({ [O]: '', [I]: '' })
    await toggle(O, true)
    expect(boxes()).toEqual({ [O]: 'x', [I]: 'x' })
    expect(await included()).toEqual([true, true, true])
    await expand(O)
    await toggle('X', false)
    expect(boxes()).toEqual({ [O]: '-', [I]: '' })
    expect(await included()).toEqual([true, false, false])
  })

  // catches: the inner folder's row vanishing, or its box coming loose, once the outer one has its index
  it('stays a row of its own when both are indexed, the boxes still tied', async () => {
    await setUp([O, I], [built(O), built(I)])
    expect(boxes()).toEqual({ [O]: 'x', [I]: 'x' })
    await toggle(I, false)
    expect(boxes()).toEqual({ [O]: '-', [I]: '' })
    await saved()
    close()
    await setUp([O, I], [built(O), built(I)])
    expect(boxes()).toEqual({ [O]: '-', [I]: '' })
    await toggle(O, true)
    expect(boxes()).toEqual({ [O]: 'x', [I]: 'x' })
    await toggle(O, false)
    expect(boxes()).toEqual({ [O]: '', [I]: '' })
  })

  // catches: closing the picked folder unchecking the row inside it
  it('stays checked when the folder picked with the folder button is opened and closed', async () => {
    await setUp([O, I], [built(O), built(I)])
    w.picked = O
    await w.bar.onFolderSearch('')
    await wait()
    expect(boxes()).toEqual({ [O]: 'x', [I]: 'x' })
    await expand(O)
    await expand('X')
    await collapse(O)
    expect(boxes()).toEqual({ [O]: 'x', [I]: 'x' })
  })

  // catches: an inner folder that uses the outer one's index staying unchecked once that is built
  it('without an index of its own is checked with the outer one, once that is built', async () => {
    await setUp([O, I], [])
    w.indexes.value = [built(O)]
    await wait()
    expect(boxes()).toEqual({ [O]: 'x', [I]: 'x' })
  })

  // catches: the outer box still reading "all" or "none" when the inner one says otherwise
  it('shows in the outer one\'s box, opened or not', async () => {
    await setUp([O, I], [built(I)])
    await toggle(O, true)
    await toggle(I, false)
    expect(boxes()).toEqual({ [O]: '-', [I]: '' })
    const scope = await searched()
    expect([`${O}\\a.txt`, `${I}\\a.txt`].map((p) => scopeIncludes(scope, p))).toEqual([true, false])
    await expand(O)
    expect(boxes()).toEqual({ [O]: '-', [I]: '' })
    await toggle(I, true)
    expect(boxes()).toEqual({ [O]: 'x', [I]: 'x' })
  })

  it('is checked when its index is built after the outer one was opened', async () => {
    await setUp([O, I], [])
    expect(boxes()).toEqual({ [O]: '', [I]: '' })
    await expand(O)
    await collapse(O)
    w.indexes.value = [built(I)]
    await wait()
    expect(boxes()).toEqual({ [O]: '-', [I]: 'x' })
  })

  it('unchecked by the user, stays left out when the outer one gets its index', async () => {
    await setUp([O, I], [built(I)])
    await toggle(I, false)
    w.indexes.value = [built(I), built(O)]
    await wait()
    expect(boxes()).toEqual({ [O]: '-', [I]: '' })
    const scope = await searched()
    expect([`${O}\\a.txt`, `${I}\\a.txt`].map((p) => scopeIncludes(scope, p))).toEqual([true, false])
  })
})

describe('a catalog folder in the search filter', () => {
  const PATH = 'catalog:\\1\\5'
  async function setUpBoth() {
    w.roots.value = [{ kind: 'catalog', categoryId: 5, title: 'Tanach' }, { kind: 'computer', path: 'D:\\A' }]
    w.indexes.value = [built('D:\\A')]
    await open()
  }

  // catches: catalog folders left out of the search, or searched after the computer folders that stand below them
  it('is checked and searched in its place', async () => {
    await setUpBoth()
    expect(boxes()).toEqual({ Tanach: 'x', 'D:\\A': 'x' })
    expect((await searched()).folders).toEqual([PATH, 'D:\\A'])
  })

  // catches: a book or folder unchecked in it searched all the same, now or after a reload
  it('leaves out what is unchecked in it, also after a reload', async () => {
    await setUpBoth()
    await expand('Tanach')
    expect([...w.panel['checked-book-ids']]).toEqual([30])
    await toggle('Torah', false)
    w.panel.onToggleBook(30)
    await wait()
    expect((await searched()).skipped.sort()).toEqual([`${PATH}\\7`, `${PATH}\\b30`])
    await saved()
    close()
    await setUpBoth()
    expect(boxes().Tanach).toBe('-')
    expect((await searched()).skipped.sort()).toEqual([`${PATH}\\7`, `${PATH}\\b30`])
  })

  it('unchecked, is not searched; a book checked in it again is', async () => {
    await setUpBoth()
    await expand('Tanach')
    await toggle('Tanach', false)
    expect((await searched()).folders).toEqual(['D:\\A'])
    w.panel.onToggleBook(30)
    await wait()
    const { folders, skipped } = await searched()
    expect(scopeIncludes({ folders, skipped }, `${PATH}\\b30`)).toBe(true)
    expect(scopeIncludes({ folders, skipped }, `${PATH}\\7\\b31`)).toBe(false)
  })

  it('the whole catalog is one row', async () => {
    w.roots.value = [{ kind: 'catalogAll', title: 'All' }]
    w.indexes.value = []
    await open()
    expect(boxes()).toEqual({ All: 'x' })
    expect((await searched()).folders).toEqual(['catalog:'])
  })
})
