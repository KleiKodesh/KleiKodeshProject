// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope, watch } from 'vue'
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

  it('typing in a paragraph that is no heading asks for no headings and no lengths; an Enter and typing in a heading do', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { api, opened } = fakeApi()
    const headings = vi.fn(async () => []), weights = vi.fn(async () => new Int32Array(10))
    const fullApi = {
      ...api, headings, weights,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) },
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    onTestFinished(() => scope.stop())
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    await vi.advanceTimersByTimeAsync(1000)
    const asked = () => [headings.mock.calls.length, weights.mock.calls.length]
    const [first] = asked()
    const letter = (outlineKept: boolean) => editor.noteContentChanged({ kind: 'blocks', first: 3, oldLast: 3, newLast: 3, outlineKept })
    letter(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked()).toEqual([first, first])
    expect(view.rowWeights.value).toHaveLength(10)
    letter(false)                                       // a heading's letter
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked()).toEqual([first! + 1, first! + 1])
    // an Enter's request is due: typing right after it still puts it off until the keys stop
    editor.noteContentChanged({ kind: 'blocks', first: 3, oldLast: 3, newLast: 4 })
    await vi.advanceTimersByTimeAsync(300)
    letter(true)
    await vi.advanceTimersByTimeAsync(300)
    expect(asked()).toEqual([first! + 1, first! + 1])
    await vi.advanceTimersByTimeAsync(300)
    expect(asked()).toEqual([first! + 2, first! + 2])
    // a read that failed is asked again by itself, and that is all
    headings.mockRejectedValueOnce(new Error('the service did not answer'))
    editor.noteContentChanged({ kind: 'blocks', first: 3, oldLast: 3, newLast: 4 })
    await vi.advanceTimersByTimeAsync(1000)
    letter(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(asked()).toEqual([first! + 4, first! + 4])
  })

  it('a letter, then its autosave: no headings and no lengths asked; a heading\'s letter, saved before it was read again: asked', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { api } = fakeApi()
    const headings = vi.fn(async () => []), weights = vi.fn(async () => new Int32Array(10))
    const fullApi = { ...api, headings, weights, open: async () => summaryOf('doc-1', { isIndexComplete: true }) } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    onTestFinished(() => scope.stop())
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    await vi.advanceTimersByTimeAsync(1000)
    const typedAndSaved = async (outlineKept: boolean, id: string) => {
      headings.mockClear()
      weights.mockClear()
      editor.noteContentChanged({ kind: 'blocks', first: 3, oldLast: 3, newLast: 3, outlineKept })
      editor.replace(summaryOf(id, { isIndexComplete: true }))
      await vi.advanceTimersByTimeAsync(0)
      return [headings.mock.calls.length, weights.mock.calls.length]
    }
    expect(await typedAndSaved(true, 'saved-1')).toEqual([0, 0])
    expect(await typedAndSaved(false, 'saved-2')).toEqual([1, 1])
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

  it('Enter held while the service answers slowly: one fetch of the window at a time, and in the end the window as the file has it', async () => {
    const { api, opened } = fakeApi()
    let asked = 0, running = 0, most = 0, edits = 0
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true, blockCount: 1000, knownBlockCount: 1000 }) },
      headings: async () => [],
      weights: async () => new Int32Array(1000),
      blocks: async (_id: string, first: number, count: number) => {
        asked++
        most = Math.max(most, ++running)
        const drawn = Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `${edits} ${first + i}`, notes: [] }))
        await new Promise((resolve) => setTimeout(resolve, 12))
        running--
        return drawn
      },
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    await view.ensureBlocks(0, 87)
    await new Promise((resolve) => setTimeout(resolve, 40))
    // the scroller: its window asked for again whenever it is told
    const asks: Promise<unknown>[] = []
    let failed = 0
    const stop = watch(view.refetchVersion, () => { asks.push(view.ensureBlocks(0, 87).catch(() => { failed++ })) })
    asked = most = 0
    for (let press = 0; press < 60; press++) {
      view.drawLocally(press, press, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
      await new Promise((resolve) => setTimeout(resolve, 3))
      edits++
      editor.noteContentChanged({ kind: 'blocks', first: press, oldLast: press, newLast: press + 1, origin: view.origin })
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    for (let seen = -1; seen !== asks.length;) { seen = asks.length; await Promise.all(asks) }
    console.log(`60 Enters: ${asks.length} asks of the scroller, ${asked} fetches, at most ${most} at a time`)
    expect(asked).toBeLessThan(60)
    expect(most).toBeLessThanOrEqual(2)          // the window's, and one read ahead of it
    expect(failed).toBe(0)
    expect(view.blockAt(0)?.html).toBe('60 0')
    expect(view.blockAt(86)?.html).toBe('60 86')
    stop()
    scope.stop()
    await editor.release()
  })

  /** A view of 1000 blocks whose fetches the test answers itself: `answers[k](error?)`, `asked[k]` = [first, count]. */
  async function heldView() {
    const { api, opened } = fakeApi()
    const asked: [number, number][] = [], answers: ((error?: Error) => void)[] = []
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true, blockCount: 1000, knownBlockCount: 1000 }) },
      headings: async () => [],
      weights: async () => new Int32Array(1000),
      blocks: (_id: string, first: number, count: number) => new Promise((resolve, reject) => {
        const turn = asked.push([first, count])
        answers.push((error) => error ? reject(error) : resolve(Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `ask ${turn}: ${first + i}`, notes: [] }))))
      }),
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    const turn = () => new Promise((resolve) => setTimeout(resolve, 2))
    const of = (first: number) => asked.filter((one) => one[0] === first).length
    const done = async () => { scope.stop(); await editor.release() }
    return { view, editor, opened, asked, answers, turn, of, done }
  }

  it('another place asked for while an old fetch runs is asked for at once; the same place once that fetch is back', async () => {
    const { view, editor, asked, answers, turn, done } = await heldView()
    const here = view.ensureBlocks(0, 80)
    await turn()
    expect(asked).toEqual([[0, 80]])
    editor.noteContentChanged({ kind: 'blocks', first: 3, oldLast: 3, newLast: 3 })          // an edit in another window: the fetch under way is old
    const again = view.ensureBlocks(0, 80), there = view.ensureBlocks(500, 580)
    await turn()
    expect(asked).toEqual([[0, 80], [500, 80]])
    answers[1]!()
    await there
    expect(view.blockAt(510)?.html).toBe('ask 2: 510')
    answers[0]!()
    await turn()
    expect(asked.filter(([first]) => first === 0)).toEqual([[0, 80], [0, 80]])          // both asks share one new fetch
    expect(view.blockAt(3)).toBeUndefined()
    for (const answer of answers) answer()
    await Promise.all([here, again])
    expect(view.blockAt(3)?.html).toMatch(/^ask [3-5]: 3$/)
    await done()
  })

  it('a fetch that fails is told and not asked again by itself; the next ask fetches', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => said.mockRestore())
    const { view, asked, answers, turn, done } = await heldView()
    const first = view.ensureBlocks(0, 80)
    await turn()
    answers[0]!(new Error('the disk'))
    await expect(first).rejects.toThrow('the disk')
    expect(view.readError.value).not.toBeNull()
    await turn()
    expect(asked).toHaveLength(1)
    const before = view.refetchVersion.value
    await view.retryRead()
    expect(view.refetchVersion.value).toBe(before + 1)          // the scroller is told once
    const second = view.ensureBlocks(0, 80)
    await turn()
    answers[1]!()
    await second
    expect(view.readError.value).toBeNull()
    expect(view.blockAt(0)?.html).toBe('ask 2: 0')
    await done()
  })

  it('an Enter the service refused, asks waiting for it: they go on once it is drawn back from the file', async () => {
    const { view, asked, answers, turn, done } = await heldView()
    view.drawLocally(4, 4, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
    const waiting = view.ensureBlocks(0, 20)
    await turn()
    expect(asked).toEqual([])
    view.redrawFromFile()
    await turn()
    expect(asked).toEqual([[0, 20]])
    answers[0]!()
    await waiting
    expect(view.blockAt(5)?.html).toBe('ask 1: 5')
    await done()
  })

  it('the file changed on disk under an ask: opened again once, and the blocks come from the new copy', async () => {
    const { view, opened, answers, turn, done } = await heldView()
    const ask = view.ensureBlocks(0, 80), beside = view.ensureBlocks(20, 60)
    await turn()
    answers[0]!(new Error(`service error: ${FAST_DOC_VIEW_SOURCE_CHANGED}`))
    for (let i = 0; i < 6; i++) { await turn(); answers.slice(1).forEach((answer) => answer()) }
    await Promise.all([ask, beside])
    expect(opened).toHaveLength(2)
    expect(view.blockAt(30)?.html).toMatch(/: 30$/)
    await done()
  })

  it('blocks asked for while an Enter is not in the file yet: had once it is, not refused (a jump then)', async () => {
    const { api, opened } = fakeApi()
    const fullApi = {
      ...api,
      open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true, blockCount: 1000, knownBlockCount: 1000 }) },
      headings: async () => [],
      weights: async () => new Int32Array(1000),
      blocks: async (_id: string, first: number, count: number) => Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `b ${first + i}`, notes: [] })),
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(fullApi, 'C:/x.docx', 'editor')
    await view.ensureBlocks(0, 20)
    view.drawLocally(4, 4, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
    const jump = view.ensureBlocks(500, 520)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(view.blockAt(510)).toBeUndefined()
    editor.noteContentChanged({ kind: 'blocks', first: 4, oldLast: 4, newLast: 5, origin: view.origin })
    await jump
    expect(view.blockAt(510)?.html).toBe('b 510')
    // closed while such an ask waits: it ends
    view.drawLocally(4, 4, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
    const waiting = view.ensureBlocks(700, 720)
    scope.stop()
    await expect(waiting).rejects.toThrow()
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

  it('an outline that failed to the end is tried as often again in the next document', async () => {
    vi.useFakeTimers()
    try {
      const { api, opened } = fakeApi()
      let asked = 0
      const fullApi = {
        ...api,
        open: async (path: string) => { opened.push(path); return summaryOf(`doc-${opened.length}`, { isIndexComplete: true }) },
        headings: async () => { asked++; throw new Error('not now') },
        weights: async () => new Int32Array(10),
      } as unknown as FastDocViewApi
      const scope = effectScope()
      const view = scope.run(() => useFastDocViewDocument({ api: fullApi }))!
      await view.open('C:/x.docx')
      await vi.runAllTimersAsync()
      const tries = asked
      expect(tries).toBeGreaterThan(1)
      await view.open('C:/y.docx')
      await vi.runAllTimersAsync()
      expect(asked).toBe(tries * 2)
      scope.stop()
    } finally {
      vi.useRealTimers()
    }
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
