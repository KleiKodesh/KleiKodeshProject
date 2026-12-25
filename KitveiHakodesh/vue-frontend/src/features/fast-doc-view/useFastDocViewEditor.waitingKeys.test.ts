// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { showToast } from '@/composables/useToast'
import type { FastDocViewEditorHooks } from './fastDocViewEditing'
import { rootReplaced } from './fastDocViewTypedRoots'
import { replacedBy, textChangeOf, type FastDocViewReplacedRange } from './fastDocViewTextChange'
import { useFastDocViewEditor } from './useFastDocViewEditor'
import type { FastDocViewSpliceListener } from './useFastDocViewDocument'

type Edit = { action: string; block: number; offset: number; length: number; text: string; lines: string[]; endBlock: number; endOffset: number }

let stop: (() => void) | null = null
beforeEach(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } }) })
afterEach(() => { stop?.(); stop = null })

function random(seed: number): (below: number) => number {
  let state = seed * 2654435761 >>> 0
  return (below) => {      // mulberry32
    state = state + 0x6D2B79F5 >>> 0
    let t = Math.imul(state ^ state >>> 15, state | 1)
    t ^= t + Math.imul(t ^ t >>> 7, t | 61)
    return ((t ^ t >>> 14) >>> 0) % below
  }
}

/** A letter or a paragraph's end; a deleted one keeps its place: `next`: what came after it once it went, `put`: what took its place.
 * `madeAt`, `takenAt`: counted by the keys. */
interface Item { char: string; isDeleted: boolean; next?: Item; put?: Item; madeAt?: number; takenAt?: number }
interface Letters { added: Item[]; taken: Item[] }
/** What a key did, and the letter or end the caret stands before once it is taken back; `isAlone`: an undo takes back that key alone,
 * `isBehind`: it was pressed while others waited. */
interface Step extends Letters { before: Item; isAlone: boolean; isBehind?: boolean }

/**
 * The document as if every key acted at once at its own caret. A caret stands before a letter or a paragraph's end, as a cursor of VS Code
 * does when text comes in at it.
 */
class PlainModel {
  private readonly items: Item[] = []
  private before: Item
  private now = 0
  /** The letters a selection was made over. */
  private selected: Item[] | null = null
  readonly steps: Step[] = []
  constructor(readonly start: Item[][]) {
    for (const line of start) this.items.push(...line, { char: '\n', isDeleted: false })
    this.before = this.items[0]!
  }
  private at(): number {
    while (this.before.isDeleted) this.before = this.before.put ?? this.before.next!
    return this.items.indexOf(this.before)
  }
  private take(items: Item[]) {
    for (const item of items) {
      item.isDeleted = true
      item.takenAt = this.now
      item.next = this.items.find((other, index) => index > this.items.indexOf(item) && !other.isDeleted)
    }
    // (the ones after it went with it)
    for (const item of items) while (item.next?.isDeleted) item.next = item.next.next
  }
  private previous() { return this.items.slice(0, this.at()).filter((item) => !item.isDeleted).at(-1) }
  private over(): Item[] {
    const selected = this.selected ?? []
    if (selected.length === 0) return []
    // what was put in between two of them while both were there too
    const isIn = (item: Item) => {
      const at = this.items.indexOf(item), then = selected.filter((other) => !other.isDeleted || other.takenAt! > (item.madeAt ?? 0)).map((other) => this.items.indexOf(other))
      return selected.includes(item) || then.some((other) => other < at) && then.some((other) => other > at)
    }
    return this.items.filter((item) => !item.isDeleted && isIn(item))
  }
  type(char: string): Item {
    const taken = this.cut(false), item: Item = { char, isDeleted: false, madeAt: ++this.now }, at = this.at()
    this.items.splice(at, 0, item)
    if (taken[0]) taken[0].put = item
    this.steps.push({ added: [item], taken, before: this.before, isAlone: char === '\n' })
    return item
  }
  backspace() {
    if (this.selected) { this.cut(false, true); return }
    const item = this.previous()
    if (!item) return
    this.now++
    this.take([item])
    this.steps.push({ added: [], taken: [item], before: this.before, isAlone: item.char === '\n' })
  }
  cut(isAlone = true, isStep = isAlone): Item[] {
    const taken = this.over(), last = taken.at(-1) ?? this.selected?.at(-1)
    this.selected = null
    if (last) this.before = last.isDeleted ? last.next! : last      // (none of its letters left: a caret after them)
    if (taken.length === 0) return taken
    this.before = last!
    this.now++
    this.take(taken)
    this.at()
    if (isStep) this.steps.push({ added: [], taken, before: this.before, isAlone })
    return taken
  }
  undo({ added, taken, before }: Step) {
    if (added[0] && !added[0].isDeleted && taken[0]) added[0].put = taken[0]
    this.selected = null
    this.now++
    this.take(added.filter((item) => !item.isDeleted))
    for (const item of taken) Object.assign(item, { isDeleted: false, put: undefined, madeAt: this.now })
    this.before = before
  }
  /** The file's last step taken back: `letters`, typed or taken out by several keys, the caret then at `place`; false: another key was in it. */
  undoLetters(letters: Letters, place: () => { block: number; offset: number }): boolean {
    const all = [...letters.added, ...letters.taken], steps: Step[] = []
    const isOf = (step: Step) => letters.added.some((item) => step.added.includes(item)) || letters.taken.some((item) => step.taken.includes(item))
    const isWhole = () => all.every((item) => steps.some((step) => step.added.includes(item) || step.taken.includes(item)))
    // (letters typed and taken out again before they were sent are in no step of the file)
    while (this.steps.length > 0 && (!isWhole() || isOf(this.steps.at(-1)!))) steps.unshift(this.steps.pop()!)
    if (all.length === 0 || steps.some((step) => step.isAlone)) { this.steps.push(...steps); return false }
    this.undo({ ...letters, before: this.before, isAlone: false })
    const { block, offset } = place()
    let line = 0, at = 0
    this.before = this.items.find((item) => {
      if (item.isDeleted) return false
      if (line === block && at === offset) return true
      if (item.char === '\n') { line++; at = 0 } else at++
      return false
    })!
    return true
  }
  click(item: Item) { this.before = item; this.selected = null }
  select(items: Item[]) { this.selected = items }
  get isOverLetters() { return this.over().length > 0 }
  private textOf(items: Item[]) { return items.filter((item) => !item.isDeleted).map(({ char }) => char).join('').split('\n') }
  texts() { return this.textOf(this.items).slice(0, -1) }
  place() {
    const before = this.textOf(this.items.slice(0, this.at()))
    return { block: before.length - 1, offset: before.at(-1)!.length }
  }
}

const NOT_READ = { kind: 'paragraph' }
const textOf = (letters: readonly Item[]) => letters.map(({ char }) => char).join('')

/**
 * An editor over a document whose `file` is changed only by the edits, one after the other, each as late as `delay` has it, and whose rows
 * are drawn as the app draws them: another number at the next tick, their new text when `refresh` reads it. Each letter is known as the one
 * the plain model has, so like letters are not taken for each other.
 */
function setUp(start: Item[][], delay: () => Promise<void>) {
  const file = start.map((line) => [...line])
  /** What the page has for each paragraph (undefined: a new one, not read yet), and those to read again. */
  let shown: (Item[] | undefined)[] = [...file]
  let stale = new Set<number>()
  const known = new Map(file.map((line, block) => [block, textOf(line)]))
  /** `redraws`: a paragraph's new drawing goes `in` its old root (the continuous view's v-html), is `another` row, or one that comes a frame after the old went (a page laid out again). */
  const state = { mountsRows: true, redraws: 'another' as 'in' | 'another' | 'later' }
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  document.body.append(host)
  const count = ref(file.length)
  let tell: FastDocViewSpliceListener = () => {}, hooks: FastDocViewEditorHooks | null = null
  let editor: ReturnType<typeof useFastDocViewEditor> | undefined
  const rowAt = (block: number) => host.querySelector<HTMLElement>(`[data-index="${block}"]`)
  const rootOf = (block: number) => rowAt(block)?.querySelector('p') ?? null
  /** The letters each row was drawn with, and those it shows (the browser types in it). */
  const drawnLetters = new WeakMap<Element, Item[]>(), rowLetters = new WeakMap<Element, Item[]>()
  /** The reading each row was drawn from. */
  const drawnFor = new WeakMap<Element, Item[]>()
  const isSame = (a: readonly Item[] | undefined, b: readonly Item[]) => !!a && a.length === b.length && a.every((item, index) => item === b[index])
  /** The rows by what the page has; a row whose text the page has as it was drawn is left alone (Vue). */
  const render = () => {
    for (const row of [...host.children]) if (shown[Number((row as HTMLElement).dataset.index)] === undefined) row.remove()
    shown.forEach((letters, block) => {
      if (letters === undefined) return
      const old = rowAt(block)
      if (old && !drawnLetters.has(old) && isSame(rowLetters.get(old), letters)) drawnLetters.set(old, letters)
      if (old && isSame(drawnLetters.get(old), letters) && !(state.redraws !== 'another' && drawnFor.get(old) !== letters)) return
      if (old && state.redraws === 'in') {
        old.querySelector('p')!.textContent = textOf(letters)
        drawnLetters.set(old, letters)
        drawnFor.set(old, letters)
        rowLetters.set(old, [...letters])
        return
      }
      const row = document.createElement('div')
      row.dataset.index = String(block)
      row.innerHTML = '<div data-fast-doc-view-text-root><p></p></div>'
      row.querySelector('p')!.textContent = textOf(letters)
      drawnLetters.set(row, letters)
      drawnFor.set(row, letters)
      rowLetters.set(row, [...letters])
      if (old && state.redraws === 'later') {
        old.remove()
        setTimeout(() => {
          rowAt(block)?.remove()
          host.insertBefore(row, [...host.children].find((other) => Number((other as HTMLElement).dataset.index) > block) ?? null)
          editor?.keepCaret()
        }, 16)
      } else if (old) {
        old.replaceWith(row)
        rootReplaced(old.querySelector('[data-fast-doc-view-text-root]')!)
      } else host.insertBefore(row, [...host.children].find((other) => Number((other as HTMLElement).dataset.index) > block) ?? null)
    })
    editor?.keepCaret()
  }
  /** Drawn from what the page has now, whatever was typed in the row. */
  const redraw = (block: number) => { const row = rowAt(block); if (row) drawnLetters.delete(row) }
  /** An Enter, a join or a cut the page drew, and what the rows it was made on showed. */
  let drawnStructures = 0, structuresInFile = 0, rowsBefore: { first: number; letters: Item[][] } | null = null
  const refresh = () => {
    if (!state.mountsRows) return
    // (the file has no Enter or join drawn here and not sent yet: its blocks are read once it has)
    if (structuresInFile === drawnStructures) for (const block of [...stale]) if (!editor?.isBlockHeld(block)) { stale.delete(block); shown[block] = [...file[block]!]; redraw(block) }
    render()
  }
  /** An edit the page did not draw, told and drawn as useFastDocViewDocument does. */
  const spliced = (first: number, oldLast: number, newLast: number, change: Parameters<FastDocViewSpliceListener>[4], replaced?: FastDocViewReplacedRange) => {
    const shift = newLast - oldLast, kept = shown.slice(first, Math.min(oldLast, newLast) + 1)
    shown.splice(first, oldLast - first + 1, ...kept, ...Array.from({ length: newLast - first + 1 - kept.length }, () => undefined))
    stale = new Set([...stale].filter((block) => block < first || block > oldLast).map((block) => block > oldLast ? block + shift : block))
    for (let block = first; block <= newLast; block++) stale.add(block)
    count.value = shown.length
    tell(first, oldLast, newLast, true, change, replaced)
    known.clear()
    hooks!.beforeRedraw()
    void nextTick(render)
    setTimeout(refresh)
  }
  /** What each undo takes back: the edits made, one a step. */
  const undos: { letters: Letters; place: { block: number; offset: number }; undo: () => object }[] = []
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(work: () => T): Promise<T> => {
    const done = queue.then(delay).then(work)
    queue = done.catch(() => {})
    return done
  }
  /** The letters typed that the browser did not draw, in the order they were typed. */
  const typedAhead: Item[] = []
  /** Replaces a range of `lines` by letters, paragraphs apart; returns the ones taken out. */
  const put = (lines: Item[][], first: number, offset: number, last: number, endOffset: number, now: Item[][]) => {
    if (offset > lines[first]!.length || endOffset > lines[last]!.length) throw new Error('past the text')
    const was = lines.slice(first, last + 1), made = now.map((line) => [...line])
    made[0] = [...was[0]!.slice(0, offset), ...made[0]!]
    made[made.length - 1] = [...made.at(-1)!, ...was.at(-1)!.slice(endOffset)]
    lines.splice(first, was.length, ...made)
    return was
  }
  const replace = (block: number, offset: number, endBlock: number, endOffset: number, now: Item[][]) => {
    const was = put(file, block, offset, endBlock, endOffset, now)
    const taken = was.flatMap((line, index) => line.slice(index === 0 ? offset : 0, index === was.length - 1 ? endOffset : undefined))
    undos.push({
      letters: { added: now.flat(), taken }, place: { block: endBlock, offset: endOffset },
      undo: () => {
        file.splice(block, now.length, ...was)
        spliced(block, block + now.length - 1, endBlock, () => null)
        return { caretBlock: endBlock, caretOffset: endOffset }
      },
    })
  }
  let editsGiven = 0
  const edit = vi.fn((asked: Edit, drawn?: { text?: string }, _madeBy?: object, inTurn?: (action: Edit) => Edit) => {
    // (useNotebookDocument.ts edit: what the page drew is known at once)
    if (drawn?.text !== undefined && asked.action === 'text') known.set(asked.block, drawn.text)
    else if (!drawn && asked.action === 'text') known.delete(asked.block)
    editsGiven++
    // the letters it puts in: the row's own, or those that waited
    const row = drawn && asked.action === 'text' ? rowLetters.get(rowAt(asked.block)!) : undefined
    const typed = row?.slice(asked.offset, asked.offset + asked.text.length)
    if (drawn && asked.action !== 'text') {
      const { first, letters } = rowsBefore!
      if (asked.action === 'split') put(letters, 0, asked.offset, 0, asked.offset, [[], []])
      else if (asked.action === 'join') put(letters, 0, letters[0]!.length, 1, 0, [[]])
      else put(letters, 0, asked.offset, letters.length - 1, asked.endOffset, asked.lines.map(() => []))
      letters.forEach((line, index) => { shown[first + index] = line; redraw(first + index) })
    }
    return enqueue(() => {
      const action = inTurn?.(asked) ?? asked, { block } = action
      if (action.action === 'undo') return undos.pop()?.undo() ?? { caretBlock: -1 }
      if (action.action === 'format') {
        const { endBlock, endOffset, offset } = action
        const redrawn = () => { for (let at = block; at <= endBlock; at++) file[at] = [...file[at]!]; spliced(block, endBlock, endBlock, () => 'none') }
        undos.push({ letters: { added: [], taken: [] }, place: { block: endBlock, offset: endOffset }, undo: () => {
          redrawn()
          return { caretBlock: endBlock, caretOffset: endOffset, selectionStartBlock: block, selectionStartOffset: offset }
        } })
        redrawn()
        return { caretBlock: block }
      }
      const letters = (text: string) => typed ?? [...text].map((char) => {
        const item = typedAhead.shift()
        if (item?.char !== char) throw new Error(`put in ${char}, typed ${item?.char}`)
        return item
      })
      const joinedAt = action.action === 'join' ? { block: block + 1, offset: file[block]!.length } : undefined
      if (action.action === 'text') replace(block, action.offset, block, action.offset + action.length, [letters(action.text)])
      else if (action.action === 'split') replace(block, action.offset, block, action.offset, [[], []])
      else if (action.action === 'join') replace(block, file[block]!.length, block + 1, 0, [[]])
      else if (action.action === 'replace') replace(block, action.offset, action.endBlock, action.endOffset, action.lines.map(letters))
      else throw new Error(action.action)
      if (drawn) {
        if (action.action !== 'text') { structuresInFile++; setTimeout(refresh) }
        else stale.add(block)      // (its row keeps what the browser typed, the page what it read before)
        return { caretBlock: block }
      }
      const last = action.action === 'replace' ? action.endBlock : action.action === 'join' ? block + 1 : block
      const lines = action.action === 'split' ? 2 : action.action === 'replace' ? action.lines.length : 1
      const change = textChangeOf(action as never)
      spliced(block, last, block + lines - 1, () => change ?? null, change ? undefined : replacedBy(action as never, joinedAt))
      return { caretBlock: block }
    })
  })
  const session = {
    filePath: 'x.docx', edit,
    drawLocally: vi.fn((_first: number, _was: number, now: [number, string][]) => { drawnStructures++; known.clear(); for (const [block, text] of now) known.set(block, text) }),
    paragraphText: vi.fn((block: number): Promise<string> => {
      if (known.has(block)) return Promise.resolve(known.get(block)!)
      const before = editsGiven
      return enqueue(() => { const text = textOf(file[block]!); if (editsGiven === before) known.set(block, text); return text })
    }),
    knownText: (block: number) => known.get(block),
    save: vi.fn(), reloadAll: vi.fn(async () => { throw new Error('drawn whole') }), selectionText: vi.fn(async () => ''), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: (editor: FastDocViewEditorHooks) => { hooks = editor },
  }
  /** One object for each reading of a paragraph, as the app's cache has. */
  const readings = new WeakMap<Item[], object>()
  const readingOf = (letters: Item[] | undefined) => {
    if (!letters) return NOT_READ
    if (!readings.has(letters)) readings.set(letters, { kind: 'paragraph', notes: letters })
    return readings.get(letters)
  }
  const fastDocument = {
    blockAt: (block: number) => block < shown.length ? readingOf(shown[block]) : undefined, isBlockFresh: (block: number) => !stale.has(block), blockCount: count,
    drawLocally: vi.fn((first: number, last: number, blocks: unknown[]) => {
      const shift = blocks.length - (last - first + 1)
      rowsBefore = { first, letters: Array.from({ length: last - first + 1 }, (_, index) => [...rowLetters.get(rowAt(first + index)!)!]) }
      shown.splice(first, last - first + 1, ...blocks.map(() => undefined))
      stale = new Set([...stale].map((block) => block > last ? block + shift : block))
      count.value = shown.length
      tell(first, last, first + blocks.length - 1, true)
      void nextTick(render)
    }),
    redrawFromFile: vi.fn(), refetchRange: vi.fn(),
    refetchBlocks: vi.fn((blocks: number[]) => { for (const block of blocks) stale.add(block); setTimeout(refresh) }),
    onSpliced: (listener: typeof tell) => { tell = listener; return () => {} },
    onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  render()
  const scope = effectScope()
  editor = scope.run(() => useFastDocViewEditor({ session: session as never, fastDocument: fastDocument as never, host: ref(host), blockElement: () => undefined, revealIndex: () => {}, scrollToIndex: () => {} }))!
  stop = () => { scope.stop(); host.remove() }
  host.focus()
  const select = (from: number, to: number, block: number) => {
    host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const root = rootOf(block)!, node = root.firstChild ?? root
    getSelection()!.setBaseAndExtent(node, from, node, to)
    document.dispatchEvent(new Event('selectionchange'))
    window.dispatchEvent(new Event('pointerup'))
  }
  /** `typed`: the plain model's letter. */
  const send = (type: string, typed?: Item) => {
    const data = typed?.char ?? null
    const event = Object.assign(new InputEvent('beforeinput', { inputType: type, data, bubbles: true, cancelable: true }), { getTargetRanges: () => [] })      // (jsdom has none)
    if (!host.dispatchEvent(event)) { if (typed) typedAhead.push(typed); return }
    // the browser types it
    const { startContainer, startOffset, endOffset, collapsed } = getSelection()!.getRangeAt(0), node = startContainer as Text
    const letters = rowLetters.get(node.parentElement!.closest('[data-index]')!)!
    if (!typed && type !== 'deleteContentBackward' && type !== 'deleteByCut') throw new Error(`the browser's ${type}`)
    const from = typed || !collapsed ? startOffset : startOffset - 1
    node.replaceData(from, endOffset - from, typed?.char ?? '')
    letters.splice(from, endOffset - from, ...(typed ? [typed] : []))
    getSelection()!.collapse(node, from + (typed ? 1 : 0))
    host.dispatchEvent(new InputEvent('input', { inputType: type, data, bubbles: true }))
  }
  return {
    host, state, refresh, editor, edit, send, rootOf, file: () => file.map(textOf), select, undos,
    click: (block: number, offset: number) => select(offset, offset, block),
    letters: (row: Element) => rowLetters.get(row)!,
    isIdle: () => editor!.inputIdle() && stale.size === 0 && file.every((_, block) => !editor!.isBlockHeld(block)),
    caret: () => {
      const selection = getSelection()!
      const row = (selection.anchorNode as Node).parentElement?.closest<HTMLElement>('[data-index]')
      return { block: row ? Number(row.dataset.index) : -1, offset: selection.anchorOffset }
    },
  }
}

/** One thing the user does (`what` of 12), then `turnsRows` and `waits` ticks; `at`, `offset`: which of the rows drawn then, and where in it. */
interface Act { what: number; at: number; offset: number; turnsRows: boolean; waits: number }
function actsOf(seed: number): Act[] {
  const below = random(seed)
  return Array.from({ length: 16 }, () => ({ what: below(12), at: below(1000), offset: below(1000), turnsRows: below(3) === 0, waits: below(4) === 0 ? below(12) : 0 }))
}

/** The acts in the editor and in the plain model: what they came to, and what they were. Of an odd seed, all in two letters. */
async function play(seed: number, acts: Act[]) {
  vi.mocked(showToast).mockClear()
  const below = random(seed + 1000), slow = below(3), isAlike = seed % 2 === 1
  let next = 0x4E00
  const letter = () => isAlike ? 'אב'[below(2)]! : String.fromCharCode(next++)
  const start = Array.from({ length: 4 }, () => Array.from({ length: 4 }, (): Item => ({ char: letter(), isDeleted: false })))
  const model = new PlainModel(start)
  const t = setUp(start, async () => { for (let wait = below(2 + slow * 4); wait > 0; wait--) await new Promise((resolve) => setTimeout(resolve)) })
  const told: string[] = [start.map(textOf).join('/')]
  /** Letters an undo brings back, not in the file yet: a row from before it still shows them, and what is put on them there is not followed. */
  let broughtBack: Item[] = []
  /** The Enter over a selection, or behind other keys, that an undo is taking back: what its paragraphs said is not known, so a key at a click made till it has is refused and told. */
  let undone: Step | null = null
  const isOnBroughtBack = (chosen: Item[]) => {
    if (t.isIdle()) { broughtBack = []; undone = null }
    return (undone && undone.added.length > 0 && (undone.taken.length > 0 || undone.isBehind)) || chosen.some((item) => broughtBack.includes(item))
  }
  const idle = () => vi.waitFor(() => expect(t.isIdle(), told.join(' | ')).toBe(true), { timeout: 3000 })
  t.click(0, 1)
  model.click(start[0]![1]!)
  for (const { what, at, offset, turnsRows, waits } of acts) {
    const rows = [...t.host.children].filter((row) => row.textContent)
    const row = rows[at % rows.length] as HTMLElement | undefined
    const letters = row ? t.letters(row) : [], block = Number(row?.dataset.index)
    if (what < 3) {
      const typed = model.type(model.isOverLetters && isAlike ? 'ג' : letter())      // (a letter over the same one is no edit)
      told.push(`type ${typed.char}`)
      t.send('insertText', typed)
    } else if (what < 5) {
      told.push('Enter')
      model.type('\n')
      model.steps.at(-1)!.isBehind = !t.isIdle()
      t.send('insertParagraph')
    } else if (what < 6) {
      told.push('Backspace')
      model.backspace()
      t.send('deleteContentBackward')
    } else if (what < 7) {
      // an undo takes back one key only of an Enter, a join or a cut (letters are sent together)
      if (!model.steps.at(-1)?.isAlone) continue
      told.push('undo')
      const step = model.steps.pop()!
      broughtBack.push(...step.taken)
      undone = step
      model.undo(step)
      t.send('historyUndo')
    } else if (what < 8) {
      // of letters: once they are in the file, and what is one step is known
      t.state.mountsRows = true
      t.refresh()
      await idle()
      const letters = t.undos.at(-1)?.letters
      if (!letters || !model.undoLetters(letters, () => t.undos.at(-1)!.place)) continue
      broughtBack.push(...letters.taken)
      told.push('undo')
      t.send('historyUndo')
    } else if (what < 10) {
      if (!row || isOnBroughtBack([letters[offset % letters.length]!])) continue
      told.push(`click ${block}:${offset % letters.length} (${row.textContent})`)
      model.click(letters[offset % letters.length]!)
      t.click(block, offset % letters.length)
    } else {
      if (!row) continue
      const from = offset % letters.length, to = from + 1 + at % (letters.length - from)
      if (isOnBroughtBack(letters.slice(from, to))) continue
      model.select(letters.slice(from, to))
      told.push(`select ${block}:${from}-${to} (${row.textContent})`)
      t.select(from, to, block)
      if (what === 11 || !model.isOverLetters) {
        told.push('cut')
        model.cut()
        // (one the editor leaves to the browser comes as its delete)
        if (t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))) t.send('deleteByCut')
      }
    }
    if (turnsRows) { t.state.mountsRows = !t.state.mountsRows; told.push(t.state.mountsRows ? 'rows drawn' : 'rows wait'); t.refresh() }
    if (waits) told.push(`${waits} ticks`)
    // (a user's next event is a task of its own)
    for (let wait = waits + 1; wait > 0; wait--) await new Promise((resolve) => setTimeout(resolve))
  }
  // (a selection left: a letter over it)
  const last = model.type(model.isOverLetters && isAlike ? 'ג' : letter())
  told.push(`type ${last.char}`)
  t.send('insertText', last)
  t.state.mountsRows = true
  t.refresh()
  await idle()
  await new Promise((resolve) => setTimeout(resolve, 40))
  await idle()
  return {
    story: told.join(' | '),
    editor: { file: t.file(), rows: [...t.host.children].map((row) => row.textContent), caret: t.caret(), refused: vi.mocked(showToast).mock.calls.length },
    plain: { file: model.texts(), rows: model.texts(), caret: model.place(), refused: 0 },
  }
}

describe('keys, undos, clicks and cuts at any moment', () => {
  it.each([...Array.from({ length: 40 }, (_, index) => index + 1), 125])('end as if every key acted at once at its own caret (%i)', async (seed) => {
    const { story, editor, plain } = await play(seed, actsOf(seed))
    expect(editor, story).toEqual(plain)
  })
})

// (undo-redraw-scenario.mjs: a selection deleted, undone, typed over, undone, then made bold. LibreOffice unattr.cxx SwUndoAttr::UndoImpl:
// AddUndoRedoPaM; VS Code editStack.ts SingleModelEditStackElement.undo: beforeCursorState)
describe('a selection over two paragraphs, their text what it was before an undo', () => {
  it.each(['in', 'another', 'later'] as const)('formatted, undone: the same letters are selected each time (its new drawing: %s)', async (redraws) => {
    const items = (text: string) => [...text].map((char): Item => ({ char, isDeleted: false }))
    const t = setUp([items('אבגד'), items('הוזח'), items('טיכל')], () => new Promise((resolve) => setTimeout(resolve)))
    const idle = async () => { await vi.waitFor(() => expect(t.isIdle()).toBe(true), { timeout: 3000 }); await new Promise((resolve) => setTimeout(resolve, 60)) }
    const select = () => {
      t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      getSelection()!.setBaseAndExtent(t.rootOf(0)!.firstChild!, 2, t.rootOf(1)!.firstChild!, 2)
      document.dispatchEvent(new Event('selectionchange'))
      window.dispatchEvent(new Event('pointerup'))
    }
    const selected = () => { const { startContainer, startOffset, endContainer, endOffset } = getSelection()!.getRangeAt(0); return [startContainer === t.rootOf(0)!.firstChild, startOffset, endContainer === t.rootOf(1)!.firstChild, endOffset] }
    t.state.redraws = redraws
    select()
    for (const put of [null, { char: 'x', isDeleted: false }]) {
      if (put) t.send('insertText', put)
      else t.send('deleteContentBackward')
      await idle()
      t.send('historyUndo')
      await idle()
      expect(t.file()).toEqual(['אבגד', 'הוזח', 'טיכל'])
      select()
    }
    for (const isBold of [true, false]) {
      if (isBold) t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
      else t.send('historyUndo')
      await idle()
      expect(selected(), isBold ? 'made bold' : 'undone').toEqual([true, 2, true, 2])
    }
    expect(showToast).not.toHaveBeenCalled()
  })
})

it('what the rows do not show yet is kept for each paragraph once, however many keys are typed in it', async () => {
  const t = setUp(['אבגד', 'הוזח', 'טיכל'].map((text) => [...text].map((char): Item => ({ char, isDeleted: false }))), async () => {})
  t.state.mountsRows = false
  for (const [block, keys] of [[0, 1000], [1, 20], [2, 20]] as const) {
    t.click(block, 2)
    for (let key = 0; key < keys; key++) {
      t.send('insertText', { char: 'א', isDeleted: false })
      t.editor.sendPendingTyping()
      if (key % 100 === 0) await new Promise((resolve) => setTimeout(resolve))
    }
    const kept = t.editor.forTests.undrawnRows()
    expect(kept.length).toBeLessThanOrEqual(block + 1)
    for (const row of kept) expect(row.splices).toHaveLength(1)
  }
  t.state.mountsRows = true
  t.refresh()
  await vi.waitFor(() => expect(t.isIdle()).toBe(true), { timeout: 3000 })
  // (read again since: let go at the next edit)
  t.click(0, 1)
  t.send('insertText', { char: 'א', isDeleted: false })
  t.editor.sendPendingTyping()
  expect(t.editor.forTests.undrawnRows()).toHaveLength(1)
})

it('a whole paragraph selected as an undo is told, before what it changed is read: a letter over it replaces what is left', async () => {
  const t = setUp([[...'אבגד'].map((char): Item => ({ char, isDeleted: false }))], async () => { for (let wait = 0; wait < 5; wait++) await new Promise((resolve) => setTimeout(resolve)) })
  const idle = async () => { await vi.waitFor(() => expect(t.isIdle()).toBe(true), { timeout: 3000 }); await new Promise((resolve) => setTimeout(resolve, 60)) }
  t.click(0, 2)
  t.send('insertText', { char: 'x', isDeleted: false })
  t.editor.sendPendingTyping()
  await idle()
  t.state.mountsRows = false
  t.send('historyUndo')
  await vi.waitFor(() => expect(t.file()).toEqual(['אבגד']), { interval: 1 })
  t.select(0, 5, 0)
  t.send('insertText', { char: 'y', isDeleted: false })
  t.state.mountsRows = true
  t.refresh()
  await idle()
  expect(t.file()).toEqual(['y'])
  expect(showToast).not.toHaveBeenCalled()
})
