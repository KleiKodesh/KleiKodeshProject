import { beforeEach, describe, expect, it, vi } from 'vitest'

const stream = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/serviceClient', () => ({ serviceStream: stream }))
vi.mock('@/webview-host/bridge', () => ({ folderIndexHitPlaces: vi.fn() }))
vi.mock('@/utils/errorLog', () => ({ logError: vi.fn() }))

const { searchCatalogFolder, catalogSelection } = await import('./catalogFolderSearch')
const { bookIdOfPath, categoryIdOfPath, isCatalogPath } = await import('./catalogPaths')
const { FolderSearchResults } = await import('./folderSearchResults')

const hit = (lineId: number, bookId: number, indexPosition: number) => ({ lineId, bookId, indexPosition, wordDistance: 0, sortTerms: [] })
const frame = (more: object) => ({ ready: true, done: false, ...more })
const ask = { paths: ['catalog:\\1\\5'], skipped: [], query: 'word', maxWordDistance: 10, requireOrdered: false, contextWords: 8, byItself: false }
function answers(...runs: object[][]) {
  stream.mockReset()
  for (const run of runs) stream.mockImplementationOnce(async function* () { yield* run })
}
async function search(more = {}) {
  const results = new FolderSearchResults()
  const end = await searchCatalogFolder({ ...ask, ...more }, new AbortController().signal, {
    matcher: () => {}, chunk: async (chunk) => { results.append(chunk) },
  })
  return { end, results }
}

beforeEach(() => stream.mockReset())

describe('catalog paths', () => {
  it('name books and categories, and are no disk paths', () => {
    expect(bookIdOfPath('catalog:\\1\\b12')).toBe(12)
    expect(bookIdOfPath('catalog:\\1')).toBeNull()
    expect(bookIdOfPath('C:\\b12')).toBeNull()
    expect(categoryIdOfPath('catalog:\\1\\5')).toBe(5)
    expect(categoryIdOfPath('catalog:')).toBeNull()
    expect(isCatalogPath('C:\\catalog:')).toBe(false)
  })
})

describe('the books a catalog folder search looks in', () => {
  // catches: the rest of the library searched too; a skipped book or folder of another root sent along
  it('are the folder less what was unchecked in it', () => {
    expect(catalogSelection(['catalog:\\1\\5'], ['catalog:\\1\\5\\7', 'catalog:\\1\\5\\b3', 'catalog:\\2'])).toEqual({
      selection: [{ categoryId: -1, checked: false }, { categoryId: 5, checked: true }, { categoryId: 7, checked: false }, { bookId: 3, checked: false }],
    })
    expect(catalogSelection(['catalog:'], [])).toEqual({})
    expect(catalogSelection(['catalog:\\1\\b3', 'catalog:\\1\\b4'], ['catalog:\\1\\b4'])).toEqual({ atBookIds: [3] })
  })
})

describe('a catalog folder search', () => {
  // catches: hits shown before their books' places are known, so that the filter cannot place them
  it('gives the hits under their books, once their places came', async () => {
    answers([
      frame({ indexStamp: 's1', results: [hit(100, 3, 1), hit(101, 3, 2)] }),
      frame({ bookFlags: [3, 0], bookChains: [{ bookId: 3, categoryIds: [1, 5, 7] }] }),
      frame({ done: true }),
    ])
    const { end, results } = await search()
    expect(end).toEqual({ state: 'done', stamp: 's1', unreadable: 0 })
    expect(results.allPaths()).toEqual(['catalog:\\1\\5\\7\\b3'])
    expect(results.bookHitOf(1)?.lineId).toBe(101)
  })

  // catches: hits lost or shown twice when a library search in another tab ends this one
  it('goes on after its last hit when another search ended it', async () => {
    answers(
      [frame({ indexStamp: 's1', results: [hit(100, 3, 1)], bookFlags: [] }), frame({ bookFlags: [3, 0] }), frame({ results: [hit(200, 4, 9)] }), frame({ done: true, superseded: true })],
      [frame({ results: [hit(200, 4, 9)] }), frame({ bookFlags: [4, 0] }), frame({ done: true })],
    )
    const { end, results } = await search()
    expect(end.state).toBe('done')
    expect([0, 1].map((row) => results.bookHitOf(row)?.lineId)).toEqual([100, 200])
    expect(results.totalHits).toBe(2)
    expect(stream.mock.calls[1]![1]).toMatchObject({ resumeAfterPosition: 1, indexStamp: 's1', afterOthers: true })
  })

  it('says so when the library index is not ready', async () => {
    answers([{ ready: false, done: true }])
    expect((await search()).end.state).toBe('notReady')
  })
})

describe('best match', () => {
  // catches: one folder's hits sorted in among another's
  it('sorts inside each folder and keeps the folders in order', async () => {
    const results = new FolderSearchResults()
    const chunk = (group: number, lineIds: number[], relevances: number[]) => ({
      count: lineIds.length, paths: [`catalog:\\${group}\\b1`], pathOfHit: new Int32Array(lineIds.length), blocks: new Int32Array(lineIds.length),
      flags: new Uint8Array(lineIds.length).fill(32), textEnds: new Int32Array(lineIds.length), markEnds: new Int32Array(lineIds.length),
      marks: new Int32Array(0), text: new Uint8Array(0), relevances: Float32Array.from(relevances),
      lineIds: Float64Array.from(lineIds), bookIds: new Float64Array(lineIds.length).fill(1), group,
    })
    results.append(chunk(0, [1, 2], [1, 2]))
    results.append(chunk(1, [3, 4], [8, 9]))
    results.setOrder('relevance')
    expect([0, 1, 2, 3].map((row) => results.bookHitOf(row)?.lineId)).toEqual([2, 1, 4, 3])
  })

  // catches: a changed file's hits, read again later, shown after the folders below its own
  it('and the folders keep their order when one is read again later', () => {
    const results = new FolderSearchResults()
    const chunk = (group: number, lineId: number) => ({
      count: 1, paths: [`f${lineId}`], pathOfHit: new Int32Array(1), blocks: new Int32Array(1), flags: new Uint8Array([32]), textEnds: new Int32Array(1),
      markEnds: new Int32Array(1), marks: new Int32Array(0), text: new Uint8Array(0), lineIds: Float64Array.of(lineId), bookIds: Float64Array.of(1), group,
    })
    for (const [group, line] of [[0, 1], [1, 2], [0, 3]] as const) results.append(chunk(group, line))
    results.flush()
    expect([0, 1, 2].map((row) => results.pathOf(row))).toEqual(['f1', 'f3', 'f2'])
    expect(results.rowCount).toBe(3)
  })
})
