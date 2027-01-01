// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { alikeParagraphs, paragraphNow, withoutDrawnEdits } from './fastDocViewReopened'

const drawn = (...texts: string[]) => new Map(texts.map((text, at) => [at, [text, text]] as const))
const Q = { action: { action: 'text', block: 2, offset: 4, length: 0, text: 'Q' } } as const, ENTER = { action: { action: 'split', block: 2, offset: 5 } } as const
const BACKSPACE = { action: { action: 'join', block: 2 }, joinedAt: { block: 3, offset: 5 } } as const
const inFile = ({ drawn }: ReturnType<typeof withoutDrawnEdits>) => [...drawn ?? []].sort(([a], [b]) => a - b).map(([at, texts]) => `${at}:${texts.at(-1)}`).join(' ')

describe('what the page has drawn of the edits on their way, taken back out: the paragraphs as the file has them', () => {
  const FILE = '0:alfa 1:same 2:same 3:same 4:zeta'
  it('a letter and an Enter', () => {
    const before = withoutDrawnEdits(drawn('alfa', 'same', 'sameQ', '', 'same', 'zeta'), 6, [Q, ENTER], null)
    expect([inFile(before), before.count, before.drawn!.get(2)![0]]).toEqual([FILE, 5, 'sameQ'])
  })
  it('the Backspace that takes the Enter back too, and a letter behind it not sent yet', () => {
    const before = withoutDrawnEdits(drawn('alfa', 'same', 'sameQR', 'same', 'zeta'), 5, [Q, ENTER, BACKSPACE], { block: 2, sentText: 'sameQ' })
    expect([inFile(before), before.count]).toEqual([FILE, 5])
  })
  it('two paragraphs of the file joined', () => {
    const before = withoutDrawnEdits(drawn('alfa', 'samesame', 'zeta'), 3, [{ action: { action: 'join', block: 1 }, joinedAt: { block: 2, offset: 4 } }], null)
    expect([inFile(before), before.count]).toEqual(['0:alfa 1:same 2:same 3:zeta', 4])
  })
  it('letters taken out: that paragraph is not told', () => {
    expect(inFile(withoutDrawnEdits(drawn('alfa', 'sme', 'zeta'), 3, [{ action: { action: 'text', block: 1, offset: 1, length: 1, text: '' } }], null))).toBe('0:alfa 2:zeta')
  })
  it('the middle one of three alike is known with them, a paragraph put in at the start', async () => {
    const now = ['new', 'alfa', 'same', 'same', 'same', 'zeta']
    const before = withoutDrawnEdits(drawn('alfa', 'same', 'sameQ', '', 'same', 'zeta'), 6, [Q, ENTER], null)
    expect((await alikeParagraphs({ asked: [], ...before }, now.length, async (at) => now[at])).sort((a, b) => a.was - b.was).map(({ was, now }) => [was, now])).toEqual([[1, 2], [2, 3], [3, 4]])
  })
})

describe('a paragraph moved by another number than the file has more', () => {
  const was = Array.from({ length: 200 }, (_, i) => `line ${i}`)
  let read = 0
  const at = async (block: number, now: string[]) => { read = 0; return (await paragraphNow({ block, typed: was[block]!, inFile: was[block]!, before: was[block - 1] ?? null, after: was[block + 1] ?? null, count: was.length }, now.length, async (block) => { read++; return now[block] }))?.block ?? null }
  it('one put in above and one gone below, and the other way: found by its text and both beside it', async () => {
    expect(await at(100, ['new', ...was.slice(0, -1)])).toBe(101)
    expect(await at(100, [...was.slice(1), 'last'])).toBe(99)
    expect(await at(0, ['new', 'newer', ...was.slice(0, -2)])).toBeNull()      // (nothing was before it, now something is)
    expect(await at(100, [...was.slice(50, 150), ...was.slice(0, 50), ...was.slice(150)])).toBeNull()      // (far away)
    expect(read).toBeLessThan(100)
  })
  it('there twice, or its neighbours others: not known', async () => {
    expect(await at(100, ['new', ...was.slice(0, 102), ...was.slice(99, 102), ...was.slice(106)])).toBeNull()
    expect(await at(100, ['new', ...was.slice(0, 100), was[100]!, 'other', ...was.slice(102, -1)])).toBeNull()
  })
})
