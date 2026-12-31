import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, type EffectScope } from 'vue'

/**
 * A tab that comes back with an indexed folder search: its kept results stay, without a search, while the indexes hold what they held;
 * they are searched again when the indexes changed. The database is an in-memory map, the service a few answers.
 */
const db = new Map<string, unknown>()
const under = (prefix: string) => [...db.keys()].filter((key) => key.startsWith(prefix))
vi.mock('@/utils/persistence', () => ({
  idbGet: async (key: string) => structuredClone(db.get(key) ?? null),
  idbSet: async (key: string, value: unknown) => { db.set(key, structuredClone(value)) },
  idbDelete: async (key: string) => { db.delete(key) },
  idbUpdate: async (key: string, change: (value: unknown) => unknown) => { db.set(key, change(db.get(key) ?? null)) },
  idbDeleteByPrefix: async (prefix: string) => { for (const key of under(prefix)) db.delete(key) },
  idbListEntriesWithPrefix: async (prefix: string) => under(prefix).map((key) => [key, structuredClone(db.get(key))]),
}))
vi.mock('@/webview-host/sharedData', () => ({ withSharedLock: (_name: string, body: () => Promise<void>) => body() }))
vi.mock('@/stores/workspaceStore', () => ({ useWorkspaceStore: () => ({ storageId: 'ws' }) }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ searchContextMarginWords: 8 }) }))
const errors = vi.hoisted(() => ({ expected: false }))
vi.mock('@/utils/errorLog', () => ({ logError: (what: string, e: unknown) => { if (errors.expected) return; throw new Error(`${what}: ${String(e)}`) }, logged: () => () => {} }))

/** What the service holds: the files an indexed search finds (one hit each), and the indexes' stamp. */
const service = { files: ['C:\\books\\a.txt', 'C:\\books\\b.txt'], stamp: 'one', phase: 'ready' }
const bridge = vi.hoisted(() => ({ search: vi.fn(), snippets: vi.fn(), scan: vi.fn(), start: vi.fn(), update: vi.fn() }))
/** The library's index: what it is now (null = not ready), and the search of a catalog folder. */
const library = vi.hoisted(() => ({ stamp: 'lib1' as string | null, search: vi.fn() }))
vi.mock('@/webview-host/seforimApi', () => ({ ftsIndexStamp: async () => library.stamp, ftsResultRows: vi.fn(), ftsMarkLines: vi.fn() }))
/** Resolves the wait for the library's index. */
const ready = vi.hoisted(() => ({ now: () => {} }))
vi.mock('@/features/full-text-search/useFullTextSearchIndexingStatus', () => ({
  isIndexSearchable: () => true, whenFullTextSearchIndex: (_r: unknown, wanted: () => boolean) => new Promise((resolve) => { ready.now = () => resolve(wanted()) }),
}))
vi.mock('@/stores/bookSummaries', () => ({ seedBookSummaries: vi.fn() }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/webview-host/serviceClient', () => ({ serviceStream: library.search }))
vi.mock('@/webview-host/bridge', () => ({
  folderChangeMarker: async () => ({ cursors: [], utcMs: 1 }),
  folderChangeScan: bridge.scan,
  folderIndexSearchStream: bridge.search,
  folderIndexSnippets: bridge.snippets,
  folderIndexStamp: async () => service.stamp,
  folderIndexUpdateFile: bridge.update,
  folderIndexStatus: async () => ({ indexes: [{ folder: 'C:\\books', phase: service.phase, lastPassUtcMs: 5, pdfsWaitingForText: 0 }] }),
  folderIndexStatusStream: vi.fn(), folderIndexAdd: vi.fn(), folderIndexRemove: vi.fn(), folderIndexHitPlaces: vi.fn(),
  folderTextSearchStart: bridge.start, folderTextSearchPoll: vi.fn(), folderTextSearchCancel: vi.fn(), hebrewBooksDtSearchStream: vi.fn(),
}))

const { useFolderTextSearch } = await import('./useFolderTextSearch')

let scope: EffectScope
function openTab() {
  scope = effectScope()
  return scope.run(() => useFolderTextSearch('tab1'))!
}
/** Everything queued (the cache's writes, the background check) has run. */
async function settled() { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 1)) }

beforeEach(() => {
  db.clear()
  vi.clearAllMocks()
  library.stamp = 'lib1'
  library.search.mockImplementation(async function* () {
    if (!library.stamp) { yield { ready: false, done: true }; return }
    yield { ready: true, done: false, indexStamp: library.stamp, matcher: new Uint8Array([1]), results: [{ lineId: 9, bookId: 4, indexPosition: 1, wordDistance: 0, sortTerms: [] }] }
    yield { ready: true, done: false, bookFlags: [4, 0], bookChains: [{ bookId: 4, categoryIds: [2] }] }
    yield { ready: true, done: true }
  })
  Object.assign(service, { files: ['C:\\books\\a.txt', 'C:\\books\\b.txt'], stamp: 'one', phase: 'ready' })
  bridge.search.mockImplementation(async function* () {
    const count = service.files.length
    yield {
      searchId: 7, indexStamp: service.stamp, notIndexedFolders: [], notices: [], unreadableHits: 0, done: false,
      chunks: [{ allPending: true, count, paths: [...service.files], pathOfHit: service.files.map((_, i) => i), relevances: service.files.map(() => 1),
        lineIdHighs: service.files.map(() => 0), lineIdLows: service.files.map((_, i) => i) }],
    }
    yield { chunks: [], notIndexedFolders: [], notices: [], unreadableHits: 0, done: true }
  })
  // b.txt changed since the search: flag 16 and no text
  bridge.snippets.mockImplementation(async ({ lineIdLows }: { lineIdLows: number[] }) => {
    const texts = lineIdLows.map((line) => (line === 1 ? '' : `text of line ${line}`))
    let end = 0
    return {
      searchId: 7,
      chunk: {
        count: texts.length, paths: [''], pathOfHit: texts.map(() => 0), blocks: lineIdLows.map((line) => (line === 1 ? -1 : 3)),
        flags: Uint8Array.from(lineIdLows.map((line) => (line === 1 ? 16 : 0))), textEnds: texts.map((t) => (end += t.length + 1)),
        markEnds: texts.map(() => 0), marks: [], text: new TextEncoder().encode(texts.map((t) => `\u0001${t}`).join('')),
      },
    }
  })
})

/** A search whose first row was shown, then its tab left. */
async function searchedTab() {
  const tab = openTab()
  await tab.start('word', ['C:\\books'], [])
  await tab.results.value.loadSnippets(0, 1)
  await settled()
  scope.stop()
  vi.clearAllMocks()
}

describe('a restored tab with an indexed folder search', () => {
  // catches: the kept results searched (or their folders scanned) again although nothing changed; a shown row's text not kept, so that
  // the service opens the whole search again for it
  it('shows the kept hits and texts without a search while the indexes hold the same', async () => {
    await searchedTab()
    const tab = openTab()
    expect((await tab.restore())?.typed).toBe('word')
    await settled()
    expect(tab.results.value.rowCount).toBe(2)
    expect(tab.results.value.textOf(0)).toBe('text of line 0')
    await tab.results.value.loadSnippets(0, 1)
    expect(bridge.search).not.toHaveBeenCalled()
    expect(bridge.snippets).not.toHaveBeenCalled()
    expect(bridge.scan).not.toHaveBeenCalled()
    expect(bridge.start).not.toHaveBeenCalled()
    scope.stop()
  })

  // catches: kept hits shown for good after the indexes changed; the list emptied (its place lost) while the new hits are on their way;
  // the new hits' stamp not stored, so that every later restore searches again
  it('searches again in place once the indexes changed, and only once', async () => {
    await searchedTab()
    service.files = ['C:\\books\\c.txt', 'C:\\books\\d.txt', 'C:\\books\\e.txt']
    service.stamp = 'two'
    let tab = openTab()
    await tab.restore()
    const counts: number[] = []
    const { watch } = await import('vue')
    scope.run(() => watch(tab.version, () => counts.push(tab.results.value.rowCount)))
    await settled()
    await nextTick()
    expect(bridge.search).toHaveBeenCalledTimes(1)
    expect(bridge.start).not.toHaveBeenCalled()   // through the index, never file by file
    expect(tab.results.value.allPaths()).toEqual(service.files)
    expect(counts).not.toContain(0)
    expect(tab.placeKeptIn.value).toBe(tab.generation.value)
    // the old first row's kept text is not the new first row's
    expect(tab.results.value.isPending(0)).toBe(true)
    scope.stop()
    tab = openTab()
    await tab.restore()
    await settled()
    expect(bridge.search).toHaveBeenCalledTimes(1)
    expect(tab.results.value.rowCount).toBe(3)
    scope.stop()
  })

  // catches: a search cut short continued by reading the indexed folders file by file, or left as it was
  it('searches a search that was cut short again, through the index', async () => {
    await searchedTab()
    for (const key of under('folder:meta:')) Object.assign(db.get(key) as object, { complete: false })
    const tab = openTab()
    await tab.restore()
    await settled()
    expect(bridge.search).toHaveBeenCalledTimes(1)
    expect(bridge.start).not.toHaveBeenCalled()
    expect(tab.interrupted.value).toBe(false)
    scope.stop()
  })
})

describe('a hit whose file changed since the search', () => {
  // catches: the changed file's row left an empty entry (no flag read), its row dropped, or its missing text kept for later restores
  it('keeps its row, says so, and is asked for again after a restore', async () => {
    const tab = openTab()
    await tab.start('word', ['C:\\books'], [])
    await tab.results.value.loadSnippets(0, 2)
    const results = tab.results.value
    expect([results.rowCount, results.isFileChanged(0), results.isFileChanged(1)]).toEqual([2, false, true])
    expect(results.pathOf(1)).toBe('C:\\books\\b.txt')
    expect(results.textOf(1)).toBe('')
    await settled()
    scope.stop()
    const again = openTab()
    await again.restore()
    expect(again.results.value.isPending(0)).toBe(false)
    expect(again.results.value.isPending(1)).toBe(true)
    await settled()
    scope.stop()
  })

  // catches: the search started before the index took the file in (it would show the same message again); no sign of work meanwhile;
  // the rows gone while waiting; more than one search for one click (a file that stays unreadable would loop)
  it('searches again only when the index has taken the file in, and once', async () => {
    const tab = openTab()
    await tab.start('word', ['C:\\books'], [])
    await tab.results.value.loadSnippets(0, 2)
    bridge.search.mockClear()
    let updateEnded = () => {}
    bridge.update.mockImplementation(() => new Promise<void>((resolve) => { updateEnded = resolve }))
    const again = tab.searchAgain('C:\\books\\b.txt', () => tab.start('word', ['C:\\books'], []))
    await settled()
    expect(bridge.update.mock.calls.map(([path]) => path)).toEqual(['C:\\books\\b.txt'])
    expect(bridge.search).not.toHaveBeenCalled()
    expect(tab.running.value).toBe(true)
    expect(tab.results.value.rowCount).toBe(2)
    updateEnded()
    await again
    // the file is still not as its index read it (the mock's b.txt): its row says so again, and nothing more is asked
    await tab.results.value.loadSnippets(0, 2)
    await settled()
    expect(tab.results.value.isFileChanged(1)).toBe(true)
    expect(bridge.search).toHaveBeenCalledTimes(1)
    expect(bridge.update).toHaveBeenCalledTimes(1)
    expect(tab.running.value).toBe(false)
    scope.stop()
  })

  // catches: the old query searched over the new one's results once the wait ends
  it('gives the wait up for a new search', async () => {
    const tab = openTab()
    await tab.start('word', ['C:\\books'], [])
    let updateEnded = () => {}
    bridge.update.mockImplementation(() => new Promise<void>((resolve) => { updateEnded = resolve }))
    const search = vi.fn(async () => {})
    const again = tab.searchAgain('C:\\books\\b.txt', search)
    await settled()
    await tab.start('other', ['C:\\books'], [])
    expect(bridge.update.mock.calls[0]![1].aborted).toBe(true)
    updateEnded()
    await again
    expect(search).not.toHaveBeenCalled()
    expect(tab.query.value).toBe('other')
    scope.stop()
  })
})

describe('a search of catalog and computer folders', () => {
  const FOLDERS = ['catalog:\\2', 'C:\\books']
  async function searched() {
    const tab = openTab()
    await tab.start('word', FOLDERS, [])
    await settled()
    scope.stop()
    vi.clearAllMocks()
  }

  // catches: the computer folders' hits before the catalog folder that stands above them
  it('gives the hits in the order of the folders', async () => {
    for (const [folders, first] of [[FOLDERS, 'catalog:\\2\\b4'], [[...FOLDERS].reverse(), 'C:\\books\\a.txt']] as const) {
      const tab = openTab()
      await tab.start('word', [...folders], [])
      expect(tab.results.value.rowCount).toBe(3)
      expect(tab.results.value.pathOf(0)).toBe(first)
      expect(tab.running.value).toBe(false)
      scope.stop()
    }
  })

  // catches: a library search run again at every return to the tab
  it('comes back without a search while both indexes hold the same, and is searched again when the library changed', async () => {
    await searched()
    let tab = openTab()
    await tab.restore()
    await settled()
    expect(tab.results.value.rowCount).toBe(3)
    expect(tab.results.value.bookHitOf(0)?.lineId).toBe(9)
    expect(library.search).not.toHaveBeenCalled()
    expect(bridge.search).not.toHaveBeenCalled()
    scope.stop()

    library.stamp = 'lib2'
    tab = openTab()
    await tab.restore()
    await settled()
    expect(library.search).toHaveBeenCalledTimes(1)
    expect(tab.results.value.rowCount).toBe(3)
    scope.stop()
  })

  // catches: the catalog folders' kept hits lost while the library's index is rebuilt
  it('keeps the hits while the library index is not ready', async () => {
    await searched()
    library.stamp = null
    const tab = openTab()
    await tab.restore()
    await settled()
    expect(tab.results.value.rowCount).toBe(3)
    library.stamp = 'lib2'
    ready.now()
    await settled()
    expect(library.search).toHaveBeenCalledTimes(1)
    expect(tab.results.value.rowCount).toBe(3)
    scope.stop()
  })

  it('without the library index: the computer folders\' hits, and a notice; the catalog folders\' once it is ready', async () => {
    library.stamp = null
    const tab = openTab()
    await tab.start('word', FOLDERS, [])
    expect(tab.results.value.rowCount).toBe(2)
    expect(tab.notices.value).toEqual(['userSpace.folderSearchLibraryNotReady'])
    expect(tab.interrupted.value).toBe(true)
    library.stamp = 'lib1'
    ready.now()
    await settled()
    expect(tab.results.value.pathOf(0)).toBe('catalog:\\2\\b4')
    expect(tab.results.value.rowCount).toBe(3)
    expect(tab.notices.value).toEqual([])
    expect(tab.interrupted.value).toBe(false)
    scope.stop()
  })

  // catches: old and new index's hits side by side, or a search left half done, when the library's index is replaced under it
  it('starts over when the library index is replaced meanwhile', async () => {
    library.search.mockImplementationOnce(async function* () { yield { ready: true, done: false, restarted: true } })
    const tab = openTab()
    await tab.start('word', [...FOLDERS].reverse(), [])
    expect(tab.results.value.rowCount).toBe(3)
    expect(tab.interrupted.value).toBe(false)
    scope.stop()
  })

  // catches: one index search per folder (the service keeps four); hits asked for by a wrong place after they were divided
  it('asks the folder indexes once and divides the hits by folder', async () => {
    service.files = ['C:\\books\\x\\a.txt', 'C:\\books\\y\\b.txt', 'C:\\books\\x\\c.txt']
    const tab = openTab()
    await tab.start('word', ['C:\\books\\y', 'catalog:\\2', 'C:\\books\\x'], [])
    expect(bridge.search).toHaveBeenCalledTimes(1)
    expect([0, 1, 2, 3].map((row) => tab.results.value.pathOf(row))).toEqual([service.files[1], 'catalog:\\2\\b4', service.files[0], service.files[2]])
    await tab.results.value.loadSnippets(3, 4)
    expect(bridge.snippets.mock.calls[0]![0]).toMatchObject({ hitIndexes: [2], lineIdLows: [2] })
    scope.stop()
  })

  // catches: a failed library search hiding the folders after it
  it('goes on with the other folders when one fails', async () => {
    library.search.mockImplementationOnce(async function* () { throw new Error('broken') })
    const tab = openTab()
    errors.expected = true
    await tab.start('word', FOLDERS, [])
    errors.expected = false
    expect(tab.results.value.rowCount).toBe(2)
    expect(tab.error.value).toBe('broken')
    scope.stop()
  })
})
