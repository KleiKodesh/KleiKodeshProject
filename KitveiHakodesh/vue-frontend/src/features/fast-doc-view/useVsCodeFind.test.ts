import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { useVsCodeFind, wordAt } from './useVsCodeFind'
import { isTableText, linesText, placeAfterChanges, type FindPlace, type FindRange } from './vsCodeFindPlaces'

vi.mock('@/composables/detachedWindow/hostWindow', () => ({ useHostWindow: () => ({}) }))

const at = (block: number, offset: number): FindPlace => ({ block, offset })
const range = (block: number, start: number, end: number, endBlock = block): FindRange => ({ start: at(block, start), end: at(endBlock, end) })
let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null })

/** A document of plain paragraphs (a text with \r or \x07: a table; null: no text), edited as the service edits it. */
function setup(blocks: (string | null)[], options: { marks?: Record<number, number[]>; step?: number } = {}) {
  const query = ref('')
  const doc = { blocks, selection: range(0, 0, 0), isFound: false, edits: 0, reads: 0 }
  const listeners: ((first: number, oldLast: number, newLast: number) => void)[] = []
  const errors: unknown[] = []
  scope = effectScope()
  const find = scope.run(() => useVsCodeFind({
    query, isActive: () => true, documentId: () => 'd', blockCount: () => doc.blocks.length, host: ref(null),
    texts: async (from, max, containing) => {
      doc.reads++
      const texts = doc.blocks.slice(from, from + Math.min(max, options.step ?? Infinity))
      const next = from + texts.length
      const reachedEnd = next >= doc.blocks.length
      if (containing !== undefined) texts.forEach((text, i) => { if (!text?.toLowerCase().includes(containing.toLowerCase())) texts[i] = null })
      return { texts, marks: texts.map((_, i) => options.marks?.[from + i] ?? null), nextBlock: reachedEnd ? -1 : next, reachedEnd }
    },
    selection: async () => doc.selection,
    select: async (to) => { doc.selection = to; doc.isFound = true },
    isSelectionFound: () => doc.isFound,
    settled: async () => {},
    replaceEach: async ({ block, endBlock, places, replacements }) => {
      doc.edits++
      const count = doc.blocks.length
      for (let i = places.length - 4; i >= 0; i -= 4) {
        const [first, start, last, end] = places.slice(i, i + 4) as [number, number, number, number]
        const text = doc.blocks[first]!.slice(0, start) + (replacements[i / 4] ?? replacements[0]) + doc.blocks[last]!.slice(end)
        doc.blocks.splice(first, last - first + 1, ...(isTableText(doc.blocks[first]!) ? [text] : text.split('\n')))
      }
      for (const listener of listeners) listener(block, endBlock, endBlock + doc.blocks.length - count)
      return {} as never
    },
    onBlocksChanged: (listener) => { listeners.push(listener); return () => {} },
    onError: (_, error) => errors.push(error),
  }))!
  find.matchCase.value = find.wholeWord.value = find.isRegex.value = find.preserveCase.value = false
  const idle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
  const type = async (text: string) => { find.typeQuery(text); await idle() }
  const caret = async (place: FindPlace) => { doc.selection = { start: place, end: place }; doc.isFound = false; await find.takeStartPosition() }
  const edit = (block: number, text: string) => { doc.blocks[block] = text; for (const listener of listeners) listener(block, block, block) }
  const count = () => `${find.position.value || '?'}/${find.matchCount.value}`
  return { find, query, doc, errors, idle, type, caret, edit, count }
}

describe('useVsCodeFind', () => {
  it('the text changing while a search runs: the same match is selected, never the next one', async () => {
    const { find, doc, edit, idle, errors } = setup([...Array(2500).fill('ab'), 'x'], { step: 500 })
    find.typeQuery('ab')
    for (let i = 0; i < 12; i++) await Promise.resolve()
    edit(2500, 'y')
    await new Promise((resolve) => setTimeout(resolve, 200))
    await idle()
    expect(doc.selection).toEqual(range(0, 0, 2))
    expect(find.matchCount.value).toBe(2500)
    expect(errors).toEqual([])
  })

  it('the user moving the caret while a search runs: it is not moved away', async () => {
    const { find, doc, edit, idle } = setup([...Array(2500).fill('x'), 'ab'], { step: 500 })
    find.typeQuery('ab')
    await Promise.resolve()
    doc.selection = range(7, 1, 1)
    doc.isFound = false
    await find.takeStartPosition()
    edit(7, 'xy')
    await new Promise((resolve) => setTimeout(resolve, 200))
    await idle()
    expect(doc.selection).toEqual(range(7, 1, 1))
    expect(find.matchCount.value).toBe(1)
  })

  it('a line break and a paragraph end in one match are each put back as they were', async () => {
    const { find, doc, type, idle } = setup(['a\nb', 'c'])
    find.isRegex.value = true
    await type('(a\\nb\\n)(c)')
    find.replaceText.value = '$1-$2'
    await find.replaceAll()
    await idle()
    expect(doc.blocks).toEqual(['a\u2028b', '-c'])
  })

  it('the bar opened anew searches from the caret, also on a match a find left', async () => {
    const { find, doc, type } = setup(['ab ab ab'])
    await type('ab')
    await find.step('forward')
    expect(doc.selection).toEqual(range(0, 3, 5))
    await find.takeStartPosition(true)
    await type('a')
    expect(doc.selection).toEqual(range(0, 6, 7))
  })

  it('a caret touching a match counts as on it; moved off, no match is the current one', async () => {
    const { find, doc, type, caret, edit, idle } = setup(['xx ab ab', 'y'])
    await type('ab')
    expect(find.currentMatch.value).toEqual(range(0, 3, 5))
    await caret(at(0, 6))
    expect(find.currentMatch.value).toBe(null)
    edit(1, 'z')
    await new Promise((resolve) => setTimeout(resolve, 150))
    await idle()
    expect(find.position.value).toBe(2)
    expect(doc.selection).toEqual(range(0, 6, 6))
  })

  it('next with an empty find box takes the word at the caret', async () => {
    const { find, query, doc, caret } = setup(['one two', 'two'])
    await caret(at(0, 5))
    await find.step('forward')
    expect(query.value).toBe('two')
    expect(doc.selection).toEqual(range(1, 0, 3))
  })

  it('a line break of the paragraph taken in a group is put back as one', async () => {
    const { find, doc, type, idle } = setup(['a\nb'])
    find.isRegex.value = true
    await type('(a\\nb)')
    find.replaceText.value = '<$1>'
    await find.replaceAll()
    await idle()
    expect(doc.blocks).toEqual(['<a\u2028b>'])
  })

  it('a selection ending at a cell start is searched to the cell before', async () => {
    const { find, doc, type } = setup(['ab\x07ab\x07ab'])
    doc.selection = range(0, 0, 6)
    await type('')
    await find.takeScope()
    expect(find.scope.value).toMatchObject(range(0, 0, 5))
  })

  it('typing selects the next match from where the caret was, longer text from the same place', async () => {
    const { doc, type, caret, count } = setup(['ab abc', 'abc ab'])
    await caret(at(0, 1))
    await type('ab')
    expect(doc.selection).toEqual(range(0, 3, 5))
    expect(count()).toBe('2/4')
    await type('abc')
    expect(doc.selection).toEqual(range(0, 3, 6))
    expect(count()).toBe('1/2')
    await type('abc ')
    expect(doc.selection).toEqual(range(1, 0, 4))
  })

  it('next and previous go from the selection and around the ends', async () => {
    const { find, doc, type, caret, count } = setup(['one', 'two one', 'one'])
    await type('one')
    const seen: string[] = []
    for (let i = 0; i < 4; i++) { seen.push(count()); await find.step('forward') }
    expect(seen).toEqual(['1/3', '2/3', '3/3', '1/3'])
    await caret(at(1, 1))
    await find.step('backward')
    expect(doc.selection).toEqual(range(0, 0, 3))
    await find.step('backward')
    expect(doc.selection).toEqual(range(2, 0, 3))
  })

  it('a caret before the first match shows "?", between matches the count before it', async () => {
    const { find, doc, idle, count } = setup(['x one  one'])
    doc.selection = range(0, 0, 0)
    find.toggle('matchCase', false)
    await idle()
    find.typeQuery('one')
    await idle()
    doc.selection = range(0, 0, 0)
    find.toggle('matchCase', false)
    await idle()
    expect(count()).toBe('?/2')
    doc.selection = range(0, 6, 6)
    find.toggle('matchCase', false)
    await idle()
    expect(count()).toBe('1/2')
  })

  it('spaces count, case and whole words by their toggles', async () => {
    const { find, type, idle, count } = setup(['Abc abc xabc'])
    await type(' ')
    expect(count()).toBe('1/2')
    await type('abc')
    expect(find.matchCount.value).toBe(3)
    find.toggle('matchCase', true)
    await idle()
    expect(find.matchCount.value).toBe(2)
    find.toggle('wholeWord', true)
    await idle()
    expect(find.matchCount.value).toBe(1)
  })

  it('an expression that does not parse finds nothing and says why', async () => {
    const { find, type } = setup(['a(b'])
    find.toggle('isRegex', false)
    await type('a(')
    expect(find.matchCount.value).toBe(0)
    expect(find.error.value).toMatch(/group/i)
  })

  it('replace: first selects, then replaces the selected match and goes on to the next', async () => {
    const { find, doc, type, caret } = setup(['one one', 'one'])
    await type('one')
    await caret(at(0, 3))
    find.replaceText.value = 'oneone'
    await find.replaceOne()
    expect(doc.edits).toBe(0)
    expect(doc.selection).toEqual(range(0, 4, 7))
    await find.replaceOne()
    expect(doc.blocks).toEqual(['one oneone', 'one'])
    // the replaced text is not found again: the next match is the one after it
    expect(doc.selection).toEqual(range(1, 0, 3))
  })

  it('replace all: groups, case operators, one edit, the selection kept on its text', async () => {
    const { find, doc, type, caret } = setup(['john smith, mary jones', 'ann lee'])
    find.toggle('isRegex', false)
    await type('(\\w+) (\\w+)')
    await caret(at(1, 7))
    find.replaceText.value = '$2 \\u$1!'
    await find.replaceAll()
    expect(doc.blocks).toEqual(['smith John!, jones Mary!', 'lee Ann!'])
    expect(doc.edits).toBe(1)
    expect(doc.selection).toEqual(range(1, 8, 8))
  })

  it('preserve case', async () => {
    const { find, doc, type } = setup(['Foo foo FOO'])
    await type('foo')
    find.toggle('preserveCase', true)
    find.replaceText.value = 'bar'
    await find.replaceAll()
    expect(doc.blocks).toEqual(['Bar bar BAR'])
  })

  it('line ends: \\n joins paragraphs when replaced, a \\n in the replacement splits them', async () => {
    const { find, doc, type } = setup(['a', 'b', '', 'c,d'])
    find.toggle('isRegex', false)
    await type('\\n')
    expect(find.matchCount.value).toBe(3)
    find.replaceText.value = '-'
    await find.replaceAll()
    expect(doc.blocks).toEqual(['a-b--c,d'])
    await type(',')
    find.replaceText.value = '\\n'
    await find.replaceAll()
    expect(doc.blocks).toEqual(['a-b--c', 'd'])
    await type('^.')
    expect(find.matchCount.value).toBe(2)
  })

  it('empty matches: ^ steps a line at a time, and an empty paragraph is a line', async () => {
    const { find, doc, type } = setup(['ab', '', 'cd'])
    find.toggle('isRegex', false)
    await type('^')
    const seen = [doc.selection.start]
    for (let i = 0; i < 3; i++) { await find.step('forward'); seen.push(doc.selection.start) }
    expect(seen).toEqual([at(1, 0), at(2, 0), at(0, 0), at(1, 0)])
    find.replaceText.value = '> '
    await find.replaceAll()
    expect(doc.blocks).toEqual(['> ab', '> ', '> cd'])
  })

  it('tables: every cell paragraph is a line; nothing runs from a table into the text', async () => {
    const { find, doc, type } = setup(['one', 'one a\rb one\x07one', null, 'one'])
    await type('one')
    expect(find.matchCount.value).toBe(5)
    find.toggle('isRegex', false)
    await type('one$')
    expect(find.matchCount.value).toBe(4)
    await type('\\n')
    expect(find.matchCount.value).toBe(2)
    await type('one')
    find.replaceText.value = '1'
    await find.replaceAll()
    expect(doc.blocks).toEqual(['1', '1 a\rb 1\x071', null, '1'])
  })

  it('a match across a footnote mark is passed over', async () => {
    const { find, type } = setup(['word word'], { marks: { 0: [2, 2] } })
    await type('word')
    expect(find.matchCount.value).toBe(1)
  })

  it('the user\'s selection is searched, exactly as selected; none, or a match selected: as it was', async () => {
    const { find, doc, type, idle, caret, query, errors } = setup(['a a a', 'a a', 'a'])
    const select = (selection: FindRange) => { doc.selection = selection; doc.isFound = false }
    await type('a')
    select(range(0, 2, 5))
    expect(await find.seed(true, true)).toBe(false)
    await idle()
    expect(query.value).toBe('a')
    expect(find.matchCount.value).toBe(2)
    await find.step('forward')
    expect(doc.selection).toEqual(range(0, 2, 3))
    await find.takeScope()
    expect(find.scope.value).toMatchObject(range(0, 2, 5))
    find.replaceText.value = 'bb'
    await find.replaceAll()
    expect(doc.blocks[0]).toBe('a bb bb')
    expect(find.scope.value!.end.offset).toBe(7)
    select({ start: at(0, 3), end: at(1, 1) })
    await find.takeScope()
    await idle()
    expect(find.matchCount.value).toBe(1)
    select({ start: at(1, 1), end: at(2, 0) })
    await find.takeScope()
    expect(find.scope.value).toMatchObject(range(1, 1, 3))
    await caret(at(0, 0))
    await find.takeScope()
    await idle()
    expect(find.scope.value).toBe(null)
    expect(find.matchCount.value).toBe(4)
    select(range(1, 0, 1))
    await find.stepToSelectionText('forward')
    expect(find.scope.value).toBe(null)
    expect(doc.selection).toEqual(range(1, 2, 3))
    expect(errors).toEqual([])
  })

  it('past the limit: the count is cut, next goes on from the selection, replace all takes every match', async () => {
    const { find, doc, type, caret } = setup(Array.from({ length: 5000 }, () => 'a a a a a'), { step: 1000 })
    await type('a')
    await vi.waitFor(() => expect(find.matchCount.value).toBe(19999))
    expect(find.isLimited.value).toBe(true)
    await caret(at(4999, 5))
    await find.step('forward')
    expect(doc.selection).toEqual(range(4999, 6, 7))
    expect(find.position.value).toBe(0)
    await find.step('backward')
    expect(doc.selection).toEqual(range(4999, 4, 5))
    find.replaceText.value = 'b'
    await find.replaceAll()
    expect(doc.blocks.every((text) => text === 'b b b b b')).toBe(true)
    expect(doc.edits).toBe(1)
  })

  it('the text edited: searched again after a pause, the selection not moved', async () => {
    const { find, doc, type, edit } = setup(['one'])
    await type('one')
    doc.selection = range(0, 3, 3)
    doc.isFound = false
    edit(0, 'one one')
    await vi.waitFor(() => expect(find.matchCount.value).toBe(2))
    expect(doc.selection).toEqual(range(0, 3, 3))
  })

  it('seeds from the selection in a line or the word at the caret, escaped for an expression', async () => {
    const { find, query, doc, idle } = setup(['a.b (c) word'])
    doc.selection = range(0, 9, 9)
    expect(await find.seed(true)).toBe(true)
    expect(query.value).toBe('word')
    find.toggle('isRegex', false)
    doc.selection = range(0, 4, 7)
    doc.isFound = true      // a match still selected
    await find.seed(true)
    expect(query.value).toBe('\\(c\\)')
    doc.selection = range(0, 8, 8)
    expect(await find.seed(false)).toBe(false)
    await idle()
  })

  it('nothing failed unseen', async () => {
    const { find, errors, type } = setup(['one'])
    await type('one')
    await find.replaceAll()
    expect(errors).toEqual([])
  })
})

describe('places', () => {
  it('a place after changes', () => {
    const changes = [{ ...range(0, 1, 2), text: 'xyz' }, { ...range(0, 4, 1, 1), text: 'a\nbc' }]
    expect(placeAfterChanges(at(0, 0), changes)).toEqual(at(0, 0))
    expect(placeAfterChanges(at(0, 3), changes)).toEqual(at(0, 5))
    expect(placeAfterChanges(at(1, 4), changes)).toEqual(at(1, 5))
    expect(placeAfterChanges(at(3, 4), changes)).toEqual(at(3, 4))
  })
  it('the word at a place', () => {
    expect(wordAt('שלום עולם', 5)).toBe('עולם')
    expect(wordAt('a, b', 1)).toBe('a')
    expect(wordAt('a - b', 2)).toBe(null)
    expect(linesText('a\rb\x07')).toBe('a\nb\n')
  })
})
