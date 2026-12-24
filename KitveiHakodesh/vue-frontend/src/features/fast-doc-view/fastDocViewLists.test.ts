import { describe, expect, it } from 'vitest'
import type { FastDocViewBlockLists, FastDocViewHeading, FastDocViewWholeLists } from '@/webview-host/fastDocViewApi'
import { FastDocViewLists, withDraws, type FastDocViewListsTold } from './fastDocViewLists'

/** The service's side: a document of blocks, each its length, its heading and its notes' kinds. */
interface Block { length: number; heading?: string; notes: number[]; page?: number }
class File {
  version = 1
  isComplete = true
  id = 'one'
  reads = 0
  constructor(public blocks: Block[]) {}

  listsOf(first: number, last: number): FastDocViewBlockLists {
    const part = this.blocks.slice(first, last + 1)
    return {
      first, lengths: part.map((block) => block.length),
      headings: part.flatMap((block, i) => block.heading === undefined ? [] : [{ blockIndex: first + i, level: 1, text: block.heading }]),
      noteBlocks: part.flatMap((block, i) => block.notes.map(() => first + i)), noteKinds: part.flatMap((block) => block.notes),
      pageAnchors: part.flatMap((block, i) => block.page === undefined ? [] : [{ blockIndex: first + i, isAtBlockStart: true, pageIndex: block.page }]),
    }
  }

  whole(): FastDocViewWholeLists {
    const { lengths, headings, noteBlocks, noteKinds, pageAnchors } = this.listsOf(0, this.blocks.length - 1)
    return { version: this.version, isComplete: this.isComplete, lengths: Int32Array.from(lengths), headings, noteBlocks: Int32Array.from(noteBlocks), noteKinds: Uint8Array.from(noteKinds), pageAnchors }
  }

  replace(first: number, oldLast: number, made: Block[]): FastDocViewListsTold {
    this.blocks.splice(first, oldLast - first + 1, ...made)
    const newLast = first + made.length - 1
    return { listsFrom: this.version, listsVersion: ++this.version, blocksChanged: [{ first, oldLast, newLast, lists: [this.listsOf(first, newLast)] }] }
  }
}

function listsOf(file: File, read = async () => file.whole()) {
  return new FastDocViewLists({ documentId: () => file.id, isIndexComplete: () => file.isComplete, read: () => { file.reads++; return read() } })
}

/** A read that lands when told. */
function heldRead(file: File) {
  const waiting: (() => void)[] = []
  const read = () => {
    const answer = file.whole()       // what the service had when it was asked
    return new Promise<FastDocViewWholeLists>((resolve) => waiting.push(() => resolve(answer)))
  }
  return { read, land: async () => { waiting.shift()!(); for (let i = 0; i < 10; i++) await Promise.resolve() }, waiting }
}

const plain = (n: number): Block[] => Array.from({ length: n }, (_, i) => ({ length: 10 + i, notes: i % 5 === 2 ? [i % 2] : [], ...(i % 7 === 3 && { heading: `h${i}` }), ...(i % 9 === 4 && { page: i }) }))
/** Without the version: what the file has now. */
const same = (lists: FastDocViewLists, file: File) => {
  expect(lists.isCurrent).toBe(true)
  expect({ ...lists.held!, version: 0 }).toEqual({ ...file.whole(), version: 0 })
}

describe('the lists kept by what edits tell', () => {
  it('any edits: the same as read whole, with one read', async () => {
    let seed = 7
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
    const file = new File(plain(60)), lists = listsOf(file)
    await lists.load()
    for (let round = 0; round < 500; round++) {
      const first = random(file.blocks.length), oldLast = Math.min(file.blocks.length - 1, first + random(4))
      const made = Array.from({ length: random(5) + (file.blocks.length < 20 ? 2 : 0) }, (): Block =>
        ({ length: random(90), notes: Array.from({ length: random(3) }, () => random(2)), ...(random(3) === 0 && { heading: `t${random(5)}` }), ...(random(4) === 0 && { page: random(9) }) }))
      if (made.length === 0 && file.blocks.length <= oldLast - first + 1) continue
      lists.tell(file.replace(first, oldLast, made))
      same(lists, file)
    }
    expect(file.reads).toBe(1)
  })

  it('blocks changed in place far apart; several changes in one reply', async () => {
    const file = new File(plain(40)), lists = listsOf(file)
    await lists.load()
    file.blocks[3] = { length: 1, notes: [1, 1] }
    file.blocks[30] = { length: 2, notes: [], heading: 'new' }
    lists.tell({ listsFrom: 1, listsVersion: (file.version = 2), blocksChanged: [{ first: 3, oldLast: 30, newLast: 30, changedBlocks: [3, 3, 30, 30], lists: [file.listsOf(3, 3), file.listsOf(30, 30)] }] })
    same(lists, file)
    const lower = file.replace(20, 20, [{ length: 5, notes: [] }, { length: 6, notes: [0] }]), upper = file.replace(2, 3, [{ length: 7, notes: [] }])
    lists.tell({ listsFrom: 2, listsVersion: file.version, blocksChanged: [...lower.blocksChanged!, ...upper.blocksChanged!] })
    same(lists, file)
  })

  it('a letter keeps the headings and the notes the very same lists (the outline is not drawn again)', async () => {
    const file = new File(plain(40)), lists = listsOf(file)
    await lists.load()
    const before = lists.held!
    lists.tell(file.replace(3, 3, [{ ...file.blocks[3]!, length: 99 }]))
    expect(lists.held!.headings).toBe(before.headings)
    expect(lists.held!.noteBlocks).toBe(before.noteBlocks)
    expect(lists.held!.lengths[3]).toBe(99)
  })

  it('edits crossing a whole read: put in once, whichever comes first', async () => {
    const file = new File(plain(30)), held = heldRead(file), lists = listsOf(file, held.read)
    const loading = lists.load()
    lists.tell(file.replace(4, 4, [{ length: 1, notes: [] }, { length: 2, notes: [0] }]))      // after the read was answered, told before it landed
    lists.tell(file.replace(9, 9, [{ length: 3, notes: [] }, { length: 4, notes: [] }]))
    await held.land()
    await loading
    same(lists, file)
    expect(file.reads).toBe(1)

    lists.tell({ listsFrom: file.version, listsVersion: ++file.version, blocksChanged: [{ first: 0, oldLast: 0, newLast: 0, isWhole: true }] })
    expect(lists.isCurrent).toBe(false)
    const late = file.replace(1, 1, [{ length: 8, notes: [1] }])       // in the read already, told after it was asked
    const again = lists.load()
    lists.tell(late)
    await held.land()
    await again
    same(lists, file)
    expect(file.reads).toBe(2)
  })

  it('an edit that was not told, or a reply missed: one whole read, however many ask', async () => {
    const file = new File(plain(30)), lists = listsOf(file)
    await lists.load()
    file.replace(1, 1, [])                                                 // its reply never came
    lists.tell(file.replace(2, 2, [{ length: 1, notes: [] }]))
    expect(lists.isCurrent).toBe(false)
    await Promise.all([lists.load(), lists.load()])
    same(lists, file)
    lists.tell({})                                                        // a host that tells nothing
    expect(lists.isCurrent).toBe(false)
    await lists.load()
    expect(file.reads).toBe(3)
  })

  it('a save whose lists went over costs no read; one that starts anew costs one', async () => {
    const file = new File(plain(30)), lists = listsOf(file)
    await lists.load()
    file.id = 'two'
    lists.replaced(file.version)
    lists.tell(file.replace(5, 5, []))
    await lists.load()
    same(lists, file)
    expect(file.reads).toBe(1)
    file.id = 'three'
    lists.replaced(0)
    await lists.load()
    expect(file.reads).toBe(2)
  })

  it('a save while a whole read is out: the old copy\'s answer, or its failure, is not taken', async () => {
    const file = new File(plain(30)), held = heldRead(file), lists = listsOf(file, held.read)
    const loading = lists.load()
    file.id = 'two'
    file.replace(0, 0, [])
    lists.replaced(0)
    await held.land()
    expect(lists.held).toBeNull()
    await held.land()
    await loading
    same(lists, file)
    let fails = true
    const failing: FastDocViewLists = listsOf(file, async () => {
      if (!fails) return file.whole()
      fails = false
      file.id = 'three'
      throw new Error('not open')
    })
    await failing.load()
    same(failing, file)
    await expect(listsOf(file, async () => { throw new Error('no answer') }).load()).rejects.toThrow('no answer')
  })

  it('the index still being built: the headings known so far, no lengths; whole when it is complete, also when that came during the read', async () => {
    const file = new File(plain(30)), held = heldRead(file), lists = listsOf(file, held.read)
    file.isComplete = false
    const early = lists.load()
    await held.land()
    await early
    expect(lists.isCurrent).toBe(false)
    expect([lists.held!.headings.length > 0, lists.held!.lengths.length]).toEqual([true, 0])
    const crossed = lists.load()
    file.isComplete = true
    await held.land()
    await held.land()
    await crossed
    same(lists, file)
  })

  it('a save carried the version over while the new copy is indexed: what is held stays, nothing is read', async () => {
    const file = new File(plain(30)), lists = listsOf(file)
    await lists.load()
    file.id = 'two'
    file.isComplete = false
    lists.replaced(file.version)
    await lists.load()
    file.isComplete = true
    await lists.load()
    same(lists, file)
    expect(file.reads).toBe(1)
  })
})

describe('blocks drawn ahead of the file', () => {
  const headings: FastDocViewHeading[] = [{ blockIndex: 1, level: 1, text: 'a' }, { blockIndex: 4, level: 1, text: 'b' }]
  it('an Enter shares the length and moves the later headings; a join adds up; none: the same arrays', () => {
    const lengths = Int32Array.from([10, 20, 30, 40, 50])
    expect(withDraws(lengths, headings, [])).toEqual({ lengths, headings })
    expect(withDraws(lengths, headings, []).lengths).toBe(lengths)
    const enter = withDraws(lengths, headings, [{ first: 2, oldLast: 2, newLast: 3 }])
    expect([...enter.lengths]).toEqual([10, 20, 15, 15, 40, 50])
    expect(enter.headings.map((one) => one.blockIndex)).toEqual([1, 5])
    const both = withDraws(lengths, headings, [{ first: 2, oldLast: 2, newLast: 3 }, { first: 0, oldLast: 1, newLast: 0 }])
    expect([...both.lengths]).toEqual([30, 15, 15, 40, 50])
    expect(both.headings.map((one) => one.blockIndex)).toEqual([0, 4])
  })
})
