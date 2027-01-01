// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { alikeParagraphs, withoutDrawnEdits } from './fastDocViewReopened'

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
