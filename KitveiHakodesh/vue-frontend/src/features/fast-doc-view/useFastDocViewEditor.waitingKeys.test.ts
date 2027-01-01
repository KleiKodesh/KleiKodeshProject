// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { t as i18n } from '@/i18n'
import { showToast } from '@/composables/useToast'
import { FAST_DOC_VIEW_DOCUMENT_EDGE } from '@/webview-host/notebooksApi'
import { installTestClipboard } from './testClipboard'
import type { FastDocViewEditorHooks } from './fastDocViewEditing'
import { rootReplaced } from './fastDocViewTypedRoots'
import { textChangeBetween, madeAs, replacedBy, textChangeOf, type FastDocViewReplacedRange } from './fastDocViewTextChange'
import { useFastDocViewEditor } from './useFastDocViewEditor'
import type { FastDocViewSpliceListener } from './useFastDocViewDocument'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

type Edit = { action: string; block: number; offset: number; length: number; text: string; lines: string[]; endBlock: number; endOffset: number }

let stop: (() => void) | null = null
beforeEach(() => { installTestClipboard() })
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

const renamed = (items: Item[], again: Map<Item, Item>) => items.map((item) => again.get(item) ?? item)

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
  /** The letters it brings back are new ones: what stands on the old, in a row from before, stands where they were. Returned: which is which. */
  undo({ added, taken, before }: Step): Map<Item, Item> {
    this.selected = null
    this.now++
    this.take(added.filter((item) => !item.isDeleted))
    const again = new Map(taken.map((item): [Item, Item] => [item, { char: item.char, isDeleted: false, madeAt: this.now }]))
    for (const [item, back] of again) this.items.splice(this.items.indexOf(item) + 1, 0, back)
    if (added[0] && taken[0]) added[0].put = again.get(taken[0])
    for (const step of this.steps) {
      step.added = renamed(step.added, again)
      step.taken = renamed(step.taken, again)
      step.before = again.get(step.before) ?? step.before
    }
    this.before = again.get(before) ?? before
    return again
  }
  /** The file's last step taken back: `letters`, typed or taken out by several keys, the caret then at `place`; null: another key was in it. */
  undoLetters(letters: Letters, place: () => { block: number; offset: number }): Map<Item, Item> | null {
    const all = [...letters.added, ...letters.taken], steps: Step[] = []
    const isOf = (step: Step) => letters.added.some((item) => step.added.includes(item)) || letters.taken.some((item) => step.taken.includes(item))
    const isWhole = () => all.every((item) => steps.some((step) => step.added.includes(item) || step.taken.includes(item)))
    // (letters typed and taken out again before they were sent are in no step of the file)
    while (this.steps.length > 0 && (!isWhole() || isOf(this.steps.at(-1)!))) steps.unshift(this.steps.pop()!)
    if (all.length === 0 || steps.some((step) => step.isAlone)) { this.steps.push(...steps); return null }
    const again = this.undo({ ...letters, before: this.before, isAlone: false })
    const { block, offset } = place()
    let line = 0, at = 0
    this.before = this.items.find((item) => {
      if (item.isDeleted) return false
      if (line === block && at === offset) return true
      if (item.char === '\n') { line++; at = 0 } else at++
      return false
    })!
    return again
  }
  click(item: Item) { this.before = item; this.selected = null }
  select(items: Item[]) { this.selected = items }
  /** The page shows a selection whose letters are gone as the caret it became: from now a key acts at that caret. */
  shownAsCaret() { if (this.selected && !this.isOverLetters) this.cut(false) }
  get isOverLetters() { return this.over().length > 0 }
  private textOf(items: Item[]) { return items.filter((item) => !item.isDeleted).map(({ char }) => char).join('').split('\n') }
  texts() { return this.textOf(this.items).slice(0, -1) }
  place() {
    const before = this.textOf(this.items.slice(0, this.at()))
    return { block: before.length - 1, offset: before.at(-1)!.length }
  }
}

const NOT_READ = { kind: 'paragraph', html: '' }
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
  /** What is drawn of it: the same, or, where `lags`, a while after it was read (the Pages view). */
  let page: (Item[] | undefined)[] = [...file]
  let lagging = 0
  let stale = new Set<number>()
  const known = new Map(file.map((line, block) => [block, textOf(line)]))
  /** `redraws`: a paragraph's new drawing goes `in` its old root (the continuous view's v-html), is `another` row, or one that comes a frame after the old went (a page laid out again). */
  /** `afterRedraw`: a row is drawn anew `in` its root; `beforeSplice`: once, an edit is made and not told yet, the rows as they were. */
  const state = { mountsRows: true, lags: false, redraws: 'another' as 'in' | 'another' | 'later', afterRedraw: null as null | ((block: number) => void), beforeSplice: null as null | (() => void), saysInputsWait: false }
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
    for (const row of [...host.children]) if (page[Number((row as HTMLElement).dataset.index)] === undefined) row.remove()
    page.forEach((letters, block) => {
      if (letters === undefined) return
      const old = rowAt(block)
      if (old && !drawnLetters.has(old) && isSame(rowLetters.get(old), letters)) drawnLetters.set(old, letters)
      if (old && isSame(drawnLetters.get(old), letters) && !(state.redraws !== 'another' && drawnFor.get(old) !== letters)) return
      if (old && state.redraws === 'in') {
        editor?.readUntoldSelection()      // (FastDocViewBlock beforeRedraw)
        const drawn = document.createElement('p')      // (v-html: its paragraph is another one too)
        drawn.textContent = textOf(letters)
        old.querySelector('[data-fast-doc-view-text-root]')!.replaceChildren(drawn)
        drawnLetters.set(old, letters)
        state.afterRedraw?.(block)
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
    if (structuresInFile === drawnStructures) for (const block of [...stale]) if (!editor?.isBlockHeld(block)) {
      stale.delete(block)
      const letters = shown[block] = [...file[block]!]
      const draws = (at: number) => { page[at] = letters; redraw(at) }
      if (!state.lags || !page[block] || textOf(rowLetters.get(rowAt(block)!) ?? []) === textOf(letters)) { draws(block); continue }
      lagging++
      setTimeout(() => {
        lagging--
        const at = shown.indexOf(letters)
        if (at < 0 || editor!.isBlockHeld(at)) return
        draws(at)
        render()
      }, 15)
    }
    render()
  }
  /** An edit the page did not draw, told and drawn as useFastDocViewDocument does. */
  const spliced = (first: number, oldLast: number, newLast: number, change: Parameters<FastDocViewSpliceListener>[4], replaced?: FastDocViewReplacedRange, isTextUnknown = false) => {
    const shift = newLast - oldLast
    for (const all of [shown, page]) {
      const kept = all.slice(first, Math.min(oldLast, newLast) + 1)
      all.splice(first, oldLast - first + 1, ...kept, ...Array.from({ length: newLast - first + 1 - kept.length }, () => undefined))
    }
    stale = new Set([...stale].filter((block) => block < first || block > oldLast).map((block) => block > oldLast ? block + shift : block))
    for (let block = first; block <= newLast; block++) stale.add(block)
    count.value = shown.length
    const { beforeSplice } = state
    state.beforeSplice = null
    beforeSplice?.()
    tell(first, oldLast, newLast, true, change, replaced, { first, oldLast, newLast, isTextUnknown })
    if (beforeSplice) editor?.readUntoldSelection()
    known.clear()
    hooks!.beforeRedraw()
    void nextTick(render)
    setTimeout(refresh)
  }
  /** What each undo takes back: the edits made, one a step. */
  const undos: { letters: Letters; place: { block: number; offset: number }; was: Item[][]; undo: (was: Item[][]) => object }[] = []
  /** The letters each undo brings back, as new ones (PlainModel.undo), in the order of the undos. */
  const broughtBack: Map<Item, Item>[] = []
  const undoLast = () => {
    const again = broughtBack.shift() ?? new Map<Item, Item>(), last = undos.pop()
    for (const { letters } of undos) Object.assign(letters, { added: renamed(letters.added, again), taken: renamed(letters.taken, again) })
    for (const one of undos) one.was = one.was.map((line) => renamed(line, again))
    return last?.undo(last.was.map((line) => renamed(line, again))) ?? { caretBlock: -1 }
  }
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
    if (endOffset === FAST_DOC_VIEW_DOCUMENT_EDGE) endOffset = file[endBlock]!.length
    if (offset === FAST_DOC_VIEW_DOCUMENT_EDGE) offset = 0
    const was = put(file, block, offset, endBlock, endOffset, now)
    const taken = was.flatMap((line, index) => line.slice(index === 0 ? offset : 0, index === was.length - 1 ? endOffset : undefined))
    undos.push({
      letters: { added: now.flat(), taken }, place: { block: endBlock, offset: endOffset }, was,
      undo: (was) => {
        // (the service tells the one change of an undo in one paragraph: FastDocView DocxStepText)
        const change = now.length === 1 && was.length === 1 ? textChangeBetween(textOf(file[block]!), textOf(was[0]!), endOffset) : null
        file.splice(block, now.length, ...was)
        spliced(block, block + now.length - 1, endBlock, () => change && [change], undefined, !change)
        return { caretBlock: endBlock, caretOffset: endOffset }
      },
    })
  }
  let editsGiven = 0
  const edit = vi.fn((asked: Edit, drawn?: { text?: string }, _madeBy?: object, inTurn?: (action: Edit) => Edit) => {
    // (useNotebookDocument.ts edit: what the page drew is known at once)
    if (drawn?.text !== undefined && asked.action === 'text') known.set(asked.block, drawn.text)
    else if (!drawn && (asked.action === 'text' || asked.action === 'deleteBeside')) known.delete(asked.block)
    editsGiven++
    // the letters it puts in: the row's own, or those that waited
    const row = drawn && asked.action === 'text' ? rowLetters.get(rowAt(asked.block)!) : undefined
    const typed = row?.slice(asked.offset, asked.offset + asked.text.length)
    if (drawn && asked.action !== 'text') {
      const { first, letters } = rowsBefore!
      if (asked.action === 'split') put(letters, 0, asked.offset, 0, asked.offset, [[], []])
      else if (asked.action === 'join') put(letters, 0, letters[0]!.length, 1, 0, [[]])
      else put(letters, 0, asked.offset, letters.length - 1, asked.endOffset, asked.lines.map(() => []))
      letters.forEach((line, index) => { shown[first + index] = page[first + index] = line; redraw(first + index) })
    }
    return enqueue(() => {
      const action = madeAs((inTurn?.(asked) ?? asked) as never, { deletedLength: 1 }) as unknown as Edit, { block } = action      // (no field in these texts, and no letter of two units)
      if (action.action === 'undo') return undoLast()
      if (action.action === 'format') {
        const { endBlock, endOffset, offset } = action
        const redrawn = () => { for (let at = block; at <= endBlock; at++) file[at] = [...file[at]!]; spliced(block, endBlock, endBlock, () => 'none') }
        undos.push({ letters: { added: [], taken: [] }, place: { block: endBlock, offset: endOffset }, was: [], undo: () => {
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
      spliced(block, last, block + lines - 1, () => change && change !== 'none' ? [change] : change ?? null, change ? undefined : replacedBy(action as never, joinedAt))
      return { caretBlock: block, ...(asked.action === 'deleteBeside' && { deletedLength: 1 }) }
    })
  })
  const session = {
    filePath: 'x.docx', edit,
    drawLocally: vi.fn((_first: number, _was: number, _now: number, now: [number, string][]) => { drawnStructures++; known.clear(); for (const [block, text] of now) known.set(block, text) }),
    paragraphText: vi.fn((block: number): Promise<string> => {
      if (known.has(block)) return Promise.resolve(known.get(block)!)
      const before = editsGiven
      return enqueue(() => { const text = textOf(file[block]!); if (editsGiven === before) known.set(block, text); return text })
    }),
    knownText: (block: number) => known.get(block),
    save: vi.fn(), reloadAll: vi.fn(async () => { throw new Error('drawn whole') }), selectionCopy: vi.fn(async () => ({ text: '', html: '' })), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: (editor: FastDocViewEditorHooks) => { hooks = editor },
    inputsWait: (areWaiting: boolean) => { state.saysInputsWait = areWaiting },
  }
  /** One object for each reading of a paragraph, as the app's cache has. */
  const readings = new WeakMap<Item[], object>()
  const readingOf = (letters: Item[] | undefined) => {
    if (!letters) return NOT_READ
    if (!readings.has(letters)) readings.set(letters, { kind: 'paragraph', notes: letters, html: `<p>${textOf(letters)}</p>` })
    return readings.get(letters)
  }
  const fastDocument = {
    blockAt: (block: number) => block < shown.length ? readingOf(shown[block]) : undefined, isBlockFresh: (block: number) => !stale.has(block), blockCount: count,
    drawLocally: vi.fn((first: number, last: number, blocks: unknown[]) => {
      const shift = blocks.length - (last - first + 1)
      rowsBefore = { first, letters: Array.from({ length: last - first + 1 }, (_, index) => [...rowLetters.get(rowAt(first + index)!)!]) }
      for (const all of [shown, page]) all.splice(first, last - first + 1, ...blocks.map(() => undefined))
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
    const root = rootOf(block)!, node = root.firstChild ?? root, range = getSelection()!.rangeCount > 0 ? getSelection()!.getRangeAt(0) : null
    host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    // (a click inside a selection gives it up only after pointerup: Chromium's event_handler.cc HandleMouseReleaseEvent)
    if (from === to && range && !range.collapsed && range.isPointInRange(node, from)) window.dispatchEvent(new Event('pointerup'))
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
    const { startContainer, startOffset, endOffset, collapsed } = getSelection()!.getRangeAt(0)
    const node = startContainer instanceof Text ? startContainer : startContainer.appendChild(document.createTextNode(''))      // (an empty paragraph: Chromium makes its text node as it types)
    const letters = rowLetters.get(node.parentElement!.closest('[data-index]')!)!
    if (!typed && type !== 'deleteContentBackward') throw new Error(`the browser's ${type}`)
    const from = typed || !collapsed ? startOffset : startOffset - 1
    node.replaceData(from, endOffset - from, typed?.char ?? '')
    letters.splice(from, endOffset - from, ...(typed ? [typed] : []))
    getSelection()!.collapse(node, from + (typed ? 1 : 0))
    host.dispatchEvent(new InputEvent('input', { inputType: type, data, bubbles: true }))
  }
  return {
    host, state, refresh, editor, edit, send, rootOf, file: () => file.map(textOf), select, undos,
    click: (block: number, offset: number) => select(offset, offset, block),
    /** The letters of `row`: the file's, once the page knows they read as it does. */
    letters: (row: HTMLElement) => {
      const letters = rowLetters.get(row)!, block = Number(row.dataset.index)
      if (known.get(block) === textOf(letters) && file[block]?.some((item) => letters.includes(item)) && textOf(file[block]) === textOf(letters)) rowLetters.set(row, [...file[block]])
      return rowLetters.get(row)!
    },
    broughtBack,
    isIdle: () => editor!.inputIdle() && stale.size === 0 && lagging === 0 && file.every((_, block) => !editor!.isBlockHeld(block)),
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

/** What an act (`what` of 16) is when saves come among them (12: a save): no undo, which a save's own steps would part otherwise. */
const WITH_SAVES = [0, 0, 0, 3, 5, 12, 12, 8, 8, 8, 10, 11, 12, 0, 3, 5]

/** The acts in the editor and in the plain model: what they came to, and what they were. Of an odd seed, all in two letters. `withSaves`: saves among them. */
async function play(seed: number, acts: Act[], withSaves = false) {
  vi.mocked(showToast).mockClear()
  const below = random(seed + 1000), slow = below(3), isAlike = seed % 2 === 1
  let next = 0x4E00
  const letter = () => isAlike ? 'אב'[below(2)]! : String.fromCharCode(next++)
  const start = Array.from({ length: 4 }, () => Array.from({ length: 4 }, (): Item => ({ char: letter(), isDeleted: false })))
  const model = new PlainModel(start)
  const t = setUp(start, async () => { for (let wait = below(2 + slow * 4); wait > 0; wait--) await new Promise((resolve) => setTimeout(resolve)) })
  const told: string[] = [start.map(textOf).join('/')]
  t.state.lags = seed % 3 === 0
  /** Cuts of a selection whose letters were gone: told, unless the browser copied them. */
  let emptyCuts = 0
  /** The Enter over a selection, or behind other keys, that an undo is taking back: what its paragraphs said is not known, so a key at a click made till it has is refused and told. */
  let undone: Step | null = null
  const isWhereUndone = () => {
    if (t.isIdle()) undone = null
    return undone && undone.added.length > 0 && (undone.taken.length > 0 || undone.isBehind)
  }
  const idle = () => vi.waitFor(() => expect(t.isIdle(), told.join(' | ')).toBe(true), { timeout: 3000 })
  t.click(0, 1)
  model.click(start[0]![1]!)
  for (const { what: drawn, at, offset, turnsRows, waits } of acts) {
    const what = withSaves ? WITH_SAVES[(drawn * 1000 + at) % WITH_SAVES.length]! : drawn
    // (a Backspace at a paragraph's start that waits is not made at a save, and told: typeClosingKeys)
    if (withSaves && what === 5 && !model.isOverLetters && model.place().offset === 0) continue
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
      if (t.editor.inputIdle() && getSelection()!.isCollapsed) model.shownAsCaret()
      model.backspace()
      t.send('deleteContentBackward')
    } else if (what < 7) {
      // an undo takes back one key only of an Enter, a join or a cut (letters are sent together)
      if (!model.steps.at(-1)?.isAlone) continue
      told.push('undo')
      const step = model.steps.pop()!
      undone = step
      t.broughtBack.push(model.undo(step))
      t.send('historyUndo')
    } else if (what < 8) {
      // of letters: once they are in the file, and what is one step is known
      t.state.mountsRows = true
      t.refresh()
      await idle()
      const letters = t.undos.at(-1)?.letters
      const again = letters && model.undoLetters(letters, () => t.undos.at(-1)!.place)
      if (!again) continue
      t.broughtBack.push(again)
      told.push('undo')
      t.send('historyUndo')
    } else if (what < 10) {
      if (!row || isWhereUndone()) continue
      told.push(`click ${block}:${offset % letters.length} (${row.textContent})`)
      model.click(letters[offset % letters.length]!)
      t.click(block, offset % letters.length)
    } else if (what === 12) {
      told.push('save')
      void t.editor.flush()
    } else {
      if (!row || isWhereUndone()) continue
      const from = offset % letters.length, to = from + 1 + at % (letters.length - from)
      model.select(letters.slice(from, to))
      told.push(`select ${block}:${from}-${to} (${row.textContent})`)
      t.select(from, to, block)
      if (what === 11) {
        told.push('cut')
        if (!model.isOverLetters) emptyCuts++
        model.cut()
        t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
        if (row.textContent!.length === letters.length - (to - from)) letters.splice(from, to - from)      // (drawn at the press: the row's letters with it)
      }
    }
    // (counted as unsaved from the press on: a close in this very moment asks, useNotebookDocument.ts inputsWait)
    if (t.editor.pendingInputs() > 0 && !t.state.saysInputsWait) throw new Error('an input waits and is not told of')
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
  const toasts = vi.mocked(showToast).mock.calls.map(([message]) => message), toldCuts = toasts.filter((message) => message === i18n('notebooks.nothingLeftToCut')).length
  return {
    story: told.join(' | '),
    editor: { file: t.file(), rows: [...t.host.children].map((row) => row.textContent), caret: t.caret(), refused: toasts.length - toldCuts, falseCuts: Math.max(0, toldCuts - emptyCuts), saysInputsWait: t.state.saysInputsWait },
    plain: { file: model.texts(), rows: model.texts(), caret: model.place(), refused: 0, falseCuts: 0, saysInputsWait: false },
  }
}

describe('keys, undos, clicks and cuts at any moment', () => {
  it.each([...Array.from({ length: 40 }, (_, index) => index + 1), 125, 1131, 1194])('end as if every key acted at once at its own caret (%i)', async (seed) => {
    const { story, editor, plain } = await play(seed, actsOf(seed))
    expect(editor, story).toEqual(plain)
  })
})

describe('keys, clicks, cuts and saves at any moment', () => {
  it.each([...Array.from({ length: 40 }, (_, index) => index + 1000), 1098, 1104, 1130])('the file says what every key at its own caret makes (%i)', async (seed) => {
    const { story, editor, plain } = await play(seed, actsOf(seed).slice(0, 9), true)
    expect(editor.file, story).toEqual(plain.file)
  })

  it('a selection whose letters are gone, cut, then Backspace: the letter before it goes', async () => {
    const { story, editor, plain } = await play(96, actsOf(96), true)
    expect(story).toContain('| cut | Backspace |')
    vi.mocked(showToast).mockClear()      // (told: nothing left to cut)
    expect(editor.file, story).toEqual(plain.file)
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

describe('a selection put back, its rows not drawn yet, then Ctrl+Shift+End or Home: from where it was begun', () => {
  const items = (text: string) => [...text].map((char): Item => ({ char, isDeleted: false }))
  const wait = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  it.each([
    ['End', 'forward', 1, 5, ['z', 'z', 'aY']],
    ['End', 'backward', 5, 1, ['z', 'z', 'abeY']],
    ['Home', 'forward', 1, 5, ['Ybef', 'mnop']],
    ['Home', 'backward', 5, 1, ['Yf', 'mnop']],
  ] as const)('%s, selected %s', async (key, _way, from, to, file) => {
    const t = setUp([items('zz'), items('abcdef'), items('mnop')], () => wait(4))
    t.click(0, 1)
    t.send('insertParagraph')
    await wait()
    t.select(2, 4, [...t.host.children].findIndex((one) => one.textContent === 'abcdef'))
    t.send('deleteContentBackward')
    t.state.mountsRows = false
    await vi.waitFor(() => expect(t.file()[2]).toBe('abef'), { interval: 1 })
    await wait(5)
    t.select(from, to, 2)
    await wait(30)
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    t.send('insertText', { char: 'Y', isDeleted: false })
    t.state.mountsRows = true
    t.refresh()
    await vi.waitFor(() => expect(t.isIdle()).toBe(true), { timeout: 3000 })
    expect(t.file()).toEqual(file)
    expect(showToast).not.toHaveBeenCalled()
  })

  it.each([['End', ['z', 'Y']], ['Home', ['Yz', 'mnop']]] as const)('an Enter, then Ctrl+Shift+%s before its new row is drawn: from the new paragraph', async (key, file) => {
    vi.mocked(showToast).mockClear()
    const t = setUp([items('zz'), items('mnop')], () => wait(4))
    t.click(0, 1)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    t.send('insertText', { char: 'Y', isDeleted: false })
    await wait(5)
    t.state.mountsRows = true
    t.refresh()
    await vi.waitFor(() => expect(t.isIdle()).toBe(true), { timeout: 3000 })
    expect(t.file()).toEqual(file)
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
}, 20_000)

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

describe('the row does not show an edit yet', () => {
  const items = (text: string) => [...text].map((char): Item => ({ char, isDeleted: false }))
  const tick = (wait = 0) => new Promise<void>((resolve) => setTimeout(resolve, wait))
  const idle = async (t: ReturnType<typeof setUp>) => {
    t.state.mountsRows = true
    t.refresh()
    await vi.waitFor(() => expect(t.isIdle()).toBe(true), { timeout: 3000 })
    await tick(60)
  }
  /** 'cd' of 'abcdef' deleted in the file, or asked back too (`isUndone`), the row as it was. */
  const deleted = async (isUndone = false) => {
    vi.mocked(showToast).mockClear()
    const t = setUp([items('zz'), items('abcdef')], () => tick(4))
    t.click(0, 1)
    t.send('insertParagraph')
    await tick()
    const row = Number([...t.host.children].findIndex((one) => one.textContent === 'abcdef'))
    t.select(2, 4, row)
    t.send('deleteContentBackward')
    if (isUndone) t.send('historyUndo')
    t.state.mountsRows = false
    await vi.waitFor(() => expect(t.file()[2]).toBe('abef'), { interval: 1 })
    if (!isUndone) await tick(5)
    expect(t.rootOf(2)!.textContent).toBe('abcdef')
    return t
  }

  it.each(['deleteContentBackward', 'deleteContentForward', 'deleteWordBackward', 'deleteWordForward'])('%s over letters taken out already: nothing, the next one beside them', async (type) => {
    for (const isUndone of [false, true]) {
      const t = await deleted(isUndone)
      t.select(2, 4, 2)
      t.send(type)
      await idle(t)
      expect(t.file()[2]).toBe(isUndone ? 'abcdef' : 'abef')
      expect(showToast).not.toHaveBeenCalled()
      stop!()
    }
    const t = await deleted()
    t.select(2, 4, 2)
    t.send('deleteContentBackward')
    t.send('deleteContentBackward')
    await idle(t)
    expect(t.file()[2]).toBe('aef')
  })

  it.each([[0, 6], [6, 0], [1, 5], [5, 1]])('selected in a row not drawn since (%i to %i), a key while that is put back: it takes what was selected', async (from, to) => {
    for (const type of ['deleteContentBackward', 'insertText']) for (const then of ['save', 'click, save', 'nothing']) {
      const t = await deleted()
      t.select(from, to, 2)
      await tick(30)      // (in the file's places by now, its row still to be drawn)
      t.send(type, type === 'insertText' ? { char: 'Y', isDeleted: false } : undefined)
      if (then === 'click, save') t.click(0, 1)
      if (then.includes('save')) void t.editor.flush()
      await tick()
      await idle(t)
      expect(t.file()[2], `${type}, ${then}`).toBe((from + to === 6 && Math.min(from, to) === 0 ? '' : 'af').replace(/^(a?)/, `$1${type === 'insertText' ? 'Y' : ''}`))
      expect(showToast).not.toHaveBeenCalled()
      stop!()
    }
  })

  it('the menu\'s cut of letters taken out already: told', async () => {
    const t = await deleted()
    t.select(2, 4, 2)
    t.editor.cutSelection()
    await idle(t)
    expect(t.file()[2]).toBe('abef')
    expect(vi.mocked(showToast).mock.calls).toEqual([[i18n('notebooks.nothingLeftToCut')]])
  })

  it.each([['insertText', 'aYbef'], ['deleteContentBackward', 'bef']])('a click inside a selection, given up only after pointerup, then %s: at the click', async (type, result) => {
    for (const wait of [null, 0, 10]) {
      const t = await deleted()
      t.select(0, 5, 2)
      if (wait !== null) await tick(wait)
      t.click(2, 1)
      if (wait !== null) await tick(wait)
      t.send(type, type === 'insertText' ? { char: 'Y', isDeleted: false } : undefined)
      await idle(t)
      expect(t.file()[2]).toBe(result)
      stop!()
    }
  })

  it('a drag that ends before its last selectionchange comes: all of it is selected', async () => {
    const t = await deleted()
    const text = t.rootOf(2)!.firstChild!
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    getSelection()!.setBaseAndExtent(text, 0, text, 1)
    document.dispatchEvent(new Event('selectionchange'))
    await tick()
    getSelection()!.setBaseAndExtent(text, 0, text, 5)
    window.dispatchEvent(new Event('pointerup'))
    document.dispatchEvent(new Event('selectionchange'))
    await idle(t)
    expect(getSelection()!.toString()).toBe('abe')
  })

  // what the drag had when the editor read it is being put back from then on, till the row is drawn: a drag goes on over it
  for (const begun of [0, 1]) for (const gap of [0, 1, 5, 30]) for (const isToldLast of [true, false])
    it(`a drag from ${begun ? 'a letter' : 'its press'} that goes on ${gap} ms later, the last of it told ${isToldLast ? 'after' : 'before'} it ends: all of it is selected, and a letter goes over it`, async () => {
      const t = await deleted()
      const text = t.rootOf(2)!.firstChild!, told = () => document.dispatchEvent(new Event('selectionchange'))
      t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      getSelection()!.setBaseAndExtent(text, 0, text, begun)
      told()
      await tick(gap)
      for (const to of [2, 5]) {
        getSelection()!.setBaseAndExtent(text, 0, text, to)
        if (to === 2 || !isToldLast) { told(); await tick(gap) }
      }
      window.dispatchEvent(new Event('pointerup'))
      if (isToldLast) told()
      await idle(t)
      expect(getSelection()!.toString()).toBe('abe')
      t.send('insertText', { char: 'Y', isDeleted: false })
      await idle(t)
      expect(t.file()[2]).toBe('Yf')
      expect(showToast).not.toHaveBeenCalled()
    })

  for (const [from, to, isLost] of [[3, 1, false], [4, 0, false], [4, 0, true]] as const)
    it(`a drag up from it into the row above${isLost ? ', which is then scrolled away' : ''}: all of it is selected, and a letter goes over it (${from} to ${to})`, async () => {
      const t = await deleted()
      const above = t.rootOf(1)!.firstChild!, below = t.rootOf(2)!.firstChild!      // 'z', 'abcdef'
      t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      getSelection()!.setBaseAndExtent(below, from, above, to)
      document.dispatchEvent(new Event('selectionchange'))
      window.dispatchEvent(new Event('pointerup'))
      await tick(30)
      if (isLost) t.rootOf(2)!.closest('[data-index]')!.remove()
      await tick(60)
      if (isLost) t.send('insertText', { char: 'Y', isDeleted: false })
      await idle(t)
      if (!isLost) {
        expect(getSelection()!.toString()).toBe('z'.slice(to) + 'ab')
        expect([getSelection()!.focusNode === t.rootOf(1)!.firstChild, getSelection()!.focusOffset]).toEqual([true, to])
        t.send('insertText', { char: 'Y', isDeleted: false })
        await idle(t)
      }
      expect(t.file()).toEqual(['z', 'z'.slice(0, to) + 'Yef'])
      expect(showToast).not.toHaveBeenCalled()
    })

  const pointer = (type: string, init: PointerEventInit = {}) => Object.assign(new Event(type, { bubbles: true }), { pointerId: 1, isPrimary: true, buttons: 1, ...init })
  for (const [how, ends] of [
    ['a key', (t: ReturnType<typeof setUp>) => { t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Y', bubbles: true })) }],
    ['a move with another button', () => { window.dispatchEvent(pointer('pointermove', { buttons: 3 })) }],
  ] as const)
    it(`${how} ends a drag: what is dragged after it is not what a key takes`, async () => {
      const t = await deleted()
      const text = t.rootOf(2)!.firstChild!, told = () => document.dispatchEvent(new Event('selectionchange'))
      t.host.dispatchEvent(pointer('pointerdown'))
      getSelection()!.setBaseAndExtent(text, 0, text, 1)
      told()
      await tick()
      ends(t)
      t.send('insertText', { char: 'Y', isDeleted: false })
      getSelection()!.setBaseAndExtent(text, 0, text, 5)
      told()
      window.dispatchEvent(pointer('pointerup', { buttons: 0 }))
      await idle(t)
      expect(t.file()[2]).toBe('Ybef')
      expect(showToast).not.toHaveBeenCalled()
    })

  it.each([
    ['Shift', (t: ReturnType<typeof setUp>) => { t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })) }],
    ['a second finger, lifted', (t: ReturnType<typeof setUp>) => { t.host.dispatchEvent(pointer('pointermove', { pointerId: 2, isPrimary: false, buttons: 0 })); window.dispatchEvent(pointer('pointerup', { pointerId: 2, isPrimary: false, buttons: 0 })) }],
  ] as const)('%s does not end a drag', async (_how, act) => {
    const t = await deleted()
    const text = t.rootOf(2)!.firstChild!, told = () => document.dispatchEvent(new Event('selectionchange'))
    t.host.dispatchEvent(pointer('pointerdown'))
    getSelection()!.setBaseAndExtent(text, 0, text, 1)
    told()
    await tick(30)
    act(t)
    getSelection()!.setBaseAndExtent(text, 0, text, 5)
    told()
    window.dispatchEvent(pointer('pointerup', { buttons: 0 }))
    await idle(t)
    expect(getSelection()!.toString()).toBe('abe')
  })

  it.each([
    ['End', 'up', [2, 2], [1, 0], ['z', 'z', 'abY']],
    ['Home', 'up', [2, 2], [1, 0], ['Yef']],
    ['End', 'down', [1, 0], [2, 2], ['z', 'Y']],
    ['Home', 'down', [1, 0], [2, 2], ['Yz', 'abef']],
  ] as const)('Ctrl+Shift+%s on a selection made %s whose first row has left the window: from where it was begun', async (key, _way, [begun, from], [ended, to], file) => {
    const t = await deleted()
    t.state.mountsRows = true
    t.refresh()
    await tick(30)
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    getSelection()!.setBaseAndExtent(t.rootOf(begun)!.firstChild!, from, t.rootOf(ended)!.firstChild!, to)
    document.dispatchEvent(new Event('selectionchange'))
    window.dispatchEvent(new Event('pointerup'))
    await tick(30)
    t.rootOf(begun)!.closest('[data-index]')!.remove()
    t.editor.keepCaret()
    await tick(10)
    const focus = t.rootOf(ended)!
    expect([focus.contains(getSelection()!.focusNode), getSelection()!.focusOffset]).toEqual([true, to])
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(file)
  })

  it.each([
    [['a', 'Home'], ['Yz', 'z', 'abef']],
    [['a', 'End'], ['Y']],
    [['a', 'End', 'Home'], ['Yz', 'z', 'abef']],
    [['End', 'Home'], ['Yef']],
    [['Home', 'End'], ['z', 'z', 'abY']],
  ] as const)('Ctrl+%j while the edit lands (Shift with Home and End): from where the selection was begun', async (keys, file) => {
    const t = await deleted()
    for (const key of keys) {
      t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key === 'a' ? 'KeyA' : key, ctrlKey: true, shiftKey: key !== 'a', bubbles: true, cancelable: true }))
      await tick()
    }
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(file)
    expect(showToast).not.toHaveBeenCalled()
  })

  it.each([['End', 2, 1], ['Home', 1, 2]] as const)('Ctrl+Shift+%s on a selection begun in a row past that side of the window: not a collapsed selection', async (key, begun, ended) => {
    const t = await deleted()
    t.state.mountsRows = true
    t.refresh()
    await idle(t)
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    getSelection()!.setBaseAndExtent(t.rootOf(begun)!.firstChild!, 1, t.rootOf(ended)!.firstChild!, 0)
    document.dispatchEvent(new Event('selectionchange'))
    window.dispatchEvent(new Event('pointerup'))
    await tick(30)
    for (const row of [...t.host.children]) if (Number(row.getAttribute('data-index')) !== ended) row.remove()
    t.editor.keepCaret()
    await tick(10)
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    expect([getSelection()!.isCollapsed, getSelection()!.toString()]).toEqual([false, ''])
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(key === 'End' ? ['z', 'z', 'aY'] : ['Y', 'abef'])
  })

  it('Ctrl+Shift+Home after Select All: the caret at the start, nothing selected', async () => {
    const t = await deleted()
    t.state.mountsRows = true
    t.refresh()
    await idle(t)
    t.editor.selectAll()
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', code: 'Home', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    await tick(30)
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(['Yz', 'z', 'abef'])
  })

  it.each([['ArrowLeft', 'ltr', ['Yz', 'z', 'abef']], ['ArrowRight', 'ltr', ['z', 'z', 'abefY']], ['ArrowLeft', 'rtl', ['z', 'z', 'abefY']], ['ArrowRight', 'rtl', ['Yz', 'z', 'abef']]] as const)('%s after Select All, %s text, and a letter at once: at that side of the document', async (key, direction, file) => {
    const t = await deleted()
    t.state.mountsRows = true
    t.refresh()
    await idle(t)
    t.host.style.direction = direction
    t.editor.selectAll()
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }))
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(file)
  })

  it.each([['ArrowLeft', 'rtl', 'ltr', ['Yz', 'z', 'abef']], ['ArrowRight', 'rtl', 'ltr', ['z', 'z', 'abefY']], ['ArrowLeft', 'ltr', 'rtl', ['z', 'z', 'abefY']]] as const)('%s after Select All, the first paragraph %s and the last %s: by the last one, where the caret is', async (key, first, last, file) => {
    const t = await deleted()
    t.state.mountsRows = true
    t.refresh()
    await idle(t)
    t.host.style.direction = first
    t.rootOf(2)!.style.direction = last
    t.editor.selectAll()
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }))
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(file)
  })

  it('it never shows it: the next key is refused, and told why', async () => {
    const t = await deleted()
    getSelection()!.setBaseAndExtent(t.rootOf(2)!.firstChild!, 0, t.rootOf(2)!.firstChild!, 5)
    document.dispatchEvent(new Event('selectionchange'))
    await tick(1500)
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(['z', 'z', 'abef'])
    expect(vi.mocked(showToast).mock.calls.map(([text]) => text)).toEqual([i18n('notebooks.notDrawnYet')])
  })

  it('a drag whose row is drawn again on the way: put back, and it goes on from there', async () => {
    const t = await deleted()
    const old = t.rootOf(2)!.firstChild!, told = () => document.dispatchEvent(new Event('selectionchange'))
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    getSelection()!.setBaseAndExtent(old, 0, old, 2)
    told()
    await idle(t)
    const text = t.rootOf(2)!.firstChild!
    expect(text).not.toBe(old)
    expect(getSelection()!.toString()).toBe('ab')
    told()
    getSelection()!.extend(text, 3)
    told()
    window.dispatchEvent(new Event('pointerup'))
    expect(getSelection()!.toString()).toBe('abe')
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()[2]).toBe('Yf')
  })

  it.each([false, true])('a paragraph selected whole, a letter of it replaced by one other (told before: %s): a letter over it replaces all', async (isTold) => {
    vi.mocked(showToast).mockClear()
    const t = setUp([items('zz'), items('abcd')], () => tick(4))
    t.click(0, 1)
    t.send('insertParagraph')
    await tick()
    const row = () => [...t.host.children].findIndex((one) => one.textContent === 'abcd')
    t.select(1, 2, row())
    t.send('insertText', { char: 'Y', isDeleted: false })
    t.state.mountsRows = false
    t.click(0, 1)
    t.send('deleteContentBackward')
    await tick()
    if (isTold) await vi.waitFor(() => expect(t.file()[2]).toBe('aYcd'), { interval: 1 })
    t.select(0, 4, row())
    await tick()
    t.send('insertText', { char: 'Z', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(['', 'z', 'Z'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('an edit taken back before its row was drawn: the row shows its paragraph, nothing more is kept of it', async () => {
    const t = await deleted(true)
    await idle(t)
    expect(t.file()[2]).toBe('abcdef')
    t.click(0, 1)
    t.send('insertText', { char: 'x', isDeleted: false })
    t.editor.sendPendingTyping()
    await idle(t)
    expect(t.editor.forTests.undrawnRows().map(({ block }) => block)).not.toContain(2)
  })

  it('read again and not drawn from that yet (the Pages view): a click is read in what the row shows', async () => {
    const t = setUp([items('abXab')], () => tick(1))
    t.click(0, 0)
    for (const char of 'ab') t.send('insertText', { char, isDeleted: false })
    t.editor.sendPendingTyping()
    await idle(t)
    t.state.lags = true
    t.state.mountsRows = false
    t.send('historyUndo')
    await vi.waitFor(() => expect(t.file()).toEqual(['abXab']), { interval: 1 })
    await tick(5)
    t.state.mountsRows = true
    t.refresh()
    expect(t.rootOf(0)!.textContent).toBe('ababXab')
    t.click(0, 3)
    t.send('insertText', { char: 'Y', isDeleted: false })
    await idle(t)
    expect(t.file()).toEqual(['aYbXab'])
  })
})

it('a selection made backward is backward still once its row is drawn again', async () => {
  const t = setUp(['אבגדהו', 'זחטי'].map((text) => [...text].map((char): Item => ({ char, isDeleted: false }))), async () => {})
  const ends = () => [getSelection()!.anchorOffset, getSelection()!.focusOffset]
  for (const [from, to] of [[5, 1], [1, 5]] as const) {
    const old = t.host.children[0]!, text = t.rootOf(0)!.firstChild!
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    getSelection()!.setBaseAndExtent(text, from, text, to)
    document.dispatchEvent(new Event('selectionchange'))
    window.dispatchEvent(new Event('pointerup'))
    old.replaceWith(old.cloneNode(true))
    rootReplaced(old.querySelector('[data-fast-doc-view-text-root]')!)
    t.editor.keepCaret()
    expect(ends()).toEqual([from, to])
    expect(getSelection()!.anchorNode).toBe(t.rootOf(0)!.firstChild)
  }
})

/** Two undos, then a drag: what was dragged is put back behind the second one, and the row it was begun in is drawn again meanwhile. */
describe('a mouse drag right after two undos', () => {
  const items = (text: string) => [...text].map((char): Item => ({ char, isDeleted: false }))
  const tick = (w = 0) => new Promise<void>((r) => setTimeout(r, w))
  const idle = async (t: ReturnType<typeof setUp>) => { await vi.waitFor(() => expect(t.isIdle()).toBe(true), { timeout: 3000 }); await tick(80) }
  const pointer = (type: string, init: PointerEventInit = {}) => Object.assign(new Event(type, { bubbles: true }), { pointerId: 1, isPrimary: true, buttons: 1, ...init })
  const told = () => document.dispatchEvent(new Event('selectionchange'))
  const move = () => window.dispatchEvent(pointer('pointermove'))
  const up = () => window.dispatchEvent(pointer('pointerup', { buttons: 0 }))
  const node = (t: ReturnType<typeof setUp>, b: number) => t.rootOf(b)!.firstChild ?? t.rootOf(b)!
  /** Where a selection's end is once its row's drawing went. */
  const gone = (t: ReturnType<typeof setUp>, b: number) => t.rootOf(b)!.parentElement!
  const cut = async (t: ReturnType<typeof setUp>, from: number, to: number, b: number) => { t.select(from, to, b); t.send('deleteContentBackward'); t.editor.sendPendingTyping(); await idle(t) }
  /** Its rows drawn again in their own roots, as the continuous view's. */
  const dragged = (...how: Parameters<typeof setUp>) => { const t = setUp(...how); t.state.redraws = 'in'; return t }
  for (const [name, row, off, want] of [['text', 2, 2, ['aYij', 'klmn']], ['EMPTY paragraph', 1, 0, ['aY', 'ghij', 'klmn']]] as const) for (const later of [false, true])
    it(`drag ends in ${name}${later ? ', button still down when put back' : ''}`, async () => {
      const t = dragged([items('abcdef'), items(''), items('ghij'), items('klmn')], () => tick(40))
      await cut(t, 3, 4, 3)
      await cut(t, 4, 6, 0)
      t.send('historyUndo'); t.send('historyUndo')
      t.host.dispatchEvent(pointer('pointerdown'))
      getSelection()!.collapse(node(t, 0), 1); told()
      await vi.waitFor(() => expect(t.rootOf(0)!.textContent).toBe('abcdef'), { interval: 1 })
      move()
      getSelection()!.setBaseAndExtent(gone(t, 0), 0, node(t, row), off); told()
      if (!later) up()
      await idle(t)
      if (later) up()
      t.send('insertText', { char: 'Y', isDeleted: false }); t.editor.sendPendingTyping(); await idle(t)
      expect(t.file()).toEqual(want)
    })
  it('double click, then dragged backward', async () => {
    const t = dragged([items('ab cd ef'), items('ghij')], () => tick(40))
    await cut(t, 3, 4, 1)
    await cut(t, 6, 8, 0)
    t.send('historyUndo'); t.send('historyUndo')
    t.host.dispatchEvent(pointer('pointerdown')); t.host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 2 }))
    getSelection()!.setBaseAndExtent(node(t, 0), 3, node(t, 0), 5); told()
    await vi.waitFor(() => expect(t.rootOf(0)!.textContent).toBe('ab cd ef'), { interval: 1 })
    move()
    getSelection()!.setBaseAndExtent(gone(t, 0), 0, node(t, 0), 0); getSelection()!.setBaseAndExtent(gone(t, 0), 0, node(t, 0), 1); told(); up()
    await idle(t)
    expect(getSelection()!.toString()).toBe('b cd')
  })
  for (const shifts of [false, true]) it(`untold move while a second undo ${shifts ? 'adds a paragraph above' : 'changes the paragraph above'}`, async () => {
    const t = dragged([items('mn'), items('op'), items('abcdef'), items('ghij')], () => tick(40))
    if (shifts) { t.host.dispatchEvent(pointer('pointerdown')); getSelection()!.setBaseAndExtent(node(t, 0), 1, node(t, 1), 1); told(); up(); t.send('deleteContentBackward'); await idle(t) }
    else await cut(t, 0, 1, 1)
    const b = shifts ? 1 : 2
    await cut(t, 4, 6, b)
    t.send('historyUndo'); t.send('historyUndo')
    t.host.dispatchEvent(pointer('pointerdown'))
    getSelection()!.collapse(node(t, b), 1); told()
    await vi.waitFor(() => expect(t.rootOf(b)!.textContent).toBe('abcdef'), { interval: 1 })
    t.state.beforeSplice = () => { move(); getSelection()!.setBaseAndExtent(gone(t, b), 0, node(t, b + 1), 2) }
    await vi.waitFor(() => expect(t.state.beforeSplice).toBe(null), { interval: 1 })
    await Promise.resolve(); told(); up()
    await idle(t)
    t.send('insertText', { char: 'Y', isDeleted: false }); t.editor.sendPendingTyping(); await idle(t)
    expect(t.file()).toEqual(['mn', 'op', 'aYij'])
  })
  for (const moves of [false, true]) it(`touch: finger down, row drawn again with its caret, ${moves ? 'finger moves (scroll)' : 'no move'}`, async () => {
    const t = dragged([items('abcdef'), items('ghij')], () => tick(40))
    await cut(t, 3, 4, 1)
    await cut(t, 0, 3, 0)
    t.click(0, 2)
    t.send('historyUndo'); t.send('historyUndo')
    t.host.dispatchEvent(pointer('pointerdown'))
    t.state.afterRedraw = (b) => { if (b === 0) { t.state.afterRedraw = null; getSelection()!.collapse(node(t, 0), 2); if (moves) window.dispatchEvent(pointer('pointermove', { pointerType: 'touch' })); told(); window.dispatchEvent(pointer('pointercancel')) } }
    await idle(t)
    expect([getSelection()!.toString(), getSelection()!.anchorOffset]).toEqual(['', 5])
  })

  for (const when of ['before the first row is drawn', 'after it']) it(`END row changed by the second undo, dragged ${when}`, async () => {
    const t = dragged([items('abcdef'), items('xy'), items('ghij')], () => tick(40))
    await cut(t, 3, 4, 2)
    await cut(t, 4, 6, 0)
    t.send('historyUndo'); t.send('historyUndo')
    t.host.dispatchEvent(pointer('pointerdown'))
    getSelection()!.collapse(node(t, 0), 1); told()
    const drawn = () => vi.waitFor(() => expect(t.rootOf(0)!.textContent).toBe('abcdef'), { interval: 1 })
    if (when === 'after it') { await drawn(); move(); getSelection()!.setBaseAndExtent(gone(t, 0), 0, node(t, 2), 2) }
    else { move(); getSelection()!.setBaseAndExtent(node(t, 0), 1, node(t, 2), 2) }
    told(); up()
    await idle(t)
    t.send('insertText', { char: 'Y', isDeleted: false }); t.editor.sendPendingTyping(); await idle(t)
    expect(t.file()).toEqual(['aYij'])
  })
})
