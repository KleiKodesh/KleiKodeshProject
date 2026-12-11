// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { effectScope } from 'vue'
import { FAST_DOC_VIEW_SOURCE_CHANGED, type FastDocViewApi, type FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { acquireSharedOpen, sharedOpenHolders } from './fastDocViewSharedOpens'
import { useFastDocViewDocument } from './useFastDocViewDocument'

function summaryOf(documentId: string, overrides: Partial<FastDocViewSummary> = {}): FastDocViewSummary {
  return {
    documentId, blockCount: 10, knownBlockCount: 10, isIndexComplete: false, isRightToLeft: false, stylesheet: '',
    headingCount: 0, footnoteCount: 0, endnoteCount: 0, sections: [], sectionsVersion: 1, ...overrides,
  }
}

function fakeApi() {
  const opened: string[] = []
  const closed: string[] = []
  const api = {
    open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`) },
    close: async (id: string) => { closed.push(id) },
  } as unknown as FastDocViewApi
  return { api, opened, closed }
}

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('fastDocViewSharedOpens', () => {
  it('shares one copy per file; the last holder closes it', async () => {
    const { api, opened, closed } = fakeApi()
    const [a, b] = await Promise.all([acquireSharedOpen(api, 'C:/x.docx', '1'), acquireSharedOpen(api, 'c:\\X.docx', '2')])
    expect(opened).toHaveLength(1)
    expect(a.documentId).toBe(b.documentId)
    expect(sharedOpenHolders(api, a.documentId)).toBe(2)
    await a.release()
    await a.release()                       // a second release of one handle counts nothing
    expect(sharedOpenHolders(api, b.documentId)).toBe(1)
    expect(closed).toEqual([])
    await b.release()
    expect(closed).toEqual(['doc-1'])
  })

  it('a retired copy is not shared again and closes with its last holder', async () => {
    const { api, opened, closed } = fakeApi()
    const a = await acquireSharedOpen(api, 'C:/x.docx', '1')
    a.retire()
    const b = await acquireSharedOpen(api, 'C:/x.docx', '2')
    expect(opened).toHaveLength(2)
    expect(b.documentId).not.toBe(a.documentId)
    await a.release()
    expect(closed).toEqual(['doc-1'])
  })

  it('groups keep copies apart', async () => {
    const { api, opened } = fakeApi()
    await acquireSharedOpen(api, 'C:/x.docx', '1')
    await acquireSharedOpen(api, 'C:/x.docx', '2', 'notebook-edit')
    expect(opened).toHaveLength(2)
  })

  it('a view attaching later gets the facts the holders learned since the open', async () => {
    const { api } = fakeApi()
    const a = await acquireSharedOpen(api, 'C:/x.docx', '1')
    const sections = [{ firstBlockIndex: 0, textWidthTwips: 9000, topMarginTwips: 1440, bottomMarginTwips: 1440 }]
    a.noteScanState({ knownBlockCount: 500, isIndexComplete: true, footnoteCount: 3, endnoteCount: 1, sections, sectionsVersion: 2 })
    a.noteScanState({ knownBlockCount: 400, isIndexComplete: false, footnoteCount: 2, endnoteCount: 0, sections: [], sectionsVersion: 2 })   // a stale reply
    a.noteHeadingCount(7)
    const b = await acquireSharedOpen(api, 'C:/x.docx', '2')
    expect(b.summary).toMatchObject({ blockCount: 500, knownBlockCount: 500, isIndexComplete: true, footnoteCount: 3, endnoteCount: 1, headingCount: 7, sectionsVersion: 2 })
    expect(b.summary.sections).toEqual(sections)
  })

  it('a save gives the copy a new id: every holder follows it, counts stay exact, the old id is never closed', async () => {
    const { api, closed } = fakeApi()
    const a = await acquireSharedOpen(api, 'C:/x.docx', '1', 'notebook-edit')
    const b = await acquireSharedOpen(api, 'C:/x.docx', '2', 'notebook-edit')
    const told: string[] = []
    b.onReplaced((saved) => told.push(saved.documentId))
    for (const id of ['saved-1', 'saved-2']) a.replace(summaryOf(id, { blockCount: 12, knownBlockCount: 12, isIndexComplete: true }))
    expect(told).toEqual(['saved-1', 'saved-2'])
    expect(b.documentId).toBe('saved-2')
    expect(b.summary.blockCount).toBe(12)
    expect(sharedOpenHolders(api, 'doc-1')).toBe(0)
    expect(sharedOpenHolders(api, 'saved-2')).toBe(2)
    const c = await acquireSharedOpen(api, 'C:/x.docx', '3', 'notebook-edit')   // attaches to the saved copy
    expect(c.documentId).toBe('saved-2')
    await Promise.all([a.release(), b.release()])
    expect(closed).toEqual([])
    await c.release()
    expect(closed).toEqual(['saved-2'])
  })

  it('a view follows a save to the new id without reopening or redrawing', async () => {
    const { api, opened, closed } = fakeApi()
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) },
      headings: async () => [],
      weights: async () => new Int32Array(10),
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    const contentVersion = view.contentVersion.value
    editor.replace(summaryOf('saved-1', { isIndexComplete: true }))
    await flush()
    expect(view.summary.value?.documentId).toBe('saved-1')
    expect(view.contentVersion.value).toBe(contentVersion)
    expect(opened).toHaveLength(1)
    expect(sharedOpenHolders(fullApi, 'saved-1')).toBe(2)
    scope.stop()
    await flush()
    expect(sharedOpenHolders(fullApi, 'saved-1')).toBe(1)
    await editor.release()
    expect(closed).toEqual(['saved-1'])
  })

  it('a scan failing before the open is shown lets the copy go; a changed file retires it so the retry opens afresh', async () => {
    const { api, opened, closed } = fakeApi()
    let scans = 0
    const fullApi = {
      ...api,
      headings: async () => [],
      weights: async () => new Int32Array(10),
      scan: async () => {
        scans++
        if (scans === 1) throw new Error(`service error: ${FAST_DOC_VIEW_SOURCE_CHANGED}`)
        if (scans === 2) throw new Error('disk error')
        return { knownBlockCount: 100, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0, sections: [], sectionsVersion: 1 }
      },
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx', { reachIndex: 50 })
    await flush()
    // the changed copy retired and released, the retry opened a fresh one whose scan failed: released too
    expect(opened).toHaveLength(2)
    expect(view.error.value).toBeTruthy()
    expect(closed).toEqual(['doc-1', 'doc-2'])
    expect(sharedOpenHolders(fullApi, 'doc-1') + sharedOpenHolders(fullApi, 'doc-2')).toBe(0)
    await view.open('C:/x.docx', { reachIndex: 50 })
    expect(opened).toHaveLength(3)
    expect(view.summary.value?.documentId).toBe('doc-3')
    scope.stop()
    await flush()
    expect(closed).toEqual(['doc-1', 'doc-2', 'doc-3'])
  })
  it('a block fetch under the old id after a save is stale: no reopen, asked again under the new id', async () => {
    const { api, opened } = fakeApi()
    let rejectOld: ((error: Error) => void) | null = null
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) },
      headings: async () => [],
      weights: async () => new Int32Array(10),
      blocks: (id: string, first: number, count: number) => id === 'doc-1'
        ? new Promise((_, reject) => { rejectOld = reject })
        : Promise.resolve(Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'p', html: '', notes: [] }))),
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    const asked = view.ensureBlocks(0, 5)
    await flush()
    const refetchVersion = view.refetchVersion.value
    editor.replace(summaryOf('saved-1', { isIndexComplete: true }))
    rejectOld!(new Error(`service error: ${FAST_DOC_VIEW_SOURCE_CHANGED}`))
    await asked                                            // asked again once, under the new id
    expect(view.blockAt(0)).toBeTruthy()
    await flush()
    expect(opened).toHaveLength(1)                         // the saved copy was not retired nor reopened
    expect(view.refetchVersion.value).toBeGreaterThan(refetchVersion)
    expect(view.readError.value).toBeNull()
    await expect(view.readBlocks(0, 5)).resolves.toHaveLength(5)
    expect(sharedOpenHolders(fullApi, 'saved-1')).toBe(2)
    scope.stop()
    await editor.release()
  })

  it('a save during the scan before the open is shown is followed: the new id is scanned and shown', async () => {
    const { api, opened } = fakeApi()
    const scanned: string[] = []
    let rejectOld: ((error: Error) => void) | null = null
    let scanStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => { scanStarted = resolve })
    const fullApi = {
      ...api,
      headings: async () => [],
      weights: async () => new Int32Array(100),
      scan: (id: string) => {
        scanned.push(id)
        if (id === 'doc-1') { scanStarted(); return new Promise((_, reject) => { rejectOld = reject }) }
        return Promise.resolve({ knownBlockCount: 100, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0, sections: [], sectionsVersion: 1 })
      },
    } as unknown as FastDocViewApi
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    const opening = view.open('C:/x.docx', { reachIndex: 50 })
    await started
    editor.replace(summaryOf('saved-1'))
    rejectOld!(new Error(`service error: ${FAST_DOC_VIEW_SOURCE_CHANGED}`))
    await opening
    expect(view.error.value).toBeNull()
    expect(scanned).toEqual(['doc-1', 'saved-1'])
    expect(view.summary.value?.documentId).toBe('saved-1')
    expect(view.blockCount.value).toBe(100)
    expect(opened).toHaveLength(1)
    expect(sharedOpenHolders(fullApi, 'saved-1')).toBe(2)
    scope.stop()
    await flush()
    expect(sharedOpenHolders(fullApi, 'saved-1')).toBe(1)
    await editor.release()
  })
})
