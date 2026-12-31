// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, watch } from 'vue'
import { FAST_DOC_VIEW_SOURCE_CHANGED, type FastDocViewApi, type FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { acquireSharedOpen, type FastDocViewContentChange, type SharedOpenHandle } from './fastDocViewSharedOpens'
import { useFastDocViewDocument } from './useFastDocViewDocument'
import { moveNotes } from './fastDocViewEditReach'
import { useVirtualizedTextSelection } from '@/composables/useVirtualizedTextSelection'
import type { PagedEditReach } from '@fast-doc-view-paged'

/**
 * How many times the page asks the service for blocks while they are edited: one fetch of a place runs at a time, what an edit
 * overtook is asked for again once it is back, and only that (VS Code documentSemanticTokens.ts _fetchDocumentSemanticTokensNow).
 */

/** The service: a file of paragraphs behind a lock, one call at a time in the order asked, each `ms.blocks` / `ms.edit` long; `ms.reply`: how long blocks are on their way back, edits made and told meanwhile. */
function fileOf(paragraphs: number, ms: { blocks: number; edit: number; reply?: number }, isItem: (text: string) => boolean = () => false) {
  const texts = Array.from({ length: paragraphs }, (_, i) => `p${i}`)
  const asked: { id: string; first: number; count: number }[] = []
  /** Block `index` as drawn: an item of the one list (`isItem`) with its number in it. */
  const drawn = (index: number) => isItem(texts[index]!) ? `${texts.slice(0, index + 1).filter(isItem).length}. ${texts[index]}` : texts[index]!
  const blockOf = (index: number) => ({ index, kind: 'paragraph', html: drawn(index), notes: [], ...(isItem(texts[index]!) ? { list: 1, levels: 1 } : {}) })
  let running = 0, most = 0, opens = 0, version = 0
  let lock: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(wait: number, run: () => T): Promise<T> => {
    const turn = lock.then(() => new Promise<T>((resolve) => setTimeout(() => resolve(run()), wait)))
    lock = turn
    return turn
  }
  const summary = (): FastDocViewSummary => ({
    documentId: `doc-${++opens}`, blockCount: texts.length, knownBlockCount: texts.length, isIndexComplete: true, isRightToLeft: true, stylesheet: '',
    headingCount: 0, footnoteCount: 0, endnoteCount: 0, version,
  } as FastDocViewSummary)
  const api = {
    open: async () => summary(),
    close: async () => {},
    scan: async () => ({ knownBlockCount: texts.length, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0 }),
    headings: async () => [],
    weights: async () => new Int32Array(texts.length),
    blocks: async (id: string, first: number, count: number) => {
      asked.push({ id, first, count })
      most = Math.max(most, ++running)
      const reply = await inTurn(ms.blocks, () => id !== `doc-${opens}` ? null : { version, blockCount: texts.length, blocks: texts.slice(first, first + count).map((_, i) => blockOf(first + i)) })
      if (ms.reply) await new Promise((resolve) => setTimeout(resolve, ms.reply))
      running--
      if (!reply) throw new Error(`[${FAST_DOC_VIEW_SOURCE_CHANGED}] no such document`)          // a save gave it a new id
      return reply
    },
  } as unknown as FastDocViewApi
  /** An edit made and answered: the version it gave the file. A save (`isSave`) changes nothing. */
  const edit = (run: () => void, isSave = false) => inTurn(ms.edit, () => { run(); return isSave ? version : ++version })
  return { api, texts, drawn, asked, summary, most: () => most, edit, forget: () => { asked.length = 0; most = 0 } }
}

/** The owner's edit queue (useNotebookDocument `enqueue`): edits, saves and the reads among them, one at a time. */
let queue: Promise<unknown> = Promise.resolve()
const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work, work)
  queue = run.catch(() => {})
  return run
}
/** useNotebookDocument `settled`: the edits queued by now are made and told. */
const settledEdits = () => enqueue(async () => {})

/** A view of the file with a scroller's window: asked for again whenever the view says so (WindowedScroller refreshRows). */
async function viewOf(api: FastDocViewApi, window: { start: number; end: number }, isBlockHeld?: (index: number) => boolean) {
  const scope = effectScope()
  const view = scope.run(() => useFastDocViewDocument({ api, retainedRanges: () => [[window.start, window.end]], isBlockHeld }))!
  await view.open('C:/x.docx')
  const asks: Promise<unknown>[] = []
  let failed = 0
  const ask = () => { asks.push(view.ensureBlocks(window.start, window.end).catch(() => { failed++ })) }
  scope.run(() => watch(() => view.contentVersion.value + view.refetchVersion.value, ask))
  ask()
  const settled = async () => {
    for (let step = 0; view.asksUnderWay() > 0; step++) {
      if (step > 20_000) throw new Error('asks go on')
      await vi.advanceTimersByTimeAsync(1)
    }
    await Promise.all(asks)
  }
  return { view, scope, ask, failed: () => failed, settled }
}

/** Lets fake time pass until `done` settles. */
async function until<T>(done: Promise<T>): Promise<T> {
  let isDone = false
  void done.then(() => { isDone = true }, () => { isDone = true })
  for (let step = 0; !isDone; step++) {
    if (step > 20_000) throw new Error('never settled')
    await vi.advanceTimersByTimeAsync(1)
  }
  return done
}

const shown = (view: { blockAt(index: number): { html: string } | undefined }, start: number, end: number) =>
  Array.from({ length: end - start }, (_, i) => view.blockAt(start + i)?.html)

describe('one fetch of a place at a time', () => {
  beforeEach(() => { vi.useFakeTimers(); queue = Promise.resolve() })
  afterEach(() => { vi.useRealTimers() })

  /** An edit that reaches everything after it (a counted field, a list to the end): what is asked for then is the most an edit can cause. */
  const ALL_AFTER = (first: number): PagedEditReach => ({ renumbersFrom: first })

  /** The editor's Enter in block `at`: drawn at once, sent after the edits before it, told when the service has made it. */
  function enter(file: ReturnType<typeof fileOf>, editor: SharedOpenHandle, view: ReturnType<typeof useFastDocViewDocument>, at: number, name: string, reach = ALL_AFTER(at)) {
    const text = view.blockAt(at)!.html
    view.drawLocally(at, at, [{ kind: 'paragraph', html: text }, { kind: 'paragraph', html: name }])
    return enqueue(async () => {
      const version = await file.edit(() => { file.texts.splice(at + 1, 0, name) })
      editor.noteContentChanged({ kind: 'blocks', version, first: at, oldLast: at, newLast: at + 1, origin: view.origin, madeBy: view.origin, reach })
    })
  }

  it('the notes are told of what their fields may read: an edit told elsewhere, a paragraph more, the whole content - not a letter', async () => {
    const file = fileOf(10, { blocks: 1, edit: 1 })
    const { view, scope, settled } = await viewOf(file.api, { start: 0, end: 5 })
    const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
    await settled()
    const heard: string[] = []
    view.onNotesChanged((kind) => heard.push(kind))
    const tell = (change: Partial<Extract<FastDocViewContentChange, { kind: 'blocks' }>>) => {
      heard.length = 0
      editor.noteContentChanged({ kind: 'blocks', version: 0, first: 2, oldLast: 2, newLast: 2, ...change })
      return [...heard]
    }
    expect(tell({})).toEqual([])
    expect(tell({ reach: { isReadElsewhere: true } })).toEqual(['fields'])
    expect(tell({ reach: { counted: { first: 4, end: 6 } } })).toEqual(['fields'])
    expect(tell({ newLast: 3 })).toEqual(['fields'])
    expect(tell({ reach: { isReadElsewhere: true }, notesChanged: 'text' })).toEqual(['text'])
    expect(tell({ reach: { isReadElsewhere: true }, notesChanged: true })).toEqual(['list'])
    heard.length = 0
    editor.noteContentChanged({ kind: 'all', version: 0, blockCount: 10 })
    expect(heard).toEqual(['fields'])
    await settled()
    scope.stop()
    editor.release()
  })

  for (const paragraphs of [1_000, 50_000]) for (const blocks of [12, 90])
    it(`Enter held, ${paragraphs} paragraphs, a fetch ${blocks} ms long: never more asks than presses, the last press in the file at once`, async () => {
      const file = fileOf(paragraphs, { blocks, edit: 3 })
      const { view, scope, failed, settled } = await viewOf(file.api, { start: 0, end: 87 })
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      editor.tellsChanges(settledEdits)
      await settled()
      await vi.advanceTimersByTimeAsync(500)
      file.forget()
      const edits: Promise<void>[] = []
      const presses = 60
      let waiting = 0
      for (let press = 0; press < presses; press++) {
        edits.push(enter(file, editor, view, press, `n${press}`))
        await vi.advanceTimersByTimeAsync(33)
        waiting = Math.max(waiting, view.asksUnderWay())
      }
      const released = Date.now()
      await until(Promise.all(edits))
      const inFile = Date.now() - released
      await settled()
      await vi.advanceTimersByTimeAsync(500)
      const window = file.asked.filter((one) => one.first < 87).length
      expect(window).toBeLessThanOrEqual(presses + 1)
      expect(file.asked.slice(window)).toEqual([{ id: 'doc-1', first: 87, count: 100 }])          // off screen once, after the last press
      expect(waiting).toBeLessThanOrEqual(3)          // one ask of the window, its fetch (and the one before it)
      expect(file.most()).toBe(1)
      expect(inFile).toBeLessThanOrEqual(3 * blocks)
      expect(failed()).toBe(0)
      expect(shown(view, 0, 87)).toEqual(file.texts.slice(0, 87))
      scope.stop()
      await editor.release()
    })

  type Edit = Exclude<FastDocViewContentChange, { kind: 'headers' }> extends infer Change ? Change extends unknown ? Omit<Change, 'version'> : never : never
  /**
   * A view whose fetches the test answers itself: `asked[k]` = [first, count], `answer(k, error?, version?)`: as read when asked, or at
   * `version` with `blockCount` blocks. `tell(edit)`: an edit made and told at once; `allTold()`: whoever edits has told all it will tell.
   */
  async function answeredByHand(isBlockHeld?: (index: number) => boolean, hostWindow?: () => Window) {
    const asked: [number, number][] = [], replies: ((error?: Error, version?: number, blockCount?: number) => void)[] = []
    let opens = 0, version = 0
    const api = {
      ...fileOf(1000, { blocks: 0, edit: 0 }).api,
      open: async () => ({ documentId: `doc-${++opens}`, blockCount: 1000, knownBlockCount: 1000, isIndexComplete: true, isRightToLeft: true, stylesheet: '', headingCount: 0, footnoteCount: 0, endnoteCount: 0, version }),
      blocks: (_id: string, first: number, count: number) => new Promise((resolve, reject) => {
        const turn = asked.push([first, count]), readAt = version
        replies.push((error, version = readAt, blockCount = 1000) => error ? reject(error) : resolve({ version, blockCount, blocks: Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `ask ${turn}: ${first + i}`, notes: [] })) }))
      }),
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api, isBlockHeld, hostWindow }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(api, 'C:/x.docx', 'editor')
    const turn = () => vi.advanceTimersByTimeAsync(1)
    let allTold = () => {}
    editor.tellsChanges(() => new Promise<void>((resolve) => { allTold = resolve }))
    const tell = (edit: Edit) => editor.noteContentChanged({ ...(edit.kind === 'blocks' && edit.newLast !== edit.oldLast ? { reach: ALL_AFTER(edit.first) } : {}), ...edit, version: ++version } as FastDocViewContentChange)
    return { view, editor, tell, allTold: () => allTold(), asked, opens: () => opens, answer: async (k: number, error?: Error, version?: number, blockCount?: number) => { replies[k]!(error, version, blockCount); await turn() }, turn, done: async () => { scope.stop(); await editor.release() } }
  }
  const SPLIT = [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }]
  const inPlace = (block: number): Edit => ({ kind: 'blocks', first: block, oldLast: block, newLast: block })

  it('the blocks an edit\'s reply brought drawn are shown and not asked for; those it did not bring are', async () => {
    const file = fileOf(300, { blocks: 3, edit: 3 })
    const { view, scope, settled } = await viewOf(file.api, { start: 100, end: 140 })
    await until(settled())
    const holder = await acquireSharedOpen(file.api, 'C:/x.docx', 'other')
    file.forget()
    const asksOf = (from: number, to: number) => file.asked.filter(({ first, count }) => first <= to && first + count > from)
    /** The view's ask after the change has begun (the watch runs with the next flush), and is over. */
    const shown = async () => { await vi.advanceTimersByTimeAsync(1); await until(settled()) }
    const drawnNow = (version: number, blocks: number[]) => ({ version, blockCount: file.texts.length, blocks: blocks.map((index) => ({ index, kind: 'paragraph', html: file.drawn(index), notes: [] })) })
    // a format of two paragraphs, both brought
    let version = await until(file.edit(() => { file.texts[110] = 'bold 110'; file.texts[111] = 'bold 111' }))
    holder.noteContentChanged({ kind: 'blocks', version, first: 110, oldLast: 111, newLast: 111, drawn: drawnNow(version, [110, 111]) })
    expect(view.blockAt(110)?.html).toBe('bold 110')
    await shown()
    expect(asksOf(110, 111)).toEqual([])
    // a paragraph more: the rows after it only move
    version = await until(file.edit(() => { file.texts.splice(111, 1, 'one', 'two') }))
    holder.noteContentChanged({ kind: 'blocks', version, first: 111, oldLast: 111, newLast: 112, drawn: drawnNow(version, [111, 112]) })
    await shown()
    expect([111, 112, 113].map((index) => view.blockAt(index)?.html)).toEqual(['one', 'two', 'p112'])
    expect(asksOf(111, 112)).toEqual([])
    // one of two brought: the other is asked for
    file.forget()
    version = await until(file.edit(() => { file.texts[120] = 'a'; file.texts[121] = 'b' }))
    holder.noteContentChanged({ kind: 'blocks', version, first: 120, oldLast: 121, newLast: 121, drawn: drawnNow(version, [120]) })
    await shown()
    expect([view.blockAt(120)?.html, view.blockAt(121)?.html]).toEqual(['a', 'b'])
    expect(asksOf(121, 121).length).toBe(1)
    scope.stop()
  })

  it('a jump while an old fetch runs is asked for at once; the place that fetch is of, once it is back', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const here = view.ensureBlocks(0, 80)
    await turn()
    tell({ kind: 'all', blockCount: 1000 })          // the fetch under way is old, all of it
    const again = view.ensureBlocks(0, 80), there = view.ensureBlocks(500, 580)
    await turn()
    expect(asked).toEqual([[0, 80], [500, 80]])
    await answer(1)
    await there
    expect(view.blockAt(510)?.html).toBe('ask 2: 510')
    await answer(0)
    expect(view.blockAt(3)).toBeUndefined()
    expect(asked.filter(([first]) => first === 0)).toEqual([[0, 80], [0, 80]])          // both asks share one new fetch
    await answer(asked.map(([first]) => first).lastIndexOf(0))
    await Promise.all([here, again])
    expect(shown(view, 0, 80).every((html) => html !== undefined)).toBe(true)
    await done()
  })

  it('a jump right after an Enter that is not in the file yet: read by the file\'s numbers, shown by the view\'s', async () => {
    const { view, asked, answer, turn, done } = await answeredByHand()
    view.drawLocally(4, 4, SPLIT)
    const jump = view.ensureBlocks(500, 580)
    await turn()
    expect(asked).toEqual([[499, 80], [399, 100], [579, 100]])          // the window, then the rows beside it, which the Enters bring in
    view.drawLocally(5, 5, SPLIT)          // the next press, while it is read: the rows are one further down now
    await answer(0)
    expect(view.blockAt(511)?.html).toBe('ask 1: 509')
    await answer(1)
    await jump
    expect(view.blockAt(500)?.html).toBe('ask 2: 498')
    expect(asked).toHaveLength(3)
    await done()
  })

  for (const isOwn of [true, false])
    it(`a reply that holds an edit not told yet waits for its notice, then is placed by it (${isOwn ? 'an Enter drawn here' : 'another holder\'s'})`, async () => {
      const { view, tell, asked, answer, turn, done } = await answeredByHand()
      if (isOwn) view.drawLocally(4, 4, SPLIT)
      const jump = view.ensureBlocks(500, 580)
      await turn()
      expect(asked[0]).toEqual([isOwn ? 499 : 500, 80])          // as the file numbered them before the edit
      await answer(0, undefined, 1)          // read with the edit in it: made in the service, its notice still on the way
      expect(view.blockAt(510)).toBeUndefined()
      tell({ kind: 'blocks', first: 4, oldLast: 4, newLast: 5, ...(isOwn ? { origin: view.origin } : {}) })
      await turn()
      expect(view.blockAt(510)?.html).toBe('ask 1: 510')          // the view and the file number alike now
      for (let k = 1; k < asked.length; k++) await answer(k)
      await jump
      expect(view.blockAt(579)?.html).toMatch(/: 579$/)
      await done()
    })

  it('a reply that holds an edit nobody tells: once its owner has told all it will tell, the reply tells it, to every view', async () => {
    const { view, editor, allTold, asked, answer, turn, done } = await answeredByHand()
    const ask = view.ensureBlocks(0, 80)
    await turn()
    await answer(0, undefined, 1, 990)
    expect(view.blockAt(0)).toBeUndefined()          // its notice may still come
    allTold()
    await turn()
    await ask
    expect(view.blockCount.value).toBe(990)
    expect(editor.summary).toMatchObject({ version: 1, blockCount: 990 })
    expect(shown(view, 0, 80)).toEqual(Array.from({ length: 80 }, (_, i) => `ask 1: ${i}`))
    expect(asked.filter(([first]) => first < 80)).toEqual([[0, 80]])
    await done()
  })

  it('a reply read before another holder\'s change that was told since: moved with it, what it changed asked for again', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const ask = view.ensureBlocks(100, 180)
    await turn()
    tell({ kind: 'blocks', first: 120, oldLast: 122, newLast: 120 })          // three paragraphs are one
    tell({ kind: 'blocks', first: 5, oldLast: 5, newLast: 6 })
    await answer(0)
    await turn()
    expect([100, 101, 120, 121, 122, 178, 179].map((index) => view.blockAt(index)?.html)).toEqual(
      [undefined, 'ask 1: 100', 'ask 1: 119', undefined, 'ask 1: 123', 'ask 1: 179', undefined])
    expect([101, 122].map((index) => view.isBlockFresh(index))).toEqual([false, false])          // drawn, and read again
    expect(asked.slice(1)).toEqual([[100, 80]])
    await answer(1)
    await ask
    expect(shown(view, 100, 180)).toEqual(Array.from({ length: 80 }, (_, i) => `ask 2: ${100 + i}`))
    await done()
  })

  it('another holder\'s Enters above rows drawn already, one of the rows being read: nothing asked beside it, then the rows in one request', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const first = view.ensureBlocks(100, 180)
    await turn()
    await answer(0)
    await first
    await answer(1)          // the rows beyond
    tell({ kind: 'blocks', first: 1, oldLast: 1, newLast: 2 })
    const reader = view.readBlocks(140, 1).catch(() => [])
    void view.ensureBlocks(101, 181)          // the scroller's window went with its rows
    await turn()
    const ofRows = () => asked.filter(([start]) => start > 100).slice(1)          // (the rows before the window are asked for beside it)
    expect(ofRows()).toEqual([[140, 1]])
    tell({ kind: 'blocks', first: 1, oldLast: 1, newLast: 2 })
    void view.ensureBlocks(102, 182)
    await turn()
    expect(ofRows()).toEqual([[140, 1]])
    await answer(asked.findIndex(([start]) => start === 140))
    expect(ofRows()).toEqual([[140, 1], [102, 80]])
    await reader
    await done()
  })

  it('a held Enter in another view, each reply read after the next one is in the file: the rows stay one request, however many Enters', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const first = view.ensureBlocks(900, 970)
    await turn()
    for (let k = 0; k < asked.length; k++) await answer(k)
    await first
    const before = asked.length, enters = 30
    let version = 0
    const enter = async () => {
      tell({ kind: 'blocks', first: version, oldLast: version, newLast: version + 1 })
      version++
      void view.ensureBlocks(900 + version, 970 + version)          // the scroller's window goes with its rows
      await turn()
    }
    await enter()
    const ofRows = () => asked.map(([start, count], k) => ({ start, count, k })).slice(before).filter(({ start }) => start >= 900)
    let answered = 0
    for (let press = 1; press < enters; press++) {
      // read by the service after the next Enter was made, which is told after them
      for (const { k } of ofRows().slice(answered)) { await answer(k, undefined, version + 1, 1000 + version + 1); answered++ }
      await enter()
    }
    expect(answered).toBeGreaterThan(enters / 2)          // rounds did run
    // one request for each Enter, of the window or of what it lacks: never pieces of it beside each other
    expect(ofRows().length).toBeLessThanOrEqual(enters + 1)
    await done()
  })

  it('a save while a fetch is out: the same blocks under a new id, no second ask for them', async () => {
    const { view, editor, asked, answer, turn, done } = await answeredByHand()
    const ask = view.ensureBlocks(0, 80)
    await turn()
    editor.replace({ ...editor.summary, documentId: 'saved' })
    await turn()
    await answer(0)
    await ask
    expect(shown(view, 0, 80)).toEqual(Array.from({ length: 80 }, (_, i) => `ask 1: ${i}`))
    expect(asked.filter(([first]) => first < 80)).toEqual([[0, 80]])
    await done()
  })

  it('a running ask given more rows while its fetch of the fewer is out: the rest is asked for too', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)
    tell({ kind: 'all', blockCount: 1000 })
    void view.ensureBlocks(0, 12)
    await turn()
    expect(asked.slice(2)).toEqual([[0, 12]])
    tell(inPlace(300))
    void view.ensureBlocks(0, 60)          // the scroller asks again, for more
    await answer(2)
    expect(asked.slice(3)).toEqual([[12, 48]])
    await answer(3)
    for (let index = 0; index < 60; index++) expect(`${index} ${view.isBlockFresh(index)}`).toBe(`${index} true`)
    await done()
  })

  it('the file shorter than the count says: its missing end asked for once, and again once the file changed or the reader tries again', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const file = fileOf(100, { blocks: 5, edit: 1 })
      const { blocks } = file.api
      let isDown = false
      file.api.blocks = (...asked) => isDown ? Promise.reject(new Error('the disk')) : blocks(...asked)
      const { view, scope, settled } = await viewOf(file.api, { start: 80, end: 100 })
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      editor.tellsChanges(settledEdits)
      const end = file.texts.splice(90)
      await settled()
      await vi.advanceTimersByTimeAsync(500)
      const endAsks = () => file.asked.filter((one) => one.first + one.count > 90).length
      expect(endAsks()).toBe(1)
      isDown = true
      await view.ensureBlocks(0, 10).catch(() => {})
      expect(view.readError.value).not.toBeNull()
      isDown = false
      await view.retryRead()
      await vi.advanceTimersByTimeAsync(1)
      await settled()
      expect(endAsks()).toBe(2)
      const version = await until(file.edit(() => { file.texts.push(...end) }))
      editor.noteContentChanged({ kind: 'all', version, blockCount: 100 })
      await vi.advanceTimersByTimeAsync(1)
      await settled()
      expect(shown(view, 80, 100)).toEqual(file.texts.slice(80))
      scope.stop()
      await editor.release()
    } finally { said.mockRestore() }
  })

  for (const isMoved of [false, true])
    it(`the index completes while the first window is read${isMoved ? ', the window moved meanwhile' : ''}: the blocks drawn without it are read again`, async () => {
      const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))
      let isComplete = false
      const file = fileOf(1000, { blocks: 0, edit: 0 }), asked: [number, number][] = []
      file.api.open = async () => ({ ...file.summary(), isIndexComplete: false })
      file.api.scan = async () => {
        await after(5, 0)
        isComplete = true
        return { knownBlockCount: 1000, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0 }
      }
      file.api.blocks = (_id, first, count) => {
        asked.push([first, count])
        const provisional = !isComplete
        return after(20, { version: 0, blockCount: 1000, blocks: Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `${provisional ? 'early' : 'final'} ${first + i}`, notes: [], provisional })) })
      }
      const window = { start: 0, end: 80 }
      const { view, scope, ask, settled } = await viewOf(file.api, window)
      await vi.advanceTimersByTimeAsync(10)
      expect(asked).toEqual([[0, 80]])
      expect(view.isIndexComplete.value).toBe(true)          // its reply still out
      if (isMoved) { window.start = 20; window.end = 100; ask() }
      await settled()
      expect(shown(view, window.start, window.end)).toEqual(Array.from({ length: 80 }, (_, i) => `final ${window.start + i}`))
      for (let index = window.start; index < window.end; index++) expect(`${index} ${view.isBlockFresh(index)}`).toBe(`${index} true`)
      expect(asked.filter(([first]) => first < 80).length).toBeLessThanOrEqual(isMoved ? 3 : 2)
      scope.stop()
    })

  it('the rows beyond the window are read on the clock of the window the view is in, and not at all once it is closed', async () => {
    const clock = { setTimeout: vi.fn((run: () => void, ms: number) => setTimeout(run, ms)), clearTimeout: vi.fn((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer)) }
    const { view, tell, asked, answer, turn, done } = await answeredByHand(undefined, () => clock as unknown as Window)
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)
    tell({ kind: 'all', blockCount: 1000 })
    void view.ensureBlocks(0, 80)
    await turn()
    await answer(2)
    expect(clock.setTimeout).toHaveBeenCalledTimes(1)
    const before = asked.length
    await done()
    expect(clock.clearTimeout).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    expect(asked).toHaveLength(before)
  })

  for (const blocks of [12, 90])
    it(`Backspace held at the beginning of 240 paragraphs, a fetch ${blocks} ms long: the rows that come in from beyond the window are never blank`, async () => {
      const file = fileOf(50_000, { blocks, edit: 3 })
      const window = { start: 1000, end: 1087 }
      const { view, scope, ask, failed, settled } = await viewOf(file.api, window)
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      editor.tellsChanges(settledEdits)
      await settled()
      await vi.advanceTimersByTimeAsync(500)
      file.forget()
      let mostBlank = 0, blankTime = 0, counted = 0
      const beyond: [number, number][] = []
      /** The asks since the last count that hold no row of the window (the file's numbers after it: those of the joins not in the file more). */
      const countBeyond = () => {
        const after = window.end + view.unacknowledgedDraws()
        for (const { first, count } of file.asked.slice(counted)) if (first + count <= window.start || first >= after) beyond.push([first, count])
        counted = file.asked.length
      }
      for (let press = 0; press < 240; press++) {
        const at = 1040 - press, joined = `j${press}`          // block `at` joins the one before it; the window follows the caret up
        view.drawLocally(at - 1, at, [{ kind: 'paragraph', html: joined }])
        void enqueue(async () => {
          const version = await file.edit(() => { file.texts.splice(at - 1, 2, joined) })
          editor.noteContentChanged({ kind: 'blocks', version, first: at - 1, oldLast: at, newLast: at - 1, origin: view.origin, madeBy: view.origin, reach: ALL_AFTER(at - 1) })
        })
        window.start = Math.min(window.start, at - 1)
        window.end = window.start + 87
        ask()
        await vi.advanceTimersByTimeAsync(33)
        const blank = shown(view, window.start, window.end).filter((html) => html === undefined).length
        mostBlank = Math.max(mostBlank, blank)
        if (blank > 0) blankTime += 33
        countBeyond()
      }
      expect(`${mostBlank} blank rows at most, for ${blankTime} ms`, `${file.asked.length} asks by the last press`).toBe('0 blank rows at most, for 0 ms')
      await until(queue)
      await settled()
      countBeyond()
      // The window once a press and once after the last. Beyond it: only the rows above have none drawn (those below come up with the
      // joins, as fast as the window), so one ask to begin with and one each half read-ahead (50 rows) the window moves up, by 200 rows
      // (the caret needs 40 presses to reach its top); and at rest one a side.
      const most = 1 + 200 / 50 + 2
      expect(beyond.length, JSON.stringify(beyond)).toBeLessThanOrEqual(most)
      expect(file.asked.length).toBeLessThanOrEqual(241 + most)
      expect(failed()).toBe(0)
      expect(shown(view, window.start, window.end)).toEqual(file.texts.slice(window.start, window.end))
      scope.stop()
      await editor.release()
    })

  it('an Enter while a fetch is out: the blocks before it are kept, the rest asked for once, by the new numbers', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const ask = view.ensureBlocks(0, 80)
    await turn()
    for (let press = 0; press < 5; press++) tell({ kind: 'blocks', first: 30 + press, oldLast: 30 + press, newLast: 31 + press })
    await turn()
    expect(asked).toEqual([[0, 80]])
    await answer(0)
    expect(view.blockAt(29)?.html).toBe('ask 1: 29')
    expect(view.blockAt(30)).toBeUndefined()
    expect(asked).toEqual([[0, 80], [30, 50]])          // five changes, one ask
    await answer(1)
    await ask
    expect(view.blockAt(30)?.html).toBe('ask 2: 30')
    await done()
  })

  it('a letter elsewhere while a fetch is out throws nothing away; in the fetched blocks, only its own block is asked for again', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const there = view.ensureBlocks(500, 580)
    await turn()
    for (let key = 0; key < 20; key++) tell(inPlace(3))
    await answer(0)
    await there
    expect(asked.filter(([first]) => first === 500)).toHaveLength(1)
    const here = view.ensureBlocks(0, 80)
    await turn()
    const at = asked.findIndex(([first]) => first === 0), before = asked.length
    for (let key = 0; key < 20; key++) tell(inPlace(3))
    await answer(at)
    expect(asked.slice(before)).toEqual([[3, 1]])
    await answer(before)
    await here
    await done()
  })

  it('a block the editor holds is not asked for again and again while its letters are typed', async () => {
    let held = -1
    const { view, tell, asked, answer, turn, done } = await answeredByHand((index) => index === held)
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)          // the read-ahead
    held = 3
    const before = asked.length
    const asks: Promise<void>[] = []
    for (let key = 0; key < 10; key++) {
      tell({ ...inPlace(3), origin: view.origin })
      asks.push(view.ensureBlocks(0, 80))
    }
    await turn()
    await Promise.all(asks)
    expect(asked.slice(before)).toEqual([])
    expect(view.blockAt(3)?.html).toBe('ask 1: 3')          // its drawing kept
    await done()
  })

  it('a fetch an edit overtook, asked again and failing: told once, not asked a third time; the next ask fetches', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { view, tell, asked, answer, turn, done } = await answeredByHand()
      const told = view.refetchVersion.value
      const first = view.ensureBlocks(0, 80).then(() => null, (error: unknown) => error)
      await turn()
      tell({ kind: 'blocks', first: 0, oldLast: 0, newLast: 1 })
      await answer(0)
      await answer(1, new Error('the disk'))
      expect(await first).toMatchObject({ message: 'the disk' })
      expect(view.readError.value).not.toBeNull()
      expect(asked).toEqual([[0, 80], [0, 80]])
      expect(view.refetchVersion.value).toBe(told + 1)          // the edit's own; the fetch thrown away tells nobody
      await view.retryRead()
      const second = view.ensureBlocks(0, 80)
      await turn()
      await answer(2)
      await second
      expect(view.readError.value).toBeNull()
      expect(view.blockAt(0)?.html).toBe('ask 3: 0')
      await done()
    } finally { said.mockRestore() }
  })

  it('closed while a fetch is out and while an ask waits for an Enter: both end, nothing is asked again', async () => {
    const { view, asked, answer, turn, done } = await answeredByHand()
    const running = view.ensureBlocks(0, 80).then(() => 'had', () => 'ended')
    await turn()
    view.drawLocally(4, 4, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
    const waiting = view.ensureBlocks(700, 720).then(() => 'had', () => 'ended')
    await turn()
    expect(asked.slice(0, 2)).toEqual([[0, 80], [699, 20]])
    const before = asked.length
    await done()
    for (let k = 0; k < before; k++) await answer(k, undefined, k === 1 ? 1 : 0)          // one with the Enter in it, whose notice never comes
    expect(await waiting).toBe('ended')
    expect(await running).toBe('ended')
    expect(asked).toHaveLength(before)
  })

  it('rows drawn already, an Enter above them not in the file: had at once, read again when it is', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const inFile = (at: number) => tell({ kind: 'blocks', first: at, oldLast: at, newLast: at + 1, origin: view.origin })
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)
    view.drawLocally(4, 4, SPLIT)
    inFile(4)
    view.drawLocally(5, 5, SPLIT)
    await view.ensureBlocks(0, 82)          // old drawings: had now
    await turn()
    expect(asked.slice(2)).toEqual([[4, 1]])          // before the new Enter the numbers hold
    expect(view.isBlockFresh(20)).toBe(false)
    await answer(2)
    inFile(5)
    await turn()
    expect(asked.slice(3)).toEqual([[5, 77]])
    await answer(3)
    expect(view.isBlockFresh(20)).toBe(true)
    await done()
  })
  it('the file changed on disk while a fetch an edit overtook is out: opened again once, each place asked for once in the new copy', async () => {
    const { view, tell, opens, asked, answer, turn, done } = await answeredByHand()
    const ask = view.ensureBlocks(0, 80), beside = view.ensureBlocks(500, 580)
    await turn()
    tell({ kind: 'all', blockCount: 1000 })
    const told = view.refetchVersion.value
    await answer(0, new Error(`service error: ${FAST_DOC_VIEW_SOURCE_CHANGED}`))
    await answer(1)          // read from the copy that is gone
    await turn()
    expect(opens()).toBe(2)
    expect(view.refetchVersion.value).toBe(told)
    expect(asked.slice(2).sort((one, other) => one[0] - other[0])).toEqual([[0, 80], [500, 80]])
    await answer(2)
    await answer(3)
    await Promise.all([ask, beside])
    expect(opens()).toBe(2)
    expect(view.blockAt(30)?.html).toMatch(/^ask [34]: 30$/)
    await done()
  })

  it('another reader (the Pages view): an edit in its blocks is told as before, one elsewhere takes nothing from it', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const overtaken = view.readBlocks(0, 50).then(() => null, (error: unknown) => error)
    const kept = view.readBlocks(100, 50)
    await turn()
    tell(inPlace(10))
    await answer(0)
    await answer(1)
    expect(await overtaken).toMatchObject({ staleFetch: true })
    expect((await kept).map((block) => block.index)).toEqual(Array.from({ length: 50 }, (_, i) => 100 + i))
    expect(asked).toHaveLength(2)
    await done()
  })

  it('another reader joining the scroller\'s fetch: a block the editor holds is asked for, its old drawing never returned', async () => {
    let held = -1
    const { view, tell, asked, answer, turn, done } = await answeredByHand((index) => index === held)
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)
    tell({ kind: 'all', blockCount: 1000 })
    void view.ensureBlocks(0, 80)
    await turn()
    expect(asked.slice(2)).toEqual([[0, 80]])
    held = 10
    tell({ ...inPlace(10), origin: view.origin })
    const read = view.readBlocks(8, 5)
    await answer(2)
    expect(asked.slice(3)).toEqual([[10, 1]])
    await answer(3)
    expect((await read).map((block) => block.html)).toEqual(['ask 3: 8', 'ask 3: 9', 'ask 4: 10', 'ask 3: 11', 'ask 3: 12'])
    expect(view.blockAt(10)?.html).toBe('ask 1: 10')          // its drawing kept
    await done()
  })

  for (const presses of [1, 60])
    it(`a scroll right after ${presses === 1 ? 'an Enter' : 'a held Enter'}: the rows beyond the window are had at once and read again; once the edits rest, those beyond them, in one ask`, async () => {
      const file = fileOf(1000, { blocks: 40, edit: 3 })
      const window = { start: 0, end: 80 }
      const { view, scope, settled } = await viewOf(file.api, window)
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      editor.tellsChanges(settledEdits)
      await settled()
      for (let press = 0; press < presses; press++) {
        void enter(file, editor, view, press, `n${press}`)
        await vi.advanceTimersByTimeAsync(33)
      }
      // the scroller grows downward (useWindowedScrollerWindow.ts extend)
      let isHad = false
      window.end = 130
      void view.ensureBlocks(80, 130).then(() => { isHad = true })
      await vi.advanceTimersByTimeAsync(0)
      expect(isHad).toBe(true)
      expect(shown(view, 80, 130).every((html) => html !== undefined)).toBe(true)
      await settled()
      expect(shown(view, 0, 130)).toEqual(file.texts.slice(0, 130))
      file.forget()
      await vi.advanceTimersByTimeAsync(500)
      await settled()
      expect(file.asked.length).toBeLessThanOrEqual(1)
      for (let index = 130; index < 200; index++) expect(view.isBlockFresh(index)).toBe(true)
      scope.stop()
      await editor.release()
    })

  it('a jump while Enter is held and the service is behind: shown after one read, the presses going on', async () => {
    const file = fileOf(50_000, { blocks: 40, edit: 45 })          // an edit takes longer than a key repeats: some are always on the way
    const { view, scope, settled } = await viewOf(file.api, { start: 0, end: 80 })
    const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
    editor.tellsChanges(settledEdits)
    await settled()
    file.forget()
    let hadAt = -1, jumpedAt = 0, waiting = 0
    for (let press = 0; press < 60; press++) {
      void enter(file, editor, view, press, `n${press}`)
      if (press === 20) {
        jumpedAt = Date.now()
        void view.ensureBlocks(25_000, 25_060).then(() => { hadAt = Date.now() })
      }
      await vi.advanceTimersByTimeAsync(33)
      waiting = Math.max(waiting, view.asksUnderWay())
      if (press > 20) expect(view.unacknowledgedDraws()).toBeGreaterThan(0)
    }
    expect(hadAt).toBeGreaterThan(0)
    const queuedBefore = 21 - Math.floor(21 * 33 / 45) + 1          // the edits drawn and not made when it was asked
    expect(hadAt - jumpedAt).toBeLessThanOrEqual(2 * (queuedBefore * 45 + 2 * 40))
    expect(view.blockAt(25_050)?.html).toBe(`p${25_050 - 60}`)          // moved with the presses since
    expect(waiting).toBeLessThanOrEqual(5)
    await until(queue as Promise<void>)
    await settled()
    // the first rows of it, and the few the presses meanwhile brought in from above, once each
    expect(file.asked.filter((one) => one.first > 20_000).length).toBeLessThanOrEqual(4)
    scope.stop()
    await editor.release()
  })

  // Drawn here and not in the file: an Enter in paragraph 2, so the file's paragraph 5 is the view's 6
  for (const [what, change, note, rows, told] of [
    ['an Enter right above', { first: 4, oldLast: 4, newLast: 5 }, 7, [7, 9], [5, 5, 6]],
    ['an Enter in it', { first: 5, oldLast: 5, newLast: 6 }, 6, [6, 9], [6, 6, 7]],
    ['an Enter right below', { first: 6, oldLast: 6, newLast: 7 }, 6, [6, 9], [7, 7, 8]],
    ['a join right above', { first: 3, oldLast: 4, newLast: 3 }, 5, [5, 7], [4, 5, 4]],
  ] as const)
    it(`${what}, another view's, while an Enter drawn here is not in the file: the open note and the selection's rows stay with their paragraphs`, async () => {
      const { view, tell, turn, done } = await answeredByHand()
      const heard: number[][] = [], pages: number[][] = []
      const open = { block: 6 }
      const scroller = document.createElement('div')
      scroller.innerHTML = [6, 7, 8].map((index) => `<div data-index="${index}"><p>text ${index}</p></div>`).join('')
      document.body.append(scroller)
      const scope = effectScope()
      const selection = scope.run(() => useVirtualizedTextSelection(ref(scroller), () => 0))!
      view.drawLocally(2, 2, SPLIT)
      view.onSpliced((first, oldLast, newLast) => { heard.push([first, oldLast, newLast]); moveNotes([open], oldLast, newLast); selection.rowsReplaced(oldLast, newLast) })
      view.onBlocksChanged((first, oldLast, newLast) => { pages.push([first, oldLast, newLast]) })
      getSelection()!.setBaseAndExtent(scroller.querySelectorAll('p')[0]!.firstChild!, 0, scroller.querySelectorAll('p')[2]!.firstChild!, 1)
      document.dispatchEvent(new Event('selectionchange'))
      tell({ kind: 'blocks', ...change })
      expect(selection.pinnedRowIndexes.value).toEqual(rows)
      await turn()
      expect(heard).toEqual([told])
      expect(pages[0]).toEqual(told)
      expect(open.block).toBe(note)
      // a second one, by the numbers after the first
      tell({ kind: 'blocks', first: 0, oldLast: 0, newLast: 1 })
      tell({ kind: 'blocks', first: 10, oldLast: 10, newLast: 11 })
      expect(heard.slice(1)).toEqual([[0, 0, 1], [11, 11, 12]])
      expect(open.block).toBe(note + 1)
      scope.stop()
      scroller.remove()
      await done()
    })

  it('Enters and a join drawn here and refused: the open note below goes back to its paragraph with the rows', async () => {
    const { view, done } = await answeredByHand()
    const above = { block: 1 }, below = { block: 9 }, heard: number[][] = [], counts: number[] = []
    view.onSpliced((first, oldLast, newLast, own) => { heard.push([first, oldLast, newLast, Number(own)]); counts.push(view.blockCount.value); moveNotes([above, below], oldLast, newLast) })
    view.drawLocally(4, 4, SPLIT)
    view.drawLocally(2, 3, [{ kind: 'paragraph', html: 'c' }])
    view.drawLocally(5, 5, SPLIT)
    expect([above.block, below.block]).toEqual([1, 10])
    view.redrawFromFile()
    expect([above.block, below.block]).toEqual([1, 9])
    expect(heard.slice(3)).toEqual([[5, 6, 5, 1], [2, 2, 3, 1], [4, 5, 4, 1]])
    expect(counts).toEqual([1001, 1000, 1001, 1000, 1001, 1000])
    expect(view.summary.value?.blockCount).toBe(1000)
    view.redrawFromFile()      // nothing drawn here: nobody is told
    expect(heard).toHaveLength(6)
    await done()
  })

  it('an Enter of another view inside paragraphs deleted here, not in the file yet: what is after them is not taken as changed', async () => {
    const { view, tell, turn, done } = await answeredByHand()
    const heard: number[][] = []
    view.drawLocally(3, 8, [{ kind: 'paragraph', html: 'a' }])
    view.onSpliced((first, oldLast, newLast) => { heard.push([first, oldLast, newLast]) })
    tell({ kind: 'blocks', first: 5, oldLast: 5, newLast: 6 })
    await turn()
    expect(heard).toEqual([[3, 3, 4]])
    await done()
  })

  it('another reader after an Enter not in the file: nothing asked that would be thrown away; answered once it is, told at once when a further one comes', async () => {
    const { view, tell, asked, answer, turn, done } = await answeredByHand()
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)
    const inFile = (at: number) => tell({ kind: 'blocks', first: at, oldLast: at, newLast: at + 1, origin: view.origin })
    view.drawLocally(4, 4, SPLIT)
    inFile(4)
    view.drawLocally(4, 4, SPLIT)
    const before = asked.length
    const read = view.readBlocks(3, 20)
    await turn()
    expect(asked.slice(before)).toEqual([])
    inFile(4)
    await turn()
    expect(asked.slice(before)).toEqual([[4, 19]])
    await answer(before)
    expect((await read).map((block) => block.html).slice(0, 3)).toEqual(['ask 1: 3', 'ask 3: 4', 'ask 3: 5'])
    view.drawLocally(4, 4, SPLIT)
    inFile(4)
    view.drawLocally(4, 4, SPLIT)
    const told = view.readBlocks(3, 20).then(() => null, (error: unknown) => error)
    await turn()
    view.drawLocally(5, 5, SPLIT)
    expect(await told).toMatchObject({ staleFetch: true })
    expect(asked).toHaveLength(before + 1)
    await done()
  })

  for (const blocks of [12, 90])
    it(`Enter held in the Pages view, a fetch ${blocks} ms long: never more asks than presses, laid out right after`, async () => {
      const file = fileOf(50_000, { blocks, edit: 3 })
      const { view, scope } = await viewOf(file.api, { start: 0, end: 0 })
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      editor.tellsChanges(settledEdits)
      // as pagedView.ts layOutBlocks and pagedLayout.ts planBlocksChanged read: one edit after another, up to 25 tries 40 ms apart, given up once the count changed again
      let numbering = 0, plans: Promise<unknown> = Promise.resolve(), laidOut: string[] = [], failed = 0
      const plan = (isRenumbered: boolean) => {
        const own = numbering += isRenumbered ? 1 : 0
        plans = plans.then(async () => {
          for (let tries = 1; own === numbering; tries++) {
            try { laidOut = (await view.readBlocks(0, 90)).map((block) => block.html); return } catch (error) {
              if (!(error as { staleFetch?: boolean }).staleFetch || tries >= 25) { failed++; return }
              if (tries > 1) await new Promise((resolve) => setTimeout(resolve, 40))
            }
          }
        })
      }
      view.onBlocksChanged((_first, oldLast, newLast) => plan(newLast !== oldLast))
      plan(false)
      await until(plans)
      await vi.advanceTimersByTimeAsync(500)
      file.forget()
      for (let press = 0; press < 60; press++) {
        void enter(file, editor, view, press, `n${press}`)
        await vi.advanceTimersByTimeAsync(33)
      }
      const released = Date.now()
      await until(queue)
      await until(plans)
      expect(file.asked.length).toBeLessThanOrEqual(60)
      expect(Date.now() - released).toBeLessThanOrEqual(4 * blocks)
      expect(failed).toBe(0)
      expect(laidOut).toEqual(file.texts.slice(0, 90))
      scope.stop()
      await editor.release()
    })

  for (const paragraphs of [1_000, 50_000]) for (const hasList of [false, true])
    it(`60 Enters, one after the other, ${paragraphs} paragraphs, ${hasList ? 'a list of three items after them' : 'no list'}: only what each made and reaches is read again`, async () => {
      const file = fileOf(paragraphs, { blocks: 5, edit: 3 }, (text) => hasList && ['p70', 'p72', 'p74'].includes(text) || text.startsWith('item'))
      const { view, scope, settled } = await viewOf(file.api, { start: 0, end: 150 })
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      editor.tellsChanges(settledEdits)
      await settled()
      await vi.advanceTimersByTimeAsync(500)
      file.forget()
      for (let press = 0; press < 60; press++) {
        // with a list the new paragraph is an item of it: the three after count one more
        await until(enter(file, editor, view, press, hasList ? `item${press}` : `n${press}`, hasList ? { renumbered: [{ list: 1, levels: 1, first: press + 2, end: paragraphs + press + 1 }] } : {}))
        await settled()
        await vi.advanceTimersByTimeAsync(500)
      }
      const read = file.asked.reduce((sum, { count }) => sum + count, 0)
      // the two halves; with the list from them to its last item, at most 75 rows further
      expect(file.asked.length).toBe(60)
      if (hasList) expect(read).toBeLessThanOrEqual(60 * 78)
      else expect(read).toBe(60 * 2)
      expect(shown(view, 0, 150)).toEqual(Array.from({ length: 150 }, (_, i) => file.drawn(i)))
      scope.stop()
      await editor.release()
    })

  it('random Enters, joins and letters of two views in a document with a list: what is kept is what the file holds', async () => {
    let seed = 11
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    const isItem = (text: string) => text.startsWith('item')
    let kept = 0
    for (let run = 0; run < 200; run++) {
      const began = seed
      const file = fileOf(200, { blocks: 1 + random(20), edit: 1 + random(5), reply: random(20) }, isItem)
      for (let index = 0; index < 200; index++) if (random(3) === 0) file.texts[index] = `item ${index}`
      const { view, scope, settled } = await viewOf(file.api, { start: 0, end: 120 })
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      editor.tellsChanges(settledEdits)
      await settled()
      /** Blocks [first, oldLast] are `texts` now, told as the service tells it: the list from there on when it counts otherwise. */
      const change = (first: number, oldLast: number, texts: string[], isOwn: boolean) => enqueue(async () => {
        let reach: PagedEditReach = {}
        const version = await file.edit(() => {
          const gone = file.texts.splice(first, oldLast - first + 1, ...texts)
          if (gone.filter(isItem).length !== texts.filter(isItem).length) reach = { renumbered: [{ list: 1, levels: 1, first: first + texts.length, end: file.texts.length }] }
        })
        editor.noteContentChanged({ kind: 'blocks', version, first, oldLast, newLast: first + texts.length - 1, reach, ...(isOwn ? { origin: view.origin, madeBy: view.origin } : {}) })
      })
      for (let step = 0; step < 25; step++) {
        const at = random(110), name = `${random(2) === 0 ? 'item' : 'n'} r${run}s${step}`, kind = random(4)
        if (kind === 0) {          // Enters of this view, one or two before the file has the first
          const at2 = at + 1 + random(20)
          for (const place of random(2) === 0 ? [at] : [at, at2]) {
            const text = `${name} at ${place}`
            view.drawLocally(place, place, [{ kind: 'paragraph', html: 'drawn' }, { kind: 'paragraph', html: text }])
            void change(place, place, [`n ${text}`, text], true)
          }
        } else if (kind === 1) void change(at, at + 1, [name], false)
        else if (kind === 2) void change(at, at, [name], false)
        else void change(at, at, [name, `n ${name}`], false)
        // another view's edit of the count comes once this one's Enters are in the file (crossing ones: the test below)
        if (kind !== 2 || random(2) === 0) await until(queue)
        await vi.advanceTimersByTimeAsync(random(15))
      }
      await until(queue)
      await settled()
      await vi.advanceTimersByTimeAsync(500)
      const count = view.blockCount.value
      expect(count).toBe(file.texts.length)
      for (let index = 0; index < count; index++) if (view.isBlockFresh(index)) {
        kept++
        if (view.blockAt(index)!.html !== file.drawn(index)) throw new Error(`run ${run} (seed ${began}): block ${index} is kept as "${view.blockAt(index)!.html}", the file has "${file.drawn(index)}"`)
      }
      expect(shown(view, 0, 120)).toEqual(Array.from({ length: 120 }, (_, i) => file.drawn(i)))
      scope.stop()
      await editor.release()
    }
    expect(kept).toBeGreaterThan(200 * 120)
  }, 120_000)

  it('random edits, joins, deletes over paragraphs, undos, Replace All, saves, held blocks and other readers while fetches are out: what is kept, and what a reader is given, is what the file holds', async () => {
    let seed = 7
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    const seen = { joined: 0, undo: 0, all: 0, save: 0, held: 0, read: 0, refused: 0, otherWhileDrawn: 0 }
    for (let run = 0; run < 600; run++) {
      const began = seed          // printed with what fails
      const file = fileOf(300, { blocks: 1 + random(20), edit: 1 + random(5) })
      let held = -1
      const window = { start: 40, end: 100 }
      const { view, scope, ask, failed, settled } = await viewOf(file.api, window, (index) => index === held)
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      editor.tellsChanges(settledEdits)
      await vi.advanceTimersByTimeAsync(random(30))
      view.onSpliced((first, oldLast, newLast) => { if (held > oldLast) held += newLast - oldLast; else if (held >= first) held = -1 })
      let told = [...file.texts]                                  // the file as last told to the views
      const history: { before: string[]; change: Edit }[] = []
      const drawnOnes: { at: number }[] = []                      // this view's Enters and joins drawn and not sent, in order
      // a join is not drawn while another holder's Enter or join is on its way, and the other way round: crossing ones the notebook draws whole again (stale)
      let joinsDrawn = 0, othersOnTheWay = 0
      const wrong: string[] = []
      const tell = (change: Edit, version: number) => {
        told = [...file.texts]
        if (change.kind === 'blocks' && change.origin === undefined && change.newLast !== change.oldLast) {
          // the editor moves the places of what it has not sent with the edits made before (useFastDocViewEditor)
          let { first, oldLast } = change
          const by = change.newLast - change.oldLast
          for (const one of drawnOnes) {
            const at = one.at
            if (at > oldLast) one.at += by
            else if (at >= first) one.at = first
            else { first++; oldLast++ }
          }
        }
        editor.noteContentChanged({ ...change, version } as FastDocViewContentChange)
      }
      const make = (edited: () => Edit) => enqueue(async () => {
        let change: Edit
        const version = await file.edit(() => { const before = [...file.texts]; change = edited(); history.push({ before, change }) })
        tell(change!, version)
      })
      for (let step = 0; step < 40; step++) {
        const name = `r${run}s${step}`, kind = random(11), at = 20 + random(100)
        if (kind > 0 && view.unacknowledgedDraws() > 0) seen.otherWhileDrawn++
        if (kind <= 2) {
          const drawn = view.blockAt(at)
          if (!drawn || drawnOnes.length > 5) continue
          view.drawLocally(at, at, [{ kind: 'paragraph', html: drawn.html }, { kind: 'paragraph', html: name }])
          const one = { at }
          drawnOnes.push(one)
          void make(() => {
            drawnOnes.shift()
            file.texts.splice(one.at + 1, 0, name)
            return { kind: 'blocks', first: one.at, oldLast: one.at, newLast: one.at + 1, origin: view.origin, madeBy: view.origin }
          })
        } else if (kind === 3) void make(() => { file.texts[at] = name; return inPlace(at) })
        else if (kind === 4) {
          othersOnTheWay++
          if (joinsDrawn === 0) void make(() => { file.texts.splice(at, 2, name); return { kind: 'blocks', first: at, oldLast: at + 1, newLast: at } })
          void enqueue(async () => { othersOnTheWay-- })
        } else if (kind >= 9) {
          const last = at + (kind === 9 ? 1 : 1 + random(6))          // a join, or a delete over several
          if (othersOnTheWay > 0 || drawnOnes.length > 5 || last >= view.blockCount.value) continue
          seen.joined++
          joinsDrawn++
          view.drawLocally(at, last, [{ kind: 'paragraph', html: name }])
          drawnOnes.push({ at })
          void make(() => {
            drawnOnes.shift()
            joinsDrawn--
            file.texts.splice(at, last - at + 1, name)
            return { kind: 'blocks', first: at, oldLast: last, newLast: at, origin: view.origin, madeBy: view.origin }
          })
        } else if (kind === 5) {
          othersOnTheWay++
          if (joinsDrawn === 0) void enqueue(async () => {
            const last = history.pop()
            if (!last) return
            seen.undo++
            const version = await file.edit(() => { file.texts.splice(0, Infinity, ...last.before) })
            tell(last.change.kind === 'all' ? { kind: 'all', blockCount: file.texts.length }
              : { kind: 'blocks', first: last.change.first, oldLast: last.change.newLast, newLast: last.change.oldLast, madeBy: view.origin }, version)
          })
          void enqueue(async () => { othersOnTheWay-- })
        }
        else if (kind === 6) void make(() => {
          seen.all++
          for (let index = at % 7; index < file.texts.length; index += 7) file.texts[index] = `${name}i${index}`
          return { kind: 'all', blockCount: file.texts.length }
        })
        else if (kind === 7) void enqueue(async () => {
          seen.save++
          let saved: FastDocViewSummary
          await file.edit(() => { saved = file.summary() }, true)
          editor.replace(saved!)
        })
        else {
          seen.held++
          if (held >= 0) { const freed = held; held = -1; view.refetchBlocks([freed]) }
          else if (view.blockAt(at)) {
            held = at          // typed in: its drawing is older than the file until it is let go
            void make(() => { const to = Math.min(Math.max(held, 0), file.texts.length - 1); file.texts[to] = name; return inPlace(to) })
          }
        }
        if (random(3) === 0) {
          const start = 20 + random(150), count = 1 + random(60)
          void view.readBlocks(start, count).then((blocks) => {
            seen.read++
            // the draws not in the file are only here: compared when there are none
            if (view.unacknowledgedDraws() === 0 && blocks.some((block, i) => block.html !== told[start + i]))
              wrong.push(`step ${step}: ${start}+${count}`)
          }, (error: { staleFetch?: boolean }) => { if (error.staleFetch) seen.refused++; else wrong.push(String(error)) })
        }
        if (random(4) === 0) await until(queue)
        await vi.advanceTimersByTimeAsync(random(12))
        if (random(5) === 0) void view.ensureBlocks(150 + random(50), 210).catch(() => {})
        if (random(6) === 0) {          // the window grows, shrinks and moves while its asks run
          window.start = 20 + random(40)
          window.end = window.start + 20 + random(80)
          ask()
        }
      }
      if (held >= 0) { const freed = held; held = -1; view.refetchBlocks([freed]) }
      await until(queue)
      await settled()
      const which = `run ${run}, seed ${began}`
      expect(wrong, which).toEqual([])
      expect(failed(), which).toBe(0)
      expect(view.blockCount.value, which).toBe(file.texts.length)
      for (let index = 0; index < file.texts.length; index++)
        if (view.isBlockFresh(index)) expect(`${index} ${view.blockAt(index)?.html}`, which).toBe(`${index} ${file.texts[index]}`)
      expect(shown(view, window.start, window.end), which).toEqual(file.texts.slice(window.start, window.end))
      scope.stop()
      await editor.release()
    }
    for (const [what, times] of Object.entries(seen)) expect(`${what} ${times > 20}`).toBe(`${what} true`)
  }, 120_000)
})
