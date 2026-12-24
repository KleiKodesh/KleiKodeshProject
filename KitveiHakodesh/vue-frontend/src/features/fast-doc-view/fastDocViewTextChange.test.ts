import { describe, expect, it } from 'vitest'
import { caretAfterTextChange, movedTextChange, textChangeBetween, textChangeOf, withTextChange, type FastDocViewTextChange } from './fastDocViewTextChange'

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
    expect(textChangeOf({ action: 'split', block: 1, offset: 2 })).toBeUndefined()
  })
})
