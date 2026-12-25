// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { showToast } from '@/composables/useToast'
import type { FastDocViewEditorHooks } from './fastDocViewEditing'
import { rootReplaced } from './fastDocViewTypedRoots'
import { replacedBy, textChangeOf } from './fastDocViewTextChange'
import { useFastDocViewEditor } from './useFastDocViewEditor'
import type { FastDocViewSpliceListener } from './useFastDocViewDocument'

type Edit = { action: string; block: number; offset: number; length: number; text: string; lines: string[]; endBlock: number; endOffset: number }

let stop: (() => void) | null = null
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

/** A letter or a paragraph's end; a deleted one keeps its place, `then`: what a caret before it stood before once it went. */
interface Item { char: string; isDeleted: boolean; then?: Item }

/**
 * The document as if every key acted at once at its own caret. A caret stands before a letter or a paragraph's end, as a cursor of VS Code
 * does when text comes in at it.
 */
class PlainModel {
  private readonly items: Item[] = []
  private before: Item
  readonly undos: (() => void)[] = []
  constructor(texts: string[]) {
    for (const text of texts) for (const char of [...text, '\n']) this.items.push({ char, isDeleted: false })
    this.before = this.items[0]!
  }
  private at(): number {
    while (this.before.isDeleted) this.before = this.before.then!
    return this.items.indexOf(this.before)
  }
  private delete(item: Item) {
    item.isDeleted = true
    item.then = this.items.find((other, index) => index > this.items.indexOf(item) && !other.isDeleted)
  }
  private previous() { return this.items.slice(0, this.at()).filter((item) => !item.isDeleted).at(-1) }
  type(char: string) {
    const item = { char, isDeleted: false }, at = this.at(), after = this.before
    this.items.splice(at, 0, item)
    this.undos.push(() => { this.delete(item); this.before = after })
  }
  backspace() {
    const item = this.previous(), after = this.before
    if (!item) return
    this.delete(item)
    this.undos.push(() => { item.isDeleted = false; this.before = after })
  }
  isAtParagraphStart() { return this.previous()?.char === '\n' }
  click(char: string) { this.before = this.items.find((item) => item.char === char)! }
  private textOf(items: Item[]) { return items.filter((item) => !item.isDeleted).map(({ char }) => char).join('').split('\n') }
  texts() { return this.textOf(this.items).slice(0, -1) }
  place() {
    const before = this.textOf(this.items.slice(0, this.at()))
    return { block: before.length - 1, offset: before.at(-1)!.length }
  }
}

/**
 * An editor over a document whose `file` is changed only by the edits, one after the other, each as late as `delay` has it, and whose rows
 * are drawn as the app draws them: another number at the next tick, their new text when `refresh` reads it.
 */
function setUp(texts: string[], delay: () => Promise<void>) {
  const file = [...texts]
  /** What the page has for each paragraph (undefined: a new one, not read yet), and those to read again. */
  let shown: (string | undefined)[] = [...texts]
  let stale = new Set<number>()
  const known = new Map(texts.map((text, block) => [block, text]))
  const state = { mountsRows: true }
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  document.body.append(host)
  const count = ref(file.length)
  let tell: FastDocViewSpliceListener = () => {}, hooks: FastDocViewEditorHooks | null = null
  let editor: ReturnType<typeof useFastDocViewEditor> | undefined
  const rootOf = (block: number) => host.querySelector<HTMLElement>(`[data-index="${block}"] p`)
  const drawnText = new WeakMap<Element, string>()
  /** The rows by what the page has; a row whose text the page has as it was drawn is left alone (Vue). */
  const render = () => {
    for (const row of [...host.children]) if (shown[Number((row as HTMLElement).dataset.index)] === undefined) row.remove()
    shown.forEach((text, block) => {
      if (text === undefined) return
      const old = host.querySelector(`[data-index="${block}"]`)
      if (old && !drawnText.has(old) && rootOf(block)!.textContent === text) drawnText.set(old, text)
      if (old && drawnText.get(old) === text) return
      const row = document.createElement('div')
      row.dataset.index = String(block)
      row.innerHTML = '<div data-fast-doc-view-text-root><p></p></div>'
      row.querySelector('p')!.textContent = text
      drawnText.set(row, text)
      if (old) {
        old.replaceWith(row)
        rootReplaced(old.querySelector('[data-fast-doc-view-text-root]')!)
      } else host.insertBefore(row, [...host.children].find((other) => Number((other as HTMLElement).dataset.index) > block) ?? null)
    })
    editor?.keepCaret()
  }
  let drawnStructures = 0, structuresInFile = 0
  /** Drawn from what the page has now, whatever was typed in the row. */
  const redraw = (block: number) => { const row = host.querySelector(`[data-index="${block}"]`); if (row) drawnText.delete(row) }
  const refresh = () => {
    if (!state.mountsRows) return
    // (the file has no Enter or join drawn here and not sent yet: its blocks are read once it has)
    if (structuresInFile === drawnStructures) for (const block of [...stale]) if (!editor?.isBlockHeld(block)) { stale.delete(block); shown[block] = file[block]; redraw(block) }
    render()
  }
  /** An edit the page did not draw, told and drawn as useFastDocViewDocument does. */
  const spliced = (first: number, oldLast: number, newLast: number, ...told: [Parameters<FastDocViewSpliceListener>[4]?, Parameters<FastDocViewSpliceListener>[5]?]) => {
    const shift = newLast - oldLast, kept = shown.slice(first, Math.min(oldLast, newLast) + 1)
    shown.splice(first, oldLast - first + 1, ...kept, ...Array.from({ length: newLast - first + 1 - kept.length }, () => undefined))
    stale = new Set([...stale].filter((block) => block < first || block > oldLast).map((block) => block > oldLast ? block + shift : block))
    for (let block = first; block <= newLast; block++) stale.add(block)
    count.value = shown.length
    tell(first, oldLast, newLast, true, ...told)
    known.clear()
    hooks!.beforeRedraw()
    void nextTick(render)
    setTimeout(refresh)
  }
  const undos: (() => object)[] = []
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(work: () => T): Promise<T> => {
    const done = queue.then(delay).then(work)
    queue = done.catch(() => {})
    return done
  }
  /** Replaces a range of the file; what puts it back is the undo's. */
  const replace = (block: number, offset: number, endBlock: number, endOffset: number, lines: readonly string[]) => {
    const was = file.slice(block, endBlock + 1), now = [...lines]
    if (offset > was[0]!.length || endOffset > was.at(-1)!.length) throw new Error('past the text')
    now[0] = was[0]!.slice(0, offset) + now[0]
    now[now.length - 1] += was.at(-1)!.slice(endOffset)
    file.splice(block, was.length, ...now)
    undos.push(() => {
      file.splice(block, now.length, ...was)
      spliced(block, block + now.length - 1, endBlock, () => null)
      return { caretBlock: endBlock, caretOffset: endOffset }
    })
  }
  let editsGiven = 0
  const edit = vi.fn((asked: Edit, drawn?: { text?: string }, _madeBy?: object, inTurn?: (action: Edit) => Edit) => {
    // (useNotebookDocument.ts edit: what the page drew is known at once)
    if (drawn?.text !== undefined && asked.action === 'text') known.set(asked.block, drawn.text)
    else if (!drawn && asked.action === 'text') known.delete(asked.block)
    editsGiven++
    return enqueue(() => {
    const action = inTurn?.(asked) ?? asked, { block } = action
    const joined = action.action === 'join' ? replacedBy(action as never, { block: block + 1, offset: file[block]!.length }) : undefined
    if (action.action === 'undo') return undos.pop()?.() ?? { caretBlock: -1 }
    if (action.action === 'text') replace(block, action.offset, block, action.offset + action.length, [action.text])
    else if (action.action === 'split') replace(block, action.offset, block, action.offset, ['', ''])
    else if (action.action === 'join') replace(block, file[block]!.length, block + 1, 0, [''])
    else if (action.action === 'replace') replace(block, action.offset, action.endBlock, action.endOffset, action.lines)
    else throw new Error(action.action)
    if (drawn) {      // (a letter: in the row already)
      if (action.action !== 'text') { structuresInFile++; setTimeout(refresh) }
      else stale.add(block)      // (its row keeps what the browser typed, the page what it read before)
      return { caretBlock: block }
    }
    const last = action.action === 'replace' ? action.endBlock : action.action === 'join' ? block + 1 : block
    const lines = action.action === 'split' ? 2 : action.action === 'replace' ? action.lines.length : 1
    const change = textChangeOf(action as never)
    spliced(block, last, block + lines - 1, () => change ?? null, change ? undefined : action.action === 'join' ? joined : replacedBy(action as never))
    return { caretBlock: block }
    })
  })
  const session = {
    filePath: 'x.docx', edit,
    drawLocally: vi.fn((_first: number, _was: number, now: [number, string][]) => { drawnStructures++; known.clear(); for (const [block, text] of now) { known.set(block, text); shown[block] = text; redraw(block) } }),
    paragraphText: vi.fn((block: number): Promise<string> => {
      if (known.has(block)) return Promise.resolve(known.get(block)!)
      const before = editsGiven
      return enqueue(() => { if (editsGiven === before) known.set(block, file[block]!); return file[block]! })
    }),
    knownText: (block: number) => known.get(block),
    save: vi.fn(), reloadAll: vi.fn(async () => { throw new Error('drawn whole') }), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: (editor: FastDocViewEditorHooks) => { hooks = editor },
  }
  const fastDocument = {
    blockAt: () => ({ kind: 'paragraph' }), isBlockFresh: (block: number) => !stale.has(block), blockCount: count,
    drawLocally: vi.fn((first: number, last: number, blocks: unknown[]) => {
      const shift = blocks.length - (last - first + 1)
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
  return {
    host, state, refresh, editor, edit, file: () => file,
    click: (block: number, offset: number) => {
      host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      const root = rootOf(block)!
      getSelection()!.collapse(root.firstChild ?? root, offset)
      document.dispatchEvent(new Event('selectionchange'))
      window.dispatchEvent(new Event('pointerup'))
    },
    send: (type: string, data: string | null = null) => {
      const event = Object.assign(new InputEvent('beforeinput', { inputType: type, data, bubbles: true, cancelable: true }), { getTargetRanges: () => [] })      // (jsdom has none)
      if (!host.dispatchEvent(event)) return
      // the browser types it
      const { startContainer, startOffset } = getSelection()!.getRangeAt(0), node = startContainer as Text
      if (type === 'insertText') node.insertData(startOffset, data!)
      else if (type === 'deleteContentBackward') node.deleteData(startOffset - 1, 1)
      else throw new Error(`the browser's ${type}`)
      getSelection()!.collapse(node, startOffset + (data ? data.length : -1))
      host.dispatchEvent(new InputEvent('input', { inputType: type, data, bubbles: true }))
    },
    idle: () => vi.waitFor(() => { expect(editor!.inputIdle()).toBe(true); expect(stale.size).toBe(0); for (let block = 0; block < file.length; block++) expect(editor!.isBlockHeld(block)).toBe(false) }, { timeout: 3000 }),
    caret: () => {
      const selection = getSelection()!
      const row = (selection.anchorNode as Node).parentElement?.closest<HTMLElement>('[data-index]')
      return { block: row ? Number(row.dataset.index) : -1, offset: selection.anchorOffset }
    },
  }
}

/** One thing the user does (`what` of 9), `turnsRows` before `waits` ticks; `at`, `offset`: which of the rows drawn then, and where in it. */
interface Step { what: number; at: number; offset: number; turnsRows: boolean; waits: number }
function stepsOf(seed: number): Step[] {
  const below = random(seed)
  return Array.from({ length: 14 }, () => ({ what: below(9), at: below(1000), offset: below(1000), turnsRows: below(3) === 0, waits: below(4) === 0 ? below(12) : 0 }))
}

/** The steps in the editor and in the plain model: what they came to, and what they were. */
async function play(seed: number, steps: Step[]) {
  vi.mocked(showToast).mockClear()
  const below = random(seed + 1000), slow = below(3)
  let next = 0x4E00
  const letters = (count: number) => Array.from({ length: count }, () => String.fromCharCode(next++)).join('')
  const texts = Array.from({ length: 4 }, () => letters(3))
  const model = new PlainModel(texts)
  const t = setUp(texts, async () => { for (let wait = below(2 + slow * 4); wait > 0; wait--) await new Promise((resolve) => setTimeout(resolve)) })
  const told: string[] = [texts.join('/')]
  /** An undo takes back one key only for an Enter or a join (letters are sent together). */
  const isStep: boolean[] = []
  t.click(0, 1)
  model.click(texts[0]![1]!)
  for (const { what, at, offset, turnsRows, waits } of steps) {
    if (what < 3) {
      const char = letters(1)
      told.push(`type ${char}`)
      model.type(char)
      isStep.push(false)
      t.send('insertText', char)
    } else if (what < 5) {
      told.push('Enter')
      model.type('\n')
      isStep.push(true)
      t.send('insertParagraph')
    } else if (what < 6) {
      told.push('Backspace')
      const count = model.undos.length, isJoin = model.isAtParagraphStart()
      model.backspace()
      if (model.undos.length > count) isStep.push(isJoin)
      t.send('deleteContentBackward')
    } else if (what < 7) {
      if (isStep.at(-1)) {
        told.push('undo')
        isStep.pop()
        model.undos.pop()!()
        t.send('historyUndo')
      }
    } else {
      const rows = [...t.host.children].filter((row) => row.textContent)
      const row = rows[at % rows.length] as HTMLElement | undefined
      if (row) {
        const text = row.textContent!, block = Number(row.dataset.index)
        told.push(`click ${block}:${offset % text.length} (${text})`)
        model.click(text[offset % text.length]!)
        t.click(block, offset % text.length)
      }
    }
    if (turnsRows) { t.state.mountsRows = !t.state.mountsRows; told.push(t.state.mountsRows ? 'rows drawn' : 'rows wait'); t.refresh() }
    if (waits) told.push(`${waits} ticks`)
    // (a user's next event is a task of its own)
    for (let wait = waits + 1; wait > 0; wait--) await new Promise((resolve) => setTimeout(resolve))
  }
  t.state.mountsRows = true
  t.refresh()
  await t.idle()
  await new Promise((resolve) => setTimeout(resolve, 40))
  await t.idle()
  return {
    story: told.join(' | '),
    editor: { file: t.file(), rows: [...t.host.children].map((row) => row.textContent), caret: t.caret(), refused: vi.mocked(showToast).mock.calls.length },
    plain: { file: model.texts(), rows: model.texts(), caret: model.place(), refused: 0 },
  }
}

describe('keys, undos and clicks at any moment', () => {
  // (102, 120, 725: a click in a row not drawn yet, one in a row typed in and drawn again, a Backspace behind keys not drawn yet)
  it.each([...Array.from({ length: 30 }, (_, index) => index + 1), 102, 120, 725])('end as if every key acted at once at its own caret (%i)', async (seed) => {
    const { story, editor, plain } = await play(seed, stepsOf(seed))
    expect(editor, story).toEqual(plain)
  })
})
