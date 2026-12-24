// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope } from 'vue'
import { FAST_DOC_VIEW_SOURCE_CHANGED, type FastDocViewApi, type FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { acquireSharedOpen, sharedOpenHolders } from './fastDocViewSharedOpens'
import { useFastDocViewDocument } from './useFastDocViewDocument'
import { FastDocViewBlockCache } from './fastDocViewBlockCache'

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

  it('content changes and a retire are told to the other holders; the count follows', async () => {
    const { api } = fakeApi()
    const editor = await acquireSharedOpen(api, 'C:/x.docx', '1')
    const reader = await acquireSharedOpen(api, 'C:/x.docx', '2')
    const changes: unknown[] = []
    let retired = 0
    reader.onContentChanged((change) => changes.push(change))
    reader.onRetired(() => retired++)
    editor.onRetired(() => { throw new Error('the retiring holder is not told') })
    editor.noteContentChanged({ kind: 'blocks', first: 3, oldLast: 3, newLast: 4 })
    expect(reader.summary.blockCount).toBe(11)
    editor.noteContentChanged({ kind: 'all', blockCount: 5 })
    expect(changes).toEqual([{ kind: 'blocks', first: 3, oldLast: 3, newLast: 4 }, { kind: 'all', blockCount: 5 }])
    expect(reader.summary).toMatchObject({ blockCount: 5, knownBlockCount: 5 })
    editor.retire()
    editor.retire()
    expect(retired).toBe(1)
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

  it('edits that tell their lists have nothing read whole, for any view; the views hold them at once', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { api, opened } = fakeApi()
    const lists = vi.fn(async () => ({ version: 1, isComplete: true, lengths: new Int32Array(10).fill(5), headings: [{ blockIndex: 6, level: 1, text: 'h' }], noteBlocks: new Int32Array(0), noteKinds: new Uint8Array(0), pageAnchors: [] }))
    const fullApi = { ...api, lists, open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) } } as unknown as FastDocViewApi
    const scope = effectScope()
    onTestFinished(() => scope.stop())
    const [one, two] = scope.run(() => [useFastDocViewDocument({ api: fullApi }), useFastDocViewDocument({ api: fullApi })])!
    await Promise.all([one!.open('C:/x.docx'), two!.open('C:/x.docx')])
    await vi.advanceTimersByTimeAsync(1000)
    expect(lists).toHaveBeenCalledTimes(1)
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    const made = (lengths: number[]) => [{ first: 3, lengths, headings: [], noteBlocks: [], noteKinds: [], pageAnchors: [] }]
    // an Enter this view drew: its rows keep their weights before the file has it
    one!.drawLocally(3, 3, [{ kind: 'paragraph', html: '' }, { kind: 'paragraph', html: '' }])
    expect([...one!.rowWeights.value!]).toEqual([5, 5, 5, 3, 3, 5, 5, 5, 5, 5, 5])
    expect(one!.headings.value[0]!.blockIndex).toBe(7)
    expect(two!.headings.value[0]!.blockIndex).toBe(6)
    editor.noteListsTold({ listsFrom: 1, listsVersion: 2, blocksChanged: [{ first: 3, oldLast: 3, newLast: 4, lists: made([1, 4]) }] })
    editor.noteContentChanged({ kind: 'blocks', first: 3, oldLast: 3, newLast: 4, renumbersFrom: null })
    expect([...two!.rowWeights.value!]).toEqual([5, 5, 5, 1, 4, 5, 5, 5, 5, 5, 5])
    expect(two!.headings.value[0]!.blockIndex).toBe(7)
    editor.replace(summaryOf('doc-2', { isIndexComplete: true, blockCount: 11, knownBlockCount: 11 }), 2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(lists).toHaveBeenCalledTimes(1)
    // one that tells nothing: read once, a moment later, for both views
    editor.noteListsTold({ listsFrom: 2, listsVersion: 3, blocksChanged: [{ first: 0, oldLast: 10, newLast: 10, isWhole: true }] })
    editor.noteContentChanged({ kind: 'all', blockCount: 11 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(lists).toHaveBeenCalledTimes(2)
    // a read that failed is still due: the next change asks again
    for (let view = 0; view < 2; view++) lists.mockRejectedValueOnce(new Error('the service did not answer'))      // (each view asks)
    editor.noteListsTold({ listsFrom: 3, listsVersion: 4, blocksChanged: [{ first: 0, oldLast: 10, newLast: 10, isWhole: true }] })
    editor.noteContentChanged({ kind: 'all', blockCount: 11 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(lists).toHaveBeenCalledTimes(4)
    editor.noteListsTold({ listsFrom: 4, listsVersion: 5, blocksChanged: [{ first: 3, oldLast: 3, newLast: 3, lists: made([2]) }] })
    editor.noteContentChanged({ kind: 'blocks', first: 3, oldLast: 3, newLast: 3, renumbersFrom: null })
    await vi.advanceTimersByTimeAsync(1000)
    expect(lists).toHaveBeenCalledTimes(5)
  })

  it('the later items of a list, told one by one, are fetched again; the blocks between them are not', async () => {
    const { api, opened } = fakeApi()
    const asked: number[][] = []
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) },
      headings: async () => [],
      weights: async () => new Int32Array(10),
      blocks: async (_id: string, first: number, count: number) => {
        asked.push([first, first + count - 1])
        return Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `${first + i}`, notes: [] }))
      },
    } as unknown as FastDocViewApi
    const scope = effectScope()
    onTestFinished(() => scope.stop())
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    await view.ensureBlocks(0, 9)
    const told: unknown[][] = []
    view.onBlocksChanged((...change) => told.push(change))
    asked.length = 0
    editor.noteContentChanged({ kind: 'blocks', first: 1, oldLast: 1, newLast: 1, renumbersFrom: null, renumbered: [3, 3, 7, 8] })
    expect(told).toEqual([[1, 1, 1, false, false, undefined], [3, 8, 8, false, true, [3, 3, 7, 8]]])
    await view.ensureBlocks(0, 9)
    const again = new Set(asked.flatMap(([first, last]) => Array.from({ length: last! - first! + 1 }, (_, i) => first! + i)))
    for (const block of [1, 3, 7, 8]) expect(again.has(block)).toBe(true)
    for (const block of [0, 9]) expect(again.has(block)).toBe(false)
    await editor.release()
  })

  it('a block fetch pending across a content change is stale: never stored, the blocks after move with the edit', async () => {
    const { api, opened } = fakeApi()
    const pending: ((blocks: unknown[]) => void)[] = []
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) },
      headings: async () => [],
      weights: async () => new Int32Array(10),
      blocks: (_id: string, first: number, count: number) => new Promise((resolve) => pending.push(() =>
        resolve(Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `old ${first + i}`, notes: [] }))))),
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    const read = view.ensureBlocks(0, 4).catch((error: unknown) => error)
    await flush()
    editor.noteContentChanged({ kind: 'blocks', first: 1, oldLast: 1, newLast: 2 })    // an Enter in block 1
    pending.shift()!([])
    await flush()
    expect(view.blockAt(0)).toBeUndefined()            // the old-numbered answer was not stored
    expect(view.blockCount.value).toBe(11)
    pending.splice(0).forEach((resolve) => resolve([]))
    await read
    scope.stop()
    await editor.release()
  })

  it('editing: a held block keeps its drawing; the view keeps its own blocks across another holder change', async () => {
    const { api, opened } = fakeApi()
    let version = 'old'
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) },
      headings: async () => [],
      weights: async () => new Int32Array(10),
      blocks: async (_id: string, first: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `${version} ${first + i}`, notes: [] })),
    } as unknown as FastDocViewApi
    let held = -1
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi, isBlockHeld: (index) => index === held }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    await view.ensureBlocks(0, 10)
    // typing sent in block 2 and not applied yet: a fetch must not draw the file's older text over it
    held = 2
    version = 'new'
    view.refetchBlocks([1, 2])
    await view.ensureBlocks(0, 10)
    expect(view.blockAt(1)?.html).toBe('new 1')
    expect(view.blockAt(2)?.html).toBe('old 2')
    held = -1
    // the view draws an Enter in block 4 (not in the file yet); another holder joins blocks 7 and 8 meanwhile
    view.drawLocally(4, 4, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
    expect(view.blockCount.value).toBe(11)
    editor.noteContentChanged({ kind: 'blocks', first: 7, oldLast: 8, newLast: 7 })
    expect(view.blockCount.value).toBe(10)          // 10 - 1 (the join) + 1 (the view's own Enter)
    expect(view.blockAt(5)?.html).toBe('b')          // the view's own drawing kept
    scope.stop()
    await editor.release()
  })

  it('list numbers counted on after an edit: only those blocks are asked again, a fetch of them under way too, nothing moves', async () => {
    const { api, opened } = fakeApi()
    const asked: [number, number][] = []
    let number = 'old', hold: Promise<void> | null = null
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true, blockCount: 1000, knownBlockCount: 1000 }) },
      headings: async () => [],
      weights: async () => new Int32Array(1000),
      blocks: async (_id: string, first: number, count: number) => {
        asked.push([first, count])
        const drawn = Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `${number} ${first + i}`, notes: [] }))
        if (hold) await hold
        return drawn
      },
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    await view.ensureBlocks(0, 20)
    const laidOut: unknown[][] = []
    view.onBlocksChanged((...told) => laidOut.push(told))
    const before = view.refetchVersion.value

    editor.noteContentChanged({ kind: 'numbers', pairs: [400, 499] })
    expect(view.refetchVersion.value).toBe(before)          // none of them cached: the scroller asks nothing
    expect(laidOut).toEqual([[400, 499, 499, false, true, undefined]])

    number = 'new'
    editor.noteContentChanged({ kind: 'numbers', pairs: [10, 14] })
    expect(view.refetchVersion.value).toBe(before + 1)
    expect(view.blockCount.value).toBe(1000)
    await view.ensureBlocks(0, 20)
    expect([9, 10, 14, 15].map((block) => view.blockAt(block)?.html)).toEqual(['old 9', 'new 10', 'new 14', 'old 15'])

    // drawn with the old number, and told of the new one before it came
    number = 'old'
    let come = () => {}
    hold = new Promise((resolve) => { come = resolve })
    const under = view.ensureBlocks(500, 520).catch(() => {})
    number = 'new'
    editor.noteContentChanged({ kind: 'numbers', pairs: [510, 999] })
    hold = null
    come()
    await under
    await view.ensureBlocks(500, 520)
    expect(view.blockAt(515)?.html).toBe('new 515')

    // an Enter this view drew and the file does not have: the blocks told are numbered without it
    view.drawLocally(4, 4, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
    laidOut.length = 0
    editor.noteContentChanged({ kind: 'numbers', pairs: [700, 799] })
    expect(laidOut).toEqual([[699, 800, 800, false, true, undefined]])
    scope.stop()
    await editor.release()
  })

  describe('a view\'s own drawn edit that comes back as the whole content', () => {
    async function drawingView() {
      const { api, opened } = fakeApi()
      const fullApi = {
        ...api,
        open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) },
        headings: async () => [],
        weights: async () => new Int32Array(10),
        blocks: async (_id: string, first: number, count: number) =>
          Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `b ${first + i}`, notes: [] })),
      } as unknown as FastDocViewApi
      const scope = effectScope()
      const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
      await view.open('C:/x.docx')
      const notebook = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
      await view.ensureBlocks(0, 10)
      const enter = (block: number) => view.drawLocally(block, block, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
      const done = async () => { scope.stop(); await notebook.release() }
      return { view, notebook, enter, done }
    }

    it('one draw: counted once', async () => {
      const { view, notebook, enter, done } = await drawingView()
      enter(4)
      expect(view.blockCount.value).toBe(11)
      notebook.noteContentChanged({ kind: 'all', blockCount: 11, origin: view.origin, drawnShift: 1 })
      expect(view.blockCount.value).toBe(11)
      expect(view.ownEditsCameBackWhole()).toBe(1)
      await done()
    })

    it('two queued draws, the first back whole: the second stays counted', async () => {
      const { view, notebook, enter, done } = await drawingView()
      enter(4)
      enter(6)
      expect(view.blockCount.value).toBe(12)
      notebook.noteContentChanged({ kind: 'all', blockCount: 11, origin: view.origin, drawnShift: 1 })
      expect(view.blockCount.value).toBe(12)          // 11 in the file + the Enter still queued
      notebook.noteContentChanged({ kind: 'blocks', first: 6, oldLast: 6, newLast: 7, origin: view.origin })
      expect(view.blockCount.value).toBe(12)
      await done()
    })

    it('an origin with no drawnShift (the last draw): the draws are acknowledged', async () => {
      const { view, notebook, enter, done } = await drawingView()
      enter(4)
      notebook.noteContentChanged({ kind: 'all', blockCount: 11, origin: view.origin })
      expect(view.blockCount.value).toBe(11)
      await done()
    })

    it('another holder\'s whole change keeps the view\'s own draws', async () => {
      const { view, notebook, enter, done } = await drawingView()
      enter(4)
      notebook.noteContentChanged({ kind: 'all', blockCount: 10 })
      expect(view.blockCount.value).toBe(11)
      await done()
    })
  })

  it('the cache splice renumbers the blocks after an edit and keeps the changed ones shown', () => {
    const cache = new FastDocViewBlockCache<{ index: number; html: string }>(100)
    cache.store([0, 1, 2, 3, 4].map((index) => ({ index, html: `b${index}` })), [0, 5])
    cache.splice(1, 1, 2, (block, index) => ({ ...block, index }))     // an Enter in block 1
    expect([0, 1, 2, 3, 4, 5].map((index) => cache.get(index)?.html)).toEqual(['b0', 'b1', undefined, 'b2', 'b3', 'b4'])
    expect(cache.isFresh(1)).toBe(false)
    cache.splice(0, 3, 0, (block, index) => ({ ...block, index }))     // a delete over blocks 0-3
    expect([0, 1, 2, 3].map((index) => cache.get(index)?.html)).toEqual(['b0', 'b3', 'b4', undefined])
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
