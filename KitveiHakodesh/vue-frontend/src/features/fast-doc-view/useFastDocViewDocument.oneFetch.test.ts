// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, watch } from 'vue'
import { FAST_DOC_VIEW_SOURCE_CHANGED, type FastDocViewApi, type FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { acquireSharedOpen, type FastDocViewContentChange, type SharedOpenHandle } from './fastDocViewSharedOpens'
import { useFastDocViewDocument } from './useFastDocViewDocument'

/**
 * How many times the page asks the service for blocks while they are edited: one fetch of a place runs at a time, what an edit
 * overtook is asked for again once it is back, and only that (VS Code documentSemanticTokens.ts _fetchDocumentSemanticTokensNow).
 */

/** The service: a file of paragraphs behind a lock, one call at a time in the order asked, each `ms.blocks` / `ms.edit` long. */
function fileOf(paragraphs: number, ms: { blocks: number; edit: number }) {
  const texts = Array.from({ length: paragraphs }, (_, i) => `p${i}`)
  const asked: { id: string; first: number; count: number }[] = []
  let running = 0, most = 0, opens = 0
  let lock: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(wait: number, run: () => T): Promise<T> => {
    const turn = lock.then(() => new Promise<T>((resolve) => setTimeout(() => resolve(run()), wait)))
    lock = turn
    return turn
  }
  const summary = (): FastDocViewSummary => ({
    documentId: `doc-${++opens}`, blockCount: texts.length, knownBlockCount: texts.length, isIndexComplete: true, isRightToLeft: true, stylesheet: '',
    headingCount: 0, footnoteCount: 0, endnoteCount: 0,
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
      const blocks = await inTurn(ms.blocks, () => id !== `doc-${opens}` ? null : texts.slice(first, first + count).map((html, i) => ({ index: first + i, kind: 'paragraph', html, notes: [] })))
      running--
      if (!blocks) throw new Error(`[${FAST_DOC_VIEW_SOURCE_CHANGED}] no such document`)          // a save gave it a new id
      return blocks
    },
  } as unknown as FastDocViewApi
  return { api, texts, asked, summary, most: () => most, edit: (run: () => void) => inTurn(ms.edit, run), forget: () => { asked.length = 0; most = 0 } }
}

/** The owner's edit queue (useNotebookDocument `enqueue`): edits, saves and the reads among them, one at a time. */
let queue: Promise<unknown> = Promise.resolve()
const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
  const run = queue.then(work, work)
  queue = run.catch(() => {})
  return run
}

/** A view of the file with a scroller's window: asked for again whenever the view says so (WindowedScroller refreshRows). */
async function viewOf(api: FastDocViewApi, window: { start: number; end: number }, isBlockHeld?: (index: number) => boolean) {
  const scope = effectScope()
  const view = scope.run(() => useFastDocViewDocument({ api, retainedRanges: () => [[window.start, window.end]], isBlockHeld, inEditOrder: enqueue }))!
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

  /** The editor's Enter in block `at`: drawn at once, sent after the edits before it, told when the service has made it. */
  function enter(file: ReturnType<typeof fileOf>, editor: SharedOpenHandle, view: ReturnType<typeof useFastDocViewDocument>, at: number, name: string) {
    const text = view.blockAt(at)!.html
    view.drawLocally(at, at, [{ kind: 'paragraph', html: text }, { kind: 'paragraph', html: name }])
    return enqueue(async () => {
      await file.edit(() => { file.texts.splice(at + 1, 0, name) })
      editor.noteContentChanged({ kind: 'blocks', first: at, oldLast: at, newLast: at + 1, origin: view.origin, madeBy: view.origin })
    })
  }

  for (const paragraphs of [1_000, 50_000]) for (const blocks of [12, 90])
    it(`Enter held, ${paragraphs} paragraphs, a fetch ${blocks} ms long: never more asks than presses, the last press in the file at once`, async () => {
      const file = fileOf(paragraphs, { blocks, edit: 3 })
      const { view, scope, failed, settled } = await viewOf(file.api, { start: 0, end: 87 })
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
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

  /** A view whose fetches the test answers itself: `asked[k]` = [first, count], `answer(k, error?)`. */
  async function answeredByHand(isBlockHeld?: (index: number) => boolean) {
    const asked: [number, number][] = [], replies: ((error?: Error) => void)[] = []
    let opens = 0
    const api = {
      ...fileOf(1000, { blocks: 0, edit: 0 }).api,
      open: async () => ({ documentId: `doc-${++opens}`, blockCount: 1000, knownBlockCount: 1000, isIndexComplete: true, isRightToLeft: true, stylesheet: '', headingCount: 0, footnoteCount: 0, endnoteCount: 0 }),
      blocks: (_id: string, first: number, count: number) => new Promise((resolve, reject) => {
        const turn = asked.push([first, count])
        replies.push((error) => error ? reject(error) : resolve(Array.from({ length: count }, (_, i) => ({ index: first + i, kind: 'paragraph', html: `ask ${turn}: ${first + i}`, notes: [] }))))
      }),
    } as unknown as FastDocViewApi
    const scope = effectScope()
    const view = scope.run(() => useFastDocViewDocument({ api, isBlockHeld, inEditOrder: enqueue }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(api, 'C:/x.docx', 'editor')
    const turn = () => vi.advanceTimersByTimeAsync(1)
    return { view, editor, asked, opens: () => opens, answer: async (k: number, error?: Error) => { replies[k]!(error); await turn() }, turn, done: async () => { scope.stop(); await editor.release() } }
  }
  const SPLIT = [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }]
  const inPlace = (block: number): FastDocViewContentChange => ({ kind: 'blocks', first: block, oldLast: block, newLast: block })

  it('a jump while an old fetch runs is asked for at once; the place that fetch is of, once it is back', async () => {
    const { view, editor, asked, answer, turn, done } = await answeredByHand()
    const here = view.ensureBlocks(0, 80)
    await turn()
    editor.noteContentChanged({ kind: 'all', blockCount: 1000 })          // the fetch under way is old, all of it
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

  it('a jump right after an Enter that is not in the file yet: read by the file\'s numbers in the edit queue, shown by the view\'s', async () => {
    const { view, asked, answer, turn, done } = await answeredByHand()
    view.drawLocally(4, 4, SPLIT)
    const jump = view.ensureBlocks(500, 580)
    await turn()
    expect(asked).toEqual([[498, 81]])          // one row more above: as many as the Enters moved it so far
    view.drawLocally(5, 5, SPLIT)          // the next press, while it is read: the rows are one further down now
    await answer(0)
    await jump
    expect(view.blockAt(511)?.html).toBe('ask 1: 509')
    expect(view.blockAt(500)?.html).toBe('ask 1: 498')
    expect(asked).toHaveLength(1)
    await done()
  })
  it('an Enter while a fetch is out: the blocks before it are kept, the rest asked for once, by the new numbers', async () => {
    const { view, editor, asked, answer, turn, done } = await answeredByHand()
    const ask = view.ensureBlocks(0, 80)
    await turn()
    for (let press = 0; press < 5; press++) editor.noteContentChanged({ kind: 'blocks', first: 30 + press, oldLast: 30 + press, newLast: 31 + press })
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
    const { view, editor, asked, answer, turn, done } = await answeredByHand()
    const there = view.ensureBlocks(500, 580)
    await turn()
    for (let key = 0; key < 20; key++) editor.noteContentChanged(inPlace(3))
    await answer(0)
    await there
    expect(asked.filter(([first]) => first === 500)).toHaveLength(1)
    const here = view.ensureBlocks(0, 80)
    await turn()
    const at = asked.findIndex(([first]) => first === 0), before = asked.length
    for (let key = 0; key < 20; key++) editor.noteContentChanged(inPlace(3))
    await answer(at)
    expect(asked.slice(before)).toEqual([[3, 1]])
    await answer(before)
    await here
    await done()
  })

  it('a block the editor holds is not asked for again and again while its letters are typed', async () => {
    let held = -1
    const { view, editor, asked, answer, turn, done } = await answeredByHand((index) => index === held)
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)          // the read-ahead
    held = 3
    const before = asked.length
    const asks: Promise<void>[] = []
    for (let key = 0; key < 10; key++) {
      editor.noteContentChanged({ ...inPlace(3), origin: view.origin } as FastDocViewContentChange)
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
      const { view, editor, asked, answer, turn, done } = await answeredByHand()
      const told = view.refetchVersion.value
      const first = view.ensureBlocks(0, 80).then(() => null, (error: unknown) => error)
      await turn()
      editor.noteContentChanged({ kind: 'blocks', first: 0, oldLast: 0, newLast: 1 })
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
    await done()
    await answer(0)
    await answer(1)
    expect(await waiting).toBe('ended')
    expect(await running).toBe('ended')
    expect(asked).toEqual([[0, 80], [698, 21]])
  })

  it('rows drawn already, an Enter above them not in the file: had at once, read again when it is', async () => {
    const { view, editor, asked, answer, turn, done } = await answeredByHand()
    const inFile = (at: number) => editor.noteContentChanged({ kind: 'blocks', first: at, oldLast: at, newLast: at + 1, origin: view.origin })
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
    const { view, editor, opens, asked, answer, turn, done } = await answeredByHand()
    const ask = view.ensureBlocks(0, 80), beside = view.ensureBlocks(500, 580)
    await turn()
    editor.noteContentChanged({ kind: 'all', blockCount: 1000 })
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
    const { view, editor, asked, answer, turn, done } = await answeredByHand()
    const overtaken = view.readBlocks(0, 50).then(() => null, (error: unknown) => error)
    const kept = view.readBlocks(100, 50)
    await turn()
    editor.noteContentChanged(inPlace(10))
    await answer(0)
    await answer(1)
    expect(await overtaken).toMatchObject({ staleFetch: true })
    expect((await kept).map((block) => block.index)).toEqual(Array.from({ length: 50 }, (_, i) => 100 + i))
    expect(asked).toHaveLength(2)
    await done()
  })

  it('another reader joining the scroller\'s fetch: a block the editor holds is asked for, its old drawing never returned', async () => {
    let held = -1
    const { view, editor, asked, answer, turn, done } = await answeredByHand((index) => index === held)
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)
    editor.noteContentChanged({ kind: 'all', blockCount: 1000 })
    void view.ensureBlocks(0, 80)
    await turn()
    expect(asked.slice(2)).toEqual([[0, 80]])
    held = 10
    editor.noteContentChanged({ ...inPlace(10), origin: view.origin } as FastDocViewContentChange)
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

  it('another reader after an Enter not in the file: nothing asked that would be thrown away; answered once it is, told at once when a further one comes', async () => {
    const { view, editor, asked, answer, turn, done } = await answeredByHand()
    const first = view.ensureBlocks(0, 80)
    await turn()
    await answer(0)
    await first
    await answer(1)
    const inFile = (at: number) => editor.noteContentChanged({ kind: 'blocks', first: at, oldLast: at, newLast: at + 1, origin: view.origin })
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

  it('random edits, undos, Replace All, saves, held blocks and other readers while fetches are out: what is kept, and what a reader is given, is what the file holds', async () => {
    let seed = 7
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    const seen = { undo: 0, all: 0, save: 0, held: 0, read: 0, refused: 0, otherWhileDrawn: 0 }
    for (let run = 0; run < 60; run++) {
      const file = fileOf(300, { blocks: 1 + random(20), edit: 1 + random(5) })
      let held = -1
      const { view, scope, failed, settled } = await viewOf(file.api, { start: 40, end: 100 }, (index) => index === held)
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      await vi.advanceTimersByTimeAsync(random(30))
      view.onSpliced((first, oldLast, newLast) => { if (held > oldLast) held += newLast - oldLast; else if (held >= first) held = -1 })
      let told = [...file.texts]                                  // the file as last told to the views
      const history: { before: string[]; change: FastDocViewContentChange }[] = []
      const drawnOnes: { at: number }[] = []                      // this view's Enters drawn and not sent, in order
      const wrong: string[] = []
      const tell = (change: FastDocViewContentChange) => {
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
        editor.noteContentChanged(change)
      }
      const make = (edited: () => FastDocViewContentChange) => enqueue(async () => {
        let change: FastDocViewContentChange
        await file.edit(() => { const before = [...file.texts]; change = edited(); history.push({ before, change }) })
        tell(change!)
      })
      for (let step = 0; step < 40; step++) {
        const name = `r${run}s${step}`, kind = random(9), at = 20 + random(100)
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
        else if (kind === 4) void make(() => { file.texts.splice(at, 2, name); return { kind: 'blocks', first: at, oldLast: at + 1, newLast: at } })
        else if (kind === 5) void enqueue(async () => {
          const last = history.pop()
          if (!last) return
          seen.undo++
          await file.edit(() => { file.texts.splice(0, Infinity, ...last.before) })
          tell(last.change.kind === 'all' ? { kind: 'all', blockCount: file.texts.length }
            : { kind: 'blocks', first: last.change.first, oldLast: last.change.newLast, newLast: last.change.oldLast, madeBy: view.origin })
        })
        else if (kind === 6) void make(() => {
          seen.all++
          for (let index = at % 7; index < file.texts.length; index += 7) file.texts[index] = `${name}i${index}`
          return { kind: 'all', blockCount: file.texts.length }
        })
        else if (kind === 7) void enqueue(async () => {
          seen.save++
          let saved: FastDocViewSummary
          await file.edit(() => { saved = file.summary() })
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
      }
      if (held >= 0) { const freed = held; held = -1; view.refetchBlocks([freed]) }
      await until(queue)
      await settled()
      expect(wrong).toEqual([])
      expect(failed()).toBe(0)
      expect(view.blockCount.value).toBe(file.texts.length)
      for (let index = 0; index < file.texts.length; index++)
        if (view.isBlockFresh(index)) expect(`run ${run} ${index} ${view.blockAt(index)?.html}`).toBe(`run ${run} ${index} ${file.texts[index]}`)
      expect(shown(view, 40, 100)).toEqual(file.texts.slice(40, 100))
      scope.stop()
      await editor.release()
    }
    for (const [what, times] of Object.entries(seen)) expect(`${what} ${times > 20}`).toBe(`${what} true`)
  })
})
