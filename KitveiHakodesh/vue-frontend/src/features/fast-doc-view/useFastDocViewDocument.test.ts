// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { effectScope, shallowRef } from 'vue'
import { useFastDocViewDocument, FAST_DOC_VIEW_SCAN_RETRY_DELAYS_MS } from './useFastDocViewDocument'
import { useFastDocViewNotes } from './useFastDocViewNotes'
import { acquireSharedOpen } from './fastDocViewSharedOpens'
import { FastDocViewBlockCache } from './fastDocViewBlockCache'
import {
  FAST_DOC_VIEW_SOURCE_CHANGED,
  decodeFastDocViewWeights,
  type FastDocViewApi,
  type FastDocViewBlock,
  type FastDocViewSummary,
} from '@/webview-host/fastDocViewApi'

function block(index: number): FastDocViewBlock {
  return { index, kind: 'paragraph', html: `<p>${index}</p>`, notes: index === 5 ? [{ kind: 'footnote', number: 1, label: '1', html: 'n' }] : [] }
}

const SECTIONS = [
  { firstBlockIndex: 0, textWidthTwips: 9360, topMarginTwips: 1440, bottomMarginTwips: 1080 },
  { firstBlockIndex: 50, textWidthTwips: 13680, topMarginTwips: 720, bottomMarginTwips: 2160 },
]

function fakeApi(total: number) {
  const calls: { op: string; args: unknown[] }[] = []
  let generation = 0
  let failNextBlocksWithSourceChanged = false
  /** The changes made to the open copy, as the service counts them. */
  const file = { version: 0 }
  const api: FastDocViewApi = {
    open: async (path) => {
      calls.push({ op: 'open', args: [path] })
      generation++
      return {
        documentId: `doc${generation}`, blockCount: total, knownBlockCount: total, isIndexComplete: true,
        isRightToLeft: true, stylesheet: '', headingCount: 2, footnoteCount: 1, endnoteCount: 0,
        sections: SECTIONS, version: 0,
      }
    },
    blocks: async (documentId, first, count) => {
      calls.push({ op: 'blocks', args: [documentId, first, count] })
      if (failNextBlocksWithSourceChanged) {
        failNextBlocksWithSourceChanged = false
        throw new Error(`service error: ${FAST_DOC_VIEW_SOURCE_CHANGED}`)
      }
      const result: FastDocViewBlock[] = []
      for (let index = first; index < Math.min(first + count, total); index++) result.push(block(index))
      return { version: file.version, blockCount: total, blocks: result }
    },
    headings: async () => [
      { blockIndex: 0, level: 1, text: 'a' },
      { blockIndex: 50, level: 2, text: 'b' },
      { blockIndex: 20, level: 1, text: 'c' },
    ],
    weights: async () => Int32Array.from({ length: total }, () => 10),
    // one footnote, referenced in block 5
    notes: async (documentId, first, count) => {
      calls.push({ op: 'notes', args: [documentId, first, count] })
      return first === 0 && count > 0 ? block(5).notes : []
    },
    noteBlocks: async () => Int32Array.from([5]),
    bookmark: async () => null,
    toratEmetLinkTarget: async () => null,
    search: async () => ({ hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true }),
    searchNotes: async () => ({ hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true }),
    sections: async () => SECTIONS,
    scan: async (documentId, blocks) => {
      calls.push({ op: 'scan', args: [documentId, blocks] })
      return { knownBlockCount: total, isIndexComplete: true, footnoteCount: 1, endnoteCount: 0 }
    },
    pictureSource: async (documentId, pictureId) => `/picture/${documentId}/${pictureId}`,
    close: async (documentId) => { calls.push({ op: 'close', args: [documentId] }) },
  }
  return { api, calls, file, failSourceChanged: () => { failNextBlocksWithSourceChanged = true } }
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

describe('FastDocViewBlockCache', () => {
  it('reports missing spans', () => {
    const cache = new FastDocViewBlockCache(100)
    cache.store([block(2), block(3), block(6)], [0, 10])
    expect(cache.missingSpans(0, 8)).toEqual([[0, 2], [4, 6], [7, 8]])
  })

  it('evicts the farthest blocks first and keeps retained ranges', () => {
    const cache = new FastDocViewBlockCache(10)
    cache.store(Array.from({ length: 10 }, (_, i) => block(i)), [0, 10])
    cache.store(Array.from({ length: 5 }, (_, i) => block(100 + i)), [100, 105], [[0, 2]])
    expect(cache.size).toBe(10)
    expect(cache.has(0) && cache.has(1)).toBe(true)
    for (let i = 100; i < 105; i++) expect(cache.has(i)).toBe(true)
    // 2..6 are the evictable blocks farthest from the focus at 100.
    expect(cache.has(2)).toBe(false)
    expect(cache.has(9)).toBe(true)
  })
})

describe('useFastDocViewDocument', () => {
  it('a file changed on disk is opened again, but not for the save of whoever edits the copy', async () => {
    const { api, calls } = fakeApi(10)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('C:/a.docx')
    const opens = () => calls.filter((call) => call.op === 'open').length
    const editor = await acquireSharedOpen(api, 'C:/a.docx', 'editor')
    let saved = () => {}
    editor.tellsChanges(() => new Promise<void>((resolve) => { saved = resolve }))
    const told = document.fileChangedOnDisk('doc1')      // the save wrote the file; its new id is not here yet
    await flush()
    editor.replace({ ...editor.summary, documentId: 'saved' })
    saved()
    await told
    expect(opens()).toBe(1)
    expect(document.summary.value?.documentId).toBe('saved')

    editor.tellsChanges(() => Promise.resolve())
    await document.fileChangedOnDisk('saved')
    expect(opens()).toBe(2)
    expect(document.summary.value?.documentId).toBe('doc2')
    await editor.release()
    scope.stop()
  })

  it('cancels a running open in the service when another file opens or the page goes away', async () => {
    const { api } = fakeApi(100)
    const opens: { path: string; openId: string; resolve: () => void }[] = []
    const cancelled: string[] = []
    const closed: string[] = []
    const summary = (id: string) => ({
      documentId: id, blockCount: 100, knownBlockCount: 100, isIndexComplete: true,
      isRightToLeft: false, stylesheet: '', headingCount: 0, footnoteCount: 0, endnoteCount: 0, version: 0,
    })
    api.open = (path, openId) => new Promise((resolve) => {
      const id = `doc-${opens.length + 1}`
      opens.push({ path, openId: openId!, resolve: () => resolve(summary(id)) })
    })
    api.cancelOpen = async (openId) => { cancelled.push(openId) }
    api.close = async (documentId) => { closed.push(documentId) }
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    const first = document.open('C:/big.rtf')
    await flush()
    expect(opens).toHaveLength(1)
    const second = document.open('C:/other.txt')
    await flush()
    expect(cancelled).toEqual([opens[0]!.openId])
    expect(opens).toHaveLength(2)
    expect(opens[1]!.openId).not.toBe(opens[0]!.openId)
    opens[0]!.resolve()       // the service finished anyway: the stale document is closed, not shown
    await first
    expect(closed).toEqual(['doc-1'])
    opens[1]!.resolve()
    await second
    expect(document.summary.value?.documentId).toBe('doc-2')
    expect(cancelled).toHaveLength(1)   // a finished open is not cancelled

    const third = document.open('C:/huge.txt')
    await flush()
    scope.stop()                        // tab closed while the open runs
    expect(cancelled).toEqual([opens[0]!.openId, opens[2]!.openId])
    opens[2]!.resolve()
    await third
  })

  for (const isIndexComplete of [true, false])
    it(`a save keeps the contents list and the lengths, nothing read again (saved index ${isIndexComplete ? 'whole' : 'still building'})`, async () => {
      const { api } = fakeApi(100)
      const asked: string[] = []
      const { headings, weights } = api
      api.headings = async (id) => { asked.push(`headings ${id}`); return headings(id) }
      api.weights = async (id) => { asked.push(`weights ${id}`); return weights(id) }
      const scope = effectScope()
      const document = scope.run(() => useFastDocViewDocument({ api }))!
      await document.open('C:/saved.docx')
      await flush()
      const holder = await acquireSharedOpen(api, 'C:/saved.docx', 'holder')      // the notebook: it saves
      const shown = document.headings.value
      expect(shown.length).toBe(3)
      asked.length = 0
      holder.replace({ ...holder.summary, documentId: 'saved', isIndexComplete, headingCount: isIndexComplete ? 3 : 1 })
      for (let i = 0; i < 10; i++) await flush()
      expect(document.isIndexComplete.value).toBe(true)
      expect(asked).toEqual([])
      expect(document.headings.value).toBe(shown)
      expect(document.rowWeights.value?.length).toBe(100)
      expect(document.summary.value).toMatchObject({ documentId: 'saved', headingCount: 3 })
      // an edit not read yet when the save comes: the lists are read under the new id
      holder.noteContentChanged({ kind: 'blocks', version: 1, first: 4, oldLast: 4, newLast: 4 })
      holder.replace({ ...holder.summary, documentId: 'saved again', isIndexComplete: true })
      await flush()
      expect(asked).toEqual(['headings saved again', 'weights saved again'])
      await holder.release()
      scope.stop()
    })

  it("tells what another holder's edit did to a block's text: nothing, the change, or not known", async () => {
    const { api } = fakeApi(100)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('C:/changed.docx')
    const holder = await acquireSharedOpen(api, 'C:/changed.docx', 'holder')
    const told: unknown[] = []
    document.onSpliced((first, _oldLast, _newLast, _own, textChangeIn) => { told.push(textChangeIn!(first), textChangeIn!(first + 1)) })
    const textChanges = [{ offset: 0, length: 0, text: 'x' }]
    holder.noteContentChanged({ kind: 'blocks', version: 1, first: 4, oldLast: 4, newLast: 4, textChanges })
    holder.noteContentChanged({ kind: 'blocks', version: 2, first: 4, oldLast: 9, newLast: 9, changedBlocks: [5, 6] })
    holder.noteContentChanged({ kind: 'blocks', version: 3, first: 4, oldLast: 5, newLast: 5 })
    expect(told).toEqual([textChanges, textChanges, 'none', null, null, null])
    await holder.release()
    scope.stop()
  })

  for (const total of [1_000, 50_000])
    for (const isTypedHere of [true, false])
      it(`a letter that changes the numbers after it: the list's items shown are read again in one request, no other block, of ${total} (typed ${isTypedHere ? 'here' : 'in another view'})`, async () => {
        const { api: plain, calls, file } = fakeApi(total)
        // every third paragraph is an item of list 1
        const api: FastDocViewApi = { ...plain, blocks: async (id, first, count) => { const reply = await plain.blocks(id, first, count); return { ...reply, blocks: reply.blocks.map((one) => one.index % 3 === 0 ? { ...one, list: 1, levels: 1 } : one) } } }
        const scope = effectScope()
        const document = scope.run(() => useFastDocViewDocument({ api, isBlockHeld: (index) => isTypedHere && index === 4 }))!
        await document.open(`C:/numbers-${total}-${isTypedHere}.docx`)
        await document.ensureBlocks(0, 40)
        await vi.waitFor(() => expect(document.asksUnderWay()).toBe(0))
        const holder = await acquireSharedOpen(api, `C:/numbers-${total}-${isTypedHere}.docx`, 'holder')      // the notebook: it edits
        const heard: unknown[][] = []
        document.onBlocksChanged((first, oldLast, newLast, typedHere, refetchOnly, _changed, reach) => heard.push([first, oldLast, newLast, typedHere, refetchOnly, reach]))
        const origin = isTypedHere ? document.origin : undefined
        /** The blocks read when the rows ask for their window again. */
        const readBy = async (change: object) => {
          calls.length = 0
          heard.length = 0
          const version = document.refetchVersion.value
          holder.noteContentChanged({ kind: 'blocks', version: ++file.version, first: 4, oldLast: 4, newLast: 4, outlineKept: true, origin, ...change })
          const asksAgain = document.refetchVersion.value !== version
          if (asksAgain) await document.ensureBlocks(0, 40)
          await vi.waitFor(() => expect(document.asksUnderWay()).toBe(0))          // had at once by its old drawings: read behind them
          return { asksAgain, asked: calls.filter((call) => call.op === 'blocks' && (call.args[1] as number) < 40).map((call) => call.args.slice(1)) }
        }
        const numbers = (first: number, end: number, levels = 1) => ({ renumbered: [{ list: 1, levels, first, end }] })
        const own = isTypedHere ? [] : [[4, 1]]          // the typed block as the browser drew it, or read
        expect(await readBy({})).toEqual({ asksAgain: !isTypedHere, asked: own })
        expect(heard).toEqual([[4, 4, 4, isTypedHere, false, {}]])
        // items 6 to 39 are shown: one request, whatever the document's length
        const reach = numbers(5, total)
        expect(await readBy({ reach })).toEqual({ asksAgain: true, asked: isTypedHere ? [[6, 34]] : [[4, 36]] })
        expect(heard).toEqual([[4, 4, 4, isTypedHere, false, reach]])
        // the list ends at 10; a level no label shows; another list
        expect(await readBy({ reach: numbers(5, 10) })).toEqual({ asksAgain: true, asked: isTypedHere ? [[6, 4]] : [[4, 6]] })
        expect(await readBy({ reach: numbers(5, total, 2) })).toEqual({ asksAgain: !isTypedHere, asked: own })
        expect(await readBy({ reach: { renumbered: [{ list: 2, levels: 1, first: 5, end: total }] } })).toEqual({ asksAgain: !isTypedHere, asked: own })
        // a range of as many paragraphs, drawn here or not
        await readBy({ oldLast: 5, newLast: 5, reach: numbers(6, total) })
        expect(heard).toEqual([[4, 5, 5, false, false, numbers(6, total)]])
        await holder.release()
        scope.stop()
      })

  it('fetches only the missing blocks and stays within capacity', async () => {
    const { api, calls } = fakeApi(10_000)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api, cacheCapacity: 150 }))!
    await document.open('C:/a.docx')
    await document.ensureBlocks(0, 40)
    await document.ensureBlocks(20, 60)
    const blockCalls = calls.filter((call) => call.op === 'blocks').map((call) => call.args.slice(1))
    // each ask also reads 100 blocks ahead (FAST_DOC_VIEW_READ_AHEAD_BLOCKS): [20, 60) is cached, only [140, 160) of its read-ahead is new
    expect(blockCalls).toEqual([[0, 40], [40, 100], [140, 20]])
    expect(document.blockAt(30)?.html).toBe('<p>30</p>')
    await document.ensureBlocks(5000, 5250)
    expect(document.cachedBlockCount()).toBeLessThanOrEqual(250)
    await document.ensureBlocks(9000, 9040)
    expect(document.cachedBlockCount()).toBeLessThanOrEqual(150)
    expect(document.blockAt(9010)).toBeDefined()
    expect(document.blockAt(0)).toBeUndefined()
    scope.stop()
  })

  it('splits a long span into bounded requests', async () => {
    const { api, calls } = fakeApi(1000)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')
    await document.ensureBlocks(0, 250)
    expect(calls.filter((call) => call.op === 'blocks').map((call) => call.args[2])).toEqual([100, 100, 50, 100])   // the last 100 = the read-ahead past the ask
    scope.stop()
  })

  it('builds the index in the background: the count only grows, then the outline reloads', async () => {
    const { api, calls } = fakeApi(30)
    const originalOpen = api.open
    api.open = async (path) => ({ ...(await originalOpen(path)), blockCount: 10, knownBlockCount: 10, isIndexComplete: false })
    let known = 10
    api.scan = async (documentId, blocks) => {
      calls.push({ op: 'scan', args: [documentId, blocks] })
      known = Math.min(30, known + 10)
      return { knownBlockCount: known, isIndexComplete: known === 30, footnoteCount: known, endnoteCount: 0 }
    }
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')
    expect(document.blockCount.value).toBeLessThan(30)
    for (let attempt = 0; attempt < 20 && !document.isIndexComplete.value; attempt++) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.isIndexComplete.value).toBe(true)
    expect(document.blockCount.value).toBe(30)
    expect(calls.filter((call) => call.op === 'scan').length).toBe(2)
    expect(document.summary.value?.footnoteCount).toBe(30)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.rowWeights.value?.length).toBe(30)
    scope.stop()
  })

  it('a restored position is known before the document shows', async () => {
    const { api } = fakeApi(30)
    const originalOpen = api.open
    api.open = async (path) => ({ ...(await originalOpen(path)), blockCount: 5, knownBlockCount: 5, isIndexComplete: false })
    let known = 5
    api.scan = async () => {
      known = Math.min(30, known + 5)
      return { knownBlockCount: known, isIndexComplete: known === 30, footnoteCount: 0, endnoteCount: 0 }
    }
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x', { reachIndex: 12 })
    expect(document.blockCount.value).toBeGreaterThan(12)
    scope.stop()
  })

  it('reopens on a source-changed error and retries', async () => {
    const { api, calls, failSourceChanged } = fakeApi(100)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')
    const versionBefore = document.contentVersion.value
    failSourceChanged()
    await document.ensureBlocks(0, 10)
    expect(calls.filter((call) => call.op === 'open').length).toBe(2)
    expect(document.summary.value?.documentId).toBe('doc2')
    expect(document.contentVersion.value).toBe(versionBefore + 1)
    expect(document.blockAt(3)).toBeDefined()
    scope.stop()
  })

  it('a failed block fetch is reported to the reader, and a retry asks again', async () => {
    const { api } = fakeApi(100)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')
    const realBlocks = api.blocks
    api.blocks = async () => { throw new Error('service down') }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(document.ensureBlocks(0, 10)).rejects.toThrow('service down')
    consoleError.mockRestore()
    expect(document.readError.value).toBeInstanceOf(Error)
    expect(document.error.value).toBeNull()
    api.blocks = realBlocks
    const refetchBefore = document.refetchVersion.value
    await document.retryRead()
    expect(document.readError.value).toBeNull()
    expect(document.refetchVersion.value).toBe(refetchBefore + 1)
    await document.ensureBlocks(0, 10)
    expect(document.blockAt(3)).toBeDefined()
    scope.stop()
  })

  it('a failed reopen (file deleted mid-read) is reported, and the retry opens the file again', async () => {
    const { api, calls, failSourceChanged } = fakeApi(100)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')
    const realOpen = api.open
    api.open = async () => { throw new Error('service error: FastDocViewOpenFailed:not-found: file not found') }
    failSourceChanged()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(document.ensureBlocks(0, 10)).rejects.toThrow('not-found')
    consoleError.mockRestore()
    expect(String(document.readError.value)).toContain('FastDocViewOpenFailed:not-found')
    // still missing: the retry fails again and keeps the banner
    await document.retryRead()
    expect(document.readError.value).not.toBeNull()
    api.open = realOpen
    const opensBefore = calls.filter((call) => call.op === 'open').length
    await document.retryRead()
    expect(document.readError.value).toBeNull()
    expect(calls.filter((call) => call.op === 'open').length).toBe(opensBefore + 1)
    await document.ensureBlocks(0, 10)
    expect(document.blockAt(3)).toBeDefined()
    scope.stop()
  })

  it('a fetch that lost its document is never shown as an error', async () => {
    const { api } = fakeApi(100)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')
    let release!: () => void
    const realBlocks = api.blocks
    api.blocks = async (...args) => { await new Promise<void>((resolve) => (release = resolve)); return realBlocks(...args) }
    const pending = document.ensureBlocks(0, 10)
    await flush()
    api.blocks = realBlocks
    const reopened = document.open('y')
    release()
    await expect(pending).rejects.toThrow()
    await reopened
    expect(document.readError.value).toBeNull()
    scope.stop()
  })

  it('a failing scan is retried with backoff, then reported - never a silent stall', async () => {
    vi.useFakeTimers()
    try {
      const { api } = fakeApi(100)
      api.open = async () => ({
        documentId: 'doc1', blockCount: 10, knownBlockCount: 10, isIndexComplete: false,
        isRightToLeft: true, stylesheet: '', headingCount: 0, footnoteCount: 0, endnoteCount: 0, version: 0,
      })
      let scans = 0
      let failuresLeft = 2
      api.scan = async () => {
        scans++
        if (failuresLeft > 0) { failuresLeft--; throw new Error('transient') }
        return { knownBlockCount: 100, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0 }
      }
      const scope = effectScope()
      const document = scope.run(() => useFastDocViewDocument({ api }))!
      await document.open('x')
      await vi.runAllTimersAsync()
      expect(scans).toBe(3)
      expect(document.blockCount.value).toBe(100)
      expect(document.indexBuildFailed.value).toBe(false)

      failuresLeft = Infinity
      scans = 0
      await document.open('y')
      await vi.runAllTimersAsync()
      expect(scans).toBe(FAST_DOC_VIEW_SCAN_RETRY_DELAYS_MS.length + 1)
      expect(document.indexBuildFailed.value).toBe(true)
      expect(document.blockCount.value).toBe(10)
      scope.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('the index scan waits while a block fetch is pending', async () => {
    const { api, calls } = fakeApi(100)
    api.open = async () => ({
      documentId: 'doc1', blockCount: 50, knownBlockCount: 50, isIndexComplete: false,
      isRightToLeft: true, stylesheet: '', headingCount: 0, footnoteCount: 0, endnoteCount: 0, version: 0,
    })
    let releaseBlocks: () => void = () => {}
    const blocksGate = new Promise<void>((resolve) => (releaseBlocks = resolve))
    let releaseFirstScan: () => void = () => {}
    const firstScanGate = new Promise<void>((resolve) => (releaseFirstScan = resolve))
    const fetchBlocks = api.blocks
    api.blocks = async (...args) => { await blocksGate; return fetchBlocks(...args) }
    api.scan = async (documentId, blocks) => {
      calls.push({ op: 'scan', args: [documentId, blocks] })
      const first = calls.filter((call) => call.op === 'scan').length === 1
      if (first) await firstScanGate
      return { knownBlockCount: first ? 60 : 100, isIndexComplete: !first, footnoteCount: 0, endnoteCount: 0 }
    }
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')                      // the first scan call is now in flight
    const fetching = document.ensureBlocks(0, 10) // a block fetch starts meanwhile
    releaseFirstScan()
    await flush()
    await flush()
    expect(calls.filter((call) => call.op === 'scan').length).toBe(1)
    expect(document.blockCount.value).toBe(60)
    releaseBlocks()
    await fetching
    await flush()
    expect(calls.filter((call) => call.op === 'scan').length).toBe(2)
    expect(document.blockCount.value).toBe(100)
    scope.stop()
  })

  it('reports no top / bottom margin when the document does not say', async () => {
    const { api } = fakeApi(100)
    const unknownMargins = [{ firstBlockIndex: 0, textWidthTwips: 9360, topMarginTwips: -1, bottomMarginTwips: -1 }]
    const open = api.open
    api.open = async (path) => ({ ...(await open(path)), sections: unknownMargins })
    api.sections = async () => unknownMargins
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')
    await flush()
    expect([document.topMarginTwips.value, document.bottomMarginTwips.value]).toEqual([undefined, undefined])
    scope.stop()
  })

  it('builds landmark tiers, weights and notes, and closes on dispose', async () => {
    const { api, calls } = fakeApi(100)
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api }))!
    await document.open('x')
    await flush()
    expect(document.landmarkTiers.value).toEqual([[0, 20], [50]])
    expect(document.rowWeights.value?.length).toBe(100)
    expect([document.textWidthTwipsAt(0), document.textWidthTwipsAt(49), document.textWidthTwipsAt(50), document.textWidthTwipsAt(99)]).toEqual([9360, 9360, 13680, 13680])
    // the top margin comes from the first section, the bottom one from the last
    expect([document.topMarginTwips.value, document.bottomMarginTwips.value]).toEqual([1440, 2160])
    scope.stop()
    await flush()
    expect(calls.some((call) => call.op === 'close' && call.args[0] === 'doc1')).toBe(true)
  })
})

describe('useFastDocViewNotes', () => {
  it('windows over every note and finds the note of a reference by its block', async () => {
    const { api, calls } = fakeApi(100)
    const scope = effectScope()
    const { document, notes } = scope.run(() => {
      const document = useFastDocViewDocument({ api })
      return { document, notes: useFastDocViewNotes({ api, summary: document.summary }) }
    })!
    await document.open('x')
    await flush()
    expect(notes.noteCount.value).toBe(1)
    expect(notes.firstNoteAtOrAfter(0)).toBe(0)
    expect(notes.firstNoteAtOrAfter(6)).toBe(1)
    await notes.ensureNotes(0, 50)
    expect(calls.filter((call) => call.op === 'notes').map((call) => call.args.slice(1))).toEqual([[0, 1]])
    expect(notes.noteAt(0)).toMatchObject({ label: '1', index: 0, blockIndex: 5 })
    expect(await notes.findNote(5, 0, (note) => note.label === '1')).toBe(0)
    expect(await notes.findNote(4, 0, () => true)).toBeNull()
    scope.stop()
  })

  it('a reference clicked before the note list caught up waits for its note (first open)', async () => {
    let noteList = new Int32Array(0)
    const api = {
      noteBlocks: async () => noteList,
      notes: async (_id: string, start: number, count: number) =>
        [{ kind: 'footnote', number: 1, label: '1', html: '<p>n</p>' }].slice(start, start + count),
    } as unknown as Parameters<typeof useFastDocViewNotes>[0]['api']
    const summary = shallowRef<FastDocViewSummary | null>({ documentId: 'd', footnoteCount: 0, endnoteCount: 0, isIndexComplete: false } as FastDocViewSummary)
    const scope = effectScope()
    const notes = scope.run(() => useFastDocViewNotes({ api, summary }))!
    await flush()
    const found = notes.findNote(5, 0, (note) => note.label === '1')   // block 5's text is shown, its note not yet listed
    await flush()
    noteList = Int32Array.from([5])
    summary.value = { ...summary.value!, footnoteCount: 1, isIndexComplete: true }
    expect(await found).toBe(0)
    scope.stop()
  })
})

describe('a landing while another reader reads far away', () => {
  it('keeps the rows a landing asked for until they are mounted (Pages still laying out: the rows were blank for good)', async () => {
    vi.useFakeTimers()
    const total = 50_000
    const { api } = fakeApi(total)
    api.blocks = async (_documentId, first, count) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return { version: 0, blockCount: 50_000, blocks: Array.from({ length: count }, (_, i) => block(first + i)) }
    }
    let mounted: [number, number] = [0, 0]
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api, retainedRanges: () => [mounted] }))!
    await document.open('/a.docx')
    // the Pages view's layout has filled the cache around the reader and goes on reading, far on
    const filled = document.readBlocks(24_966, 790)
    await vi.advanceTimersByTimeAsync(20)
    await filled
    let reads = 0
    const layout = (async () => { for (; reads < 20; reads++) await document.readBlocks(26_000 + reads * 300, 300) })()
    // the continuous view opens at block 24966: its first row, then its first window (12 rows above, 36 from it on)
    const landing = (async () => {
      await document.ensureBlocks(24_966, 24_967)
      await document.ensureBlocks(24_954, 25_002)
      mounted = [24_954, 25_002]
    })()
    await vi.advanceTimersByTimeAsync(200)
    await Promise.all([landing, layout])
    const blank = []
    for (let index = 24_954; index < 25_002; index++) if (!document.blockAt(index)) blank.push(index)
    expect(blank).toEqual([])
    expect(document.cachedBlockCount()).toBeLessThanOrEqual(1200)
    scope.stop()
    vi.useRealTimers()
  })

  it('lets go of asks that failed, and one never answered keeps no more than its own rows and a few beside it', async () => {
    vi.useFakeTimers()
    const { api } = fakeApi(50_000)
    let answer: 'blocks' | 'fails' | 'never' = 'blocks'
    api.blocks = async (_documentId, first, count) => {
      const how = answer
      if (how === 'never') return new Promise(() => {})
      await new Promise((resolve) => setTimeout(resolve, 5))
      if (how === 'fails') throw new Error('transient')
      return { version: 0, blockCount: 50_000, blocks: Array.from({ length: count }, (_, i) => block(first + i)) }
    }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const scope = effectScope()
    const document = scope.run(() => useFastDocViewDocument({ api, cacheCapacity: 300 }))!
    await document.open('/a.docx')
    const run = async (work: Promise<unknown>) => { await Promise.all([work.catch(() => {}), vi.advanceTimersByTimeAsync(50)]) }
    // rows had, then an ask beside them that fails: once over, a far read may trim them
    await run(document.ensureBlocks(1000, 1040))
    answer = 'fails'
    await run(document.ensureBlocks(1140, 1180))
    answer = 'blocks'
    await run(document.readBlocks(20_000, 300))
    expect(document.blockAt(1000)).toBeUndefined()
    // an ask never answered, then a long scroll elsewhere
    answer = 'never'
    void document.ensureBlocks(5000, 5040)
    await vi.advanceTimersByTimeAsync(50)
    answer = 'blocks'
    for (let at = 30_000; at < 34_000; at += 40) await run(document.ensureBlocks(at, at + 40))
    expect(document.cachedBlockCount()).toBeLessThanOrEqual(300 + 5 * 40)
    expect(document.blockAt(33_990)).toBeDefined()
    scope.stop()
    vi.mocked(console.error).mockRestore()
    vi.useRealTimers()
  })
})

describe('decodeFastDocViewWeights', () => {
  it('reads little-endian Int32 values', () => {
    expect([...decodeFastDocViewWeights(new Uint8Array([1, 0, 0, 0, 0, 1, 0, 0]))]).toEqual([1, 256])
  })
})

describe('FastDocViewBlockCache stale blocks', () => {
  it('keeps a stale block readable until its new copy is stored, and asks for it again', () => {
    const cache = new FastDocViewBlockCache<{ index: number; provisional?: boolean; html: string }>(10)
    cache.store([{ index: 0, html: 'a' }, { index: 1, html: 'old', provisional: true }, { index: 2, html: 'c' }], [0, 3])
    expect(cache.markStaleWhere((block) => block.provisional === true)).toBe(1)
    expect(cache.markStaleWhere((block) => block.provisional === true)).toBe(0)
    expect(cache.get(1)?.html).toBe('old')
    expect(cache.missingSpans(0, 3)).toEqual([[1, 2]])
    cache.store([{ index: 1, html: 'new' }], [1, 2])
    expect(cache.get(1)?.html).toBe('new')
    expect(cache.missingSpans(0, 3)).toEqual([])
  })
})
