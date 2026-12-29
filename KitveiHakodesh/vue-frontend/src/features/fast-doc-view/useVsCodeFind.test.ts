import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { useVsCodeFind, wordAt } from './useVsCodeFind'
import { parseSearch, ReplacePattern, type VsCodeSearch } from './vsCodeFind'
import { comparePlaces, EDGES, isEmptyRange, isInCells, isTableText, JoinedBlocks, linesText, matchesInBlock, nextInBlock, type FindChange, type FindMatch, type FindPlace, type FindRange } from './vsCodeFindPlaces'

vi.mock('@/composables/detachedWindow/hostWindow', () => ({ useHostWindow: () => ({}) }))

const at = (block: number, offset: number): FindPlace => ({ block, offset })
const range = (block: number, start: number, end: number, endBlock = block): FindRange => ({ start: at(block, start), end: at(endBlock, end) })
/** The ends of a block that is a paragraph, a table, or has no text. */
const edgesOf = (text: string | null) => (text === null ? EDGES.none : isTableText(text) ? EDGES.marks : EDGES.paragraph)
const stoppedError = new Error('stopped')
const notReadError = new Error('not read')
let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null })

/**
 * As the service tells a selection's ends (DocxWindowedDocument.KeptPlaces): where `place` is once `changes` (in order, none overlapping) are made; inside a change: after its text. `isTable`: a line
 * end put in that block leaves it one block.
 */
function placeAfterChanges(place: FindPlace, changes: readonly FindChange[], isTable: (block: number) => boolean = () => false): FindPlace {
  // the end of the last change passed: where it was, and where it is now
  let old: FindPlace | null = null
  let now: FindPlace = place
  const moved = (from: FindPlace): FindPlace =>
    !old ? from : from.block === old.block ? { block: now.block, offset: now.offset + from.offset - old.offset }
    : { block: from.block + now.block - old.block, offset: from.offset }
  for (const change of changes) {
    const order = comparePlaces(change.start, place)
    if (order > 0 || (order === 0 && !isEmptyRange(change))) break
    const start = moved(change.start)
    const lines = change.text.split(/\r\n|\r|\n/)
    const end = lines.length === 1 || isTable(change.start.block) ? { block: start.block, offset: start.offset + change.text.length }
      : { block: start.block + lines.length - 1, offset: lines[lines.length - 1]!.length }
    old = change.end
    now = end
    if (comparePlaces(place, change.end) < 0) return end
  }
  return moved(place)
}

/** The service's cellPlaces for a table of so many columns with one stretch of text a cell (DocxTableEditor.CellsBetween: the rectangle; cells side by side in the text are one stretch). */
function cellPlacesOf(text: string, [from, to]: readonly number[], columns: number): number[] {
  const cells: [number, number][] = []
  for (const cell of text.split('\x07')) { const start = cells.length ? cells.at(-1)![1] + 1 : 0; cells.push([start, start + cell.length]) }
  const [one, other] = [from!, to!].map((place) => cells.findIndex(([start, end]) => start <= place && place <= end)) as [number, number]
  const left = Math.min(one % columns, other % columns), right = Math.max(one % columns, other % columns), places: number[] = []
  for (let i = one - (one % columns); i <= other - (other % columns) + columns - 1; i++) {
    if (i % columns < left || i % columns > right) continue
    if (places.at(-1) === cells[i]![0] - 1) places[places.length - 1] = cells[i]![1]
    else places.push(...cells[i]!)
  }
  return places
}

const NO_CELLS = { added: 0, removed: 0 }
/** A document of plain paragraphs (a text with \r or \x07: a table; null: no text), edited as the service edits it. */
function setup(blocks: (string | null)[], options: { marks?: Record<number, number[]>; step?: number; plain?: boolean; tellsLeft?: boolean; refuses?: 'FindNotRead'; endless?: { query: string; block: number } } = {}) {
  const query = ref('')
  const doc = { blocks, columns: 3, at: range(0, 0, 0) as FindRange, moves: 0, get selection() { return this.at }, set selection(to: FindRange) { this.at = to; this.moves++ }, isFound: false, edits: 0, reads: 0, plainFinds: 0, actions: [] as string[], isFailing: false, isOpenFailing: false, onSelectionRead: () => {}, onSettled: () => {}, opens: 0, opensGiven: -1, refusal: null as Error | null, stopped: [] as string[], told: 0, onReplace: (_stopId?: string): Promise<void> | void => {} }
  const listeners: Parameters<Parameters<typeof useVsCodeFind>[0]['onBlocksChanged']>[0][] = []
  const errors: unknown[] = []
  scope = effectScope()
  const isActive = ref(true)
  /** The blocks from `start` to `end` as the service joins them for an expression with a line end in it. */
  const joinedBlocks = (search: VsCodeSearch, start: FindPlace, end: FindPlace) => {
    const joined = new JoinedBlocks(search, start.block, start.offset)
    for (let block = start.block; block <= Math.min(end.block, doc.blocks.length - 1); block++) joined.add({ text: doc.blocks[block] ?? null, marks: options.marks?.[block] ?? null, edges: edgesOf(doc.blocks[block] ?? null) }, block === end.block ? end.offset : Infinity)
    return joined
  }
  /** A step at the match without an end: what ends it, as its time does in the service. */
  let endStep: (() => void) | null = null
  const find = scope.run(() => useVsCodeFind({
    query, isActive: () => isActive.value, documentId: () => 'd', blockCount: () => doc.blocks.length, host: ref(null),
    texts: async (from, max, containing) => {
      if (doc.isOpenFailing) doc.opens++      // counted too
      if (doc.isFailing || doc.isOpenFailing) throw new Error('no answer')
      doc.reads++
      const texts = doc.blocks.slice(from, from + Math.min(max, options.step ?? Infinity))
      const next = from + texts.length, edges = texts.map(edgesOf)
      const reachedEnd = next >= doc.blocks.length
      if (containing !== undefined) texts.forEach((text, i) => { if (!text?.toLowerCase().includes(containing.toLowerCase()) && !text?.includes('\u00ad')) texts[i] = null })
      return { texts, marks: texts.map((_, i) => options.marks?.[from + i] ?? null), edges, nextBlock: reachedEnd ? -1 : next, reachedEnd }
    },
    cellPlaces: async (block, cells) => cellPlacesOf(doc.blocks[block]!, cells, doc.columns),
    // the service's answers, made with the page's own matcher (the two are held against each other elsewhere)
    plainMatches: !options.plain ? undefined : async (asked, from, fromOffset, end, endOffset, limit, more) => {
      doc.plainFinds++
      if (asked.isRegex && options.refuses) return { places: [], nextBlock: -1, refused: options.refuses }
      const search = parseSearch(asked)!
      const pattern = more?.replaceText === undefined ? null : asked.isRegex ? ReplacePattern.parse(more.replaceText) : ReplacePattern.fromStaticValue(more.replaceText)
      const places: number[] = [], lengths: number[] = [], texts: string[] = []
      if (search.multiline) {
        const joined = joinedBlocks(search, at(more!.startBlock!, more!.startOffset!), at(end, more?.seesLines ? Infinity : endOffset)), ends: number[] = []
        const next = more?.seesLines ? joined.next(at(from, fromOffset)) : null
        const all = (more?.seesLines ? (next && comparePlaces(next.end, at(end, endOffset)) <= 0 ? [next] : []) : joined.matches(true, Infinity)).filter((match) => comparePlaces(match.start, at(from, fromOffset)) >= 0)
        const until = from + (options.step ?? Infinity), inStep = all.filter((match) => match.start.block < until || more?.seesLines).slice(0, limit)
        for (const match of inStep) {
          places.push(match.start.block, match.start.offset)
          ends.push(match.end.block, match.end.offset)
          if (pattern) texts.push(pattern.build(match.groups, more?.preserveCase))
        }
        const last = inStep.at(-1)?.end, isGoingOn = !!last && last.block >= until
        return { places, ends, texts: pattern ? texts : null, nextBlock: more?.seesLines || until > end ? -1 : isGoingOn ? last.block : until, nextOffset: isGoingOn ? last.offset : -1 }
      }
      let block = from
      const endless = options.endless?.query === asked.query && options.endless.block >= from && options.endless.block <= end ? options.endless.block : null
      if (endless !== null) end = endless - 1
      for (; block <= end && block < from + (options.step ?? Infinity) && places.length / 2 < limit; block++) {
        const content = { text: doc.blocks[block] ?? null, marks: options.marks?.[block] ?? null }
        const first = block === from ? fromOffset : 0, last = block === end ? endOffset : Infinity
        const next = more?.seesLines && !more.cells ? nextInBlock(search, block, content, first, last) : null
        const cells = more?.cells ? cellPlacesOf(content.text!, more.cells, doc.columns) : null
        for (const match of more?.seesLines && !cells ? (next ? [next] : []) : matchesInBlock(search, block, content, first, last, true, Infinity)) {
          if (cells && !isInCells({ from: 0, to: 0, isCell: false, places: cells }, match)) continue
          places.push(block, match.start.offset)
          lengths.push(match.end.offset - match.start.offset)
          if (pattern) texts.push(pattern.build(match.groups, more?.preserveCase))
        }
      }
      if (endless !== null && block === endless && places.length / 2 < limit) {
        await new Promise<void>((resolve) => { endStep = resolve })
        return { places, lengths, texts: pattern ? texts : null, nextBlock: endless }
      }
      return { places, lengths, texts: pattern ? texts : null, nextBlock: endless !== null || block <= end ? block : -1 }
    },
    selection: async () => { doc.onSelectionRead(); await Promise.resolve(); return doc.selection },
    select: async (to) => { doc.selection = to; doc.isFound = true },
    isSelectionFound: () => doc.isFound,
    settled: async () => { doc.onSettled() },
    stopReplace: async (stopId) => { doc.stopped.push(stopId) },
    isStopped: (error) => error === stoppedError,
    isNotRead: (error) => error === notReadError,
    onStopped: () => { doc.told++ },
    refusedBlock: (error) => error === doc.refusal ? 2 : null,
    opens: () => doc.opens,
    replace: async (action, opens) => {
      doc.opensGiven = opens!
      doc.actions.push(action.action)
      if (doc.refusal) throw doc.refusal
      await doc.onReplace(action.action === 'replacePlain' ? action.stopId : undefined)
      doc.edits++
      const count = doc.blocks.length
      let changes: FindChange[] = []
      if (action.action === 'replacePlain') {
        const search = parseSearch(action)!, pattern = action.isRegex ? ReplacePattern.parse(action.text) : ReplacePattern.fromStaticValue(action.text), found: FindMatch[] = []
        if (action.isRegex && options.refuses) throw notReadError
        if (search.multiline) found.push(...joinedBlocks(search, at(action.block, action.offset), at(action.endBlock, action.endOffset)).matches(true, Infinity))
        else for (let block = action.block; block <= action.endBlock; block++)
          found.push(...matchesInBlock(search, block, { text: doc.blocks[block]!, marks: options.marks?.[block] ?? null }, block === action.block ? action.offset : 0, block === action.endBlock ? action.endOffset : Infinity, true, Infinity))
        if (action.cells) { const places = cellPlacesOf(doc.blocks[action.block]!, action.cells, doc.columns); found.splice(0, Infinity, ...found.filter((match) => isInCells({ from: 0, to: 0, isCell: false, places }, match))) }
        changes = found.map((match) => ({ start: match.start, end: match.end, text: pattern.build(match.groups, action.preserveCase) }))
      } else {
        const { places, replacements } = action
        for (let i = 0; i < places.length; i += 4) changes.push({ start: at(places[i]!, places[i + 1]!), end: at(places[i + 2]!, places[i + 3]!), text: replacements[i / 4] ?? replacements[0]! })
      }
      const { keep } = action, kept: number[] = []
      for (let i = 0; keep && i < keep.length; i += 2) {
        const place = placeAfterChanges(at(keep[i]!, keep[i + 1]!), changes, (block) => isTableText(doc.blocks[block]!))
        kept.push(place.block, place.offset)
      }
      for (const { start, end, text: put } of [...changes].reverse()) {
        const text = doc.blocks[start.block]!.slice(0, start.offset) + put + doc.blocks[end.block]!.slice(end.offset)
        doc.blocks.splice(start.block, end.block - start.block + 1, ...(isTableText(doc.blocks[start.block]!) ? [text] : text.split('\n')))
      }
      for (const listener of listeners) listener(action.block, action.endBlock, action.endBlock + doc.blocks.length - count, NO_CELLS)
      return { hasNoMatchLeft: action.action === 'replacePlain' && !!options.tellsLeft && !action.text.includes(action.query), kept: keep && kept } as never
    },
    userMoves: () => doc.moves,
    onBlocksChanged: (listener) => { listeners.push(listener); return () => {} },
    onError: (_, error) => errors.push(error),
  }))!
  find.matchCase.value = find.wholeWord.value = find.isRegex.value = find.preserveCase.value = false
  const idle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
  const type = async (text: string) => { find.typeQuery(text); await idle() }
  const caret = async (place: FindPlace) => { doc.selection = { start: place, end: place }; doc.isFound = false; await find.takeStartPosition() }
  const cellsIn = (text: string) => text.split('\x07').length
  const edit = (block: number, text: string, cells?: { added: number; removed: number }) => {
    const more = cellsIn(text) - cellsIn(doc.blocks[block]!)
    doc.blocks[block] = text
    for (const listener of listeners) listener(block, block, block, cells ?? { added: Math.max(0, more), removed: Math.max(0, -more) })
  }
  /** A change of a block told without a word of its cells. */
  const tell = (block: number) => { for (const listener of listeners) listener(block, block, block, undefined) }
  const change = (first: number, oldLast: number, texts: string[]) => {
    doc.blocks.splice(first, oldLast - first + 1, ...texts)
    for (const listener of listeners) listener(first, oldLast, first + texts.length - 1, NO_CELLS)
  }
  const count = () => `${find.position.value || '?'}/${find.matchCount.value}`
  return { find, query, doc, errors, idle, type, caret, edit, tell, change, count, isActive, isHeld: () => endStep !== null, endStep: () => { endStep?.(); endStep = null } }
}

describe('useVsCodeFind', () => {
  // the answers are LibreOffice's, run (FastDocView NOTES.md, "Find in selected cells")
  describe.each([['the page', false, undefined], ['the service', true, undefined], ['the page, the service not reading it', true, 'FindNotRead' as const]])('in selected cells, searched in %s', (_, plain, refuses) => {
    const CELLS = 'xa\x07xb\x07xc\x07xd\x07xe xe\x07xf\x07xg\x07xh\x07xi'
    const selected = async (from: string, to: string) => {
      const made = setup(['xa', CELLS, 'xz'], { plain, refuses })
      if (refuses) made.find.isRegex.value = true
      made.doc.selection = range(1, CELLS.indexOf(from), CELLS.indexOf(to) + 2)
      await made.find.seed(true, true)
      await made.type('x')
      return made
    }

    it.each([
      ['xa', 'xe', 'Qa\x07Qb\x07xc\x07Qd\x07Qe Qe\x07xf\x07xg\x07xh\x07xi'], ['xb', 'xd', 'Qa\x07Qb\x07xc\x07Qd\x07Qe Qe\x07xf\x07xg\x07xh\x07xi'],
      ['xb', 'xf', 'xa\x07Qb\x07Qc\x07xd\x07Qe Qe\x07Qf\x07xg\x07xh\x07xi'], ['xb', 'xe', 'xa\x07Qb\x07xc\x07xd\x07Qe Qe\x07xf\x07xg\x07xh\x07xi'],
    ])('from %s to %s: those alone are counted and replaced, and the cells are searched on', async (from, to, expected) => {
      const { find, doc, idle, type, errors } = await selected(from, to)
      expect(find.matchCount.value).toBe(expected.split('Q').length - 1)
      find.replaceText.value = 'Q'
      await find.replaceAll()
      await idle()
      expect(doc.blocks).toEqual(['xa', expected, 'xz'])
      await type('Q')
      expect(find.matchCount.value).toBe(expected.split('Q').length - 1)
      expect(errors).toEqual([])
    })

    it('the cells in between and those outside are stepped over, both ways and around, from the first cell on', async () => {
      const { find, doc, idle } = await selected('xb', 'xd')
      doc.selection = range(1, CELLS.indexOf('xb'), CELLS.indexOf('xd') + 2)      // the user's again
      doc.isFound = false
      const seen: number[] = []
      for (let i = 0; i < 6; i++) { await find.step('forward'); await idle(); seen.push(doc.selection.start.offset) }
      expect(seen).toEqual(['xa', 'xb', 'xd', 'xe', ' xe'].map((text) => CELLS.indexOf(text) + (text[0] === ' ' ? 1 : 0)).concat(0))
      await find.step('backward')
      expect(doc.selection.start.offset).toBe(CELLS.indexOf(' xe') + 1)
    })

    it('letters typed while the selection the box was opened from is still read: searched in the cells', async () => {
      const made = setup(['xa', CELLS, 'xz'], { plain, refuses })
      if (refuses) made.find.isRegex.value = true
      made.doc.selection = range(1, CELLS.indexOf('xb'), CELLS.indexOf('xe') + 2)
      const opened = made.find.takeSelection(true)
      made.find.typeQuery('x')
      const stepped = made.find.step('forward')
      await opened
      await stepped
      await made.idle()
      expect(made.find.matchCount.value).toBe(3)
      expect(made.doc.selection.start).toEqual(at(1, CELLS.indexOf('xe')))
    })

    it('replacing one after the other goes from cell to cell', async () => {
      const { find, doc, idle } = await selected('xb', 'xe')
      find.replaceText.value = 'long'
      for (let i = 0; i < 4; i++) { await find.replaceOne(); await idle() }
      expect(doc.blocks[1]).toBe('xa\x07longb\x07xc\x07xd\x07longe longe\x07xf\x07xg\x07xh\x07xi')
    })

    // rows and columns that come and go, as a command, its undo or another window makes them: the scope stays on its cells
    it.each([
      ['a row above', 'xb', 'xe', (rows: string[][]) => [['', '', ''], ...rows], 'xb xe xe'],
      ['a row below', 'xb', 'xe', (rows: string[][]) => [rows[0]!, rows[1]!, ['', '', ''], rows[2]!], 'xb xe xe'],
      ['a row between them', 'xb', 'xe', (rows: string[][]) => [rows[0]!, ['', '', ''], rows[1]!, rows[2]!], 'xb xe xe'],
      ['a column before', 'xb', 'xe', (rows: string[][]) => rows.map((row) => ['', ...row]), 'xb xe xe', 4],
      ['the first row taken out', 'xe', 'xh', (rows: string[][]) => rows.slice(1), 'xe xe xh'],
      ['one of its rows taken out', 'xb', 'xh', (rows: string[][]) => [rows[0]!, rows[2]!], 'xb xh'],
      ['all its rows taken out', 'xb', 'xe', (rows: string[][]) => [rows[2]!], ''],
    ])('%s: the same cells are searched, and again when it is taken back', async (_, from, to, change, expected, columns = 3) => {
      const { find, doc, edit, idle } = await selected(from, to), rows = [0, 1, 2].map((row) => CELLS.split('\x07').slice(3 * row, 3 * row + 3))
      doc.isFound = true
      const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 200)); await idle() }
      doc.columns = columns
      edit(1, change(rows).map((row) => row.join('\x07')).join('\x07'))
      await settle()
      expect(find.matchCount.value).toBe(expected.split('x').length - 1)
      find.replaceText.value = 'Q'
      await find.replaceAll()
      await settle()
      expect(doc.blocks[1]!.split(/[\x07 ]/).filter((text) => text[0] === 'Q').join(' ')).toBe(expected.replace(/x/g, 'Q'))
      if (!expected) return
      // the replace, then the rows
      edit(1, change(rows).map((row) => row.join('\x07')).join('\x07'))
      await settle()
      doc.columns = 3
      edit(1, CELLS)
      await settle()
      expect(find.matchCount.value).toBe(from === 'xb' && to === 'xh' ? 4 : 3)
    })

    // cells whose texts do not tell them apart: never one that was not selected; where it is not sure which they are, none
    const ones = (rows: number, columns: number) => Array.from({ length: rows }, () => new Array<string>(columns).fill('x'))
    const put = (rows: string[][], at: number) => rows.map((row) => [...row.slice(0, at), '', ...row.slice(at)])
    it.each<[string, (rows: string[][]) => string[][], number, string, { added: number; removed: number }?]>([
      ['a column left of them', (rows) => put(rows, 0), 4, '  Q Q'],
      ['a column between them', (rows) => put(rows, 2), 4, ' Q  Q'],
      ['a column right of them', (rows) => put(rows, 3), 4, ' Q Q '],
      ['a row above', (rows) => [['', '', ''], ...rows], 3, '    Q Q'],
      ['a column taken out: any may have been', (rows) => rows.map((row) => row.slice(1)), 2, ''],
      ['a column of others put in and one taken out in one step', (rows) => rows, 3, '', { added: 3, removed: 3 }],
    ])('equal texts, %s, then Replace All, and the same when it is taken back', async (_, change, columns, expected, cells) => {
      for (const [isTakenBack, isHeld] of [[false, false], [true, false], [false, true], [true, true]]) {      // (held: the cells are the user's selection still, kept while the box has the focus)
        const table = (rows: string[][]) => rows.map((row) => row.join('\x07')).join('\x07'), text = table(ones(3, 3)), made = setup(['x', text, 'x'], { plain, refuses }), { find, doc, edit, idle, type } = made
        const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 200)); await idle() }
        if (refuses) find.isRegex.value = true
        doc.selection = range(1, 2, 11)       // the second and the third cell of the first two rows
        await find.seed(true, true)
        await type('x')
        expect(find.matchCount.value).toBe(4)
        doc.isFound = !isHeld
        if (isHeld) doc.selection = range(1, 2, 11), await find.seed(true, true), await idle()
        doc.columns = columns
        const changed = change(ones(3, 3))
        edit(1, cells ? changed.map((row, i) => (i ? row : ['', ...row.slice(1)]).join('\x07')).join('\x07') : table(changed), cells)
        await settle()
        if (isTakenBack) {
          doc.columns = 3
          edit(1, text, cells)
          await settle()
        }
        const before = doc.blocks[1]!
        find.replaceText.value = 'Q'
        await find.replaceAll()
        await settle()
        expect(doc.blocks.filter((_, i) => i !== 1)).toEqual(['x', 'x'])
        const rowOf = (row: number, width: number) => doc.blocks[1]!.split('\x07').slice(row * width, row * width + width).map((one) => (one === 'x' ? '' : one)).join(' ')
        if (!expected) expect(doc.blocks[1]).toBe(before)
        else if (isTakenBack) expect([rowOf(0, 3), rowOf(1, 3), rowOf(2, 3)]).toEqual([' Q Q', ' Q Q', '  '])
        else expect(doc.blocks[1]!.split('Q').length - 1).toBe(4)
        if (expected && !isTakenBack) expect(rowOf(0, columns) + (columns === 3 ? ` ${rowOf(1, 3)}` : '')).toBe(expected)
      }
    })

    it('a text changed and a column put in before the scope is read again: not known which cells, so none', async () => {
      const made = setup(['x\x07x\x07x'], { plain, refuses }), { find, doc, edit, idle, type } = made
      if (refuses) find.isRegex.value = true
      doc.selection = range(0, 2, 5)
      await find.seed(true, true)
      await type('x')
      expect(find.matchCount.value).toBe(2)
      // (the first cell of the four is new, with the text the second one had)
      edit(0, 'y\x07x\x07x')
      edit(0, '\x07y\x07x\x07x')
      edit(0, 'x\x07y\x07x\x07x')
      await new Promise((resolve) => setTimeout(resolve, 200))
      await idle()
      expect(find.matchCount.value).toBe(0)
    })

    it.each([['x', false], ['^', true]])('the cells gone, %s: nothing is found or replaced, nor when they are back, until the user selects', async (query, isRegex) => {
      const { find, doc, edit, idle, type } = await selected('xb', 'xe'), settle = async () => { await new Promise((resolve) => setTimeout(resolve, 200)); await idle() }
      find.isRegex.value = isRegex || !!refuses
      await type(query)
      expect(find.matchCount.value).toBeGreaterThan(0)
      find.replaceText.value = 'Q'
      for (const text of ['x', CELLS]) {
        edit(1, text)
        doc.at = range(1, 0, 0)       // (the caret the redrawing left: not the user's)
        await settle()
        await find.takeScope()
        await settle()
        expect(find.matchCount.value).toBe(0)
        await find.replaceOne()
        await find.replaceAll()
        await settle()
        expect(doc.blocks).toEqual(['xa', text, 'xz'])
      }
      doc.selection = range(1, 0, CELLS.indexOf('xb') + 2)
      doc.isFound = false
      await find.takeScope()
      await settle()
      expect(find.matchCount.value).toBe(2)
    })

    it('a change that does not say which cells came or went ends it, the text the same too', async () => {
      const { find, doc, tell, idle } = await selected('xb', 'xe')
      tell(1)
      await new Promise((resolve) => setTimeout(resolve, 200))
      await idle()
      expect(find.matchCount.value).toBe(0)
      find.replaceText.value = 'Q'
      await find.replaceAll()
      expect(doc.blocks[1]).toBe(CELLS)
    })

    it('typing in a cell and a row put in above keep the same cells', async () => {
      const { find, doc, edit, idle } = await selected('xb', 'xe')
      doc.isFound = true
      edit(1, CELLS.replace('xb', 'xxxb'))
      await new Promise((resolve) => setTimeout(resolve, 200))
      await idle()
      expect(find.matchCount.value).toBe(5)
      edit(1, `x\x07x\x07x\x07${CELLS.replace('xb', 'xxxb')}`)
      await new Promise((resolve) => setTimeout(resolve, 200))
      await idle()
      expect(find.matchCount.value).toBe(5)
      edit(1, 'x')      // the table gone
      await new Promise((resolve) => setTimeout(resolve, 200))
      await idle()
      expect(find.matchCount.value).toBe(0)
    })
  })

  it('the file opened again since the matches were found, no block told: Replace All searches the text there is now', async () => {
    const { find, doc, type, idle } = setup(['ab ab', 'x'])
    await type('ab')
    doc.blocks[0] = 'xxab'
    doc.opens++
    find.replaceText.value = 'c'
    await find.replaceAll()
    await idle()
    expect(doc.blocks).toEqual(['xxc', 'x'])
    expect(doc.opensGiven).toBe(1)
  })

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

  it('the file cannot be opened again: a command searches once more, told, and ends; the next one finds again', async () => {
    const { find, doc, type, idle, errors } = setup(['ab ab', 'x'])
    await type('ab')
    doc.isOpenFailing = true
    doc.opens++
    find.replaceText.value = 'c'
    await find.replaceAll()
    await find.step('forward')
    await idle()
    expect(errors.length).toBeLessThan(6)
    expect(find.isReplacing.value).toBe(false)
    expect(doc.edits).toBe(0)
    doc.isOpenFailing = false
    await find.replaceAll()
    expect(doc.blocks).toEqual(['c c', 'x'])
  })

  it.each([['the page', false], ['the service', true]])('a line break and a paragraph end in one match are each put back as they were: %s', async (_, plain) => {
    const { find, doc, type, idle } = setup(['a\nb', 'c'], { plain })
    find.isRegex.value = true
    await type('(a\\nb\\n)(c)')
    find.replaceText.value = '$1-$2'
    await find.replaceAll()
    await idle()
    expect(doc.blocks).toEqual(['a\u2028b', '-c'])
  })

  it.each([[1], [2], [Infinity]])('an expression with a line end, searched in the service in steps of %s blocks: found, stepped through both ways and replaced as over the joined text', async (step) => {
    const texts = ['a', '', '', 'b', 'a', 'b', 'x a', '', 'b y']
    const { find, doc, type, idle, caret, errors, count } = setup([...texts], { plain: true, step })
    find.isRegex.value = true
    await caret(at(3, 1))
    await type('(a)\\n+(b)')
    expect([errors, doc.reads, doc.selection, count()]).toEqual([[], 0, range(4, 0, 1, 5), '2/3'])
    await find.step('forward')
    expect(doc.selection).toEqual(range(6, 2, 1, 8))
    await find.step('forward')
    expect(doc.selection).toEqual(range(0, 0, 1, 3))
    await find.step('backward')
    expect(doc.selection).toEqual(range(6, 2, 1, 8))
    find.replaceText.value = '$2\\n$1'
    await find.replaceOne()
    await idle()
    expect([doc.blocks, doc.actions]).toEqual([['a', '', '', 'b', 'a', 'b', 'x b', 'a y'], ['replaceEach']])
    doc.selection = range(4, 1, 3, 7)
    await find.replaceAll()
    await idle()
    expect([errors, doc.blocks, doc.actions, doc.selection]).toEqual([[], ['b', 'a', 'b', 'a', 'x b', 'a y'], ['replaceEach', 'replacePlain'], range(3, 1, 3, 5)])
  })

  it('a lookbehind over a line end: the match the list holds is stepped to and replaced', async () => {
    const { find, doc, type, idle, errors } = setup(['a', 'b', 'c', 'b'], { plain: true })
    find.isRegex.value = true
    await type('(?<=a\\n)b')
    expect(doc.selection).toEqual(range(1, 0, 1))
    find.replaceText.value = 'x'
    await find.replaceOne()
    await idle()
    expect([errors, doc.blocks]).toEqual([[], ['a', 'x', 'c', 'b']])
  })

  it('a text over two lines, no expression: sent as one, its new text as it is typed', async () => {
    const { find, doc, type, idle, errors } = setup(['a.', '$b', 'a.', '$b', 'ax', '$b'], { plain: true })
    await type('a.\n$b')
    expect([doc.reads, find.matchCount.value]).toEqual([0, 2])
    find.preserveCase.value = true
    find.replaceText.value = '$1\\n\\'
    await find.replaceAll()
    await idle()
    expect([errors, doc.blocks, doc.actions]).toEqual([[], ['$1\\n\\', '$1\\n\\', 'ax', '$b'], ['replacePlain']])
  })

  it('a Replace All of an expression the service refuses, given before any search told so: searched here', async () => {
    const { find, doc, type, idle, errors, caret } = setup(['ab ab', 'ab'], { plain: true, refuses: 'FindNotRead' })
    find.isRegex.value = true
    await caret(at(0, 0))
    void type('(a)b')
    find.replaceText.value = '$1'
    await find.replaceAll()
    await idle()
    expect([errors, doc.blocks, doc.actions.at(-1)]).toEqual([[], ['a a', 'a'], 'replaceEach'])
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

  it.each([['the page', false], ['the service', true]])('a line break of the paragraph taken in a group is put back as one: %s', async (_, plain) => {
    const { find, doc, type, idle } = setup(['a\nb'], { plain })
    find.isRegex.value = true
    await type('(a\\nb)')
    find.replaceText.value = '<$1>'
    await find.replaceAll()
    await idle()
    expect(doc.blocks).toEqual(['<a\u2028b>'])
  })

  it('a selection ending at a cell\'s start takes that cell, as it is drawn selected', async () => {
    const { find, doc, type } = setup(['ab\x07ab\x07ab'])
    doc.selection = range(0, 0, 6)
    await type('')
    await find.takeScope()
    expect(find.scope.value).toMatchObject(range(0, 0, 8))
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

  it('replace on a listed match: the edit is made with nothing searched before it; a text made from the match is looked for', async () => {
    for (const [isRegex, replaceText, finds, wanted] of [[false, 'x', 0, 'x ab'], [true, 'x', 0, 'x ab'], [true, '$1', 1, 'a ab']] as const) {
      const { find, doc, type, idle, errors } = setup(['ab ab'], { plain: true })
      find.isRegex.value = isRegex
      await type(isRegex ? '(a)b' : 'ab')
      expect(doc.selection).toEqual(range(0, 0, 2))
      find.replaceText.value = replaceText
      const before = doc.plainFinds + doc.reads
      let atEdit = -1
      doc.onReplace = async () => { atEdit = doc.plainFinds + doc.reads }
      await find.replaceOne()
      await idle()
      expect([errors, atEdit - before, doc.blocks]).toEqual([[], finds, [wanted]])
    }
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

  it.each([['the page', false], ['the service', true]])('line ends: \\n joins paragraphs when replaced, a \\n in the replacement splits them: %s', async (_, plain) => {
    const { find, doc, type } = setup(['a', 'b', '', 'c,d'], { plain })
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
    // a paragraph's end inside a cell alone: none at a cell's, nor right before the table (Word: the same)
    await type('\\n')
    expect(find.matchCount.value).toBe(1)
    expect(find.currentMatch.value ?? doc.selection).toMatchObject({ start: at(1, 5), end: at(1, 6) })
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

  it('past the matches listed, a plain text is found and replaced in one step; the caret stays on its text', async () => {
    const { find, doc, type, idle, errors } = setup([...Array(15_000).fill('ab ab x'), 'end'], { step: 4000, plain: true })
    await type('ab')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(find.matchCount.value).toBe(19999)
    doc.selection = { start: at(14_000, 6), end: at(14_000, 6) }
    doc.isFound = false
    doc.reads = 0
    find.replaceText.value = 'long'
    await find.replaceAll()
    await idle()
    expect(errors).toEqual([])
    expect(doc.actions).toEqual(['replacePlain'])
    expect(doc.reads).toBeLessThan(10)
    expect(new Set(doc.blocks)).toEqual(new Set(['long long x', 'end']))
    expect(doc.selection).toEqual({ start: at(14_000, 10), end: at(14_000, 10) })
    expect(find.matchCount.value).toBe(0)
  })

  it('the edit tells that no match is left: the text is not searched again, unless what is asked changed meanwhile', async () => {
    for (const [text, asksAnew, isRead] of [['long', false, false], ['ab-', false, true], ['long', true, true]] as const) {
      const { find, doc, type, query, idle, errors } = setup(Array(15_000).fill('ab ab x'), { step: 4000, plain: true, tellsLeft: true })
      await type('ab')
      await new Promise((resolve) => setTimeout(resolve, 20))
      find.replaceText.value = text
      if (asksAnew) doc.onSelectionRead = () => { doc.onSelectionRead = () => {}; query.value = 'x' }
      doc.plainFinds = 0
      await find.replaceAll()
      await idle()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(errors).toEqual([])
      expect(doc.plainFinds > 0).toBe(isRead)
      expect(find.matchCount.value).toBe(asksAnew ? 15_000 : text === 'long' ? 0 : 19999)
    }
  })

  it('no match is left by the edit, but the text or the scope changed before it was in: searched again', async () => {
    const size = 15_000
    const partOf = (doc: { blocks: (string | null)[] }, end: number) => ({ start: at(0, 0), end: at(end, 7), startText: doc.blocks[0]!, endText: doc.blocks[end]! })
    for (const [name, isScoped, meanwhile, left] of [
      ['typed', false, ({ edit }) => edit(3, 'ab typed'), 1],
      ['a scope set', false, ({ find, doc }) => { find.scope.value = partOf(doc, 10) }, 0],
      ['the scope cleared', true, ({ find }) => { find.scope.value = null }, 2],
    ] as [string, boolean, (made: ReturnType<typeof setup>) => void, number][]) {
      const made = setup([...Array(size).fill('ab ab x'), 'ab ab'], { step: 4000, plain: true, tellsLeft: true })
      const { find, doc, type, idle, errors } = made
      if (isScoped) find.scope.value = partOf(doc, size - 1)
      await type('ab')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(find.matchCount.value, name).toBe(19999)
      find.replaceText.value = 'long'
      doc.onSettled = () => { if (doc.edits === 0) return; doc.onSettled = () => {}; meanwhile(made) }      // once the edit is in
      doc.plainFinds = 0
      await find.replaceAll()
      await new Promise((resolve) => setTimeout(resolve, 300))
      await idle()
      expect(errors, name).toEqual([])
      expect(doc.actions, name).toEqual(['replacePlain'])
      expect(doc.plainFinds, name).toBeGreaterThan(0)
      expect(find.matchCount.value, name).toBe(left)
      scope!.stop()
    }
  })

  it('the file opened again after the search: nothing of the old list is kept, a single changed block notwithstanding', async () => {
    const { find, doc, type, edit, idle } = setup(Array(40).fill('ab'), { plain: true })
    await type('ab')
    doc.blocks[5] = 'none'
    doc.opens++
    edit(20, 'ab ab')
    await new Promise((resolve) => setTimeout(resolve, 200))
    await idle()
    expect(find.matchCount.value).toBe(40)
  })

  it('an expression, its groups and the case kept: found and replaced where the text is, in one step, however few', async () => {
    for (const [isRegex, keepsCase, query, by, expected] of [
      [true, false, '(\\w)(\\w+)', '\\U$1-$2', 'A-b C-d'], [false, true, 'ab', 'xyz', 'xyz Cd'], [true, true, 'c.', 'xyz', 'Ab Xyz'],
    ] as const) {
      const { find, doc, type, idle, errors } = setup(['Ab Cd', 'none'].map((text) => (keepsCase && !isRegex ? text.replace('Ab', 'ab') : text)), { plain: true })
      find.isRegex.value = isRegex
      find.preserveCase.value = keepsCase
      await type(query)
      doc.selection = range(1, 0, 0)
      doc.isFound = false
      find.replaceText.value = by
      await find.replaceAll()
      await idle()
      expect(errors).toEqual([])
      expect(doc.actions).toEqual(['replacePlain'])
      expect(doc.blocks[0]).toBe(expected)
    }
  })

  it('one match replaced by its groups; next and previous asked of the service', async () => {
    const { find, doc, type, idle, errors } = setup(['ab ab', 'ab'], { plain: true })
    find.isRegex.value = true
    await type('(a)(b)')
    find.replaceText.value = '$2$1'
    await find.replaceOne()
    await idle()
    expect(errors).toEqual([])
    expect(doc.blocks).toEqual(['ba ab', 'ab'])
    expect(doc.selection).toEqual(range(0, 3, 5))
  })

  it('Replace All replaces the matches listed, whatever stands before the first one on its line, in the document and in a selection', async () => {
    let seed = 3
    const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n }
    const pick = (from: string[]) => from[random(from.length)]!
    const parts = ['a', 'b', '(a)', '(?<=x)', '(?<!x)', '(?<=^b)', '(?<!^)', '\\b', '\\B', '^', '$', '\\w', '.', '(?=b)', 'a*', '|']
    const cases = [['xa xa', '(?<=x)a'], ['aaa', '\\Ba'], ['xba', '(?<!^)a|^b']] as [string, string][]
    while (cases.length < 400) cases.push([Array.from({ length: 1 + random(8) }, () => pick(['a', 'b', 'x', ' '])).join(''), Array.from({ length: 1 + random(4) }, () => pick(parts)).join('')])
    let replaced = 0
    for (const [text, query] of cases) for (const isScoped of [false, true]) {
      const { find, doc, type, idle, errors } = setup(['none', text, 'xaab'], { plain: true })
      find.isRegex.value = true
      if (isScoped) find.scope.value = { start: at(1, Math.min(1 + random(3), text.length)), end: at(2, 1 + random(3)), startText: text, endText: 'xaab' }
      await type(query)
      const listed = find.found.value.all()
      const expected = [...doc.blocks] as string[]
      for (const { start, end } of [...listed].reverse()) expected[start.block] = expected[start.block]!.slice(0, start.offset) + `[${expected[start.block]!.slice(start.offset, end.offset)}]` + expected[start.block]!.slice(end.offset)
      find.replaceText.value = '[$&]'
      doc.isFound = true      // the selection is the find's: the scope stays
      await find.replaceAll()
      await idle()
      expect([text, query, isScoped, errors, doc.blocks]).toEqual([text, query, isScoped, [], expected])
      if (listed.length > 0) replaced++
      scope!.stop()
    }
    expect(replaced).toBeGreaterThan(200)
  })

  it('a Replace All at work is stopped: nothing changed, the user is told, and the next one is made', async () => {
    const { find, doc, type, idle, errors } = setup(['ab ab', 'ab'], { plain: true })
    find.isRegex.value = true
    await type('(a)b')
    find.replaceText.value = '$1'
    expect(find.runningReplace.value).toBe(null)
    doc.onReplace = (stopId) => {
      find.runningReplace.value!.stop()
      expect(doc.stopped).toEqual([stopId])
      throw stoppedError
    }
    await find.replaceAll()
    await idle()
    expect([errors, doc.told, doc.blocks, find.matchCount.value, find.isReplacing.value, find.runningReplace.value]).toEqual([[], 1, ['ab ab', 'ab'], 3, false, null])
    // stopped before it is sent
    doc.onReplace = () => {}
    doc.onSelectionRead = () => { doc.onSelectionRead = () => {}; find.runningReplace.value!.stop() }
    await find.replaceAll()
    await idle()
    expect([errors, doc.told, doc.actions, doc.blocks]).toEqual([[], 2, ['replacePlain'], ['ab ab', 'ab']])
    await find.replaceAll()
    await idle()
    expect([errors, doc.told, doc.blocks]).toEqual([[], 2, ['a a', 'a']])
  })
  it('an expression the service does not read is searched here, all of it', async () => {
    const here = setup(['ab ab', 'ab'], { plain: true, refuses: 'FindNotRead' })
    here.find.isRegex.value = true
    await here.type('(a)(b)')
    here.find.replaceText.value = '$2$1'
    await here.find.replaceAll()
    await here.idle()
    expect([here.errors, here.doc.actions, here.doc.blocks]).toEqual([[], ['replaceEach'], ['ba ba', 'ba']])
  })

  it('an expression without an end: the next one typed is found at the end of the step, and what was asked of the first one is dropped', async () => {
    const { find, doc, type, idle, errors, isHeld, endStep } = setup(['ab ab', 'ab', 'ab'], { plain: true, endless: { query: '(a+)+b', block: 1 } })
    find.isRegex.value = true
    await type('(a+)+b')
    expect([isHeld(), find.isSearching.value]).toEqual([true, true])
    const next = find.step('forward'), all = find.replaceAll()      // both wait for it
    await idle()
    expect(isHeld()).toBe(true)
    find.replaceText.value = 'x'
    await type('a')
    endStep()
    await Promise.all([next, all])
    await idle()
    expect([errors, doc.actions, doc.blocks, find.matchCount.value, find.isSearching.value]).toEqual([[], [], ['ab ab', 'ab', 'ab'], 4, false])
  })

  it('an expression without an end: closing the bar ends the find', async () => {
    const { find, type, idle, errors, isActive, isHeld, endStep } = setup(['ab ab', 'ab'], { plain: true, endless: { query: '(a+)+b', block: 1 } })
    find.isRegex.value = true
    await type('(a+)+b')
    expect(isHeld()).toBe(true)
    isActive.value = false
    find.close()
    void find.typeQuery('')
    endStep()
    await idle()
    expect([errors, isHeld(), find.isSearching.value]).toEqual([[], false, false])
  })

  it('a Replace All does not wait for the count of the matches: made at once, and one behind a Next that waits for it is stopped with it, told once', async () => {
    const endless = { query: '(a+)+b', block: 1 }
    const { find, doc, type, idle, errors, isHeld } = setup(['ab ab', 'ab'], { plain: true, endless })
    find.isRegex.value = true
    find.replaceText.value = 'x'
    await type('(a+)+b')
    expect(isHeld()).toBe(true)
    await find.replaceAll()
    expect([errors, doc.actions, doc.blocks]).toEqual([[], ['replacePlain'], ['x x', 'x']])
    doc.blocks = ['ab', 'ab']
    await type('b')
    await type('(a+)+b')
    const next = find.step('forward'), all = find.replaceAll(), another = find.replaceAll()
    await idle()
    expect([doc.actions.length, find.runningReplace.value !== null]).toEqual([1, true])
    find.runningReplace.value!.stop()
    await Promise.all([next, all, another])
    expect([errors, doc.told, doc.actions.length, find.isReplacing.value, find.runningReplace.value]).toEqual([[], 1, 1, false, null])
  })

  it.each([['shorter', 'x', ['xx', 'x ab']], ['longer', 'wxyz', ['wxyzwxyz', 'wxyz ab']]])('Replace and Replace All asked together over a selection of two paragraphs, the new text %s: all in it, nothing past it', async (_, text, after) => {
    const { find, doc, type, idle, errors } = setup(['abab', 'ab ab'], { plain: true })
    doc.selection = range(0, 0, 2, 1)
    await find.takeScope()
    await type('ab')
    find.replaceText.value = text
    await find.replaceOne()      // the first match selected
    await idle()
    await Promise.all([find.replaceOne(), find.replaceAll()])
    await idle()
    expect([errors, doc.told, doc.blocks]).toEqual([[], 0, after])
  })

  it('Replace All at once, the caret in the paragraph on which the expression has no end: searched in the service alone, and stopped', async () => {
    const { find, doc, type, idle, errors, caret, isHeld } = setup(['ab', 'aaaa', 'ab'], { plain: true, endless: { query: '(a+)+b', block: 1 } })
    find.isRegex.value = true
    find.replaceText.value = '$1'
    await caret(at(1, 2))
    await type('(a+)+b')
    let end = (_: Error) => {}
    doc.onReplace = () => new Promise<void>((_, no) => { end = no })
    const read = doc.reads, all = find.replaceAll()
    await idle()
    expect([isHeld(), find.isReplacing.value, doc.actions, doc.reads - read]).toEqual([true, true, ['replacePlain'], 0])
    find.runningReplace.value!.stop()
    expect(doc.stopped.length).toBe(1)
    end(stoppedError)
    await all
    expect([errors, doc.told, doc.blocks]).toEqual([[], 1, ['ab', 'aaaa', 'ab']])
    // the count goes on beside it
    expect(find.isSearching.value).toBe(true)
  })

  it('a Replace not sent yet when its page goes: not made, the user told; one sent is made', async () => {
    const { find, doc, type, idle, errors } = setup(['ab ab', 'ab'], { plain: true, endless: { query: '(a+)+b', block: 1 } })
    find.isRegex.value = true
    await type('(a+)+b')
    const one = find.replaceOne()
    await idle()
    scope!.stop()
    await one
    expect([errors, doc.told, doc.actions]).toEqual([[], 1, []])
  })
  it('a Replace that waited for a search: not made of something else typed meanwhile', async () => {
    const { find, doc, type, idle, errors, endStep } = setup(['xy keep', 'aaaa', 'ab'], { plain: true, endless: { query: '(a+)+b', block: 1 } })
    find.isRegex.value = true
    await type('(a+)+b')
    find.replaceText.value = 'NEW'
    const one = find.replaceOne()
    await idle()
    await type('keep')
    endStep()
    await one
    await idle()
    expect([errors, doc.blocks, doc.selection, find.isReplacing.value]).toEqual([[], ['xy keep', 'aaaa', 'ab'], range(0, 3, 7), false])
    await find.replaceOne()
    await idle()
    expect(doc.blocks[0]).toBe('xy NEW')
  })

  it('a Replace at a match without an end past the matches listed: stopped', async () => {
    const { find, doc, type, idle, errors, caret, isHeld, endStep } = setup(['ab '.repeat(20000), 'aaaa', 'ab'], { plain: true, endless: { query: '(a+)+b', block: 1 } })
    find.isRegex.value = true
    await type('(a+)+b')
    expect([find.matchCount.value, find.isSearching.value]).toEqual([19999, false])
    await caret(at(0, 60000))
    const one = find.replaceOne()
    await idle()
    expect([isHeld(), find.isReplacing.value]).toEqual([true, true])
    find.runningReplace.value!.stop()
    endStep()
    await one
    await idle()
    expect([errors, doc.actions, isHeld(), find.isReplacing.value]).toEqual([[], [], false, false])
  })

  it('a step whose time is up, then an edit: searched again with the edit in, no place told twice', async () => {
    vi.useFakeTimers()
    try {
      const endless = { query: 'a+b', block: 1 }
      const { find, type, idle, errors, edit, isHeld, endStep } = setup(['ab ab', 'ab', 'ab'], { plain: true, endless })
      find.isRegex.value = true
      await type('a+b')
      expect(isHeld()).toBe(true)
      // asked for again from the block it was at
      endStep()
      await idle()
      expect([isHeld(), find.isSearching.value, find.isSlow.value]).toEqual([true, true, false])
      vi.advanceTimersByTime(1000)
      expect(find.isSlow.value).toBe(true)
      endless.block = 9
      edit(2, 'ab ab')
      endStep()
      await idle()
      vi.advanceTimersByTime(200)
      await idle()
      expect([errors, find.matchCount.value, find.isSearching.value, find.isSlow.value]).toEqual([[], 5, false, false])
    } finally { vi.useRealTimers() }
  })

  it('a Replace All that takes long is told as slow until it is over; its page gone, it still finishes, one behind it does not and the user is told', async () => {
    vi.useFakeTimers()
    try {
      const { find, doc, type, idle, errors } = setup(['ab ab', 'ab'], { plain: true })
      find.isRegex.value = true
      await type('(a)b')
      find.replaceText.value = '$1'
      let go = () => {}
      doc.onReplace = () => new Promise<void>((resolve) => { go = resolve })
      const all = find.replaceAll(), behind = find.replaceAll()
      await idle()
      expect(find.isReplaceSlow.value).toBe(false)
      vi.advanceTimersByTime(1000)
      expect(find.isReplaceSlow.value).toBe(true)
      scope!.stop()
      go()
      await Promise.all([all, behind])
      expect([errors, doc.stopped, doc.told, doc.blocks, find.isReplaceSlow.value, find.runningReplace.value]).toEqual([[], [], 1, ['a a', 'a'], false, null])
    } finally { vi.useRealTimers() }
  })
  it('a soft hyphen is passed over and goes with its match, an empty paragraph found by ^, $ and ^$ only', async () => {
    for (const plain of [true, false]) {
      const { find, doc, type, idle } = setup(['xa\u00adb', ''], { plain })
      await type('ab')
      expect(find.matchCount.value).toBe(1)
      expect(doc.selection).toEqual(range(0, 1, 4))
      find.isRegex.value = true
      await type('q*')
      expect(find.matchCount.value).toBe(4)
      await type('^$')
      expect(find.matchCount.value).toBe(1)
      await type('ab')
      find.replaceText.value = 'c'
      await find.replaceAll()
      await idle()
      expect(doc.blocks).toEqual(['xc', ''])
    }
  })

  it('a note in the text: a match runs over its mark, the mark alone is none, and a text has it between its letters', async () => {
    for (const plain of [true, false]) {
      const { find, doc, type, idle, errors } = setup(['xaby', 'ab'], { plain, marks: { 0: [2, 2] } })
      await type('ab')
      expect(find.matchCount.value).toBe(1)
      find.isRegex.value = true
      await type('a.b')
      expect([find.matchCount.value, doc.selection]).toEqual([1, range(0, 1, 3)])
      await type('.')
      expect(find.matchCount.value).toBe(6)
      await type('x*')
      expect(find.matchCount.value).toBe(5 + 3)
      await type('(a.b)y')
      find.replaceText.value = '<$1>'
      await find.replaceAll()
      await idle()
      expect([errors, doc.blocks]).toEqual([[], ['x<ab>', 'ab']])
    }
  })

  it('a field in the text is one character no letter matches: a match runs over it and it goes with the match, alone, beside a note and beside a soft hyphen', async () => {
    for (const plain of [true, false])
      for (const [text, marks, query, count, by, expected] of [
        ['a\ufffcb', [1, -1], 'ab', 0, '', ''], ['a\ufffcb ab', [1, -1], '.*', 1, 'X', 'X'], ['a\ufffcb', [1, -1], '\\s|\\w', 2, 'X', 'X\ufffcX'], ['xa\ufffcb', [2, -1], '[^x]+', 1, '<$&>', 'x<ab>'],
        ['a\ufffcb', [1, 1, 1, -1], 'a..b', 1, 'X', 'X'], ['a\ufffcb', [1, 1, 1, -1], 'a.b', 0, '', ''], ['a\ufffc\u00adb', [1, -1], 'a.b', 1, 'X', 'X'], ['a\u00adb\ufffc', [3, -1], 'ab', 1, 'X', 'X\ufffc'],
      ] as [string, number[], string, number, string, string][]) {
        const { find, doc, type, idle, errors } = setup([text, 'none'], { plain, marks: { 0: marks } })
        find.isRegex.value = true
        await type(query)
        const own = find.found.value.all().filter((match) => match.start.block === 0)
        expect([text, query, plain, own.length]).toEqual([text, query, plain, count])
        if (count > 0) {
          doc.selection = range(1, 0, 0)
          doc.isFound = false
          find.replaceText.value = by
          await find.replaceAll()
          await idle()
          expect([errors, doc.blocks[0]]).toEqual([[], expected])
        }
        scope!.stop()
      }
  })

  it('after an edit the list is what a whole search makes, reading only the blocks it changed', async () => {
    let seed = 7
    const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n }
    vi.useFakeTimers()
    try {
      for (const [count, words, plain, isRegex] of [[400, 3, true, false], [400, 3, false, true], [300, 120, true, true]] as const) {
        const line = () => Array.from({ length: random(words + 1) }, () => ['ab', 'cd', 'abab', 'x'][random(4)]!).join(' ')
        const { find, doc, type, change, idle, errors } = setup(Array.from({ length: count }, line), { plain })
        find.isRegex.value = isRegex
        const query = isRegex ? 'a(b)' : 'ab'
        await type(query)
        for (let round = 0; round < 15; round++) {
          for (let edits = 1 + random(3); edits > 0; edits--) {
            const first = random(doc.blocks.length - 4), oldLast = first + random(3)
            change(first, oldLast, Array.from({ length: 1 + random(3) }, line))
          }
          doc.reads = doc.plainFinds = 0
          await vi.advanceTimersByTimeAsync(300)
          await idle()
          expect(doc.reads + doc.plainFinds).toBeLessThan(12)
          const whole = doc.blocks.flatMap((text, block) => matchesInBlock(parseSearch({ query, matchCase: false, wholeWord: false, isRegex })!, block, { text, marks: null }, 0, Infinity, false, Infinity))
          expect(find.matchCount.value).toBe(Math.min(19999, whole.length))
          expect(find.found.value.all()).toEqual(whole.slice(0, 19999))
        }
        expect(errors).toEqual([])
        scope?.stop()
      }
    } finally { vi.useRealTimers() }
  })

  it('all the matches listed are replaced as they are, the text not read again for them', async () => {
    const { find, doc, type, idle } = setup(Array(3000).fill('ab'), { step: 500 })
    await type('ab')
    await new Promise((resolve) => setTimeout(resolve, 20))
    find.replaceText.value = 'ab!'
    doc.reads = 0
    await find.replaceAll()
    await idle()
    expect(doc.blocks.every((text) => text === 'ab!')).toBe(true)
    expect(doc.reads).toBe(6)      // counting them again alone
  })

  it('a search that failed leaves nothing listed: the matches of the one before are never replaced', async () => {
    const { find, doc, type, idle, errors } = setup(['cat dog'])
    await type('cat')
    doc.isFailing = true
    await type('dog')
    doc.isFailing = false
    find.replaceText.value = 'X'
    await find.replaceAll()
    await idle()
    expect(errors.length).toBe(1)
    expect(doc.blocks).toEqual(['cat dog'])
  })

  it('the text changed while Replace All begins: its matches are found again', async () => {
    const { find, doc, type, edit, idle } = setup(['ab cd'])
    await type('ab')
    find.replaceText.value = 'X'
    doc.onSelectionRead = () => { doc.onSelectionRead = () => {}; edit(0, 'QQQab cd') }
    await find.replaceAll()
    await idle()
    expect(doc.blocks).toEqual(['QQQX cd'])
  })

  it('the find box typed in while Replace All begins: what was pressed is what is replaced', async () => {
    const { find, doc, type, query, idle } = setup(Array(20_000).fill('ab a'), { step: 4000, plain: true })
    await type('ab')
    await new Promise((resolve) => setTimeout(resolve, 20))
    find.replaceText.value = 'X'
    doc.onSelectionRead = () => { doc.onSelectionRead = () => {}; query.value = 'a' }
    await find.replaceAll()
    await idle()
    expect(doc.actions).toEqual(['replacePlain'])
    expect(new Set(doc.blocks)).toEqual(new Set(['X a']))
  })
})

describe('a replace refused for one place', () => {
  it('nothing is replaced: that match is selected, and the refusal told', async () => {
    const { find, doc, type, errors, idle } = setup(['ab', 'x', 'c ab ab'])
    await type('ab')
    find.replaceText.value = 'a\nb'
    doc.refusal = new Error('refused')
    await find.replaceAll()
    await idle()
    expect(doc.blocks).toEqual(['ab', 'x', 'c ab ab'])
    expect(doc.selection).toEqual(range(2, 2, 4))
    expect(errors).toEqual([doc.refusal])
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
