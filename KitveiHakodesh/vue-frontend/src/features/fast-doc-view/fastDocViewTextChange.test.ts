// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import { CELL_MARK, PARAGRAPH_MARK } from '@/features/notebooks/notebookDomText'
import { shownAfter, textChangesBetween, caretAfterTextChanges, withTextChanges, followedSelection, joinedTextChange, replacedBetween, caretAfterTextChange, followedPlace, followedRange, movedAction, replacedBy, movedTextChange, spliceAfter, madeAs, textChangeAt, textChangeBetween, textChangeOf, withTextChange, type FastDocViewSplice, type FastDocViewTextChange, type FastDocViewTextPlace } from './fastDocViewTextChange'

/** VS Code's own rule, step by step (intervalTree.ts nodeAcceptEdit, the end of a tracked range with AlwaysGrowsWhenTypingAtEdges, forceMoveMarkers false). */
function nodeEndAfter(nodeEnd: number, start: number, end: number, textLength: number): number {
  const isBefore = (check: number, stays: boolean) => nodeEnd < check || (nodeEnd === check && stays)
  const deleting = end - start, common = Math.min(deleting, textLength)
  if (isBefore(start, deleting > 0)) return nodeEnd
  if (common > 0 && isBefore(start + common, deleting > textLength)) return nodeEnd
  if (isBefore(end, false)) return start + textLength
  return Math.max(0, nodeEnd + textLength - deleting)
}

const all: FastDocViewTextChange[] = []
for (let offset = 0; offset <= 4; offset++) for (let length = 0; offset + length <= 4; length++) for (const text of ['', 'x', 'xy', 'xyz']) if (length || text) all.push({ offset, length, text })

describe('a change of a paragraph and what another view typed there', () => {
  it("moves a caret as VS Code's tracked range moves", () => {
    for (const change of all) for (let caret = 0; caret <= 4; caret++)
      expect(caretAfterTextChange(caret, change), JSON.stringify({ caret, change })).toBe(nodeEndAfter(caret, change.offset, change.offset + change.length, change.text.length))
  })

  it('two changes of the same text come to one text, whichever is made first; those that take the same letters are not moved', () => {
    let moved = 0
    for (const first of all) for (const other of all) {
      const then: FastDocViewTextChange = { ...other, text: other.text.toUpperCase() }
      const thenMoved = movedTextChange(then, first), firstMoved = movedTextChange(first, then, true)
      const overlap = then.offset < first.offset + first.length && first.offset < then.offset + then.length
      if (then.length && first.length && overlap) expect(thenMoved).toBeNull()
      if (!thenMoved || !firstMoved) continue
      moved++
      expect(withTextChange(withTextChange('1234', first), thenMoved), JSON.stringify({ first, then })).toBe(withTextChange(withTextChange('1234', then), firstMoved))
    }
    expect(moved).toBeGreaterThan(500)
  })

  it('a letter typed among its like is where the caret is', () => {
    expect(textChangeBetween('aaaa', 'aaaaa', 2)).toEqual({ offset: 1, length: 0, text: 'a' })
    expect(textChangeBetween('aaaa', 'aaaaa')).toEqual({ offset: 4, length: 0, text: 'a' })
    expect(textChangeBetween('1234', '1x4', 2)).toEqual({ offset: 1, length: 2, text: 'x' })
  })

  it('is told by an edit of one paragraph alone', () => {
    expect(textChangeOf({ action: 'replace', block: 1, offset: 2, endBlock: 1, endOffset: 4, lines: ['x'] })).toEqual({ offset: 2, length: 2, text: 'x' })
    expect(textChangeOf({ action: 'replace', block: 1, offset: 2, endBlock: 2, endOffset: 4, lines: ['x'] })).toBeUndefined()
    // (a table is one block, its cells' paragraphs apart as its text has them)
    const inCell = textChangeOf({ action: 'replace', block: 1, offset: 2, endBlock: 1, endOffset: 4, lines: ['x', 'y'] }, true)
    expect(inCell).toEqual({ offset: 2, length: 2, text: `x${PARAGRAPH_MARK}y` })
    expect(textChangeOf({ action: 'split', block: 1, offset: 2 })).toBeUndefined()
    // to the document's own edges (FAST_DOC_VIEW_DOCUMENT_EDGE): all that stands there
    const all = { action: 'replace', block: 0, offset: -1, endBlock: 0, endOffset: -1, lines: ['x'] } as const
    expect(withTextChange('abcd', textChangeOf({ ...all, lines: ['x'] }) as FastDocViewTextChange)).toBe('x')
    const emptied: FastDocViewSplice = { first: 0, oldLast: 2, newLast: 0, textIn: () => null, replaced: replacedBy({ ...all, endBlock: 2, lines: [''] }) }
    expect(followedPlace(emptied, { block: 1, offset: 3 })).toEqual({ block: 0, offset: 0 })
    expect(textChangeOf({ action: 'format', block: 1, offset: 2, endBlock: 1, endOffset: 4, bold: true })).toBe('none')
    expect(textChangeOf({ action: 'paragraph', block: 1, offset: 0, endBlock: 1, endOffset: 0, list: 'bullet', deleteTextStart: 2 })).toEqual({ offset: 0, length: 2, text: '' })
  })
})

describe("an edit of this view's that waits, and another view's made before it", () => {
  const texts = ['abcd', 'efgh', 'ijkl']
  const typedIn = (block: number, change: FastDocViewTextChange): FastDocViewSplice => ({ first: block, oldLast: block, newLast: block, textIn: () => [change] })
  const make = (file: string[], action: FastDocViewEditAction): string[] => {
    const now = [...file]
    if (action.action === 'text') now[action.block] = withTextChange(now[action.block]!, action)
    else if (action.action === 'split') now.splice(action.block, 1, now[action.block]!.slice(0, action.offset), now[action.block]!.slice(action.offset))
    else if (action.action === 'join') now.splice(action.block, 2, now[action.block]! + now[action.block + 1]!)
    else if (action.action === 'replace') {
      const lines = [...action.lines]
      lines[0] = now[action.block]!.slice(0, action.offset) + lines[0]
      lines[lines.length - 1] += now[action.endBlock]!.slice(action.endOffset)
      now.splice(action.block, action.endBlock - action.block + 1, ...lines)
    }
    return now
  }
  const own: { action: FastDocViewEditAction; joinedAt?: FastDocViewTextPlace }[] = [
    { action: { action: 'split', block: 1, offset: 0 } }, { action: { action: 'split', block: 1, offset: 2 } }, { action: { action: 'split', block: 1, offset: 4 } },
    { action: { action: 'join', block: 0 }, joinedAt: { block: 1, offset: 4 } }, { action: { action: 'join', block: 1 }, joinedAt: { block: 2, offset: 4 } },
    { action: { action: 'replace', block: 0, offset: 2, endBlock: 1, endOffset: 2, lines: [''] } }, { action: { action: 'replace', block: 0, offset: 2, endBlock: 2, endOffset: 1, lines: [''] } },
    { action: { action: 'text', block: 1, offset: 2, length: 0, text: 'Q' } }, { action: { action: 'text', block: 1, offset: 1, length: 2, text: '' } },
  ]

  it('comes to one document whichever the page shows first', () => {
    let known = 0
    for (const { action, joinedAt } of own) for (let block = 0; block < 3; block++) for (const change of all) {
      const splice = typedIn(block, change), moved = movedAction(splice, action)
      if (!moved) continue
      const inFile = make(make(texts, { action: 'text', block, ...change }), moved)
      // on the page: this view's edit first, the other's as it comes to that
      const after = spliceAfter(splice, action, joinedAt), then = textChangeAt(after, after.first)
      if (then === null || (then !== 'none' && then.length > 1)) continue      // (one become two: "over cells", below)
      const onPage = then === 'none' ? make(texts, action) : make(make(texts, action), { action: 'text', block: after.first, ...then[0]! })
      known++
      expect(onPage, JSON.stringify({ action, block, change })).toEqual(inFile)
    }
    expect(known).toBeGreaterThan(900)
  })

  /** `action` as another view's edit of `texts`, told as useNotebookDocument tells it. */
  const told = (action: FastDocViewEditAction): FastDocViewSplice => {
    const replaced = replacedBy(action, 'block' in action ? { block: action.block + 1, offset: texts[action.block]!.length } : undefined)!
    const first = 'block' in action ? action.block : 0
    return { first, oldLast: replaced.endBlock, newLast: first + replaced.lines.length - 1, textIn: () => null, replaced }
  }
  const overParagraphs: FastDocViewEditAction[] = [
    ...[0, 1, 2, 3, 4].map((offset) => ({ action: 'split', block: 1, offset }) as const), { action: 'join', block: 0 }, { action: 'join', block: 1 },
    { action: 'replace', block: 0, offset: 3, endBlock: 1, endOffset: 1, lines: [''] }, { action: 'replace', block: 1, offset: 1, endBlock: 1, endOffset: 3, lines: ['X', 'YZ'] },
    { action: 'replace', block: 0, offset: 1, endBlock: 2, endOffset: 2, lines: ['X', 'Y'] },
  ]

  it("goes with its letters over another view's Enter, join or replace over paragraphs", () => {
    for (const action of overParagraphs) {
      const after = make(texts, action)
      texts.forEach((text, block) => {
        for (let offset = 0; offset < text.length; offset++) {
          // (a caret before the letter: right at an Enter it goes to the new paragraph with it, below)
          const letter = text[offset]!, at = after.findIndex((one) => one.includes(letter)), place = followedPlace(told(action), { block, offset })
          if (at >= 0) expect(place, JSON.stringify({ action, letter })).toEqual({ block: at, offset: after[at]!.indexOf(letter) })
        }
      })
    }
    // an Enter right at the caret: it goes to the new paragraph (AlwaysGrowsWhenTypingAtEdges, its end)
    expect(followedPlace(told({ action: 'split', block: 1, offset: 2 }), { block: 1, offset: 2 })).toEqual({ block: 2, offset: 0 })
    // inside text replaced by other text: not known; inside text taken out: where it was
    expect(followedPlace(told(overParagraphs.at(-1)!), { block: 1, offset: 2 })).toBeNull()
    expect(followedPlace(told({ action: 'replace', block: 0, offset: 1, endBlock: 2, endOffset: 2, lines: [''] }), { block: 1, offset: 2 })).toEqual({ block: 0, offset: 1 })
  })

  it("comes to one document over another view's Enter, join or replace, whichever the page shows first", () => {
    let known = 0
    for (const { action, joinedAt } of own) for (const other of overParagraphs) {
      const splice = told(other), moved = movedAction(splice, action)
      if (!moved) continue
      const inFile = make(make(texts, other), moved)
      const after = spliceAfter(splice, action, joinedAt)
      if (!after.replaced) continue
      known++
      expect(after.newLast - after.oldLast).toBe(splice.newLast - splice.oldLast)
      expect(make(make(texts, action), { action: 'replace', block: after.first, offset: after.replaced.offset, endBlock: after.replaced.endBlock, endOffset: after.replaced.endOffset, lines: [...after.replaced.lines] }),
        JSON.stringify({ action, other })).toEqual(inFile)
    }
    expect(known).toBeGreaterThan(25)
  })

  it('a join drawn here over what stands between its two paragraphs takes one paragraph away, no more', () => {
    const join = { action: 'join', block: 1 } as const, joinedAt = { block: 4, offset: 4 }      // two section marks between
    expect(spliceAfter(typedIn(6, { offset: 0, length: 0, text: 'x' }), join, joinedAt)).toMatchObject({ first: 5, oldLast: 5, newLast: 5 })
    const inSecond = spliceAfter(typedIn(4, { offset: 1, length: 0, text: 'x' }), join, joinedAt)
    expect(inSecond).toMatchObject({ first: 1, oldLast: 1, newLast: 1 })
    expect(textChangeAt(inSecond, 1)).toEqual([{ offset: 5, length: 0, text: 'x' }])
  })

  it('moves with the paragraphs added or taken away above it, and is not known among them', () => {
    const enter: FastDocViewSplice = { first: 1, oldLast: 1, newLast: 2, textIn: () => null }
    expect(movedAction(enter, { action: 'split', block: 2, offset: 1 })).toEqual({ action: 'split', block: 3, offset: 1 })
    expect(movedAction(enter, { action: 'text', block: 1, offset: 1, length: 0, text: 'Q' })).toBeNull()
    const first = { action: 'text', block: 0, offset: 1, length: 0, text: 'Q' } as const
    expect(movedAction(enter, first)).toBe(first)
  })

  it('a format takes in what the other put inside it; text to be replaced that is not what it was is not known', () => {
    const inside = typedIn(1, { offset: 2, length: 0, text: 'XY' })
    expect(movedAction(inside, { action: 'format', block: 1, offset: 1, endBlock: 1, endOffset: 3, bold: true })).toMatchObject({ offset: 1, endOffset: 5 })
    expect(movedAction(inside, { action: 'replace', block: 1, offset: 1, endBlock: 1, endOffset: 3, lines: ['a', 'b'] })).toBeNull()
    expect(movedAction(inside, { action: 'replaceEach', block: 0, endBlock: 1, places: [0, 0, 0, 1, 1, 3, 1, 4], replacements: ['Q'] })).toMatchObject({ places: [0, 0, 0, 1, 1, 5, 1, 6] })
  })
})

describe('what an undo changed, from the texts alone', () => {
  const between = async (was: string[], now: string[]) => {
    const read: number[] = []
    const { first, oldLast, newLast, textIn, replaced } = await replacedBetween(5, was, 4 + now.length, async (block) => { read.push(block); return now[block - 5]! })
    return { first, oldLast, newLast, change: textIn(first), replaced, read: new Set(read).size }
  }
  it('an Enter taken back, at any place', async () => {
    expect(await between(['ab', 'cd'], ['abcd'])).toMatchObject({ first: 5, oldLast: 6, newLast: 5, replaced: { offset: 2, endBlock: 6, endOffset: 0, lines: [''] } })
    expect(await between(['', 'cd'], ['cd'])).toMatchObject({ first: 5, oldLast: 6, newLast: 5, replaced: { offset: 0, endBlock: 6, endOffset: 0, lines: [''] } })
  })
  it('a join taken back; one paragraph among several', async () => {
    expect(await between(['abcd'], ['ab', 'cd'])).toMatchObject({ first: 5, oldLast: 5, newLast: 6, replaced: { offset: 2, endBlock: 5, endOffset: 2, lines: ['', ''] } })
    expect(await between(['ab', 'cd', 'ef'], ['ab', 'cxd', 'ef'])).toMatchObject({ first: 6, oldLast: 6, newLast: 6, change: [{ offset: 1, length: 0, text: 'x' }] })
  })
  it('one among its like: the one the undo left the caret at', async () => {
    const at = async (was: string, now: string, offset: number) => (await replacedBetween(5, [was], 5, async () => now, { block: 5, offset })).textIn(5)
    expect(await at('abab', 'ab', 0)).toEqual([{ offset: 0, length: 2, text: '' }])
    expect(await at('abab', 'ab', 2)).toEqual([{ offset: 2, length: 2, text: '' }])
    expect(await at('ab', 'abab', 2)).toEqual([{ offset: 0, length: 0, text: 'ab' }])
    expect(await at('ab', 'abab', 4)).toEqual([{ offset: 2, length: 0, text: 'ab' }])
  })
  it('many paragraphs put back: no more read than there were and one, from each end', async () => {
    const now = Array.from({ length: 1000 }, (_, index) => `p${index}`)
    const told = await between(['p0999'], ['p0', ...now.slice(1, -1), '999'])
    expect(told).toMatchObject({ first: 5, oldLast: 5, newLast: 1004, read: 4 })
    expect(told.replaced).toMatchObject({ offset: 2, endOffset: 2 })
    expect(told.replaced!.lines).toHaveLength(1000)
  })
})

describe('changes one after the other, as one', () => {
  it('is what the two did together, for any two that touch; else null', () => {
    const was = 'abcdefgh'
    for (let from = 0; from <= 8; from++) for (let to = from; to <= 8; to++) for (const text of ['', 'X', 'XYZ']) {
      const first = { offset: from, length: to - from, text }, between = withTextChange(was, first)
      for (let at = 0; at <= between.length; at++) for (let end = at; end <= between.length; end++) {
        const next = { offset: at, length: end - at, text: 'Q' }, joined = joinedTextChange(first, next, between)
        if (at > from + text.length || end < from) expect(joined).toBeNull()
        else expect(withTextChange(was, joined!)).toBe(withTextChange(between, next))
      }
    }
  })
})

describe("another view's edit over a table's cells", () => {
  const was = 'aa|bb|cc|dd|ee|ff'
  const spliced = (...changes: FastDocViewTextChange[]): FastDocViewSplice => ({ first: 1, oldLast: 1, newLast: 1, textIn: () => changes })
  const one = (offset: number, text = '', length = 2): FastDocViewTextChange => ({ offset, length, text })
  const edits: [string, FastDocViewTextChange[], string][] = [
    ['a column deleted', [one(0), one(6)], '|bb||dd|ee|ff'],
    ['typed over a column', [one(0), one(6, 'X')], '|bb|X|dd|ee|ff'],
    ['a cell pasted over four', [one(0, 'X'), one(3, 'X'), one(6, 'X'), one(9, 'X')], 'X|X|X|X|ee|ff'],
    ['longer text pasted', [one(3, 'long'), one(9, 'er')], 'aa|long|cc|er|ee|ff'],
    ['rows added', [one(12, 'X'), one(15, 'Y'), { offset: 17, length: 0, text: '|1|2', isBehind: true }], 'aa|bb|cc|dd|X|Y|1|2'],
  ]
  /** Which cell a place is in, and how far. */
  const cellAt = (text: string, offset: number) => { const cells = text.slice(0, offset).split('|'); return [cells.length - 1, cells.at(-1)!.length] }

  it.each(edits)('%s: a place stays in its cell, at its letter in those left alone', (_what, changes, now) => {
    expect(withTextChanges(was, changes)).toBe(now)
    for (let offset = 0; offset <= was.length; offset++) {
      const [cell, into] = cellAt(was, offset), place = followedPlace(spliced(...changes), { block: 1, offset })!, [cellNow, intoNow] = cellAt(now, place.offset)
      expect(cellNow, `at ${offset}`).toBe(cell)
      if (now.split('|')[cell!] === was.split('|')[cell!]) expect(intoNow, `at ${offset}`).toBe(into)
    }
  })

  it.each(edits)('%s: a letter that waits goes into its own cell, and the page shows what the file says, whichever is made first', (_what, changes, now) => {
    for (let offset = 0; offset <= was.length; offset++) {
      const typed = { action: 'text', block: 1, offset, length: 0, text: 'z' } as const, moved = movedAction(spliced(...changes), typed) as typeof typed
      const inFile = withTextChange(now, moved), [cell] = cellAt(was, offset)
      expect(cellAt(inFile, inFile.indexOf('z'))[0], `at ${offset}`).toBe(cell)
      const after = textChangeAt(spliceAfter(spliced(...changes), typed), 1)
      expect(withTextChanges(withTextChange(was, typed), after as FastDocViewTextChange[]), `at ${offset}`).toBe(inFile)
      // the next letter, behind that one
      expect(followedPlace(spliceAfter(spliced(...changes), typed), { block: 1, offset: offset + 1 })!.offset, `behind ${offset}`).toBe(inFile.indexOf('z') + 1)
    }
  })

  it.each(edits)('%s, and taken back, only the texts known: the same places', async (_what, _changes, now) => {
    const marked = (text: string) => text.split('|').join(CELL_MARK)
    for (const [from, to] of [[was, now], [now, was]] as const) {
      const changes = textChangesBetween(marked(from), marked(to)), cells = [from.split('|'), to.split('|')] as const
      expect(withTextChanges(marked(from), changes)).toBe(marked(to))
      const read = await replacedBetween(1, [marked(from)], 1, async () => marked(to), { block: 1, offset: to.length })
      for (let offset = 0; offset <= from.length; offset++) {
        const [cell, into] = cellAt(from, offset), place = caretAfterTextChanges(offset, changes)
        if (cell! < cells[1].length) expect(cellAt(to, place)[0], `at ${offset}`).toBe(cell)
        if (cells[0][cell!] === cells[1][cell!]) expect(cellAt(to, place)[1], `at ${offset}`).toBe(into)
        expect(cellAt(to, followedPlace(read, { block: 1, offset })!.offset)[0], `an undo, at ${offset}`).toBe(Math.min(cell!, cells[1].length - 1))
      }
    }
  })
  it('a row taken out or put in between others, only the texts known: the cells after it keep their places', () => {
    const [all, less] = ['a|b|c|d|e|f', 'a|b|e|f'].map((text) => text.split('|').join(CELL_MARK)) as [string, string]
    expect(caretAfterTextChanges(all.indexOf('e'), textChangesBetween(all, less))).toBe(less.indexOf('e'))
    expect(caretAfterTextChanges(less.indexOf('e'), textChangesBetween(less, all))).toBe(all.indexOf('e'))
    expect(caretAfterTextChanges(3, textChangesBetween(less, all))).toBe(3)      // (the end of b)
    const first = 'e|f'.replace('|', CELL_MARK)
    expect(caretAfterTextChanges(1, textChangesBetween(first, less))).toBe(5)
    expect(withTextChanges(first, textChangesBetween(first, less))).toBe(less)
    expect(withTextChanges(less, textChangesBetween(less, first))).toBe(first)
  })

  it('20,000 cells changed are gone through once', () => {
    const cells = Array.from({ length: 40_000 }, (_, i) => `cell${i}`), now = cells.map((cell, i) => i % 2 ? cell : ''), text = cells.join(CELL_MARK)
    const from = performance.now(), changes = textChangesBetween(text, now.join(CELL_MARK))
    expect(changes).toHaveLength(20_000)
    expect(shownAfter(spliced(...changes), { block: 1, offset: text.length }, text)).toBe(now.join(CELL_MARK))
    const after = spliceAfter(spliced(...changes), { action: 'text', block: 1, offset: text.length, length: 0, text: 'z' })
    expect(followedPlace(after, { block: 1, offset: text.length + 1 })!.offset).toBe(now.join(CELL_MARK).length + 1)
    expect(performance.now() - from).toBeLessThan(1000)      // (some 20 ms; each change made on the whole text of its own: many seconds)
  })

  it('what is selected: in a cell left alone the same letters; over cells their ends in their cells', () => {
    const at = (offset: number) => ({ block: 1, offset }), column = spliced(one(0), one(6))
    expect(followedRange(column, at(9), at(11))).toEqual([at(5), at(7)])
    expect(followedSelection(column, at(9), at(11))).toEqual([at(5), at(7)])
    expect(followedSelection(column, at(3), at(10))).toEqual([at(1), at(6)])
    expect(followedSelection(column, at(6), at(8))).toEqual([{ ...at(4), isEmptied: true }, { ...at(4), isEmptied: true }])
    expect(followedRange(column, at(5), at(10))).toBeNull()      // (the other took letters of it)
  })
})

describe('a Backspace or a Delete with nothing selected (deleteBeside)', () => {
  const key = (backward: boolean) => ({ action: 'deleteBeside', block: 1, offset: 3, backward }) as const
  const others = (offset: number, length: number, text: string): FastDocViewSplice => ({ first: 1, oldLast: 1, newLast: 1, textIn: () => [{ offset, length, text }] })
  it("goes with its letter, not with what another view typed right at the caret; none when that view took the letter", () => {
    expect(movedAction(others(0, 0, 'xy'), key(true))).toEqual({ ...key(true), offset: 5 })
    expect(movedAction(others(3, 0, 'xy'), key(true))).toEqual(key(true))
    expect(movedAction(others(3, 0, 'xy'), key(false))).toEqual({ ...key(false), offset: 5 })
    expect(movedAction(others(2, 1, ''), key(true))).toBeNull()
    expect(movedAction(others(3, 1, ''), key(false))).toBeNull()
    expect(movedAction({ first: 0, oldLast: 0, newLast: 1, textIn: () => null, replaced: { offset: 0, endBlock: 0, endOffset: 0, lines: ['', ''] } }, key(true))).toEqual({ ...key(true), block: 2 })
  })
  it('did what its answer says: the letter gone, or a field alone and no text', () => {
    expect(textChangeOf(madeAs(key(true), { deletedLength: 1 }))).toEqual({ offset: 2, length: 1, text: '' })
    expect(textChangeOf(madeAs(key(false), { deletedLength: 1 }))).toEqual({ offset: 3, length: 1, text: '' })
    expect(textChangeOf(madeAs(key(true), { deletedLength: 2 }))).toEqual({ offset: 1, length: 2, text: '' })
    expect(textChangeOf(madeAs(key(true), { deletedLength: 0 }))).toEqual({ offset: 3, length: 0, text: '' })
  })
})

describe('a selection made in a row that does not show an edit yet', () => {
  const at = (offset: number, block = 1) => ({ block, offset })
  const typed: FastDocViewSplice = { first: 1, oldLast: 1, newLast: 1, textIn: () => [{ offset: 2, length: 2, text: 'XYZ' }] }
  it('keeps the letters that are left', () => {
    expect(followedSelection(typed, at(0), at(2))).toEqual([at(0), at(2)])
    expect(followedSelection(typed, at(4), at(6))).toEqual([at(5), at(7)])
    expect(followedSelection(typed, at(1), at(6))).toEqual([at(1), at(7)])
    expect(followedSelection(typed, at(1), at(3))).toEqual([at(1), at(2)])
    expect(followedSelection(typed, at(3), at(6))).toEqual([at(5), at(7)])
    expect(followedSelection(typed, at(2), at(4))).toEqual([{ ...at(5), isEmptied: true }, { ...at(5), isEmptied: true }])
    expect(followedSelection(typed, at(6), at(6))).toEqual([at(7), at(7)])
    expect(followedSelection({ ...typed, textIn: () => null }, at(0), at(2))).toBeNull()
  })
  it('over paragraphs: an Enter inside it, before it', () => {
    const enter: FastDocViewSplice = { first: 1, oldLast: 1, newLast: 2, textIn: () => null, replaced: { offset: 2, endBlock: 1, endOffset: 2, lines: ['', ''] } }
    expect(followedSelection(enter, at(1), at(3))).toEqual([at(1), at(1, 2)])
    expect(followedSelection(enter, at(3), at(4))).toEqual([at(1, 2), at(2, 2)])
  })
})
