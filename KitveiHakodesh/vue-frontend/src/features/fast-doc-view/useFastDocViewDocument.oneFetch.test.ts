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
      const blocks = await inTurn(ms.blocks, () => texts.slice(first, first + count).map((html, i) => ({ index: first + i, kind: 'paragraph', html, notes: [] })))
      running--
      return blocks
    },
  } as unknown as FastDocViewApi
  return { api, texts, asked, summary, most: () => most, edit: (run: () => void) => inTurn(ms.edit, run), forget: () => { asked.length = 0; most = 0 } }
}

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
  const settled = async () => { for (let seen = -1; seen !== asks.length;) { seen = asks.length; await Promise.all(asks); await vi.advanceTimersByTimeAsync(0) } }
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

  /** The editor's Enter in block `at`: drawn at once, sent after the edits before it (useNotebookDocument's queue), told when the service has made it. */
  let queue: Promise<void> = Promise.resolve()
  function enter(file: ReturnType<typeof fileOf>, editor: SharedOpenHandle, view: ReturnType<typeof useFastDocViewDocument>, at: number, name: string) {
    const text = view.blockAt(at)!.html
    view.drawLocally(at, at, [{ kind: 'paragraph', html: text }, { kind: 'paragraph', html: name }])
    queue = queue.then(() => file.edit(() => { file.texts.splice(at + 1, 0, name) }))
      .then(() => editor.noteContentChanged({ kind: 'blocks', first: at, oldLast: at, newLast: at + 1, origin: view.origin, madeBy: view.origin }))
    return queue
  }

  for (const paragraphs of [1_000, 50_000]) for (const blocks of [12, 90])
    it(`Enter held, ${paragraphs} paragraphs, a fetch ${blocks} ms long: never more asks than presses, the last press in the file at once`, async () => {
      const file = fileOf(paragraphs, { blocks, edit: 3 })
      const { view, scope, failed, settled } = await viewOf(file.api, { start: 0, end: 87 })
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      await until(settled())
      await vi.advanceTimersByTimeAsync(500)
      file.forget()
      const edits: Promise<void>[] = []
      const presses = 60
      for (let press = 0; press < presses; press++) {
        edits.push(enter(file, editor, view, press, `n${press}`))
        await vi.advanceTimersByTimeAsync(33)
      }
      const released = Date.now()
      await until(Promise.all(edits))
      const inFile = Date.now() - released
      await until(settled())
      await vi.advanceTimersByTimeAsync(500)
      const window = file.asked.filter((one) => one.first < 87).length
      expect(window).toBeLessThanOrEqual(presses + 1)
      expect(file.asked.length).toBe(window)          // nothing off screen is read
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
    const view = scope.run(() => useFastDocViewDocument({ api, isBlockHeld }))!
    await view.open('C:/x.docx')
    const editor = await acquireSharedOpen(api, 'C:/x.docx', 'editor')
    const turn = () => vi.advanceTimersByTimeAsync(1)
    return { view, editor, asked, opens: () => opens, answer: async (k: number, error?: Error) => { replies[k]!(error); await turn() }, turn, done: async () => { scope.stop(); await editor.release() } }
  }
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

  it('a jump right after an Enter that is not in the file yet: had once it is, not refused', async () => {
    const { view, editor, asked, answer, turn, done } = await answeredByHand()
    view.drawLocally(4, 4, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
    let isHad = false
    const jump = view.ensureBlocks(500, 580).then(() => { isHad = true })
    await turn()
    expect(asked).toEqual([])          // the file would answer by its old numbers
    editor.noteContentChanged({ kind: 'blocks', first: 4, oldLast: 4, newLast: 5, origin: view.origin })
    await turn()
    expect(asked).toEqual([[500, 80]])
    expect(isHad).toBe(false)
    await answer(0)
    await jump
    expect(view.blockAt(510)?.html).toBe('ask 1: 510')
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
    await answer(before)
    await Promise.all(asks)
    expect(asked.slice(before)).toEqual([[3, 1]])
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
    expect(await waiting).toBe('ended')
    await answer(0)
    expect(await running).toBe('ended')
    expect(asked).toEqual([[0, 80]])
  })

  it('an Enter the service refused: the asks waiting for it go on once the view is drawn from the file', async () => {
    const { view, asked, answer, turn, done } = await answeredByHand()
    view.drawLocally(4, 4, [{ kind: 'paragraph', html: 'a' }, { kind: 'paragraph', html: 'b' }])
    const waiting = view.ensureBlocks(10, 20)
    await turn()
    expect(asked).toEqual([])
    view.redrawFromFile()
    await turn()
    expect(asked).toEqual([[10, 10]])
    await answer(0)
    await waiting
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

  it('random edits while fetches are out: what is kept is what a fresh read brings', async () => {
    let seed = 7
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    for (let run = 0; run < 30; run++) {
      const file = fileOf(300, { blocks: 1 + random(20), edit: 1 + random(5) })
      const { view, scope, failed, settled } = await viewOf(file.api, { start: 40, end: 100 })
      const editor = await acquireSharedOpen(file.api, 'C:/x.docx', 'editor')
      await vi.advanceTimersByTimeAsync(random(30))
      // one edit at a time goes to the service (useNotebookDocument's queue), the view told when each is made
      let edits: Promise<unknown> = Promise.resolve()
      for (let step = 0; step < 40; step++) {
        const name = `r${run}s${step}`, kind = random(3), at = 20 + random(100)
        const drawn = kind === 0 && view.blockAt(at)
        if (drawn) view.drawLocally(at, at, [{ kind: 'paragraph', html: drawn.html }, { kind: 'paragraph', html: name }])
        edits = edits.then(async () => {
          await file.edit(() => {
            if (kind === 0) file.texts.splice(at + 1, 0, name)
            else if (kind === 1) file.texts[at] = name
            else file.texts.splice(at, 2, name)
          })
          editor.noteContentChanged(kind === 0 ? { kind: 'blocks', first: at, oldLast: at, newLast: at + 1, origin: drawn ? view.origin : undefined }
            : kind === 1 ? inPlace(at) : { kind: 'blocks', first: at, oldLast: at + 1, newLast: at })
        })
        // the page's own places hold only while no other holder's edit is on the way: one kind at a time, as one user edits
        if (!drawn || random(4) === 0) await until(edits)
        await vi.advanceTimersByTimeAsync(random(12))
        if (random(5) === 0) void view.ensureBlocks(150 + random(50), 210).catch(() => {})
      }
      await until(edits)
      await until(settled())
      expect(failed()).toBe(0)
      expect(view.blockCount.value).toBe(file.texts.length)
      for (let index = 0; index < file.texts.length; index++)
        if (view.isBlockFresh(index)) expect(`${index} ${view.blockAt(index)?.html}`).toBe(`${index} ${file.texts[index]}`)
      expect(shown(view, 40, 100)).toEqual(file.texts.slice(40, 100))
      scope.stop()
      await editor.release()
    }
  })
})
