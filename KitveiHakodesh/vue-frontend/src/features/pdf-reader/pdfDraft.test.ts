import { describe, expect, it } from 'vitest'
import { draftAsTail, draftFromSection, draftKey, isPdfDraft, withDraft, withoutDrafts, type PdfDraft } from './pdfDraft'

const section = { data: new Uint8Array([1, 2, 3]), start: 100, length: 100, anchor: new Uint8Array([9, 9]) }
const make = (session: string, at: number): PdfDraft => draftFromSection('C:\\a.pdf', section, session, at)!

describe('pdfDraft', () => {
  it('keys one file the same whatever the slashes or case', () => {
    expect(draftKey('C:\\Books\\A.pdf')).toBe(draftKey('c:/books/a.PDF'))
    expect(draftKey('C:\\Books\\A.pdf')).not.toBe(draftKey('C:\\Books\\B.pdf'))
  })
  it('keeps nothing for an empty section', () => {
    expect(draftFromSection('C:\\a.pdf', { ...section, data: new Uint8Array() }, 's1')).toBeNull()
  })
  it('builds a valid draft and its Save As tail', () => {
    const d = make('s1', 5)
    expect(isPdfDraft(d)).toBe(true)
    expect(d.savedAt).toBe(5)
    expect(draftAsTail(d)).toEqual({ offset: 100, data: section.data, anchor: section.anchor, length: 100 })
  })
  it('refuses a malformed stored value', () => {
    expect(isPdfDraft(null)).toBe(false)
    expect(isPdfDraft({ filePath: 'x' })).toBe(false)
    expect(isPdfDraft({ ...make('s1', 1), data: new Uint8Array() })).toBe(false)
  })
  it('never replaces an undecided draft of an earlier session', () => {
    const list = withDraft(withDraft([make('old', 1)], make('now', 2)), make('now', 3))
    expect(list.map((d) => d.savedAt)).toEqual([3, 1])
  })
  it('keeps at most the cap, dropping the oldest', () => {
    let list: PdfDraft[] = []
    for (let i = 0; i < 4; i++) list = withDraft(list, make('s' + i, i), 3)
    expect(list.map((d) => d.savedAt)).toEqual([3, 2, 1])
  })
  it('removes one decided entry only', () => {
    const a = make('a', 1)
    const b = make('b', 2)
    expect(withoutDrafts([b, a], (d) => d.savedAt === 2)).toEqual([a])
  })
})
