// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { FAST_DOC_VIEW_DOCUMENT_EDGE, FAST_DOC_VIEW_EDIT_REFUSED } from '@/webview-host/notebooksApi'
import { ServiceError } from '@/webview-host/serviceClient'
import { COPIED, installTestClipboard } from './testClipboard'
import { useFastDocViewEditor } from './useFastDocViewEditor'
import { FastDocViewEditSkipped, FastDocViewPlaceOutsideParagraph, type FastDocViewEditorHooks } from './fastDocViewEditing'
import { rootReplaced } from './fastDocViewTypedRoots'
import { CELL_MARK } from '@/features/notebooks/notebookDomText'
import { madeAs, replacedBy, textChangeBetween, withTextChange, type FastDocViewReplacedRange, type FastDocViewTextChange } from './fastDocViewTextChange'
import type { FastDocViewSpliceListener } from './useFastDocViewDocument'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

type Edit = { action: string; block: number; offset: number; length: number; text: string; lines: string[]; endBlock: number; endOffset: number; ofSelection?: boolean }

const running: (() => void)[] = []
beforeEach(() => vi.mocked(showToast).mockClear())
afterEach(() => { for (const stop of running.splice(0)) stop() })

/**
 * An editor over a small document whose edits are really made in `file`, its rows drawn from it (never a held one). `undos`: the
 * paragraphs each undo leaves and its caret (`from`: with a selection put back, from there to it); an undo is answered when the test calls `answer()`. `mountsRows` false: a new row is drawn by `draw()`.
 */
function setUp(texts: string[], undos: { file: string[]; caretBlock: number; caretOffset: number; from?: [number, number] }[] = []) {
  let file = [...texts]
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  document.body.append(host)
  let splice: FastDocViewSpliceListener = () => {}
  let whole: (own: boolean) => void = () => {}
  let hooks: FastDocViewEditorHooks | null = null
  const count = ref(file.length)
  /** `gate`: the edits given to the session wait for it, one after the other, as behind a slow one, and the reads too; `editGate`: the edits alone; `refuses`: what the page drew already. */
  /** `takesField`: the next Backspace takes a field, no letter (the texts here show none). */
  /** `cellsAt`: the last block is a table, and a "replace" in it is over its cells: it leaves them empty but for what is put in, here. */
  /** `scrolledAway`: rows not drawn; `drawnAs`: a paragraph's HTML, where it reads otherwise than its text (a field), which the service refuses for typing. */
  const scrolledAway = new Set<number>(), drawnAs = new Map<number, string>()
  const state = { refuses: false, renumbers: false, mountsRows: true, isRenumbering: false, gate: null as Promise<void> | null, editGate: null as Promise<void> | null, takesField: false, cellsAt: null as number | null }
  const rootOf = (block: number) => host.querySelector<HTMLElement>(`[data-index="${block}"] p`)
  const drawRow = (block: number) => {
    if (scrolledAway.has(block)) return
    const row = document.createElement('div')
    row.dataset.index = String(block)
    row.innerHTML = '<div data-fast-doc-view-text-root><p></p></div>'
    const drawnHtml = drawnAs.get(block)
    if (drawnHtml === undefined) row.querySelector('p')!.textContent = file[block]!
    else row.querySelector('p')!.innerHTML = drawnHtml
    const old = host.querySelector(`[data-index="${block}"]`)
    if (old) {
      // the caret stays at its offset, as FastDocViewBlock keeps it (onBeforeUpdate, onUpdated)
      const { anchorNode, anchorOffset, isCollapsed } = getSelection()!, isIn = isCollapsed && anchorNode?.nodeType === Node.TEXT_NODE && old.contains(anchorNode)
      old.replaceWith(row)
      const node = row.querySelector('p')!.firstChild
      if (isIn && node) getSelection()!.collapse(node, Math.min(anchorOffset, file[block]!.length))
      rootReplaced(old.querySelector('[data-fast-doc-view-text-root]') ?? old)      // as FastDocViewBlock tells
    }
    else host.append(row)
  }
  /** An Enter, a join: the rows after it keep their elements, and only their numbers move (FastDocViewPage.vue replaceRows); the new ones come with `draw`. */
  const renumber = (first: number, oldLast: number, newLast: number) => {
    if (!state.renumbers || oldLast === newLast) return
    for (const row of [...host.querySelectorAll<HTMLElement>('[data-index]')]) {
      const index = Number(row.dataset.index)
      if (index > oldLast) row.dataset.index = String(index + newLast - oldLast)
      else if (index > newLast) row.remove()
    }
  }
  /** The rows get their new numbers at the next tick, as Vue draws them (FastDocViewPage.vue): till then they have the old ones (the editor's notRenumbered). */
  let renumbers: [number, number, number][] = []
  const renumberRows = () => { for (const one of renumbers.splice(0)) renumber(...one) }
  const draw = () => {
    renumberRows()
    for (const row of host.querySelectorAll<HTMLElement>('[data-index]')) if (Number(row.dataset.index) >= file.length) row.remove()
    for (let block = 0; block < file.length; block++) if (rootOf(block)?.textContent !== file[block] && !editor?.isBlockHeld(block)) drawRow(block)
  }
  const answers: (() => void)[] = []
  const known = new Map<number, string>()
  const edits: Edit[] = []
  interface UndoCaret { caretBlock: number; caretOffset: number; selectionStartBlock?: number; selectionStartOffset?: number }
  const undoCaret = (first: number, offset: number, last: number, end: number, ofSelection = false): UndoCaret =>
    ({ caretBlock: last, caretOffset: end, ...(ofSelection && { selectionStartBlock: first, selectionStartOffset: offset }) })
  /** The undo steps, every view's: the paragraphs from `first` on that were `was` and are `now` many (`continues`: on the step before it); where taking it back leaves the caret, or the selection it was over. */
  const steps: { first: number; was: string[]; now: number; continues: boolean; caret?: UndoCaret }[] = []
  /** What the page drew of an Enter or a join, not in the file yet: the file's paragraphs before it. */
  const drawn0: { first: number; was: string[]; now: number }[] = []
  let turn: Promise<void> | null = null, hasFailed = false
  const edit = vi.fn(async (asked: Edit, drawn?: object, _madeBy?: object, inTurn?: (action: Edit) => Edit) => {
    if (asked.action === 'text' || asked.action === 'deleteBeside') {      // (useNotebookDocument.ts edit: known as drawn, else asked again after it)
      const text = (drawn as { text?: string } | undefined)?.text
      if (text === undefined) known.delete(asked.block)
      else known.set(asked.block, text)
    }
    if (turn || state.gate || state.editGate) {      // one after the other
      const before = turn, mine = turn = (async () => { await before; await state.gate; await state.editGate })()
      await mine
      if (turn === mine) turn = null
    }
    const given = inTurn?.(asked) ?? asked
    let deletedLength = 0
    if (given.action === 'deleteBeside') {      // the service tells what the key took: a field, or the letter there, of one unit or two
      const text = file[given.block]!, { offset, backward } = given as unknown as { offset: number; backward: boolean }
      if (state.takesField) state.takesField = false
      else deletedLength = (backward ? [...text.slice(0, offset)].at(-1)! : [...text.slice(offset)][0]!).length
    }
    const action = madeAs(given as never, { deletedLength }) as unknown as Edit
    if (state.refuses && drawn) {      // the first; the drawn ones behind it are skipped (useNotebookDocument.ts edit, view.failed)
      const isFirst = !hasFailed
      hasFailed = true
      throw isFirst ? new Error('refused') : new FastDocViewEditSkipped('skipped')
    }
    edits.push(action)
    if (drawn && action.action !== 'text') {      // made in the page already (drawLocally)
      steps.push({ ...drawn0.shift()!, continues: false, caret: action.action === 'split' ? undoCaret(action.block, action.offset, action.block, action.offset)
        : action.action === 'join' ? undoCaret(action.block, 0, action.block + 1, 0) : undoCaret(action.block, action.offset, action.endBlock, action.endOffset, action.ofSelection) })
      return { caretBlock: action.block }
    }
    if (action.action === 'undo' || action.action === 'redo') {
      const undo = undos.shift()
      if (!undo) {      // the last edit of a paragraph's text taken back
        for (;;) {
          const { first, was, now, continues, caret } = steps.pop()!
          file.splice(first, now, ...was)
          known.clear()
          count.value = file.length
          splice(first, first + now - 1, first + was.length - 1, true, () => null)
          if (continues) continue
          await nextTick()
          draw()
          return caret ?? { caretBlock: first + was.length - 1, caretOffset: was.at(-1)!.length }
        }
      }
      await new Promise<void>((resolve) => { answers.push(resolve) })
      const before = file.length
      file = [...undo.file]
      known.clear()
      count.value = file.length
      splice(undo.caretBlock, undo.caretBlock + Math.max(0, before - file.length), undo.caretBlock + Math.max(0, file.length - before), true, () => null)
      await nextTick()
      draw()
      return { caretBlock: undo.caretBlock, caretOffset: undo.caretOffset, selectionStartBlock: undo.from?.[0], selectionStartOffset: undo.from?.[1] }
    }
    // an edit the page did not draw is told to this view like any other (useFastDocViewDocument)
    if (action.action === 'text') {
      const text = file[action.block]!
      if (action.offset + action.length > text.length) throw new FastDocViewPlaceOutsideParagraph(action.block, action.block, 'past the text', new Error('past the text'))
      steps.push({ first: action.block, was: [text], now: 1, continues: !!(action as { continuesUndoStep?: boolean }).continuesUndoStep,
        caret: undoCaret(action.block, action.offset, action.block, action.offset + action.length, action.ofSelection) })
      file[action.block] = text.slice(0, action.offset) + action.text + text.slice(action.offset + action.length)
      if (!drawn) splice(action.block, action.block, action.block, true, () => [{ offset: action.offset, length: action.length, text: action.text }])
    } else if (action.action === 'replace' && state.cellsAt !== null) {
      file[action.block] = CELL_MARK.repeat(state.cellsAt) + action.lines.join('')
      splice(action.block, action.block, action.block, true, () => null)
      return { caretBlock: action.block, caretOffset: file[action.block]!.length, isOfCells: true }
    } else if (action.action === 'replace') {
      const lines = [...action.lines]
      steps.push({ first: action.block, was: file.slice(action.block, action.endBlock + 1), now: lines.length, continues: false, caret: undoCaret(action.block, action.offset, action.endBlock, action.endOffset, action.ofSelection) })
      lines[0] = file[action.block]!.slice(0, action.offset) + lines[0]
      lines[lines.length - 1] += action.endOffset === FAST_DOC_VIEW_DOCUMENT_EDGE ? '' : file[action.endBlock]!.slice(action.endOffset)      // (the document's own end)
      file.splice(action.block, action.endBlock - action.block + 1, ...lines)
      count.value = file.length
      splice(action.block, action.endBlock, action.block + lines.length - 1, true, () => null, replacedBy(action as never))
    } else if (action.action === 'split' || action.action === 'join') {      // (not drawn by the page: a key that waited)
      const { block, offset } = action, isSplit = action.action === 'split'
      const was = file.slice(block, block + (isSplit ? 1 : 2)), now = isSplit ? [was[0]!.slice(0, offset), was[0]!.slice(offset)] : [was.join('')]
      steps.push({ first: block, was, now: now.length, continues: false, caret: isSplit ? undoCaret(block, offset, block, offset) : undoCaret(block, 0, block + 1, 0) })
      file.splice(block, was.length, ...now)
      count.value = file.length
      splice(block, block + was.length - 1, block + now.length - 1, true, () => null, replacedBy(action as never, isSplit ? undefined : { block: block + 1, offset: was[0]!.length }))
    }
    known.clear()
    queueMicrotask(() => { if (state.mountsRows) draw() })      // read from the file again
    return { caretBlock: action.block, noteOrdinal: 0, deletedLength }
  })
  const session = {
    filePath: 'x.docx', edit,
    // an Enter or a join the page draws: the texts are this view's at once
    drawLocally: vi.fn((first: number, _was: number, _now: number, now: [number, string][]) => {
      const isSplit = now.length > 1
      const was = file.splice(first, isSplit ? 1 : file.length - count.value + 1, ...now.map(([, text]) => text))
      drawn0.push({ first, was, now: now.length })
      known.clear()
      for (const [block, text] of now) known.set(block, text)
    }),
    paragraphText: vi.fn(async (block: number, keepsCodes = false) => {
      if (state.gate) await state.gate
      if (drawnAs.has(block)) { if (keepsCodes) return file[block]!; throw new ServiceError('a field', FAST_DOC_VIEW_EDIT_REFUSED, { reason: 'Field' }) }
      if (known.has(block)) return known.get(block)!
      if (turn) await turn
      known.set(block, file[block]!)
      return file[block]!
    }),
    knownText: (block: number) => known.get(block),
    // (what was drawn and is not in the file is taken back: useFastDocViewDocument.ts redrawFromFile)
    reloadAll: vi.fn(async () => {
      for (const { first, was, now } of drawn0.splice(0).reverse()) {
        file.splice(first, now, ...was)
        count.value = file.length
        known.clear()
        splice(first, first + now - 1, first + was.length - 1, true)
      }
      await nextTick()
      draw()
    }),
    save: vi.fn(), selectionCopy: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: (editor: FastDocViewEditorHooks) => { hooks = editor },
  }
  const fastDocument = {
    blockAt: (block: number) => ({ kind: state.cellsAt !== null && block === file.length - 1 ? 'table' : 'paragraph', html: drawnAs.has(block) ? `<p>${drawnAs.get(block)}</p>` : undefined, notes: host.querySelector(`[data-index="${block}"]`) }), isBlockFresh: () => true, blockCount: count,
    drawLocally: vi.fn((first: number, last: number, blocks: unknown[]) => {
      count.value += blocks.length - (last - first + 1)
      splice(first, last, first + blocks.length - 1, true)
      // Vue draws the rows there are in a microtask (their blocks are in the cache at once: useFastDocViewDocument.ts drawLocally), the new row a frame later
      queueMicrotask(() => {
        if (state.mountsRows) return draw()
        renumberRows()
        for (let block = first; block < first + blocks.length; block++) if (rootOf(block) && rootOf(block)!.textContent !== file[block] && !editor?.isBlockHeld(block)) drawRow(block)
      })
    }),
    redrawFromFile: vi.fn(), refetchRange: vi.fn(),
    refetchBlocks: vi.fn((blocks: number[]) => { for (const block of blocks) if (block < file.length && !editor!.isBlockHeld(block)) drawRow(block) }),
    onSpliced: (listener: typeof splice) => {
      splice = (first, oldLast, newLast, ...rest) => {
        renumbers.push([first, oldLast, newLast])
        void nextTick(renumberRows)
        listener(first, oldLast, newLast, ...rest)
      }
      return () => {}
    },
    onWholeChange: (listener: typeof whole) => { whole = listener; return () => {} }, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  let editor: ReturnType<typeof useFastDocViewEditor> | undefined
  draw()
  const scope = effectScope()
  editor = scope.run(() => useFastDocViewEditor({ session: session as never, fastDocument: fastDocument as never, host: ref(host), blockElement: () => state.isRenumbering ? null : undefined, revealIndex: () => {}, scrollToIndex: () => {} }))!
  running.push(() => { scope.stop(); host.remove() })
  host.focus()
  for (let block = 0; block < file.length; block++) known.set(block, file[block]!)
  const selectionChanged = () => document.dispatchEvent(new Event('selectionchange'))
  const caretAt = (block: number, offset: number) => {
    const root = rootOf(block)!
    getSelection()!.collapse(root.firstChild ?? root, offset)
    selectionChanged()
  }
  const send = (type: string, data: string | null = null) => host.dispatchEvent(Object.assign(
    new InputEvent('beforeinput', { inputType: type, data, bubbles: true, cancelable: true }), { getTargetRanges: () => [] }))      // (jsdom has none)
  const ime = {
    start: () => host.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })),
    /** The browser draws `text` in the node the caret is in. */
    draws: (text: string) => {
      const selection = getSelection()!
      const { startContainer, startOffset } = selection.getRangeAt(0)
      const node = startContainer.nodeType === Node.TEXT_NODE ? startContainer as Text : startContainer.appendChild(document.createTextNode(''))
      const at = node === startContainer ? startOffset : 0
      node.insertData(at, text)
      selection.collapse(node, at + text.length)
      host.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true, data: text, bubbles: true }))
    },
    end: (data: string) => host.dispatchEvent(new CompositionEvent('compositionend', { data, bubbles: true })),
  }
  return {
    /** The page does not know the text of `block` (not read yet). */
    forget: (block: number) => { known.delete(block) },
    scrolledAway, drawnAs, editor, host, session, fastDocument, edits, steps, state, draw, drawRow, rootOf, caretAt, send, ime,
    file: () => file, splice: (first: number, oldLast: number, newLast: number, own: boolean) => splice(first, oldLast, newLast, own),
    /** Another view's edit of paragraph `block`: to `change` (a whole text: how it came to it is not told), as useNotebookDocument tells it; `inFile`: its number there, when edits drawn here are not in it yet. */
    othersEdit: (block: number, change: string | FastDocViewTextChange, inFile = block) => {
      const { offset, length } = typeof change === 'string' ? textChangeBetween(file[block]!, change) : change
      steps.push({ first: block, was: [file[block]!], now: 1, continues: false, caret: undoCaret(block, offset, block, offset + length) })
      file[block] = typeof change === 'string' ? change : withTextChange(file[block]!, change)
      known.delete(block)
      splice(block, block, block, false, () => typeof change === 'string' ? null : [change], undefined, { first: inFile, oldLast: inFile, newLast: inFile })
      hooks!.beforeRedraw()
      if (state.mountsRows) draw()
    },
    /** Another view's edit over paragraphs, from `block` on; `isTold` false: only which paragraphs (its undo). */
    othersReplace: (block: number, replaced: FastDocViewReplacedRange, isTold = true) => {
      const lines = [...replaced.lines]
      lines[0] = file[block]!.slice(0, replaced.offset) + lines[0]
      lines[lines.length - 1] += file[replaced.endBlock]!.slice(replaced.endOffset)
      file.splice(block, replaced.endBlock - block + 1, ...lines)
      known.clear()
      count.value = file.length
      splice(block, replaced.endBlock, block + lines.length - 1, false, () => null, isTold ? replaced : undefined)
      hooks!.beforeRedraw()
      if (state.mountsRows) draw()
    },
    /** Another view changed the whole content (its undo of a style): the paragraphs are `texts` now. */
    othersWhole: (texts: string[]) => {
      file = [...texts]
      known.clear()
      count.value = file.length
      whole(false)
      hooks!.beforeRedraw()
      if (state.mountsRows) draw()
    },
    answer: async () => { await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0)); answers.shift()!(); await new Promise((resolve) => setTimeout(resolve, 60)) },
    idle: () => vi.waitFor(() => { expect(editor!.inputIdle()).toBe(true); for (let block = 0; block < file.length; block++) expect(editor!.isBlockHeld(block)).toBe(false) }, { timeout: 3000, interval: 4 }),
    caret: () => {
      const selection = getSelection()!
      const row = (selection.anchorNode as Node).parentElement?.closest<HTMLElement>('[data-index]')
      return { block: row ? Number(row.dataset.index) : -1, offset: selection.anchorOffset }
    },
  }
}

describe('an IME begun before the caret an edit left is drawn', () => {
  it('after Enter: the word goes into the new paragraph, the caret after it', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.ime.start()                       // the new row is not drawn yet: the caret is still in the paragraph before
    t.ime.draws('נס')
    t.state.mountsRows = true
    t.draw()
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.ime.end('נס')
    await t.idle()
    expect(t.fastDocument.drawLocally).toHaveBeenCalledTimes(1)      // the page drew the Enter
    expect(t.file()).toEqual(['אב', 'גד', 'נסהו'])
    expect(t.rootOf(1)!.textContent).toBe('גד')
    expect(t.caret()).toEqual({ block: 2, offset: 2 })
  })

  it('after Enter in the Pages view, its pages still laid out again: no row is known, the word goes into the new paragraph', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.state.isRenumbering = true
    t.ime.start()
    t.ime.draws('נס')
    t.ime.end('נס')
    t.state.isRenumbering = false
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'נסהו'])
  })

  it('after a Backspace that joins two paragraphs: the word goes where they meet', async () => {
    const t = setUp(['אב', 'גד'])
    t.caretAt(1, 0)
    t.state.mountsRows = false
    t.send('deleteContentBackward')
    t.ime.start()
    t.ime.end('נס')
    await t.idle()
    expect(t.fastDocument.drawLocally).toHaveBeenCalledTimes(1)
    expect(t.file()).toEqual(['אבנסגד'])
  })

  it('after a delete over two paragraphs: the word goes at its start', async () => {
    const t = setUp(['אב', 'גד'])
    getSelection()!.setBaseAndExtent(t.rootOf(0)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 1)
    t.state.mountsRows = false
    t.send('deleteContentBackward')
    t.ime.start()
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אנסד'])
  })

  it('after Enter and a click elsewhere: the word goes where the click was', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(0, 1)
    t.ime.start()
    t.ime.draws('נס')
    t.ime.end('נס')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אנסב', 'גד', 'הו'])
    expect(showToast).not.toHaveBeenCalled()
  })

  /** Enter, then `keys` before its new row is drawn, then a click in the first paragraph. */
  const clickedAfter = async (keys: (t: ReturnType<typeof setUp>) => void, after?: (t: ReturnType<typeof setUp>) => void) => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    keys(t)
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(0, 1)
    after?.(t)
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    await new Promise((resolve) => setTimeout(resolve, 60))
    return t
  }
  const press = (t: ReturnType<typeof setUp>, key: string, init: KeyboardEventInit = {}) => t.host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))

  it('after Enter, keys and then a click elsewhere: the keys go into the new paragraph, the caret stays at the click', async () => {
    const t = await clickedAfter((t) => { t.send('insertText', 'x'); t.send('insertText', 'y') })
    expect(t.file()).toEqual(['אב', 'גד', 'xyהו'])
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('and a key after the click goes there', async () => {
    const t = await clickedAfter((t) => { t.send('insertText', 'x') }, (t) => { t.send('insertText', 'z') })
    expect(t.file()).toEqual(['אzב', 'גד', 'xהו'])
  })

  it('two clicks with keys between: each key where the caret was', async () => {
    const t = await clickedAfter((t) => { t.send('insertText', 'x') }, (t) => {
      t.send('insertText', 'z')
      t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      t.caretAt(0, 2)
      t.send('insertText', 'w')
    })
    expect(t.file()).toEqual(['אzבw', 'גד', 'xהו'])
  })

  it('a click after the place, in the same paragraph: the caret moves with the letter, the Enter or the Backspace made before it', async () => {
    for (const [type, data, file, caret] of [['insertText', 'x', ['אב', 'גד', 'xהו'], { block: 2, offset: 2 }], ['insertParagraph', null, ['אב', 'גד', '', 'הו'], { block: 3, offset: 1 }],
      ['deleteContentBackward', null, ['אב', 'גדהו'], { block: 1, offset: 3 }]] as const) {
      const t = setUp(['אב', 'גדהו'])
      t.caretAt(1, 2)
      t.send('insertParagraph')
      t.state.isRenumbering = true      // drawn, its caret not in yet
      await vi.waitFor(() => expect(t.rootOf(2)).not.toBeNull())
      t.send(type, data)
      t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      t.caretAt(2, 1)
      t.state.isRenumbering = false
      await t.idle()
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(t.file()).toEqual(file)
      expect(t.caret()).toEqual(caret)
    }
  })

  it('a paste, a Tab, an arrow or Ctrl+A before the click too', async () => {
    let t = await clickedAfter((t) => { void t.editor.pasteContent(['xy']) })
    expect(t.file()).toEqual(['אב', 'גד', 'xyהו'])
    t = await clickedAfter((t) => { t.send('insertText', 'x'); press(t, 'Tab') })
    expect(t.file()).toEqual(['אב', 'גד', 'x\tהו'])
    t = await clickedAfter((t) => { press(t, 'ArrowRight'); t.send('insertText', 'x') })
    expect(t.file()).toEqual(['אב', 'גד', 'הxו'])
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
    expect(showToast).not.toHaveBeenCalled()
    t = await clickedAfter((t) => { press(t, 'a', { ctrlKey: true, code: 'KeyA' }); t.send('insertText', 'x') })
    expect(t.file()).toEqual(['אב', 'גד', 'הו'])      // (refused and told)
    expect(getSelection()!.isCollapsed).toBe(true)
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  const click = (t: ReturnType<typeof setUp>, block: number, offset: number) => {
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(block, offset)
    window.dispatchEvent(new Event('pointerup'))
  }

  it('an undo that waits, a key behind it and a click: the key where the undo leaves the caret, the caret at the click', async () => {
    const t = setUp(['אב', 'גדהו'], [{ file: ['אב', 'גדהו'], caretBlock: 1, caretOffset: 2 }])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    press(t, 'z', { ctrlKey: true, code: 'KeyZ' })
    t.send('insertText', 'x')
    click(t, 0, 1)
    t.state.mountsRows = true
    t.draw()
    await t.answer()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גדxהו'])
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('an Enter that waits and two clicks with keys: each place moved by it once', async () => {
    const t = setUp(['אב', 'גדהו', 'זח', 'טי', 'כל'])
    t.caretAt(1, 2)
    t.send('insertParagraph')
    t.send('insertParagraph')
    await Promise.resolve()      // (the rows after the first Enter; the second waits for its caret)
    expect(t.rootOf(4)!.textContent).toBe('טי')
    click(t, 4, 1)
    t.send('insertText', 'z')
    click(t, 0, 1)
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', '', 'הו', 'זח', 'טzי', 'כל'])
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('the page closes: keys go where each was pressed, moved by the ones before, and a selection is replaced', async () => {
    const t = setUp(['אב', 'גדהו', 'זחט'])
    t.caretAt(1, 2)
    t.send('insertParagraph')
    t.send('insertText', 'x')
    t.send('insertParagraph')
    await Promise.resolve()
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const text = t.rootOf(3)!.firstChild!
    getSelection()!.setBaseAndExtent(text, 1, text, 3)
    document.dispatchEvent(new Event('selectionchange'))
    t.send('insertText', 'y')
    t.send('insertText', 'z')
    click(t, 0, 1)
    t.send('insertText', 'w')
    await t.editor.flush()
    await vi.waitFor(() => expect(t.edits).toHaveLength(6))
    expect(t.file()).toEqual(['אwב', 'גד', 'x', 'הו', 'זyz'])
  })

  it('the page closes with cells of a table selected: the letters go one after another where the service put the first', async () => {
    const t = setUp(['אב', `גד${CELL_MARK}הו${CELL_MARK}זח`])
    t.state.cellsAt = 2
    t.caretAt(0, 1)
    t.send('insertParagraph')
    t.send('insertText', 'x')
    await Promise.resolve()
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const text = t.rootOf(2)!.firstChild!
    getSelection()!.setBaseAndExtent(text, 4, text, 1)      // (selected backwards)
    document.dispatchEvent(new Event('selectionchange'))
    t.send('insertText', 'y')
    t.send('insertText', 'z')
    await t.editor.flush()
    await vi.waitFor(() => expect(t.file()).toEqual(['א', 'xב', `${CELL_MARK}${CELL_MARK}yz`]))
    expect(t.edits.at(-2)).toMatchObject({ action: 'replace', block: 2, offset: 1, endBlock: 2, endOffset: 4, ofSelection: true, pointIsStart: true })
  })

  it('a cut that waits, then a click: its letters, moved by the keys before it, are taken out; the caret stays at the click', async () => {
    const written = vi.fn(async () => {})
    installTestClipboard(written)
    const t = setUp(['אב', 'גדהו', 'זחט'])
    t.session.selectionCopy.mockImplementation(async () => COPIED)
    t.caretAt(1, 2)
    t.send('insertParagraph')
    t.send('insertParagraph')
    await Promise.resolve()
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const text = t.rootOf(3)!.firstChild!
    getSelection()!.setBaseAndExtent(text, 1, text, 3)
    document.dispatchEvent(new Event('selectionchange'))
    t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    click(t, 0, 1)
    await t.idle()
    expect(t.session.selectionCopy).toHaveBeenCalledWith(4, 1, 4, 3, { cutOffset: 1, cutEndOffset: 3 })
    expect(t.file()).toEqual(['אב', 'גד', '', 'הו', 'ז'])
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('a copy whose answer is not there yet: the selection goes on at once, the next copy takes all of it, a letter goes in after both, a paste is of the copy', async () => {
    const written: string[] = []
    installTestClipboard(async (text) => { written.push(text) })
    const t = setUp(['אב', '123456'])
    let open!: () => void
    const answered = new Promise<void>((resolve) => { open = resolve })
    t.session.selectionCopy.mockImplementation(async (_: number, from: number, __: number, to: number) => { await answered; return { text: t.file()[1]!.slice(from, to), html: '' } })
    const press = (type: string) => t.host.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))
    const select = (from: number, to: number) => { const text = t.rootOf(1)!.firstChild!; getSelection()!.setBaseAndExtent(text, to, text, from); document.dispatchEvent(new Event('selectionchange')) }
    select(5, 6)
    press('copy')
    const key = new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', shiftKey: true, bubbles: true, cancelable: true })
    t.host.dispatchEvent(key)
    expect(t.editor.pendingInputs()).toBe(0)
    select(4, 6)
    press('copy')
    t.send('insertText', 'x')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(t.file()).toEqual(['אב', '123456'])
    open()
    await t.idle()
    expect(written).toEqual(['6', '56'])
    expect(t.file()).toEqual(['אב', '1234x'])
  })

  it("a Backspace after a click where a waiting paste goes in, another view's edit between: it takes the paste's last letter", async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(0, 1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    void t.editor.pasteContent(['xy'])
    click(t, 0, 1)
    t.send('deleteContentBackward')
    t.othersEdit(0, { offset: 0, length: 0, text: 'q' })
    open()
    t.state.gate = null
    await t.idle()
    expect(t.file()).toEqual(['qאxב', 'גדהו'])
  })

  it('a Backspace or a Delete behind letters its row does not show yet, then a click: it takes its letter', async () => {
    for (const [key, file] of [['deleteContentBackward', 'xהו'], ['deleteContentForward', 'xyו']] as const) {
      const t = setUp(['אב', 'גדהו'])
      t.caretAt(1, 2)
      t.send('insertParagraph')
      t.send('insertText', 'x')
      t.send('insertText', 'y')
      t.send(key)
      await Promise.resolve()
      t.state.mountsRows = false      // (the new row stays as the Enter drew it)
      click(t, 0, 1)
      await vi.waitFor(() => expect(t.file()).toEqual(['אב', 'גד', file]))
      t.state.mountsRows = true
      t.draw()
      await t.idle()
      expect(t.caret()).toEqual({ block: 0, offset: 1 })
    }
  })

  it('a note that waits, then a click: made where it was asked', async () => {
    const t = await clickedAfter((t) => {
      t.send('insertText', 'x')
      t.editor.insertNote(() => {})
    })
    expect(t.edits.at(-1)).toMatchObject({ action: 'insertNote', block: 2, offset: 1 })
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('a selection still being dragged is not put back by a key whose edit does not move it', async () => {
    const t = setUp(['אב', 'גדהו', 'זחט'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.send('insertText', 'x')
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const text = t.rootOf(0)!.firstChild!
    const select = (from: number, to: number) => { getSelection()!.setBaseAndExtent(text, from, text, to); document.dispatchEvent(new Event('selectionchange')) }
    select(0, 1)
    const set = vi.spyOn(Selection.prototype, 'addRange'), extended = vi.spyOn(Selection.prototype, 'setBaseAndExtent')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'xהו', 'זחט'])
    expect(set.mock.calls.length + extended.mock.calls.length).toBe(0)
    set.mockRestore()
    extended.mockRestore()
    select(0, 2)
    expect([getSelection()!.anchorOffset, getSelection()!.focusOffset]).toEqual([0, 2])
  })

  it('Ctrl+End and a key before the click: the key at the end, the caret at the click', async () => {
    const t = await clickedAfter((t) => { press(t, 'End', { ctrlKey: true }); t.send('insertText', 'x') })
    expect(t.file()).toEqual(['אב', 'גד', 'הוx'])
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('a selection put back (a dialog closed), then a click before it lands: the click stays', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.state.isRenumbering = true
    t.editor.selectionTo({ selected: null, places: [{ block: 1, offset: 1 }, { block: 1, offset: 3 }] })
    await new Promise((resolve) => setTimeout(resolve, 40))
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(0, 1)
    t.state.isRenumbering = false
    await t.idle()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(getSelection()!.isCollapsed).toBe(true)
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('a word begun behind a queued key goes after it', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.send('insertText', 'x')           // waits for the new row
    t.ime.start()
    t.ime.end('נס')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'xנסהו'])
  })
})

describe("another view's edit while an IME composes behind an undo", () => {
  it('in the paragraph the word goes in: refused and told, not put at an old offset', async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1, caretOffset: 2 }])
    t.caretAt(1, 3)
    t.editor.undo()
    t.ime.start()
    t.ime.draws('נס')
    await t.answer()
    t.othersEdit(1, 'אחרגד')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחרגד'])
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(t.rootOf(1)!.textContent).toBe('אחרגד')
  })

  it("before the undo's caret, while the undo's texts are read: the word goes where that caret was moved to (live run 51776923175)", async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1, caretOffset: 2 }])
    t.caretAt(1, 3)
    t.editor.undo()
    t.ime.start()
    t.ime.draws('נ')
    await vi.waitFor(() => expect(t.edits).toHaveLength(1))
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    await t.answer()
    t.othersEdit(1, { offset: 0, length: 0, text: 'אחר ' })
    t.state.gate = null
    open()
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר גדנס'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('in another paragraph: the word goes in', async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1, caretOffset: 2 }])
    t.caretAt(1, 3)
    t.editor.undo()
    t.ime.start()
    await t.answer()
    t.othersEdit(0, 'אחר')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אחר', 'גדנס'])
    expect(showToast).not.toHaveBeenCalled()
  })
})

describe('a composition whose node was taken out of the document', () => {
  // as tried in Chromium (2026-12-25): no compositionend; nothing else is told
  const composing = (isInModel: boolean) => {
    const t = setUp(['אב', isInModel ? 'גדx' : 'גד'], [{ file: ['אב', 'גד'], caretBlock: 1, caretOffset: 2 }])
    t.caretAt(1, isInModel ? 3 : 2)
    if (isInModel) t.editor.undo()
    t.ime.start()
    t.ime.draws('נ')
    expect(t.editor.composedBlock()).toBe(1)
    return t
  }
  for (const isInModel of [false, true]) {
    const kind = isInModel ? 'begun behind an undo' : 'drawn as typing'
    it(`${kind}: its block is let go at once, with no key after it`, async () => {
      const t = composing(isInModel)
      if (isInModel) await t.answer()
      t.drawRow(1)
      await Promise.resolve()           // the mutation observer's turn: before any other event
      expect(t.editor.composedBlock()).toBeNull()
      expect(t.editor.isBlockHeld(1)).toBe(false)
      await t.idle()
      expect(t.rootOf(1)!.textContent).toBe('גד')
      expect(t.caret()).toEqual({ block: 1, offset: 2 })
      // a command right after
      await t.editor.pasteContent(['ק'])
      await t.idle()
      expect(t.file()).toEqual(['אב', 'גדק'])
    })

    it(`${kind}: still running while another row is drawn again, or its own row's look changes`, async () => {
      const t = composing(isInModel)
      if (isInModel) await t.answer()
      t.drawRow(0)
      t.rootOf(1)!.className = 'x'
      await Promise.resolve()
      expect(t.editor.composedBlock()).toBe(1)
      t.ime.end('נס')
      await t.idle()
      expect(t.file()).toEqual(['אב', 'גדנס'])
    })
  }

  // tried in Chromium (2026-12-25): over a whole paragraph of a bold and a plain run, or whole paragraphs, the IME's first letter takes out the
  // node it began in; a listener before the editor's lets what waits run (the Pages view's), before the editor sees the input
  for (const [what, blocks] of [['a paragraph', 1], ['two paragraphs', 2]] as const) {
    it(`the browser itself took out ${what} it was begun over: still running, the word in their place`, async () => {
      const t = setUp(['אב', 'גד', 'הו'])
      const first = t.rootOf(0)!, last = t.rootOf(blocks - 1)!
      getSelection()!.setBaseAndExtent(first.firstChild!, 0, last.firstChild!, 2)
      t.ime.start()
      const root = first.closest('[data-fast-doc-view-text-root]')!
      const word = document.createElement('p')
      root.replaceChildren(word)
      if (blocks > 1) last.remove()
      getSelection()!.collapse(word, 0)
      await Promise.resolve()
      t.ime.draws('נ')
      await Promise.resolve()
      expect(t.editor.composedBlock()).toBe(0)
      word.firstChild!.nodeValue = 'נס'
      t.ime.end('נס')
      await t.idle()
      expect(t.file()).toEqual(blocks === 1 ? ['נס', 'גד', 'הו'] : ['נס', 'הו'])
      expect(showToast).not.toHaveBeenCalled()
    })
  }

  it('an end with no start known: the word is told, never dropped with nothing said', async () => {
    const t = setUp(['אב', 'גד'])
    t.caretAt(1, 2)
    t.rootOf(1)!.firstChild!.nodeValue = 'גדנס'
    t.ime.end('נס')
    await t.idle()
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(t.rootOf(1)!.textContent).toBe('גד')
  })

  it('the browser itself put the word in another node: still running', async () => {
    const t = setUp(['אב', 'גד'])
    t.caretAt(1, 2)
    t.ime.start()
    const text = document.createTextNode('גדנ')
    t.rootOf(1)!.firstChild!.replaceWith(text)
    getSelection()!.collapse(text, 3)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true, data: 'נ', bubbles: true }))
    await Promise.resolve()
    expect(t.editor.composedBlock()).toBe(1)
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גדנס'])
  })

  it('after an Enter: the word sent as a plain key goes into the new paragraph', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.ime.start()
    t.state.mountsRows = true
    t.drawRow(1)
    t.draw()
    await Promise.resolve()
    expect(t.editor.composedBlock()).toBeNull()
    t.send('insertText', 'נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'נסהו'])
  })

  it('composed over a selection of two paragraphs: the selected text went with the first letter', async () => {
    const t = setUp(['אב', 'גד'])
    getSelection()!.setBaseAndExtent(t.rootOf(0)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 1)
    t.ime.start()
    t.rootOf(0)!.firstChild!.nodeValue = 'א'
    getSelection()!.collapse(t.rootOf(0)!.firstChild!, 1)
    t.ime.draws('נ')
    t.drawRow(0)
    await Promise.resolve()
    t.send('insertText', 'נס')
    await t.idle()
    expect(t.file()).toEqual(['אנסד'])
  })
})

describe('an edit made at once after an undo', () => {
  it('a paste goes where the undo left the caret', async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1, caretOffset: 2 }])
    t.caretAt(1, 3)
    t.editor.undo()
    const pasted = t.editor.pasteContent(['קר'])
    await t.answer()
    await expect(pasted).resolves.not.toBeNull()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גדקר'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a note goes where the undo left the caret', async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1, caretOffset: 2 }])
    t.caretAt(1, 3)
    t.editor.undo()
    const inserted = vi.fn()
    t.editor.insertNote(inserted)
    await t.answer()
    await vi.waitFor(() => expect(inserted).toHaveBeenCalledWith(1, 0))
    expect(t.edits.at(-1)).toMatchObject({ action: 'insertNote', block: 1, offset: 2 })
  })

  it('a place the service refuses is told: the text is in no paragraph', async () => {
    const t = setUp(['אב', 'גד'])
    t.caretAt(1, 2)
    t.session.edit.mockImplementationOnce(async () => { throw new FastDocViewPlaceOutsideParagraph(1, 1, 'past the text', new Error('past the text')) })
    await expect(t.editor.pasteContent(['קר'])).resolves.toBeNull()
    await vi.waitFor(() => expect(t.fastDocument.refetchRange).toHaveBeenCalledWith(1, 1))
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('a word composed over two paragraphs is not put against a text its places were not read from', async () => {
    const t = setUp(['אב', 'גד'])
    t.rootOf(0)!.firstChild!.nodeValue = 'אבג'      // the drawing is behind the file
    getSelection()!.setBaseAndExtent(t.rootOf(0)!.firstChild!, 3, t.rootOf(1)!.firstChild!, 1)
    t.ime.start()
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד'])
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('an undone Enter leaves the caret where it was pressed', async () => {
    const t = setUp(['אב', 'גד'], [{ file: ['אבגד'], caretBlock: 0, caretOffset: 2 }])
    t.caretAt(1, 0)
    t.editor.undo()
    await t.answer()
    await t.idle()
    expect(t.caret()).toEqual({ block: 0, offset: 2 })
  })

  it('a second undo leaves the caret where it changed the text, not where both did', async () => {
    const t = setUp(['אב', '1x2y3'], [{ file: ['אב', '1x23'], caretBlock: 1, caretOffset: 3 }, { file: ['אב', '123'], caretBlock: 1, caretOffset: 1 }])
    t.caretAt(1, 5)
    t.editor.undo()
    t.editor.undo()
    await t.answer()
    await t.answer()
    await t.idle()
    expect(t.caret()).toEqual({ block: 1, offset: 1 })
  })
})

describe("another view's edit in the paragraph typed in here", () => {
  /** A key drawn by the page: the browser puts it where the caret is. */
  const type = (t: ReturnType<typeof setUp>, letter: string) => {
    t.send('insertText', letter)
    const selection = getSelection()!, node = selection.anchorNode as Text, at = selection.anchorOffset
    node.insertData(at, letter)
    selection.collapse(node, at + letter.length)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: letter, bubbles: true }))
  }
  const before = { offset: 0, length: 0, text: 'אחר' }

  it('before a letter not sent yet: the letter goes where it was typed, the caret after it, and the next one there', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    type(t, 'x')
    t.othersEdit(1, before)
    t.send('insertText', 'y')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234xy'])
    expect(t.rootOf(1)!.textContent).toBe('אחר1234xy')
    expect(t.caret()).toEqual({ block: 1, offset: 9 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('not told how: the letter is refused and told, not put at the old offset', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    type(t, 'x')
    t.othersEdit(1, 'אחר1234')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234'])
    expect(t.rootOf(1)!.textContent).toBe('אחר1234')
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('told for the paragraph, its text as it was: the letter goes in', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    type(t, 'x')
    t.othersEdit(1, '1234')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12x34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it("that replaced the letters around it: where VS Code's caret goes (text replaced letter for letter keeps it)", async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    type(t, 'x')
    t.othersEdit(1, { offset: 1, length: 2, text: 'אחר' })
    await t.idle()
    expect(t.file()).toEqual(['אב', '1אxחר4'])
  })

  it('that took out a letter deleted here too: refused and told', async () => {
    const t = setUp(['אב', '1234'])
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 3)
    t.send('insertText', 'x')
    t.rootOf(1)!.firstChild!.nodeValue = '1x4'
    getSelection()!.collapse(t.rootOf(1)!.firstChild!, 2)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'x', bubbles: true }))
    t.othersEdit(1, { offset: 2, length: 1, text: '' })
    await t.idle()
    expect(t.file()).toEqual(['אב', '124'])
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('made before a letter already sent: the letter goes where it was typed, the next key after it', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    type(t, 'x')
    t.editor.sendPendingTyping()
    t.othersEdit(1, before)
    t.send('insertText', 'y')
    open()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234xy'])
    expect(t.caret()).toEqual({ block: 1, offset: 9 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('made before two letters, one sent and one not', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    type(t, 'x')
    t.editor.sendPendingTyping()
    type(t, 'y')
    t.othersEdit(1, before)
    open()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12xy34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('while an IME composes in the page: the whole word goes where it was begun', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    t.ime.start()
    t.ime.draws('נ')
    t.othersEdit(1, before)
    expect(t.editor.composedBlock()).toBe(1)
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234נס'])
    expect(t.rootOf(1)!.textContent).toBe('אחר1234נס')
    expect(t.caret()).toEqual({ block: 1, offset: 9 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('while an IME composes in the page, in another paragraph: the word goes in whole', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    t.ime.start()
    t.ime.draws('נ')
    t.othersEdit(0, 'אחר')
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אחר', '1234נס'])
  })

  it('while an IME composes behind an undo: the word goes where the undo left the caret', async () => {
    const t = setUp(['אב', '1234x'], [{ file: ['אב', '1234'], caretBlock: 1, caretOffset: 4 }])
    t.caretAt(1, 5)
    t.editor.undo()
    t.ime.start()
    t.ime.draws('נס')
    await t.answer()
    t.othersEdit(1, before)
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234נס'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('before the place a caret rests at: the caret goes with its letters, and the next key there', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.othersEdit(1, before)
    await t.idle()
    expect(t.caret()).toEqual({ block: 1, offset: 5 })
    type(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12x34'])
  })

  it('before the place a caret rests at, a key typed before the row is drawn again: it goes with its letters', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.othersEdit(1, before)
    t.send('insertText', 'x')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12x34'])
    expect(t.caret()).toEqual({ block: 1, offset: 6 })
  })

  it('before a selection: the same letters stay selected', async () => {
    const t = setUp(['אב', '1234'])
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 3)
    t.othersEdit(1, before)
    await t.idle()
    expect(getSelection()!.toString()).toBe('23')
  })

  /** `act` queued behind another view's edit: both given to the session, the other's first. */
  const behindOthers = async (texts: string[], caret: [number, number], act: (t: ReturnType<typeof setUp>) => void, block = 1) => {
    const t = setUp(texts)
    t.caretAt(...caret)
    let open!: () => void
    t.state.editGate = new Promise((resolve) => { open = resolve })
    act(t)
    // given to the session, and not in the file: it is the turn that moves it
    await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalled())
    expect(t.edits).toEqual([])
    t.othersEdit(block, before)
    open()
    t.state.editGate = null
    await t.idle()
    return t
  }

  it('made before a paste given already: the paste goes where it was made', async () => {
    const t = await behindOthers(['אב', '1234'], [1, 2], (t) => { void t.editor.pasteContent(['קר']) })
    expect(t.file()).toEqual(['אב', 'אחר12קר34'])
    expect(t.caret()).toEqual({ block: 1, offset: 7 })
  })

  it('made before a format given already: the same letters are formatted', async () => {
    const t = await behindOthers(['אב', '1234'], [1, 2], (t) => {
      const node = t.rootOf(1)!.firstChild!
      getSelection()!.setBaseAndExtent(node, 1, node, 3)
      t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    })
    expect(t.edits.at(-1)).toMatchObject({ action: 'format', block: 1, offset: 4, endBlock: 1, endOffset: 6, ofSelection: true })
  })

  it('made before an Enter given already: the paragraph is split where the Enter was made', async () => {
    const t = await behindOthers(['אב', '1234'], [1, 2], (t) => { t.send('insertParagraph') })
    expect(t.edits.at(-1)).toMatchObject({ action: 'split', block: 1, offset: 5 })
    expect(t.file()).toEqual(['אב', 'אחר12', '34'])
    expect([1, 2].map((block) => t.rootOf(block)!.textContent)).toEqual(['אחר12', '34'])
    expect(t.caret()).toEqual({ block: 2, offset: 0 })
  })

  it('made before a cut whose turn has not come: the letters it was made on are copied and taken out', async () => {
    const t = setUp(['אב', '1234', '5678'])
    const written = vi.fn(async () => {})
    installTestClipboard(written)
    t.session.selectionCopy.mockImplementation(async () => COPIED)
    t.caretAt(0, 0)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    void t.editor.pasteContent(['קר'])
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 2, t.rootOf(2)!.firstChild!, 1)
    document.dispatchEvent(new Event('selectionchange'))
    t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    t.othersEdit(1, before)
    open()
    t.state.gate = null
    await t.idle()
    expect(written).toHaveBeenCalledTimes(1)
    expect(t.session.selectionCopy).toHaveBeenCalledWith(1, 5, 2, 1, { cutOffset: 5, cutEndOffset: 1 })
    expect(t.file()).toEqual(['קראב', 'אחר12678'])
  })

  /** Ctrl+Shift+End at 1,2, then another view's edit of that paragraph. */
  const selectedToEnd = () => {
    const t = setUp(['אב', '1234', '5678'])
    t.caretAt(1, 2)
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    expect(getSelection()!.isCollapsed).toBe(false)
    t.othersEdit(1, before)
    return t
  }

  it('before the start of a selection to the end of the document: a key right then replaces what was selected', async () => {
    const t = selectedToEnd()
    t.send('insertText', 'x')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12x'])
  })

  it('the same, a key once the row is drawn again', async () => {
    const t = selectedToEnd()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(getSelection()!.toString()).toContain('34')
    expect(getSelection()!.toString()).not.toContain('12')
    t.send('insertText', 'x')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12x'])
  })

  it('while a paste reads its paragraph: the paste goes where it was made', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    void t.editor.pasteContent(['קר'])      // (paragraphText waits for the gate: nothing is given to the session yet)
    t.othersEdit(1, before)
    open()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12קר34'])
  })
})

describe('a selection to the document\'s end, its first row drawn again (live run 51776920836)', () => {
  const selectedToEnd = () => {
    const t = setUp(['אב', '1234', '5678'])
    t.caretAt(1, 2)
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    document.dispatchEvent(new Event('selectionchange'))
    return t
  }
  it('is still all selected: Delete takes all of it', async () => {
    const t = selectedToEnd()
    t.drawRow(1)
    t.editor.keepCaret()      // (as the page does when it has drawn the row again)
    document.dispatchEvent(new Event('selectionchange'))
    expect(getSelection()!.toString()).toContain('34')
    expect(getSelection()!.toString()).toContain('5678')
    expect(getSelection()!.toString()).not.toContain('12')
    t.send('deleteContentForward')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12'])
  })
  it('is still all selected when that row is taken out: Delete takes all of it; shown from its place when the row is back', async () => {
    const t = selectedToEnd()
    t.host.querySelector('[data-index="1"]')!.remove()
    document.dispatchEvent(new Event('selectionchange'))
    document.dispatchEvent(new Event('selectionchange'))
    const row = document.createElement('div')
    row.dataset.index = '1'
    row.innerHTML = '<div data-fast-doc-view-text-root><p>1234</p></div>'
    const isBack = getSelection()!.toString()
    t.host.insertBefore(row, t.host.querySelector('[data-index="2"]'))
    t.editor.keepCaret()
    expect(isBack).toContain('5678')
    expect(getSelection()!.toString()).toContain('345678')
    expect(getSelection()!.toString()).not.toContain('12')
    row.remove()
    document.dispatchEvent(new Event('selectionchange'))
    t.send('deleteContentForward')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12'])
  })
  for (const keeps of [true, false]) it(`is still all selected when that row is moved into another holder (a page kept, in another page row)${keeps ? '' : ', nobody told of it'}`, async () => {
    const t = selectedToEnd()
    const layer = document.createElement('div'), row = t.host.querySelector('[data-index="1"]')!
    t.host.insertBefore(layer, row)
    layer.append(row)
    if (keeps) t.editor.keepCaret()
    document.dispatchEvent(new Event('selectionchange'))
    expect(getSelection()!.toString()).toContain('345678')
    expect(getSelection()!.toString()).not.toContain('12')
    t.send('deleteContentForward')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12'])
  })
  it('the user\'s own one, the row drawn before its selectionchange comes, is left', () => {
    const t = selectedToEnd()
    getSelection()!.collapse(t.rootOf(0)!.firstChild, 1)
    t.drawRow(1)
    t.editor.keepCaret()
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })
  it('the user\'s own selection made since is left', async () => {
    const t = selectedToEnd()
    t.caretAt(0, 1)
    t.drawRow(1)
    t.editor.keepCaret()
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })
})

describe('an IME that runs while something else is done', () => {
  const typeKey = (t: ReturnType<typeof setUp>, letter: string) => {
    t.send('insertText', letter)
    const selection = getSelection()!, node = selection.anchorNode as Text, at = selection.anchorOffset
    node.insertData(at, letter)
    selection.collapse(node, at + letter.length)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: letter, bubbles: true }))
  }

  // VS Code: both are TypingOther, no undo stop between them (cursorTypeEditOperations.ts shouldPushStackElementBetween); an undo ends the step (cursor.ts onModelContentChanged)
  it('a key right after a word goes on its undo step; a word after an undo begins its own', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נס')
    t.ime.end('נס')
    await t.idle()
    typeKey(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נסx34'])
    expect(t.edits.map((edit) => !!(edit as { continuesUndoStep?: boolean }).continuesUndoStep)).toEqual([false, true])
    t.editor.undo()
    await t.idle()
    t.ime.start()
    t.ime.draws('ק')
    t.ime.end('ק')
    await t.idle()
    expect(t.edits.at(-1)).toMatchObject({ action: 'text', text: 'ק' })
    expect((t.edits.at(-1) as { continuesUndoStep?: boolean }).continuesUndoStep).toBeFalsy()
  })

  it('an undo right after a letter and the first of a word: it takes the letter back, never the step before it', async () => {
    const t = setUp(['אב', '1234'])
    await t.editor.pasteContent(['קר'], undefined, [{ block: 0, offset: 2 }, { block: 0, offset: 2 }])
    await t.idle()
    t.caretAt(1, 2)
    typeKey(t, 'x')
    t.ime.start()
    t.ime.draws('נ')
    t.editor.undo()      // (the word goes with it; Chromium composes on in a composition of its own, the whole word)
    t.ime.start()
    t.ime.draws('נס')
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אבקר', '12נס34'])
    expect(t.rootOf(1)!.textContent).toBe('12נס34')
    expect(t.caret()).toEqual({ block: 1, offset: 4 })
  })

  it('the same with another view\'s edit before the word ends (live run 51685044387)', async () => {
    const t = setUp(['אב', '1234'])
    await t.editor.pasteContent(['קר'], undefined, [{ block: 0, offset: 2 }, { block: 0, offset: 2 }])
    await t.idle()
    t.caretAt(1, 2)
    typeKey(t, 'x')
    t.ime.start()
    t.ime.draws('נ')
    t.editor.undo()
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.othersEdit(1, { offset: 0, length: 0, text: 'אחר' })
    expect(t.send('insertText', 'נס')).toBe(false)      // (committed: Chromium has no composition any more, it comes as plain text)
    await t.idle()
    expect(t.file()).toEqual(['אבקר', 'אחר12נס34'])
    expect(t.rootOf(1)!.textContent).toBe('אחר12נס34')
  })

  // the live scenario (undo-redraw-scenario.mjs, a composition whose row was replaced), where the row stays: only its number moves
  it('undo pressed while a word is composed: the word goes with the letter before it, nothing of it stays drawn', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    typeKey(t, 'x')
    t.ime.start()
    t.ime.draws('נ')
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.othersEdit(0, { offset: 0, length: 0, text: 'אחר' })
    expect(t.rootOf(1)!.textContent).toBe('12xנ34')
    t.editor.undo()      // the other view's edit
    t.editor.undo()
    expect(t.editor.composedBlock()).toBeNull()
    await t.idle()
    expect(t.file()).toEqual(['אב', '1234'])
    expect(t.rootOf(1)!.textContent).toBe('1234')
    expect(t.caret()).toEqual({ block: 1, offset: 2 })
    await t.editor.pasteContent(['קר'])
    await t.idle()
    expect(t.file()).toEqual(['אב', '12קר34'])
  })

  it('undo pressed while a word is composed on its own: the word alone goes, no step before it is taken back', async () => {
    const t = setUp(['אב', '1234'])
    await t.editor.pasteContent(['קר'], undefined, [{ block: 0, offset: 2 }, { block: 0, offset: 2 }])
    await t.idle()
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נ')
    t.editor.undo()
    await t.idle()
    expect(t.file()).toEqual(['אבקר', '1234'])
    expect(t.rootOf(1)!.textContent).toBe('1234')
    expect(t.caret()).toEqual({ block: 1, offset: 2 })
  })

  it('undo pressed while a word with a saved part is composed: the part is taken back', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נ')
    await t.editor.flush()
    t.ime.draws('ס')
    t.editor.undo()
    await t.idle()
    expect(t.file()).toEqual(['אב', '1234'])
    expect(t.rootOf(1)!.textContent).toBe('1234')
  })

  it('a save in the middle of the word: what there is of it goes in, and its end takes its place', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נ')
    await t.editor.flush()
    expect(t.file()).toEqual(['אב', '12נ34'])
    expect(t.editor.composedBlock()).toBe(1)
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נס34'])
    expect(t.rootOf(1)!.textContent).toBe('12נס34')
    expect(t.caret()).toEqual({ block: 1, offset: 4 })
  })

  it('a save in the middle of a word that is then cancelled: none of it stays', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נ')
    await t.editor.flush()
    t.ime.end('')
    await t.idle()
    expect(t.file()).toEqual(['אב', '1234'])
    expect(t.rootOf(1)!.textContent).toBe('1234')
  })

  it('begun right behind a paste that still reads its paragraph: the paste is made, the word after it', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    void t.editor.pasteContent(['x'])
    t.ime.start()
    t.ime.draws('נ')
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12xנ34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  // the random probe's seeds 8 and 18: the paragraph's text not read yet when the keys come, so they wait for it
  for (const isAnswered of [true, false]) it(`keys in a paragraph whose text is not known yet, a word composed right behind them${isAnswered ? '' : ', still composed when their turn comes'}: all of it goes in, in order`, async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.caretAt(1, 2)
    t.send('insertText', 'x')
    t.send('insertText', 'y')
    t.ime.start()
    t.ime.draws('נ')
    if (isAnswered) t.ime.end('נ')
    open()
    t.state.gate = null
    if (!isAnswered) {
      await vi.waitFor(() => expect(t.file()).toEqual(['אב', '12xy34']))
      t.ime.end('נ')
    }
    await t.idle()
    expect(t.file()).toEqual(['אב', '12xyנ34'])
    expect(t.rootOf(1)!.textContent).toBe('12xyנ34')
    expect(t.caret()).toEqual({ block: 1, offset: 5 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('an Enter drawn here and not in the file yet, told by the file\'s numbers: the letter after it goes where it was typed', async () => {
    const t = setUp(['אב', '1234'])
    let open!: () => void
    t.state.editGate = new Promise((resolve) => { open = resolve })
    t.caretAt(0, 1)
    t.send('insertParagraph')
    await vi.waitFor(() => expect(t.rootOf(2)?.textContent).toBe('1234'))
    await vi.waitFor(() => expect(t.caret()).toEqual({ block: 1, offset: 0 }))
    t.caretAt(2, 2)
    typeKey(t, 'x')
    t.othersEdit(2, { offset: 0, length: 0, text: 'אחר' }, 1)
    open()
    t.state.editGate = null
    await t.idle()
    expect(t.file()).toEqual(['א', 'ב', 'אחר12x34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a key behind an edit that leaves no caret, a word composed right behind it: the key goes where it was typed', async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    const node = t.rootOf(1)!.firstChild!
    getSelection()!.setBaseAndExtent(node, 0, node, 1)
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    t.caretAt(1, 2)
    t.send('insertText', 'x')
    t.ime.start()
    t.ime.draws('נ')
    t.ime.end('נ')
    open()
    t.state.gate = null
    await t.idle()
    expect(t.file()).toEqual(['אב', '12xנ34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  const type = typeKey, before = { offset: 0, length: 0, text: 'אחר' }
  const enterAt = (block: number, offset: number): FastDocViewReplacedRange => ({ offset, endBlock: block, endOffset: offset, lines: ['', ''] })

  for (const [what, others, at, file] of [
    ['typed before it in its paragraph', (t: ReturnType<typeof setUp>) => t.othersEdit(1, before), { block: 1, offset: 5 }, ['אב', 'אחר12', '34']],
    ['typed right at it', (t: ReturnType<typeof setUp>) => t.othersEdit(1, { offset: 2, length: 0, text: 'אחר' }), { block: 1, offset: 5 }, ['אב', '12אחר', '34']],
    ['pressed Enter above it', (t: ReturnType<typeof setUp>) => t.othersReplace(0, enterAt(0, 1)), { block: 2, offset: 2 }, ['א', 'ב', '12', '34']],
  ] as const) it(`Bold at a caret, then Enter, another view ${what} meanwhile: one Enter with the look, at its letters, the caret in the new paragraph`, async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    t.send('insertParagraph')
    others(t)
    open()
    t.state.gate = null
    await t.idle()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(t.edits).toEqual([{ action: 'replace', ...at, endBlock: at.block, endOffset: at.offset, lines: ['', ''], bold: true }])
    expect(t.file()).toEqual(file)
    expect(t.caret()).toEqual({ block: at.block + 1, offset: 0 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('Bold in an empty document, then Ctrl+A and Enter while a save is on its way: the Enter with the look at a place, not at the document\'s edges', async () => {
    const t = setUp([''])
    t.caretAt(0, 0)
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.editor.selectAll()
    getSelection()!.removeAllRanges()
    t.send('insertParagraph')
    open()
    t.state.gate = null
    await t.idle()
    expect(t.edits).toEqual([{ action: 'replace', block: 0, offset: 0, endBlock: 0, endOffset: 0, lines: ['', ''], bold: true }])
    expect(t.file()).toEqual(['', ''])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('an Enter before the place a caret rests at: the caret goes with its letters, and the next key there', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    t.othersReplace(1, enterAt(1, 2))
    await t.idle()
    expect(t.caret()).toEqual({ block: 2, offset: 2 })
    type(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12', '34x56'])
  })

  it('an Enter in the paragraph of a letter not sent yet: the letter goes where it was typed', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    type(t, 'x')
    t.othersReplace(1, enterAt(1, 2))
    await t.idle()
    expect(t.file()).toEqual(['אב', '12', '34x56'])
    expect(t.caret()).toEqual({ block: 2, offset: 3 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a join of the paragraph the caret rests in to the one before: the caret goes with its letters', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 3)
    t.othersReplace(0, { offset: 2, endBlock: 1, endOffset: 0, lines: [''] })
    await t.idle()
    expect(t.caret()).toEqual({ block: 0, offset: 5 })
  })

  it('paragraphs added where the caret rests, not told where: no caret, and a key is told', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    t.othersReplace(1, enterAt(1, 2), false)
    await t.idle()
    expect(getSelection()!.rangeCount).toBe(0)
    t.send('insertText', 'x')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12', '3456'])
    expect(showToast).toHaveBeenCalled()
  })

  it('a Backspace or a Delete after the other view\'s undo in the paragraph: takes the letter beside the caret now', async () => {
    for (const [type, left] of [['deleteContentBackward', '124'], ['deleteContentForward', '123']] as const) {
      const t = setUp(['אב', '12345'])
      t.caretAt(1, 3)
      t.othersEdit(1, '1234')
      t.send(type)
      await t.idle()
      expect(t.file()).toEqual(['אב', left])
    }
  })

  it('paragraphs added where the caret rested, and a click before that is told: the click\'s caret stays', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    let open!: () => void
    t.state.gate = new Promise<void>((resolve) => { open = resolve })
    t.editor.applyParagraphStyle(t.editor.captureFormatTarget(), 'Heading1')      // (an edit on its way: what follows waits)
    t.othersReplace(1, enterAt(1, 2), false)
    for (const click of ['pointerdown', 'mousedown']) t.host.dispatchEvent(new MouseEvent(click, { bubbles: true }))
    t.caretAt(0, 1)
    open()
    await t.idle()
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('no caret: every key that would edit is told, no other', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    t.othersReplace(1, enterAt(1, 2), false)
    await t.idle()
    const press = (key: string, more: KeyboardEventInit = {}) => {
      vi.mocked(showToast).mockClear()
      t.host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
      return vi.mocked(showToast).mock.calls.length
    }
    for (const key of ['x', 'Enter', 'Backspace', 'Delete', 'Tab', 'Process']) expect([key, press(key)]).toEqual([key, 1])
    expect(press('v', { ctrlKey: true, code: 'KeyV' })).toBe(1)
    for (const key of ['Escape', 'Shift', 'F5']) expect([key, press(key)]).toEqual([key, 0])
    expect(press('c', { ctrlKey: true, code: 'KeyC' })).toBe(0)
  })

  it('a click and a key in a row not drawn again yet: the key goes with the letters it was typed at', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(0, 1)
    t.state.mountsRows = false
    t.othersEdit(1, before)
    t.caretAt(1, 3)
    t.send('insertText', 'x')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר123x4'])
  })

  it('the same over a selection the other view typed right at an end of, not drawn yet: its own letters go', async () => {
    for (const offset of [1, 3]) {
      const t = setUp(['אב', '1234'])
      t.caretAt(0, 1)
      t.state.mountsRows = false
      t.othersEdit(1, { offset, length: 0, text: 'אחר' })
      getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 3)
      t.send('deleteContentBackward')
      t.state.mountsRows = true
      t.draw()
      await t.idle()
      expect(t.file()).toEqual(['אב', '1אחר4'])
    }
    expect(showToast).not.toHaveBeenCalled()
  })

  it('the same over a selection the other view typed in, not drawn yet: refused and told', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(0, 1)
    t.state.mountsRows = false
    t.othersEdit(1, { offset: 2, length: 0, text: 'אחר' })
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 3)
    t.send('deleteContentBackward')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12אחר34'])
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('after letters not sent and a click further on: the caret stays where the click put it', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 0)
    type(t, 'x')
    type(t, 'y')
    t.caretAt(1, 4)      // xy12|34
    t.othersEdit(1, { offset: 3, length: 0, text: 'ז' })
    await t.idle()
    expect(t.file()).toEqual(['אב', 'xy123ז4'])
    expect(t.caret()).toEqual({ block: 1, offset: 4 })
  })

  it("a Backspace whose letter the other view took out meanwhile takes no other letter", async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 3)
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.send('deleteContentBackward')
    t.othersEdit(1, { offset: 2, length: 1, text: '' })
    open()
    t.state.gate = null
    await t.idle()
    expect(t.file()).toEqual(['אב', '124'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('the same, the row not drawn again yet', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(0, 1)
    t.state.mountsRows = false
    t.othersEdit(1, { offset: 2, length: 1, text: '' })
    t.caretAt(1, 3)
    t.send('deleteContentBackward')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', '124'])
  })

  it('a Backspace takes the letter it was pressed behind, not what the other view typed right there meanwhile', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.send('deleteContentBackward')
    t.othersEdit(1, { offset: 2, length: 0, text: 'אחר' })
    open()
    t.state.gate = null
    await t.idle()
    expect(t.file()).toEqual(['אב', '1אחר34'])
  })

  it('the same, what the other view typed not drawn yet', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(0, 1)
    t.state.mountsRows = false
    t.othersEdit(1, { offset: 2, length: 0, text: 'אחר' })
    t.caretAt(1, 2)
    t.send('deleteContentBackward')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', '1אחר34'])
  })

  it('an Enter in a paragraph above, while the caret an edit left is put back: it goes to its paragraph, and the next key there', async () => {
    const t = setUp(['אבגד', '1234', '56'])
    t.caretAt(1, 2)
    void t.editor.pasteContent(['קר'])
    await vi.waitFor(() => expect(t.file()[1]).toBe('12קר34'))
    t.othersReplace(0, enterAt(0, 2))
    await t.idle()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(t.caret()).toEqual({ block: 2, offset: 4 })
    type(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', '12קרx34', '56'])
  })

  it('a caret at rest below an Enter of the other view stays in its paragraph', async () => {
    const t = setUp(['אבגד', '1234', '56'])
    t.caretAt(1, 3)
    t.othersReplace(0, enterAt(0, 2))
    await t.idle()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(t.caret()).toEqual({ block: 2, offset: 3 })
  })

  it('a selection made backward stays backward', async () => {
    const t = setUp(['אב', '1234'])
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 3, t.rootOf(1)!.firstChild!, 1)
    t.othersEdit(1, before)
    await t.idle()
    expect(getSelection()!.toString()).toBe('23')
    expect([getSelection()!.anchorOffset, getSelection()!.focusOffset]).toEqual([6, 4])
  })

  describe('that changed the whole content', () => {
    it('an edit given already is refused and told, not put at its old offset', async () => {
      const t = setUp(['אב', '1234'])
      t.caretAt(1, 2)
      let open!: () => void
      t.state.editGate = new Promise((resolve) => { open = resolve })
      void t.editor.pasteContent(['קר'])
      await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalled())
      t.othersWhole(['אב', 'אחר1234'])
      open()
      t.state.editGate = null
      await t.idle()
      expect(t.file()).toEqual(['אב', 'אחר1234'])
      expect(showToast).toHaveBeenCalledTimes(1)
    })
    for (const [what, now, then] of [['as it was', '1234', '12נ34'], ['changed', 'אחר1234', 'אחר1234']] as const)
      it(`a word composed, its paragraph ${what}: ${now === then ? 'refused and told' : 'it goes in'}`, async () => {
        const t = setUp(['אב', '1234'])
        t.caretAt(1, 2)
        t.ime.start()
        t.ime.draws('נ')
        t.othersWhole(['אב', now])
        t.ime.end('נ')
        await t.idle()
        expect(t.file()).toEqual(['אב', then])
        expect(showToast).toHaveBeenCalledTimes(now === then ? 1 : 0)
      })
  })

  // the random probe's seed 22, two views
  it("a Backspace that waits for its row to be drawn after another view's edit, a word begun meanwhile: it is made, and the word goes in", async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.caretAt(1, 2)
    t.send('insertText', 'x')
    t.send('deleteContentBackward')
    t.state.mountsRows = false      // the row is read from the file, slowly
    const read = t.fastDocument.refetchBlocks.getMockImplementation()!
    t.fastDocument.refetchBlocks.mockImplementation(() => {})
    open()
    t.state.gate = null
    await vi.waitFor(() => expect(t.file()).toEqual(['אב', '12x34']))
    t.fastDocument.refetchBlocks.mockClear()
    t.othersEdit(1, { offset: 0, length: 0, text: 'אחר' })
    await vi.waitFor(() => expect(t.fastDocument.refetchBlocks).toHaveBeenCalledWith([1]))
    t.ime.start()
    t.ime.draws('נ')
    await vi.waitFor(() => expect(t.file()).toEqual(['אב', 'אחר1234']))
    t.fastDocument.refetchBlocks.mockImplementation(read)
    t.state.mountsRows = true
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12נ34'])
    expect(t.rootOf(1)!.textContent).toBe('אחר12נ34')
    expect(showToast).not.toHaveBeenCalled()
  })
})

describe('a word composed in its own box: the row of its paragraph is scrolled away or not drawn yet', () => {
  type Opened = ReturnType<typeof setUp>
  const scrolledAway = (t: Opened, isAway: boolean) => t.rootOf(1)!.closest('[data-index]')!.classList.toggle('pinned-out-of-window', isAway)
  /** Composes `text`: in the box, in no paragraph. */
  const compose = (t: Opened, text: string) => {
    const drawn = [...t.host.querySelectorAll('p')].map((one) => one.textContent)
    t.ime.start()
    t.ime.draws(text)
    expect(getSelection()!.anchorNode!.parentElement!.style.position).toBe('fixed')
    expect([...t.host.querySelectorAll('p')].map((one) => one.textContent)).toEqual(drawn)
  }
  const opened = () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    scrolledAway(t, true)
    return t
  }
  const save = async (t: Opened) => { await t.editor.flush(); await new Promise((resolve) => setTimeout(resolve, 60)) }

  it('a save in its middle and nothing more composed: it is in the text once', async () => {
    const t = opened()
    compose(t, 'נ')
    await save(t)
    expect(t.file()).toEqual(['אב', '12נ34'])
    scrolledAway(t, false)
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נ34'])
  })

  it('a save in its middle and more composed: the whole word takes the place of what was saved', async () => {
    const t = opened()
    compose(t, 'נ')
    await save(t)
    scrolledAway(t, false)
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נס34'])
  })

  it('keys right behind the word: after it, in order', async () => {
    const t = opened()
    compose(t, 'נ')
    scrolledAway(t, false)
    t.ime.end('נ')
    t.send('insertText', 'x')
    t.send('insertText', 'y')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נxy34'])
  })

  it('after an Enter whose row is not drawn yet, a save in its middle: once, in the new paragraph', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    compose(t, 'נ')
    await save(t)
    t.state.mountsRows = true
    t.draw()
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'נהו'])
  })

  it('behind a Backspace that waits for the row, a save in its middle: both made, once each', async () => {
    const t = opened()
    t.send('deleteContentBackward')
    compose(t, 'נ')
    await save(t)
    scrolledAway(t, false)
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '1נ34'])
  })

  it('a key queued behind an edit, the box opened before its turn: the key goes where it was typed', async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    const node = t.rootOf(1)!.firstChild!
    getSelection()!.setBaseAndExtent(node, 0, node, 1)
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    t.caretAt(1, 2)
    t.send('insertText', 'x')
    scrolledAway(t, true)
    compose(t, 'נ')
    open()
    t.state.gate = null
    await new Promise((resolve) => setTimeout(resolve, 60))
    scrolledAway(t, false)
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12xנ34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  describe('the page saves or closes right after it, before its caret lands', () => {
    for (const isSaved of [false, true]) for (const [end, file] of [['נס', '12נס34'], ['נ', '12נ34'], ['', '1234'], ['ק', '12ק34']] as const)
      it(`${isSaved ? 'a part of it saved before' : 'nothing of it saved before'}, it ends as "${end}"`, async () => {
        const t = opened()
        compose(t, 'נ')
        if (isSaved) await save(t)
        scrolledAway(t, false)
        t.ime.end(end)
        await save(t)
        expect(t.file()).toEqual(['אב', file])
        await t.idle()
        expect(t.file()).toEqual(['אב', file])
        expect(showToast).not.toHaveBeenCalled()
      })

    it('keys pressed after the word: behind it, in order, and those pressed after the save too', async () => {
      const t = opened()
      compose(t, 'נ')
      await save(t)
      scrolledAway(t, false)
      t.ime.end('נס')
      t.send('insertText', 'x')
      t.send('insertText', 'y')
      t.send('deleteContentBackward')
      await save(t)
      expect(t.file()).toEqual(['אב', '12נסx34'])
      await t.idle()
      const isDrawn = t.send('insertText', 'z')
      if (isDrawn) t.ime.draws('z')
      await save(t)
      await t.idle()
      expect(t.file()).toEqual(['אב', '12נסxz34'])
    })

    it('keys that wait before the word, a save while it is composed and another as it ends', async () => {
      const t = opened()
      t.send('insertText', 'x')
      compose(t, 'נ')
      await save(t)
      expect(t.file()).toEqual(['אב', '12xנ34'])
      scrolledAway(t, false)
      t.ime.end('נס')
      await save(t)
      await t.idle()
      expect(t.file()).toEqual(['אב', '12xנס34'])
      expect(showToast).not.toHaveBeenCalled()
    })
  })
})

describe('a word dropped by Chromium (its row drawn again) with a part of it saved', () => {
  type Opened = ReturnType<typeof setUp>
  /** `isRunning`: dropped while that save is still made. */
  const dropped = async (isRunning: boolean, part = 'נ') => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws(part)
    let open = () => {}
    if (isRunning) t.state.editGate = new Promise((resolve) => { open = resolve })
    const saving = t.editor.flush()
    if (!isRunning) { await saving; await new Promise((resolve) => setTimeout(resolve, 60)) }
    t.drawRow(1)
    expect(t.editor.composedBlock()).toBeNull()
    if (!isRunning) await t.idle()
    return { t, answered: async () => { open(); t.state.editGate = null; await saving; await t.idle() } }
  }
  /** A key's text: drawn by the browser unless the editor takes it. */
  const typed = (t: Opened, text: string, isKey = false) => {
    if (isKey) t.host.dispatchEvent(new KeyboardEvent('keydown', { key: text, bubbles: true }))
    if (!t.send('insertText', text)) return
    const selection = getSelection()!, node = selection.anchorNode as Text, at = selection.anchorOffset
    node.insertData(at, text)
    selection.collapse(node, at + text.length)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true }))
  }
  const word = (t: Opened, text: string) => { t.ime.start(); t.ime.draws(text); t.ime.end(text) }
  for (const isRunning of [false, true]) {
    const when = isRunning ? 'the save still running' : 'the save done'
    for (const [what, act, file] of [
      ['it does not come again: what was saved stays', () => {}, '12נ34'],
      ['it is begun anew and goes on: once', (t: Opened) => word(t, 'נס'), '12נס34'],
      ['it comes as plain text: once', (t: Opened) => typed(t, 'נס'), '12נס34'],
      ['it is begun anew and comes as another reading: in its place', (t: Opened) => word(t, 'קר'), '12קר34'],
      ['it is begun anew and cancelled: taken out', (t: Opened) => word(t, ''), '1234'],
      ['it comes as plain text, another reading: in its place', (t: Opened) => typed(t, 'קר'), '12קר34'],
      ['a key is typed, the letter it begins with: after what was saved', (t: Opened) => typed(t, 'נ', true), '12ננ34'],
    ] as const)
      it(`${when}, ${what}`, async () => {
        const { t, answered } = await dropped(isRunning)
        act(t)
        await answered()
        await t.editor.flush()
        await t.idle()
        expect(t.file()).toEqual(['אב', file])
        if (file === '12נ34') expect(t.caret()).toEqual({ block: 1, offset: 3 })
        t.editor.keepCaret()      // (as the page does when it has drawn the row again)
        typed(t, 'x', true)
        await t.editor.flush()
        await t.idle()
        expect(t.file()).toEqual(['אב', `${file.slice(0, -2)}x34`])
        expect(showToast).not.toHaveBeenCalled()
      })
  }

  it('begun anew and saved again before it is as long as it was: once, whole', async () => {
    const { t } = await dropped(false, 'נס')
    t.ime.start()
    t.ime.draws('נ')
    await t.editor.flush()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(t.file()).toEqual(['אב', '12נ34'])
    t.ime.end('נסק')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נסק34'])
  })

  it('an undo after it, then a word: put in anew where the undo left the caret', async () => {
    const { t } = await dropped(false)
    t.editor.undo()
    await t.idle()
    expect(t.file()).toEqual(['אב', '1234'])
    word(t, 'נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נס34'])
  })
})

describe('a word with a part of it saved has one place: what the save put in', () => {
  /** In its box: the caret's row is not among those shown. */
  const away = (t: ReturnType<typeof setUp>, isAway = true) => t.rootOf(1)!.closest('[data-index]')!.classList.toggle('pinned-out-of-window', isAway)
  const inBox = () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    away(t)
    return t
  }
  const compose = (t: ReturnType<typeof setUp>, text: string) => { t.ime.start(); t.ime.draws(text) }

  for (const flushes of [false, true])
    it(`ended and waiting for its row, another view types at the paragraph's start${flushes ? ', then a save' : ''}: once, in its place`, async () => {
      const t = inBox()
      compose(t, 'נ')
      await t.editor.flush()
      t.ime.end('נס')
      await new Promise((resolve) => setTimeout(resolve, 5))
      t.othersEdit(1, { offset: 0, length: 0, text: 'zz' })
      if (flushes) void t.editor.flush()
      await new Promise((resolve) => setTimeout(resolve, 30))
      away(t, false)
      await t.idle()
      expect(t.file()).toEqual(['אב', 'zz12נס34'])
      expect(showToast).not.toHaveBeenCalled()
    })

  it('another view deletes over the part: the end is refused and told, not put beside', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    compose(t, 'נס')
    await t.editor.flush()
    t.othersEdit(1, { offset: 1, length: 2, text: '' })
    t.ime.end('נסק')
    await t.idle()
    expect(t.file()).toEqual(['אב', '1ס34'])
    expect(showToast).toHaveBeenCalled()
  })

  for (const saves of [1, 2])
    it(`a key waiting before it, ${saves} save${saves > 1 ? 's' : ''} at once and its end in the same task: in order, once`, async () => {
      const t = inBox()
      t.send('insertText', 'x')
      compose(t, 'נ')
      for (let save = 0; save < saves; save++) void t.editor.flush()
      away(t, false)
      t.ime.end('נס')
      await t.idle()
      expect(t.file()).toEqual(['אב', '12xנס34'])
      expect(showToast).not.toHaveBeenCalled()
    })

  it('its caret stays in its box when the caret\'s row is drawn', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    compose(t, 'נ')
    const at = getSelection()!.anchorNode
    t.state.mountsRows = true
    t.draw()
    await new Promise((resolve) => setTimeout(resolve, 40))
    t.editor.keepCaret()
    expect(getSelection()!.anchorNode).toBe(at)
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12', 'נס34'])
  })
})

describe('a word and what else goes on, one by one', () => {
  const opened = () => { const t = setUp(['אב', '1234']); t.caretAt(1, 2); return t }
  const word = (t: ReturnType<typeof setUp>, text: string) => { t.ime.start(); t.ime.draws(text); t.ime.end(text) }
  const slow = (t: ReturnType<typeof setUp>, what: 'gate' | 'editGate') => {
    let open = () => {}
    t.state[what] = new Promise((resolve) => { open = resolve })
    return () => { t.state[what] = null; open() }
  }
  const soon = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))
  const continues = (t: ReturnType<typeof setUp>) => t.edits.map((edit) => !!(edit as { continuesUndoStep?: boolean }).continuesUndoStep)

  it('Enter behind a word composed in its box behind another: where the words leave the caret', async () => {
    const t = opened()
    t.ime.start()
    t.ime.draws('א')
    void t.editor.flush()
    t.ime.end('אב')
    t.rootOf(1)!.closest('[data-index]')!.classList.add('pinned-out-of-window')
    word(t, 'קר')
    t.send('insertParagraph')
    t.rootOf(1)!.closest('[data-index]')!.classList.remove('pinned-out-of-window')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12אבקר', '34'])
  })

  it('another view types above in its paragraph while the word is being put in: its place goes with it', async () => {
    const t = opened()
    t.ime.start()
    t.ime.draws('נס')
    t.forget(1)
    const open = slow(t, 'gate')
    t.ime.end('נס')
    await soon()
    t.othersEdit(1, { offset: 0, length: 0, text: 'zz' })
    await soon()
    open()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'zz12נס34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('dropped while its save waits, a key typed, another view types above: all in place', async () => {
    const t = opened()
    typeAtCaret(t, 'x')
    const open = slow(t, 'editGate')
    t.ime.start()
    t.ime.draws('נ')
    void t.editor.flush()
    t.drawRow(1)
    typeAtCaret(t, 'y')
    t.othersEdit(1, { offset: 0, length: 0, text: 'zz' })
    await soon()
    open()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'zz12xנy34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it("the caret kept for another view's edit is not the caret of a later one", async () => {
    const t = opened()
    t.othersEdit(1, { offset: 4, length: 0, text: 'ZZ' })
    t.send('insertParagraph')
    await t.idle()
    t.editor.keepCaret()
    typeAtCaret(t, 'a')
    t.editor.sendPendingTyping()
    await t.idle()
    t.rootOf(2)!.closest('[data-index]')!.classList.add('pinned-out-of-window')
    word(t, 'נס')
    t.othersEdit(1, { offset: 0, length: 0, text: 'zz' })
    t.rootOf(2)!.closest('[data-index]')!.classList.remove('pinned-out-of-window')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'zz12', 'aנס34ZZ'])
  })

  it('a word begun and cancelled is no typing: the next key begins an undo step', async () => {
    const t = opened()
    word(t, '')
    await t.idle()
    t.editor.keepCaret()
    typeAtCaret(t, 'b')
    await t.editor.flush()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12b34'])
    expect(continues(t)).toEqual([false])
  })

  it('keys that wait at a save are one undo step', async () => {
    const t = opened()
    t.state.mountsRows = false
    t.send('insertParagraph')
    for (const key of 'xyz') t.send('insertText', key)
    await t.editor.flush()
    expect(t.file()).toEqual(['אב', '12', 'xyz34'])
    expect(continues(t).slice(-3)).toEqual([false, true, true])
    t.state.mountsRows = true
    t.draw()
    await t.idle()
  })

  it('Enter, a key and a save before the new row is drawn: the next key goes after the first', async () => {
    const t = opened()
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.send('insertText', 'x')
    await soon(20)
    void t.editor.flush()
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.caret()).toEqual({ block: 2, offset: 1 })
    typeAtCaret(t, 'y')
    await t.editor.flush()
    expect(t.file()).toEqual(['אב', '12', 'xy34'])
  })

  it('an edit asked for elsewhere while a word with a saved part is composed: the word ends in its own place', async () => {
    const t = opened()
    t.ime.start()
    t.ime.draws('נ')
    await t.editor.flush()
    await t.editor.pasteContent(['p'], undefined, [{ block: 0, offset: 0 }, { block: 0, offset: 0 }])
    await soon(30)
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['pאב', '12נס34'])
  })

  it('a save does not wait for the caret of the edit before it: frames may stop', async () => {
    const t = opened()
    t.state.mountsRows = false
    void t.editor.pasteContent(['p'])
    await soon(40)
    t.send('insertText', 'x')
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)
    try {
      expect(await Promise.race([t.editor.flush().then(() => 'saved'), soon(500)])).toBe('saved')
      expect(t.file()).toEqual(['אב', '12px34'])
    } finally {
      frames.mockRestore()
      t.state.mountsRows = true
      t.draw()
    }
  })
})

describe('a save with nothing new to put in, a save that cannot read', () => {
  it("another view types in a word that is in the file while saves of it and its end wait: nothing is lost, nothing is told", async () => {
    const t = setUp(['אב', '1234'])
    t.state.renumbers = true
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נס')
    await t.editor.flush()
    void t.editor.flush()
    t.ime.end('נס')
    t.othersEdit(1, { offset: 3, length: 0, text: 'ZZ' })
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נZZס34'])
    expect(vi.mocked(showToast)).not.toHaveBeenCalled()
  })

  it('the paragraph of its caret cannot be read: the key is told, and later edits wait for their carets as before', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    void t.editor.pasteContent(['p'])
    await new Promise((resolve) => setTimeout(resolve, 40))
    t.send('insertText', 'x')
    t.ime.start()
    t.ime.draws('נ')
    const reads = vi.mocked(t.session.paragraphText), read = reads.getMockImplementation()!
    const saved = t.editor.flush()
    t.othersWhole(['אב', '12p34!'])
    reads.mockImplementation(async () => { throw new Error('not read') })
    await saved
    reads.mockImplementation(read)
    t.ime.end('נ')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12p34!'])
    expect(vi.mocked(showToast).mock.calls.length).toBeGreaterThan(0)
    // an edit's caret is waited for as before that save: the next edit comes after it
    t.caretAt(1, 0)
    t.state.mountsRows = false
    void t.editor.pasteContent(['q'])
    void t.editor.pasteContent(['y'])
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(t.file()).toEqual(['אב', 'q12p34!'])
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'qy12p34!'])
  })
})

describe('an edit not made is told by its kind, drawn already or not', () => {
  const refused = (reason: string, data = {}) => new ServiceError(`FastDocViewEditRefused:${reason}: detail`, FAST_DOC_VIEW_EDIT_REFUSED, { reason, block: '-1', ...data })
  const kept = 'C:\\books\\journal'
  const kinds: [string, () => Error, string, 'warn' | 'error'][] = [
    ['a field', () => refused('Field'), t('notebooks.cannotEditHere'), 'warn'],
    ['a place of no named reason', () => refused('Other'), t('notebooks.cannotEditHere'), 'warn'],
    ['the file changed on disk, the edits kept', () => refused('ChangedOutside', { keptAt: kept }), t('fastDocView.notEdited.changedOutsideKept', { path: kept }), 'warn'],
    ['the file changed on disk', () => refused('ChangedOutside'), t('fastDocView.notEdited.changedOutside'), 'warn'],
    ['still indexed', () => refused('Indexing'), t('fastDocView.notEdited.indexing'), 'warn'],
    ['another version\'s edits wait', () => refused('WaitingEdits'), t('fastDocView.notEdited.waitingEdits'), 'warn'],
    ['too big', () => refused('TooBig'), t('fastDocView.notEdited.tooBig'), 'warn'],
    ['a fault of ours', () => new Error('The edited block could not be read.'), 'The edited block could not be read.', 'error'],
  ]
  for (const [what, error, text, level] of kinds) {
    it(`${what}: an edit asked`, async () => {
      const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
      const doc = setUp(['אב', 'גד'])
      doc.caretAt(1, 2)
      doc.session.edit.mockImplementationOnce(async () => { throw error() })
      await doc.editor.pasteContent(['קר'])
      await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1))
      expect(vi.mocked(showToast).mock.calls[0]![0]).toBe(text)
      expect(failed.mock.calls.some(([told]) => told === '[FastDocView] edit failed')).toBe(level === 'error')
      failed.mockRestore()
    })
    it(`${what}: an edit drawn already`, () => {
      const failed = vi.spyOn(console, 'error').mockImplementation(() => {}), warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
      setUp(['אב', 'גד']).editor.forTests.drawnEditFailed(error())
      expect(vi.mocked(showToast).mock.calls.map(([told]) => told)).toEqual([text])
      const isTold = (spy: typeof failed) => spy.mock.calls.some(([told]) => told === '[FastDocView] an edit could not be saved')
      expect([isTold(failed), isTold(warned)]).toEqual([level === 'error', level === 'warn'])
      failed.mockRestore()
      warned.mockRestore()
    })
  }
})

describe('an Enter the page drew, refused', () => {
  it('a key that waits behind it is not typed, and is told; the next one goes where the Enter was', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.state.refuses = true
    t.send('insertParagraph')
    t.send('insertText', 'x')
    t.state.mountsRows = true
    await t.idle()
    await new Promise((resolve) => setTimeout(resolve, 150))
    t.state.refuses = false
    t.draw()
    expect(t.file()).toEqual(['אב', '1234'])
    expect(vi.mocked(showToast).mock.calls.length).toBe(2)      // the refusal, and the key
    await t.idle()
    expect(t.caret()).toEqual({ block: 1, offset: 2 })
    typeAtCaret(t, 'y')
    await t.editor.flush()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12y34'])
  })

  it('a word begun behind it goes where the Enter was', async () => {
    const t = setUp(['אב', '1234'])
    t.state.renumbers = true
    t.caretAt(1, 2)
    let open = () => {}
    t.state.editGate = new Promise((resolve) => { open = resolve })
    t.state.refuses = true
    t.send('insertParagraph')
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.ime.start()
    t.ime.draws('נ')
    t.state.editGate = null
    open()
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.state.refuses = false
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נס34'])
    expect(vi.mocked(showToast)).toHaveBeenCalledTimes(1)      // the refusal
  })

  for (const enters of [1, 2])
    it(`the typing before ${enters} of them refused, ${enters > 1 ? 'they are' : 'it is'} skipped: the caret back where the first was`, async () => {
      const t = setUp(['אב', '1234'])
      t.state.renumbers = true
      t.caretAt(1, 2)
      typeAtCaret(t, 'a')
      let open = () => {}
      t.state.editGate = new Promise((resolve) => { open = resolve })
      t.state.refuses = true
      for (let enter = 0; enter < enters; enter++) {
        t.send('insertParagraph')
        await new Promise((resolve) => setTimeout(resolve, 60))
      }
      t.state.editGate = null
      open()
      await new Promise((resolve) => setTimeout(resolve, 60))
      await t.idle()
      expect(t.file()).toEqual(['אב', '1234'])
      expect(t.caret()).toEqual({ block: 1, offset: 3 })
      await new Promise((resolve) => setTimeout(resolve, 120))
      expect(vi.mocked(showToast).mock.calls.map(([text]) => text).slice(1)).toEqual([expect.stringMatching(enters === 1 ? /אחת/ : /^2 /)])      // the refusal, then the skipped ones: never silently
    })
})

/** A key's text: drawn by the browser unless the editor takes it. */
function typeAtCaret(t: ReturnType<typeof setUp>, text: string, isKey = true): void {
  if (isKey) t.host.dispatchEvent(new KeyboardEvent('keydown', { key: text, bubbles: true }))
  if (!t.send('insertText', text)) return
  const selection = getSelection()!, node = selection.anchorNode as Text, at = selection.anchorOffset
  node.insertData(at, text)
  selection.collapse(node, at + text.length)
  t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true }))
}

/**
 * Words, keys, saves, rows drawn again, another view's edits and undos in any order, against a plain model: each act is made on the text at
 * once, the word in it as far as it is composed (VS Code: nativeEditContext.ts, every textupdate is in the model). Chromium's side as tried in
 * Chrome (2026-12-25): a composition whose node our code replaces is gone with nothing told; the IME goes on in a new one, or commits plain
 * text, each with the whole word.
 * Not made here, by name: another view's edit at the very caret or in the word (tested on their own above: which side, refused), a word over a
 * selection (above), an Enter or a join while an edit before it is still made (this file's service draws them at once), a save while a Backspace at a
 * paragraph's start waits (not made then, and told), an undo after typing that another view's edit followed (whose step it is, the service says).
 * WORD_SEEDS, WORD_FROM: more of them, or from another one.
 */
describe('keys that wait at a save', () => {
  const soon = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  /** An Enter or a paste in 12|34, then `keys` (E: Enter) that wait for its row. */
  const waiting = async (first: 'Enter' | 'paste', keys: string) => {
    const t = setUp(['אב', '1234', 'zz'])
    t.state.renumbers = true
    t.caretAt(1, 2)
    t.state.mountsRows = false
    if (first === 'Enter') t.send('insertParagraph')
    else { void t.editor.pasteContent(['p']); await soon(1) }
    for (const key of keys) { if (key === 'E') t.send('insertParagraph'); else t.send('insertText', key) }
    return t
  }
  const drawn = async (t: ReturnType<typeof setUp>) => {
    t.state.mountsRows = true
    t.draw()
    await t.idle()
  }

  it.each([['Enter', 'E'], ['Enter', 'xE'], ['Enter', 'EE'], ['Enter', 'Ex'], ['paste', 'E'], ['paste', 'xE'], ['paste', 'EE'], ['paste', 'Ex']] as const)('%s, %s, a save, another key: each after the one before it', async (first, keys) => {
    for (const isSlow of [false, true]) for (const gap of [null, 0, 20]) {
      const t = await waiting(first, keys)
      let open = () => {}
      if (isSlow) t.state.editGate = new Promise((resolve) => { open = resolve })
      void t.editor.flush()
      if (gap !== null) await soon(gap)
      t.send('insertText', 'y')
      await soon(10)
      open()
      t.state.editGate = null
      await drawn(t)
      await t.editor.flush()
      await t.idle()
      expect(t.file().slice(1, -1).join('/')).toBe(`${first === 'Enter' ? '12/' : '12p'}${[...keys].map((key) => key === 'E' ? '/' : key).join('')}y34`)
      expect(showToast).not.toHaveBeenCalled()
      running.pop()!()
    }
  })

  it('another view types before them while their edits are made: the next key goes after them still', async () => {
    for (const [keys, made] of [['x', '12px34'], ['Ex', '12p/x34'], ['xE', '12px/34']] as const) {
      const t = await waiting('paste', keys)
      await soon(30)
      let open = () => {}
      t.state.editGate = new Promise((resolve) => { open = resolve })
      void t.editor.flush()
      await soon(10)
      t.othersEdit(1, { offset: 0, length: 0, text: 'ZZ' })
      open()
      t.state.editGate = null
      await drawn(t)
      typeAtCaret(t, 'y')
      await t.editor.flush()
      await t.idle()
      expect(t.file().slice(1, -1).join('/')).toBe(`ZZ${made.replace('34', 'y34')}`)
      running.pop()!()
    }
  })

  it('a Backspace among them, that takes a letter or a field: the keys after it, and the next one, go where it left the caret, another view typing before it too', async () => {
    for (const takesField of [false, true]) for (const others of [false, true]) for (const [keys, made] of [['xz<', takesField ? '12pxz|34' : '12px|34'], ['xz<q', takesField ? '12pxzq|34' : '12pxq|34'], ['<<', '1|34'],
      // a letter of two units is one
      ['q😀<', takesField ? '12pq😀|34' : '12pq|34'], ['😀<x', takesField ? '12p😀x|34' : '12px|34'], ['😀😀<<x', '12px|34']] as const) {
      if (takesField && keys.includes('<<')) continue
      const t = await waiting('paste', '')
      for (const key of keys) { if (key === '<') t.send('deleteContentBackward'); else t.send('insertText', key) }
      await soon(30)
      t.state.takesField = takesField
      let open = () => {}
      t.state.editGate = new Promise((resolve) => { open = resolve })
      void t.editor.flush()
      await soon(10)
      if (others) t.othersEdit(1, { offset: 0, length: 0, text: 'ZZ' })
      open()
      t.state.editGate = null
      await drawn(t)
      typeAtCaret(t, 'y')
      await t.editor.flush()
      await t.idle()
      expect(t.file().slice(1, -1).join('/'), `${keys} ${takesField} ${others}`).toBe(`${others ? 'ZZ' : ''}${made.replace('|', 'y')}`)
      running.pop()!()
    }
  })

  it.each(['Enter', 'paste'] as const)('%s, an emoji and a Backspace, saved before the caret lands: no half of it is left', async (first) => {
    const t = await waiting(first, '😀')
    t.send('deleteContentBackward')
    await t.editor.flush()
    expect(t.file().slice(1, -1).join('/')).toBe(first === 'Enter' ? '12/34' : '12p34')
    await drawn(t)
  })

  it('Backspace and Delete beside a drawn emoji take the whole of it, the caret where it was', async () => {
    for (const [type, offset] of [['deleteContentBackward', 3], ['deleteContentForward', 1]] as const) {
      const t = setUp(['a😀b', 'zz'])
      t.caretAt(0, offset)
      t.send(type)
      await t.editor.flush()
      await t.idle()
      expect(t.file()[0]).toBe('ab')
      typeAtCaret(t, 'y')
      await t.editor.flush()
      expect(t.file()[0]).toBe('ayb')
      running.pop()!()
    }
  })

  it('a key refused at a save does not hold it, and is told', async () => {
    const t = await waiting('paste', 'x')
    await soon(30)
    t.session.edit.mockImplementationOnce(() => Promise.reject(new Error('refused')))
    expect(await Promise.race([t.editor.flush().then(() => 'saved'), soon(500)])).toBe('saved')
    expect(vi.mocked(showToast)).toHaveBeenCalledTimes(1)
    expect(t.file()[1]).toBe('12p34')
  })
})

it('typing, an Enter, another view types in the paragraph just left: the caret stays where the Enter put it', async () => {
  const t = setUp(['אבגד', '12345678', 'הוזח'])
  t.state.renumbers = true
  t.caretAt(1, 4)
  typeAtCaret(t, 'a')
  t.send('insertParagraph')
  await t.idle()
  await new Promise((resolve) => setTimeout(resolve, 20))
  t.othersEdit(1, { offset: 5, length: 0, text: 'ZZ' })
  await t.idle()
  expect(t.caret()).toEqual({ block: 2, offset: 0 })
  typeAtCaret(t, 'd')
  await t.editor.flush()
  await t.idle()
  expect(t.file()).toEqual(['אבגד', '1234aZZ', 'd5678', 'הוזח'])
})

it('the caret put back in the paragraph whose typing is being sent, its row drawn without it: the next keys go after that typing', async () => {
  const t = setUp(['אב', '1234'])
  t.caretAt(1, 2)
  let open = () => {}
  t.state.editGate = new Promise((resolve) => { open = resolve })
  typeAtCaret(t, 'a')
  t.editor.sendPendingTyping()
  t.editor.caretTo({ block: 1, offset: 3 })
  await new Promise((resolve) => setTimeout(resolve, 60))
  t.drawRow(1)
  t.editor.keepCaret()
  for (const key of 'bc') typeAtCaret(t, key)
  open()
  t.state.editGate = null
  await t.idle()
  await t.editor.flush()
  await t.idle()
  expect(t.file()).toEqual(['אב', '12abc34'])
  expect(showToast).not.toHaveBeenCalled()
})

describe('a word composed where the user has put the caret, inputs from before still waiting', () => {
  const soon = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
  const click = (t: ReturnType<typeof setUp>, block: number, offset: number) => {
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(block, offset)
    window.dispatchEvent(new Event('pointerup'))
  }
  const compose = (t: ReturnType<typeof setUp>, text: string) => { t.ime.start(); t.ime.draws(text); t.ime.end(text) }
  const settled = async (t: ReturnType<typeof setUp>) => {
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    await t.editor.flush()
    await t.idle()
  }
  const opened = () => {
    const t = setUp(['ABCD', 'EFGH', 'IJKL'])
    t.state.renumbers = true
    return t
  }

  it('a key that waits, then a word: the word after the key', async () => {
    const t = opened()
    t.caretAt(2, 0)
    t.state.mountsRows = false
    void t.editor.pasteContent(['', ''])
    await soon(5)
    click(t, 0, 2)
    t.send('insertText', '1')
    compose(t, '2')
    await settled(t)
    expect(t.file()).toEqual(['AB12CD', 'EFGH', '', 'IJKL'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a key and a word that wait, then a click elsewhere: still one after the other', async () => {
    const t = opened()
    t.caretAt(1, 1)
    t.state.mountsRows = false
    t.send('insertParagraph')
    await soon()
    t.send('insertText', '1')
    compose(t, '2')
    t.state.mountsRows = true
    t.draw()
    click(t, 0, 0)
    await soon()
    click(t, 1, 0)
    await settled(t)
    expect(t.file()).toEqual(['ABCD', 'E', '12FGH', 'IJKL'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('an Enter above it made while the word waits: the word where it was composed', async () => {
    const t = opened()
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    await soon()
    for (const key of ['1', null]) t.send(key ? 'insertText' : 'insertParagraph', key)
    click(t, 3, 1)
    compose(t, '2')
    await settled(t)
    expect(t.file()).toEqual(['ABCD', 'EF', '1', 'GH', 'I2JKL'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it.each([
    ['a word', false, 'IJ5KL'],
    ['an arrow and a word', true, 'IJK5L'],
  ])('behind a slow service a word, a key and a word, then a click elsewhere and %s: each at its own caret', async (_name, hasArrow, last) => {
    const prototype = Selection.prototype as unknown as { modify?: unknown }      // (jsdom has none)
    prototype.modify = function (this: Selection) { this.collapse(this.focusNode!, this.focusOffset + 1) }
    try {
      const t = opened()
      let open = () => {}
      t.caretAt(1, 2)
      t.state.editGate = new Promise((resolve) => { open = resolve })
      compose(t, '2')
      await soon()
      t.send('insertText', '3')
      await soon()
      compose(t, '4')
      await soon()
      click(t, 2, 2)
      await soon()
      if (hasArrow) t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }))
      compose(t, '5')
      await soon()
      open()
      t.state.editGate = null
      await settled(t)
      expect(t.file()).toEqual(['ABCD', 'EF234GH', last])
      expect(showToast).not.toHaveBeenCalled()
    } finally { delete prototype.modify }
  })

  it('a click behind a word its row shows, the word put in by a save: the next key where the click was', async () => {
    const t = opened()
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    await soon()
    click(t, 3, 2)
    compose(t, '1')
    click(t, 3, 4)
    void t.editor.flush()
    await soon()
    t.send('insertText', '2')
    await settled(t)
    expect(t.file()).toEqual(['ABCD', 'EF', 'GH', 'IJ1K2L'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a click behind a word its row shows, an Enter made above it first: the next key where the click was', async () => {
    const t = opened()
    let open = () => {}
    t.caretAt(1, 2)
    t.state.editGate = new Promise((resolve) => { open = resolve })
    compose(t, '1')
    await soon()
    t.send('insertParagraph')
    await soon()
    click(t, 2, 2)
    compose(t, '2')
    await soon()
    click(t, 2, 4)
    await soon()
    open()
    t.state.editGate = null
    await soon(11)
    typeAtCaret(t, '3')
    await settled(t)
    expect(t.file()).toEqual(['ABCD', 'EF1', 'GH', 'IJ2K3L'])
    expect(showToast).not.toHaveBeenCalled()
  })

  const slow = (t: ReturnType<typeof setUp>) => {
    let open = () => {}
    t.state.editGate = new Promise((resolve) => { open = resolve })
    return () => { open(); t.state.editGate = null }
  }

  it.each([0, 2])('another view edits another paragraph (%i) before a letter typed is sent: the next letter behind it', async (other) => {
    const t = opened()
    click(t, 1, 3)
    typeAtCaret(t, '1')
    t.othersEdit(other, { offset: 3, length: 0, text: 'Z' })
    await soon()
    typeAtCaret(t, '2')
    await settled(t)
    expect(t.file()[1]).toBe('EFG12H')
    expect(showToast).not.toHaveBeenCalled()
  })

  it('the same with an Enter of the other view above, before the letter is in the file', async () => {
    const t = opened()
    const open = slow(t)
    click(t, 2, 3)
    typeAtCaret(t, '1')
    t.othersEdit(0, { offset: 3, length: 0, text: 'Z' })
    t.othersReplace(1, { offset: 2, endBlock: 1, endOffset: 2, lines: ['', ''] })
    await soon()
    open()
    await soon(5)
    click(t, 3, 4)
    typeAtCaret(t, '2')
    await settled(t)
    expect(t.file()).toEqual(['ABCZD', 'EF', 'GH', 'IJK12L'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a key that waits and a word, a click behind them, a save, then a word: where the click was', async () => {
    const t = opened()
    t.caretAt(1, 4)
    t.state.mountsRows = false
    t.send('insertParagraph')
    await soon()
    const open = slow(t)
    click(t, 1, 2)
    t.send('insertText', '1')
    await soon()
    compose(t, '2')
    await soon()
    click(t, 1, 4)
    await soon()
    void t.editor.flush()
    await soon()
    compose(t, '3')
    await soon()
    open()
    await settled(t)
    expect(t.file()).toEqual(['ABCD', 'EF12G3H', '', 'IJKL'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a key that waits at a save and a word behind it, then a click elsewhere: the word after the key', async () => {
    const t = opened()
    t.caretAt(1, 2)
    const open = slow(t)
    t.send('insertText', '0')
    compose(t, '1')
    await soon()
    click(t, 2, 0)
    void t.editor.flush()
    await soon()
    t.send('insertText', '2')
    void t.editor.flush()
    await soon()
    compose(t, '3')
    await soon()
    click(t, 0, 1)
    await soon()
    open()
    await settled(t)
    expect(t.file()[2]).toBe('23IJKL')
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a click before letters typed that another view\'s edit in their paragraph sent, then a word: where the click was', async () => {
    const t = opened()
    const open = slow(t)
    click(t, 1, 0)
    typeAtCaret(t, '1')
    typeAtCaret(t, '2')
    t.othersEdit(1, { offset: 3, length: 0, text: 'Z' })
    await soon()
    click(t, 1, 1)
    await soon()
    compose(t, '3')
    await soon()
    open()
    await settled(t)
    expect(t.file()[1]).toBe('132EFGZH')
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a click behind a word that waits, and another view\'s letter put in behind both: where the click was', async () => {
    const t = opened()
    const open = slow(t)
    click(t, 1, 1)
    compose(t, '1')
    await soon()
    t.othersEdit(1, { offset: 2, length: 0, text: 'Z' })
    await soon()
    click(t, 1, 2)
    await soon()
    compose(t, '2')
    await soon()
    open()
    await settled(t)
    expect(t.file()[1]).toBe('E12FZGH')
    expect(showToast).not.toHaveBeenCalled()
  })

  it.each([46, 53, 61, 110, 121, 160, 201, 352, 364, 389, 396, 546, 20416, ...Array.from({ length: 50 }, (_, index) => index + 1)])('words, clicks, keys and saves, rows drawn or not: each at its own caret (%i)', async (seed) => {
    let state = seed * 2654435761 >>> 0
    const below = (n: number) => {      // mulberry32
      state = state + 0x6D2B79F5 >>> 0
      let x = Math.imul(state ^ state >>> 15, state | 1)
      x ^= x + Math.imul(x ^ x >>> 7, x | 61)
      return ((x ^ x >>> 14) >>> 0) % n
    }
    const t = opened(), texts = ['ABCD', 'EFGH', 'IJKL'], caret = { block: 1, offset: 2 }, log: string[] = []
    let letters = 0x4E00, word: string | null = null
    const slow = { open: null as (() => void) | null }
    const letter = () => String.fromCharCode(letters++)
    const type = (text: string) => {
      texts[caret.block] = withTextChange(texts[caret.block]!, { offset: caret.offset, length: 0, text })
      caret.offset += text.length
    }
    const endWord = () => { if (word) { log.push(`end ${word}`); t.ime.end(word) } word = null }
    t.caretAt(1, 2)
    for (let step = 0, count = 4 + below(9); step < count; step++) {
      const roll = below(100)
      if (word) {
        if (roll < 25) { log.push('save'); void t.editor.flush() } else if (roll < 80) endWord()
      } else if (roll < 25) { const key = letter(); log.push(`key ${key}`); type(key); typeAtCaret(t, key) }
      else if (roll < 40) {
        if (slow.open) continue
        log.push('Enter')
        texts.splice(caret.block, 1, texts[caret.block]!.slice(0, caret.offset), texts[caret.block]!.slice(caret.offset))
        caret.block++; caret.offset = 0
        t.send('insertParagraph')
      } else if (roll < 52) { word = letter(); log.push(`word ${word}`); t.ime.start(); t.ime.draws(word); type(word) }
      else if (roll < 68) { log.push('save'); void t.editor.flush() }
      else if (roll < 90) {
        const rows = [...t.host.querySelectorAll<HTMLElement>('[data-index]')].filter((row) => row.textContent), row = rows[below(rows.length)]
        if (!row) continue
        const text = row.textContent!, at = below(text.length), block = texts.findIndex((one) => one.includes(text[at]!))
        if (block < 0) continue
        log.push(`click before ${text[at]}`)
        caret.block = block; caret.offset = texts[block]!.indexOf(text[at]!)
        click(t, Number(row.dataset.index), at)
      } else if (slow.open) { log.push('made'); slow.open(); slow.open = null; t.state.editGate = null }
      else { log.push('slow'); t.state.editGate = new Promise((resolve) => { slow.open = resolve }) }
      if (below(4) === 0) {
        t.state.mountsRows = !t.state.mountsRows
        log.push(t.state.mountsRows ? 'rows drawn' : 'rows wait')
        if (t.state.mountsRows) t.draw()
      }
      const wait = below(3) === 0 ? below(12) : 0
      if (wait) log.push(`${wait} ms`)
      await soon(wait)
    }
    endWord()
    slow.open?.()
    t.state.editGate = null
    await settled(t)
    expect(t.file(), log.join(' | ')).toEqual(texts)
    expect(showToast, log.join(' | ')).not.toHaveBeenCalled()
  })
})

describe('words composed among everything else, at random', () => {
  const SEEDS = Number(process.env.WORD_SEEDS ?? 1000), FROM = Number(process.env.WORD_FROM ?? 0)
  async function runSeed(seed: number, seen: Record<string, number>): Promise<string | null> {
    let state = seed * 2654435761 % 4294967296
    const random = (n: number) => { state = (state * 1664525 + 1013904223) % 4294967296; return Math.floor(state / 4294967296 * n) }
    for (let turn = 0; turn < 5; turn++) random(1)      // (seeds near each other begin alike)
    const chance = (percent: number) => random(100) < percent
    vi.mocked(showToast).mockClear()
    const t = setUp(['אבגד', '12345678', 'הוזח'])
    t.state.renumbers = true
    const texts = ['אבגד', '12345678', 'הוזח'], caret = { block: 1, offset: 4 }, log: string[] = []
    /** The word: at `at` of the caret's paragraph; `saved`: how much of it a save took; `alone`: nothing right before it that its undo takes too. */
    let word = null as { at: number; text: string; saved: string | null; alone: boolean } | null
    /** Dropped with a part saved, nothing done since: the next composition is that word. */
    let dropped: { at: number; text: string; saved: string; alone: boolean } | null = null
    let open: (() => void) | null = null, letters = 0, typedLast = false, isJoining = false
    /** Another view's edit since the last typing: whether a word goes on that typing's undo step is the service's to say. */
    let typedThenOthers = false
    const letter = () => String.fromCharCode(97 + letters++ % 26)
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const inText = (at: number, length: number, text: string) => { texts[caret.block] = withTextChange(texts[caret.block]!, { offset: at, length, text }) }
    const say = (what: string) => { log.push(what); seen[what.split(' ')[0]!] = (seen[what.split(' ')[0]!] ?? 0) + 1 }
    const release = () => { open?.(); open = null; t.state.editGate = null }
    /** Whether the drawn caret can take an IME's text (else it writes in the box). */
    const update = (text: string) => {
      const node = getSelection()!.anchorNode, box = t.host.querySelector<HTMLElement>('div[style*="position"]')
      // the browser puts the word's new text in the place of its old
      if (box && (node === box || box.contains(node))) box.textContent = ''
      else if (node?.nodeType === Node.TEXT_NODE && word!.text) {
        const end = getSelection()!.anchorOffset, start = end - word!.text.length;
        (node as Text).deleteData(start, word!.text.length)
        getSelection()!.collapse(node, start)
      }
      t.ime.draws(text)
      inText(word!.at, word!.text.length, text)
      word!.text = text
      caret.offset = word!.at + text.length
    }
    const start = () => {
      word = dropped ? { ...dropped } : { at: caret.offset, text: '', saved: null, alone: !typedLast }
      dropped = null
      t.ime.start()
      const isAgain = word.text
      if (isAgain) { inText(word.at, word.text.length, ''); word.text = '' }
      update(letter() + (chance(30) ? letter() : ''))
    }
    const end = (text: string) => {
      t.ime.end(text)
      inText(word!.at, word!.text.length, text)
      caret.offset = word!.at + text.length
      // (cancelled with nothing of it saved: as if it had not been, and what comes next goes on the typing before it)
      const isTyped = text !== '' || word!.saved !== null
      if (isTyped) { typedLast = true; typedThenOthers = false }
      word = null
    }
    const ready = () => {
      release()
      t.state.mountsRows = true
      for (const row of t.host.querySelectorAll('.pinned-out-of-window')) row.classList.remove('pinned-out-of-window')      // (brought into view, as revealIndex does)
      t.draw()
    }
    const settle = async () => {
      ready()
      await t.idle()
      isJoining = false
    }
    const wrong = (what: string) => `seed ${seed}: ${what} told ${vi.mocked(showToast).mock.calls.length}\n  ${log.join(' | ')}`
    const check = (what: string) => JSON.stringify(t.file()) === JSON.stringify(texts) ? null : wrong(`${what}: ${JSON.stringify(t.file())}, not ${JSON.stringify(texts)}`)
    try {
      t.caretAt(1, 4)
      for (let step = 0, count = 4 + random(14); step < count; step++) {
        const roll = random(100)
        if (word) {
          if (roll < 25) { const text = chance(70) ? word.text + letter() : letter(); say(`update ${text}`); update(text) }
          else if (roll < 45) { const text = chance(50) ? word.text + letter() : word.text; say(`end ${text}`); if (text !== word.text) update(text); end(text) }
          else if (roll < 50) { say('cancel'); update(''); end('') }
          else if (roll < 65) { save() }
          else if (roll < 77) drop()
          else if (roll < 87) others()
          else if (roll < 92) { const bad = await undo(); if (bad) return bad }
          else await rest()
        } else if (roll < 22) { say('start'); start() }
        else if (roll < 42) { const key = letter(); say(`key ${key}`); dropped = null; inText(caret.offset, 0, key); caret.offset++; typedLast = true; typedThenOthers = false; typeAtCaret(t, key) }
        else if (roll < 50) {
          if (open) continue
          say('Enter'); dropped = null; typedLast = false
          if (chance(50)) t.state.mountsRows = false
          texts.splice(caret.block, 1, texts[caret.block]!.slice(0, caret.offset), texts[caret.block]!.slice(caret.offset))
          caret.block++; caret.offset = 0
          t.send('insertParagraph')
        } else if (roll < 58) {
          if (open || caret.offset === 0 && caret.block === 0) continue
          say('Backspace'); dropped = null; typedLast = false
          if (caret.offset > 0) {
            // (drawn by the browser only where it may: the test's page has the editor take it)
            await settle()
            t.editor.keepCaret()
            inText(caret.offset - 1, 1, ''); caret.offset--
            const node = getSelection()!.anchorNode, at = getSelection()!.anchorOffset
            if (t.send('deleteContentBackward') && node?.nodeType === Node.TEXT_NODE) {
              (node as Text).deleteData(at - 1, 1)
              getSelection()!.collapse(node, at - 1)
              t.host.dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward', bubbles: true }))
            }
          } else {
            isJoining = true
            caret.block--; caret.offset = texts[caret.block]!.length
            texts.splice(caret.block, 2, texts[caret.block]! + texts[caret.block + 1]!)
            t.send('deleteContentBackward')
          }
        } else if (roll < 68) save()
        else if (roll < 76) others()
        else if (roll < 82) { const bad = await undo(); if (bad) return bad }
        else if (roll < 88) {
          if (open || !t.state.mountsRows) continue
          say('slow'); t.state.editGate = new Promise((resolve) => { open = resolve })
        } else if (roll < 94) {
          say('away'); t.rootOf(caret.block)?.closest('[data-index]')?.classList.toggle('pinned-out-of-window')
        } else await rest()
      }
      if (word) { say('end'); end(word.text) }
      if (!isJoining) void t.editor.flush()
      await settle()
      await t.editor.flush()
      await t.idle()
      const bad = check('at the end')
      if (bad) return bad
      t.editor.keepCaret()
      if (vi.mocked(showToast).mock.calls.length) return wrong(`told ${JSON.stringify(vi.mocked(showToast).mock.calls)}`)
      for (let block = 0; block < texts.length; block++) if (t.rootOf(block)!.textContent !== texts[block]) return wrong(`drawn ${block}: ${t.rootOf(block)!.textContent}, not ${texts[block]}`)
      return null
    } catch (error) {
      return wrong(String((error as Error).stack ?? error).slice(0, 900))
    } finally {
      release()
      for (const stop of running.splice(0)) stop()
    }

    function save(): void {
      // (a Backspace at a paragraph's start that still waits is not made at a save, and told: typeClosingKeys)
      if (isJoining) return
      const times = 1 + random(2)
      say(`save${times}`)
      for (let time = 0; time < times; time++) void t.editor.flush()
      if (word) word.saved = word.text
    }
    function drop(): void {
      const root = t.editor.composedRoot()
      if (!root) return      // it is composed in the box: no row's drawing takes it away
      say('drop')
      t.drawRow(Number(root.closest<HTMLElement>('[data-index]')!.dataset.index))
      const { at, text, saved, alone } = word!
      inText(at, text.length, saved ?? '')
      caret.offset = at + (saved ?? '').length
      if (saved) typedLast = true
      word = null
      dropped = saved === null ? null : { at, text: saved, saved, alone }
      t.editor.keepCaret()      // (as the page does when it has drawn the row again)
      if (dropped && chance(30)) {      // committed at once: plain text
        const whole = letter() + letter()
        say(`commit ${whole}`)
        inText(at, saved!.length, whole)
        caret.offset = at + whole.length
        dropped = null
        typeAtCaret(t, whole, false)
      }
    }
    function others(): void {
      if (!t.state.mountsRows) return
      const block = random(texts.length), text = texts[block]!, offset = random(text.length + 1), isHere = block === caret.block
      const from = word ? word.at : dropped ? dropped.at : caret.offset
      if (isHere && offset >= from && offset <= caret.offset) return
      // the other view counts by the file, which may not have the last keys and the word yet: the same place there
      const inFile = t.file()[block], before = text.slice(0, offset), after = text.slice(offset)
      if (t.file().length !== texts.length || inFile === undefined || !(isHere && offset < from ? inFile.startsWith(before) : inFile.endsWith(after))) return
      say(`others ${block}:${offset}`)
      texts[block] = `${before}ZZ${after}`
      if (isHere && offset < from) { caret.offset += 2; if (word) word.at += 2; if (dropped) dropped.at += 2 }
      if (word) word.alone = false
      if (typedLast) typedThenOthers = true
      typedLast = false
      t.othersEdit(block, { offset: isHere && offset < from ? offset : inFile.length - after.length, length: 0, text: 'ZZ' })
    }
    async function undo(): Promise<string | null> {
      if (isJoining || typedThenOthers) return null
      ready()
      t.editor.sendPendingTyping()
      await vi.waitFor(() => expect(t.editor.inputIdle()).toBe(true), { interval: 4 })
      await pause(10)      // (what typing was sent is made)
      const file = [...texts], away = word
      if (away) file[caret.block] = withTextChange(texts[caret.block]!, { offset: away.at, length: away.text.length, text: away.saved ?? '' })
      if (JSON.stringify(t.file()) !== JSON.stringify(file)) return wrong(`before an undo: ${JSON.stringify(t.file())}, not ${JSON.stringify(file)}`)
      const isWordAlone = !!away && away.saved === null && away.alone
      if (!isWordAlone && t.steps.length === 0) return null
      say(isWordAlone ? 'undoWord' : away ? 'undoComposing' : 'undo')
      let at: { block: number; offset: number } | null = isWordAlone ? { block: caret.block, offset: away.at } : null
      if (!isWordAlone) {
        let left = t.steps.length, step
        do {
          step = t.steps[--left]!
          file.splice(step.first, step.now, ...step.was)
        } while (step.continues)
        at = { block: step.caret!.caretBlock, offset: step.caret!.caretOffset }      // (where the service tells it: a text alone does not tell which of two like letters came)
      }
      t.editor.undo()
      word = dropped = null
      typedLast = false
      await settle()
      if (JSON.stringify(t.file()) !== JSON.stringify(file)) return wrong(`undone: ${JSON.stringify(t.file())}, not ${JSON.stringify(file)}`)
      for (let block = 0; block < file.length; block++) if (t.rootOf(block)!.textContent !== file[block]) return wrong(`undone, drawn ${block}: ${t.rootOf(block)!.textContent}, not ${file[block]}`)
      t.editor.keepCaret()
      const now = t.caret()
      if (at && JSON.stringify(now) !== JSON.stringify(at)) return wrong(`undone, the caret at ${JSON.stringify(now)}, not ${JSON.stringify(at)}`)
      texts.splice(0, texts.length, ...file)
      Object.assign(caret, now)
      return null
    }
    async function rest(): Promise<void> {
      if (chance(50)) { say('wait'); await pause(random(30)); return }
      say('idle')
      if (word) { release(); await pause(5); return }
      await settle()
    }
  }
  const PARTS = 10, seen: Record<string, number> = {}
  for (let part = 0; part < PARTS; part++)
    it(`seeds ${FROM + part * SEEDS / PARTS} on`, async () => {
      const wrong: string[] = []
      for (let seed = FROM + part * SEEDS / PARTS; seed < FROM + (part + 1) * SEEDS / PARTS; seed++) {
        const told = await runSeed(seed, seen)
        if (told) wrong.push(told)
      }
      expect(wrong.length ? `${wrong.length} wrong\n${wrong.slice(0, 3).join('\n')}` : null).toBeNull()
    }, 120_000)
  it('every act came', () => {
    for (const what of ['start', 'update', 'end', 'cancel', 'save1', 'save2', 'drop', 'commit', 'others', 'key', 'Enter', 'Backspace', 'slow', 'away', 'undo', 'undoWord', 'undoComposing']) expect(seen[what] ?? 0, what).toBeGreaterThan(0)
  })
})

describe('a deletion undone: a selection is selected again, a key\'s leaves a bare caret', () => {
  const select = (t: ReturnType<typeof setUp>, [block, from]: [number, number], [endBlock, to]: [number, number]) => {
    getSelection()!.setBaseAndExtent(t.rootOf(block)!.firstChild!, from, t.rootOf(endBlock)!.firstChild!, to)
    document.dispatchEvent(new Event('selectionchange'))
  }
  const typeKey = (t: ReturnType<typeof setUp>, letter: string) => {
    t.send('insertText', letter)
    const selection = getSelection()!
    selection.deleteFromDocument()
    const node = selection.anchorNode as Text, at = selection.anchorOffset
    node.insertData(at, letter)
    selection.collapse(node, at + letter.length)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: letter, bubbles: true }))
  }
  const landed = () => new Promise((resolve) => setTimeout(resolve, 60))

  it('a selection in a paragraph: selected again; the next letter replaces it', async () => {
    const t = setUp(['אב', '123456'])
    select(t, [1, 1], [1, 4])
    t.forget(1)      // (the selection's paragraph was read ahead: the delete goes through the model)
    t.send('deleteContentBackward')
    await t.idle()
    expect(t.file()).toEqual(['אב', '156'])
    expect(t.edits.at(-1)).toMatchObject({ action: 'text', offset: 1, length: 3, text: '', ofSelection: true })
    t.editor.undo()
    await t.idle()
    await landed()
    expect(getSelection()!.toString()).toBe('234')
    t.send('insertText', 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.edits.at(-1)).toMatchObject({ action: 'text', offset: 1, length: 3, text: 'x', ofSelection: true })
  })

  // a click, a drag and an arrow say so before the selection moves; a touch screen's handles and a screen reader move it and tell nothing else
  for (const [how, act] of [
    ['nothing told (a touch handle, a screen reader)', () => {}],
    ['a press', (t: ReturnType<typeof setUp>) => { t.host.dispatchEvent(new Event('pointerdown', { bubbles: true })) }],
    ['Shift and an arrow', (t: ReturnType<typeof setUp>) => { t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true })) }],
  ] as const) for (const [what, from, to] of [['a caret', [0, 1], [0, 1]], ['a selection', [0, 1], [1, 2]], ['a selection beside it', [1, 2], [1, 5]]] as const)
    it(`${how}: ${what} put after the undo stays when the rows are drawn again, and is what the next key acts on`, async () => {
      const t = setUp(['אבג', '156'], [{ file: ['אבג', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
      t.caretAt(1, 1)
      t.editor.undo()
      await t.answer()
      await t.idle()
      await landed()
      expect(getSelection()!.toString()).toBe('234')
      act(t)
      select(t, [...from], [...to])
      window.dispatchEvent(new Event('pointerup'))
      await landed()
      const places = () => { const range = getSelection()!.getRangeAt(0); return [range.startContainer, range.endContainer].map((node, end) => [Number(node.parentElement!.closest<HTMLElement>('[data-index]')!.dataset.index), end ? range.endOffset : range.startOffset]) }
      expect(places()).toEqual([from, to])
      t.drawRow(from[0])
      t.editor.keepCaret()
      await landed()
      expect(places()).toEqual([from, to])
      t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
      t.send('insertText', 'x')
      t.editor.sendPendingTyping()
      await t.idle()
      expect(t.edits.at(-1)).toMatchObject({ block: from[0], offset: from[1], lines: ['x'] })
    })

  it('moved, the Pages view keeping the caret before the move is told (selectionchange is a task of its own): the user\'s stays', async () => {
    const t = setUp(['אבג', '156'], [{ file: ['אבג', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    expect(getSelection()!.toString()).toBe('234')
    const text = t.rootOf(0)!.firstChild!
    getSelection()!.setBaseAndExtent(text, 1, text, 3)
    t.editor.keepCaret()
    expect(getSelection()!.toString()).toBe('בג')
    document.dispatchEvent(new Event('selectionchange'))
    t.editor.keepCaret()
    await landed()
    expect(getSelection()!.toString()).toBe('בג')
  })

  for (const [what, from, to] of [['a selection', 1, 3], ['one made backward', 3, 1], ['a caret', 2, 2]] as const)
    it(`moved to ${what} whose own row is drawn again before the move is told: the user\'s stays`, async () => {
      const t = setUp(['אבגד', '156'], [{ file: ['אבגד', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
      t.caretAt(1, 1)
      t.editor.undo()
      await t.answer()
      await t.idle()
      await landed()
      const text = t.rootOf(0)!.firstChild!
      getSelection()!.setBaseAndExtent(text, from, text, to)
      t.editor.keepCaret()
      t.drawRow(0)
      t.editor.keepCaret()
      document.dispatchEvent(new Event('selectionchange'))
      await landed()
      const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()!, now = t.rootOf(0)!.firstChild
      expect([anchorNode === now, anchorOffset, focusNode === now, focusOffset]).toEqual([true, from, true, to])
    })

  // a view switched, a page drawn again: the put-back selection's own drawing goes, and it is selected again at the latest then; what is selected after that is the user's
  for (const isTold of [true, false]) for (const [what, from, to] of [
    ['a caret in another paragraph', [0, 1], [0, 1]], ['a selection in another paragraph', [0, 1], [0, 3]],
    ['a caret in the paragraph\'s new drawing', [1, 2], [1, 2]], ['a caret at the end of what was selected', [1, 4], [1, 4]], ['a selection from the same start', [1, 1], [1, 6]],
  ] as const) it(`the drawing the undo selected in is gone, then ${what} with nothing told${isTold ? '' : ', the rows kept before its selectionchange'}: the user's stays`, async () => {
    const t = setUp(['אבג', '156'], [{ file: ['אבג', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    expect(getSelection()!.toString()).toBe('234')
    t.drawRow(1)
    getSelection()!.setBaseAndExtent(t.rootOf(from[0])!.firstChild!, from[1], t.rootOf(to[0])!.firstChild!, to[1])
    if (isTold) document.dispatchEvent(new Event('selectionchange'))
    t.editor.keepCaret()
    document.dispatchEvent(new Event('selectionchange'))
    await landed()
    const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()!
    expect([anchorNode === t.rootOf(from[0])!.firstChild, anchorOffset, focusNode === t.rootOf(to[0])!.firstChild, focusOffset]).toEqual([true, from[1], true, to[1]])
    t.send('insertText', 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.edits.at(-1)).toMatchObject({ block: from[0], offset: from[1], ...(to[1] > from[1] && { length: to[1] - from[1] }) })
  })

  it('an end the Pages view moved to its block\'s drawing on the next page is no move of the user\'s: selected again', async () => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    const other = t.rootOf(1)!.closest('[data-index]')!.cloneNode(true) as HTMLElement
    t.host.append(other)
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, other.querySelector('p')!.firstChild!, 4)      // (showCaret)
    document.dispatchEvent(new Event('selectionchange'))
    other.remove()
    t.drawRow(1)
    document.dispatchEvent(new Event('selectionchange'))      // (before the page keeps the caret: what the drawing left of it is not the selection)
    t.editor.keepCaret()
    await landed()
    expect(getSelection()!.toString()).toBe('234')
  })

  /** The row moved into another holder, as a page kept in place is into another page row. */
  const moveRow = (t: ReturnType<typeof setUp>, block: number) => {
    const layer = document.createElement('div'), row = t.host.querySelector(`[data-index="${block}"]`)!
    t.host.insertBefore(layer, row)
    layer.append(row)
  }
  for (const told of [true, false]) it(`its page kept and moved into another page row${told ? ', the selectionchange first' : ''}: no move of the user's, selected again`, async () => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    moveRow(t, 1)
    if (told) document.dispatchEvent(new Event('selectionchange'))
    t.editor.keepCaret()
    await landed()
    expect(getSelection()!.toString()).toBe('234')
  })

  it('moved by the user with nothing told, then its page moved into another page row: the user\'s stays', async () => {
    const t = setUp(['אבג', '156'], [{ file: ['אבג', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    const text = t.rootOf(0)!.firstChild!
    getSelection()!.setBaseAndExtent(text, 1, text, 3)
    moveRow(t, 1)
    t.editor.keepCaret()
    document.dispatchEvent(new Event('selectionchange'))
    await landed()
    expect(getSelection()!.toString()).toBe('בג')
  })

  it.each([['End', { block: 1, offset: 1, endBlock: 1 }], ['Home', { block: 0, endBlock: 1, endOffset: 1 }]] as const)('its rows not drawn yet, Ctrl+Shift+%s: selected from its start on', async (key, range) => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.state.mountsRows = false
    t.host.querySelector('[data-index="1"]')!.remove()
    t.scrolledAway.add(1)
    t.editor.undo()
    await t.answer()
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    t.send('insertText', 'x')
    t.scrolledAway.clear()
    t.state.mountsRows = true
    t.draw()
    await vi.waitFor(() => expect(t.edits.at(-1)).toMatchObject({ lines: ['x'], ...range }))
  })

  it('its rows drawn again, no one having moved it: selected again', async () => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    t.drawRow(1)
    document.dispatchEvent(new Event('selectionchange'))
    t.editor.keepCaret()
    await landed()
    expect(getSelection()!.toString()).toBe('234')
  })

  it('a key pressed before the undo is answered replaces the selection it puts back', async () => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    t.send('insertText', 'x')
    await t.answer()
    await t.idle()
    expect(t.file()).toEqual(['אב', '1x56'])
    expect(t.caret()).toEqual({ block: 1, offset: 2 })
  })

  it('an arrow right after the undo: the selection does not come back', async () => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    await t.answer()
    await t.idle()
    await landed()
    expect(getSelection()!.isCollapsed).toBe(true)
    t.drawRow(1)
    t.editor.keepCaret()
    expect(getSelection()!.isCollapsed).toBe(true)
  })

  it('a click while the selection lands: the click stays', async () => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    t.state.isRenumbering = true
    await t.answer()
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(0, 1)
    t.state.isRenumbering = false
    await t.idle()
    await landed()
    expect(getSelection()!.isCollapsed).toBe(true)
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  for (const isPaste of [false, true]) {
    it(`its start scrolled away: ${isPaste ? 'a paste' : 'keys'} before the undo is answered: all of it replaced, once`, async () => {
      const t = setUp(['אד', 'הו'], [{ file: ['אב', 'גד', 'הו'], caretBlock: 1, caretOffset: 1, from: [0, 1] }])
      t.caretAt(1, 1)
      t.scrolledAway.add(0)
      t.host.querySelector('[data-index="0"]')!.remove()
      t.editor.undo()
      if (isPaste) void t.editor.pasteContent(['xy'])
      else { t.send('insertText', 'x'); t.send('insertText', 'y') }
      await t.answer()
      t.scrolledAway.clear()
      t.draw()
      await t.idle()
      expect(t.file()).toEqual(['אxyד', 'הו'])
      t.send('insertText', 'z')
      t.editor.sendPendingTyping()
      await t.idle()
      expect(t.edits.at(-1)).not.toMatchObject({ action: 'replace' })      // (the selection is gone)
      expect(showToast).not.toHaveBeenCalled()
    })
  }

  it('its start scrolled away: a key pressed while the key that replaces it is being made goes after that one', async () => {
    const t = setUp(['אד', 'הו'], [{ file: ['אב', 'גד', 'הו'], caretBlock: 1, caretOffset: 1, from: [0, 1] }])
    t.caretAt(1, 1)
    t.scrolledAway.add(0)
    t.host.querySelector('[data-index="0"]')!.remove()
    t.editor.undo()
    t.send('insertText', 'x')
    await vi.waitFor(() => expect(t.edits).toHaveLength(1))
    let open = () => {}
    t.state.editGate = new Promise((resolve) => { open = resolve })
    await t.answer()
    expect(getSelection()!.isCollapsed).toBe(false)
    t.send('insertText', 'y')
    t.scrolledAway.clear()
    open()
    await t.idle()
    expect(t.file()).toEqual(['אxyד', 'הו'])
  })

  it('another view changes the paragraph it starts in, not told how: a bare caret, and the key that waits is refused and told', async () => {
    const t = setUp(['אד'], [{ file: ['אב', 'גד'], caretBlock: 1, caretOffset: 1, from: [0, 1] }])
    t.caretAt(0, 1)
    t.editor.undo()
    t.send('insertText', 'x')
    t.state.isRenumbering = true
    await t.answer()
    t.othersEdit(0, 'אחר')
    t.state.isRenumbering = false
    await t.idle()
    await landed()
    expect(t.file()).toEqual(['אחר', 'גד'])
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(getSelection()!.isCollapsed).toBe(true)
    expect(t.caret()).toEqual({ block: 1, offset: 1 })
  })

  /** jsdom has no Selection.modify: a step of one character in the caret's text node. */
  const withModify = async (test: () => Promise<void>) => {
    const prototype = Selection.prototype as unknown as { modify?: unknown }
    prototype.modify = function (this: Selection, alter: string, direction: string) {
      const by = direction === 'right' || direction === 'forward' ? 1 : -1
      if (alter === 'extend') this.extend(this.focusNode!, this.focusOffset + by)
      else this.collapse(this.focusNode!, this.focusOffset + by)
    }
    try { await test() } finally { delete prototype.modify }
  }
  it('Shift+arrow before the undo is answered: its selection grows from its own start', () => withModify(async () => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }))
    t.send('insertText', 'x')
    await t.answer()
    await t.idle()
    expect(t.file()).toEqual(['אב', '1x6'])
  }))
  it('and with its start scrolled away', () => withModify(async () => {
    const t = setUp(['אד', 'הו'], [{ file: ['אב', 'גדז', 'הו'], caretBlock: 1, caretOffset: 1, from: [0, 1] }])
    t.caretAt(1, 1)
    t.scrolledAway.add(0)
    t.host.querySelector('[data-index="0"]')!.remove()
    t.editor.undo()
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }))
    t.send('insertText', 'x')
    await t.answer()
    t.scrolledAway.clear()
    await t.idle()
    expect(t.file()).toEqual(['אxז', 'הו'])
  }))

  it('text between two fields that fits in two ways: the caret at the nearest place known, without waiting on', async () => {
    const texts = ['אב', 'a111b']
    const t = setUp(texts, [{ file: texts, caretBlock: 1, caretOffset: 2 }])
    const field = '<span data-field="PAGE" contenteditable="false">#</span>'
    t.drawnAs.set(1, `a${field}1${field}b`)
    t.drawRow(1)
    t.caretAt(0, 1)
    const warned = vi.spyOn(console, 'warn')
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    expect(t.caret()).toEqual({ block: 1, offset: 1 })
    expect(warned.mock.calls.some(([text]) => String(text).includes('the caret was not placed'))).toBe(false)
    warned.mockRestore()
  })

  it('a format undone in a paragraph with a field: selected again, nothing refused', async () => {
    const texts = ['אב', '12 7 34']      // the field's saved result is 7
    const t = setUp(texts, [{ file: texts, caretBlock: 1, caretOffset: 6, from: [1, 1] }])
    t.drawnAs.set(1, '12 <span data-field="PAGE" contenteditable="false">#</span> 34')
    t.drawRow(1)
    t.forget(1)
    t.caretAt(0, 1)
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    const { startContainer, startOffset, endContainer, endOffset } = getSelection()!.getRangeAt(0)
    const root = t.rootOf(1)!
    expect([startContainer, startOffset, endContainer, endOffset]).toEqual([root.firstChild, 1, root.lastChild, 2])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a word composed before the undo is answered replaces it too', async () => {
    const t = setUp(['אב', '156'], [{ file: ['אב', '123456'], caretBlock: 1, caretOffset: 4, from: [1, 1] }])
    t.caretAt(1, 1)
    t.editor.undo()
    t.ime.start()
    t.ime.draws('נ')
    await t.answer()
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '1נ56'])
  })

  it('a selection over paragraphs is selected again over them', async () => {
    const t = setUp(['אד'], [{ file: ['אב', 'גד'], caretBlock: 1, caretOffset: 1, from: [0, 1] }])
    t.caretAt(0, 1)
    t.editor.undo()
    await t.answer()
    await t.idle()
    await landed()
    const { startContainer, startOffset, endContainer, endOffset } = getSelection()!.getRangeAt(0)
    expect([startContainer, startOffset, endContainer, endOffset]).toEqual([t.rootOf(0)!.firstChild, 1, t.rootOf(1)!.firstChild, 1])
  })

  it('a format over paragraphs undone and made again: selected again, and still when its rows are drawn after that', async () => {
    const texts = ['אב', 'גדה']
    const t = setUp(texts, [{ file: texts, caretBlock: 1, caretOffset: 2, from: [0, 1] }, { file: texts, caretBlock: 1, caretOffset: 2, from: [0, 1] }])
    const isSelected = () => {
      const { startContainer, startOffset, endContainer, endOffset } = getSelection()!.getRangeAt(0)
      expect([startContainer, startOffset, endContainer, endOffset]).toEqual([t.rootOf(0)!.firstChild, 1, t.rootOf(1)!.firstChild, 2])
    }
    t.caretAt(0, 0)
    for (const redo of [false, true]) {
      t.editor.undoInTurn(redo)
      await t.answer()
      await t.idle()
      await landed()
      isSelected()
      // one row after the other, then a page of both (the Pages view tells the editor)
      for (const blocks of [[0], [1], [0, 1]]) {
        for (const block of blocks) t.drawRow(block)
        t.editor.keepCaret()
        isSelected()
      }
    }
    // the user's own caret: not selected again
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(0, 1)
    t.drawRow(1)
    t.editor.keepCaret()
    expect(getSelection()!.isCollapsed).toBe(true)
  })

  const clickAt = (t: ReturnType<typeof setUp>, block: number, offset: number) => {
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(block, offset)
    window.dispatchEvent(new Event('pointerup'))
  }
  /** Enter and a letter, then 'וז' of 'הוזח' selected in the row that does not show the letter yet, `act` on it, and a click elsewhere. */
  const behindALetter = async (act: (t: ReturnType<typeof setUp>) => void) => {
    const t = setUp(['אב', 'גדהוזח'])
    t.session.selectionCopy.mockImplementation(async () => COPIED)
    t.caretAt(1, 2)
    t.send('insertParagraph')
    t.send('insertText', 'x')
    await Promise.resolve()
    t.state.mountsRows = false
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    select(t, [2, 1], [2, 3])
    window.dispatchEvent(new Event('pointerup'))
    act(t)
    clickAt(t, 0, 1)
    await vi.waitFor(() => expect(t.edits.length).toBeGreaterThan(2))
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    return t
  }

  it('a cut that waits behind a letter in its paragraph, the row not drawn yet: the letters that were selected', async () => {
    installTestClipboard()
    const t = await behindALetter((t) => {
      t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    })
    expect(t.file()).toEqual(['אב', 'גד', 'xהח'])
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a format that waits the same way: the letters that were selected', async () => {
    const t = await behindALetter((t) => { t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true }) })
    expect(t.edits.at(-1)).toMatchObject({ action: 'format', block: 2, offset: 2, endBlock: 2, endOffset: 4, bold: true })
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('a key behind a format, then a click: the key replaces what was selected', async () => {
    const t = await behindALetter((t) => {
      t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
      t.send('insertText', 'y')
    })
    expect(t.file()).toEqual(['אב', 'גד', 'xהyח'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('bold set at a caret behind other keys, a letter, then a click: the letter is bold, one typed at the click is not', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    t.send('insertText', 'x')
    clickAt(t, 0, 1)
    t.send('insertText', 'z')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אzב', 'גד', 'xהו'])
    const typed = t.edits.filter(({ action }) => action === 'text')
    expect(typed).toHaveLength(2)
    expect(typed[0]).toMatchObject({ text: 'x', bold: true })
    expect(typed[1]).not.toHaveProperty('bold')
  })

  it('a style given at a caret is no selection\'s, one given on a selection is', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.editor.applyParagraphStyle(t.editor.captureFormatTarget(), 'Heading1')
    await t.idle()
    expect(t.edits.at(-1)).toEqual({ action: 'style', block: 1, offset: 2, endBlock: 1, endOffset: 2, toDocumentEnd: false, styleId: 'Heading1' })
    select(t, [0, 1], [1, 2])
    t.editor.applyParagraphStyle(t.editor.captureFormatTarget(), 'Heading1')
    await t.idle()
    expect(t.edits.at(-1)).toEqual({ action: 'style', block: 0, offset: 1, endBlock: 1, endOffset: 2, toDocumentEnd: false, ofSelection: true, styleId: 'Heading1' })
  })

  it('a Backspace: a bare caret', async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    t.caretAt(1, 3)
    t.send('deleteContentBackward')
    await t.idle()
    expect(t.edits.at(-1)).not.toHaveProperty('ofSelection')
    t.editor.undo()
    await t.idle()
    await landed()
    expect(getSelection()!.isCollapsed).toBe(true)
    expect(t.caret()).toEqual({ block: 1, offset: 3 })
  })

  it('typed over in the page by the letter it began with: the edit takes out all that was selected', async () => {
    const t = setUp(['אב', '123456'])
    select(t, [1, 1], [1, 4])
    typeKey(t, '2')
    typeKey(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12x56'])
    expect(t.edits).toHaveLength(1)
    expect(t.edits[0]).toMatchObject({ action: 'text', offset: 1, length: 3, text: '2x', ofSelection: true })
  })
})

describe('a click behind a word the file does not have yet', () => {
  const wait = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  type Page = ReturnType<typeof setUp>
  const click = (t: Page, block: number, offset: number) => {
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(block, offset)
    window.dispatchEvent(new Event('pointerup'))
  }
  const held = (t: Page) => {
    let open!: () => void
    t.state.editGate = new Promise<void>((resolve) => { open = resolve })
    return async () => {
      open()
      t.state.editGate = null
      await t.idle()
      await t.editor.flush()
      await t.idle()
    }
  }
  const compose = async (t: Page, word: string) => {
    t.ime.start()
    t.ime.draws(word)
    await wait()
    t.ime.end(word)
    await wait(5)
  }

  for (const word of ['1', '123']) for (const letters of [1, 2, 3, 4])
    it(`another view's letter ${letters} behind the click, the word ${word}: the next key goes where the click was`, async () => {
      const t = setUp(['ABCD', 'EFabcdefgh'])
      t.caretAt(1, 2)
      const letGo = held(t)
      await compose(t, word)
      click(t, 1, 2 + word.length)
      await wait(5)
      t.othersEdit(1, { offset: 2 + letters, length: 0, text: 'Z' })
      await wait(5)
      typeAtCaret(t, '9')
      await letGo()
      expect(t.file()[1]).toBe(`EF${word}9${'abcdefgh'.slice(0, letters)}Z${'abcdefgh'.slice(letters)}`)
    })

  for (const how of ['a word', 'keys']) for (const [first, second] of [[1, 1], [3, 1], [5, 2], [-1, 1]] as const)
    it(`${how}, a click, then two letters of another view ${first} and ${second} behind the click: the next key goes where the click was`, async () => {
      const t = setUp(['ABCD', 'EFabcdefgh'])
      t.caretAt(1, 2)
      const letGo = held(t)
      if (how === 'keys') for (const key of '123') typeAtCaret(t, key)
      else await compose(t, '123')
      await wait(5)
      click(t, 1, 7)
      await wait(5)
      let want = 'EF123ab9cdefgh'
      for (const [at, letter] of [[first, 'Y'], [second, 'Z']] as const) {
        const behind = 'abcdefgh'[2 + at]!
        t.othersEdit(1, { offset: t.file()[1]!.indexOf(behind), length: 0, text: letter })
        want = want.replace(behind, letter + behind)
        await wait(5)
      }
      typeAtCaret(t, '9')
      await letGo()
      expect(t.file()[1]).toBe(want)
    })

  it('after an Enter at the paragraph\'s start that waits too: the next key goes where the click was', async () => {
    const t = setUp(['ABCD', 'EFGH'])
    t.state.renumbers = true
    const letGo = held(t)
    t.caretAt(1, 2)
    t.send('insertParagraph')
    await wait(20)
    click(t, 0, 0)
    t.state.mountsRows = false
    t.send('insertParagraph')
    await wait(20)
    click(t, 0, 1)
    await compose(t, '1')
    click(t, 0, 3)
    await wait(20)
    const isOver = letGo()
    await vi.waitFor(() => expect(t.file()).toContain('A1BCD'))
    typeAtCaret(t, '2')
    t.state.mountsRows = true
    t.draw()
    await isOver
    await t.editor.flush()
    await t.idle()
    expect(vi.mocked(showToast).mock.calls).toEqual([])
    expect(t.file()).toEqual(['', 'A1B2CD', 'EF', 'GH'])
  })

  it('the same, the paragraph drawn in a new row without the word: a click there is moved by the word', async () => {
    const t = setUp(['ABCD', 'EFGH'])
    t.state.renumbers = true
    const letEditGo: (() => void)[] = []      // (one edit at a time)
    Object.defineProperty(t.state, 'editGate', { configurable: true, get: () => new Promise<void>((resolve) => { letEditGo.push(resolve) }) })
    t.caretAt(1, 2)
    t.send('insertParagraph')
    await wait(20)
    click(t, 0, 0)
    t.state.mountsRows = false
    t.send('insertParagraph')
    await wait(20)
    click(t, 0, 1)
    await compose(t, '1')
    while (!t.file().includes('')) {
      letEditGo.shift()?.()
      await wait(1)
    }
    t.state.mountsRows = true
    t.draw()
    click(t, Number([...t.host.querySelectorAll<HTMLElement>('[data-index]')].find((row) => row.textContent === 'ABCD')!.dataset.index), 2)
    await wait(20)
    await compose(t, '2')
    Object.defineProperty(t.state, 'editGate', { value: null, writable: true })
    for (const letGo of letEditGo) letGo()
    await t.idle()
    await t.editor.flush()
    await t.idle()
    expect(vi.mocked(showToast).mock.calls).toEqual([])
    expect(t.file()).toEqual(['', 'A1B2CD', 'EF', 'GH'])
  })

  for (const [second, clicked, taken] of [[2, 1, 'b'], [6, 5, 'f']] as const)
    it(`another view deletes the one letter between a click and the keys that wait behind it (${taken}): the next key goes before those keys`, async () => {
      const t = setUp(['ABCD', 'EFabcdefgh'])
      t.caretAt(1, 6)
      const letGo = held(t)
      await compose(t, '123')
      const at = (letter: string) => t.rootOf(1)!.textContent!.indexOf(letter)
      click(t, 1, at('abcdefgh'[second]!))
      for (const key of '45') typeAtCaret(t, key)
      await wait(5)
      click(t, 1, at('abcdefgh'[clicked]!))
      await wait(5)
      t.othersEdit(1, { offset: t.file()[1]!.indexOf(taken), length: 1, text: '' })
      await wait(5)
      typeAtCaret(t, '9')
      await letGo()
      const [before, behind] = 'abcdefgh'.split(taken) as [string, string], word = (text: string) => text.replace('d', 'd123')
      expect(t.file()[1]).toBe(`EF${word(before)}945${word(behind)}`)
    })
})

it('a caret put with no press or key after a letter typed (a braille display): the row drawn again leaves it there, and the next letter goes there', async () => {
  const t = setUp(['ABCD', 'EFGH'])
  t.caretAt(1, 1)
  typeAtCaret(t, '1')
  t.caretAt(1, 4)
  // (as the Pages view draws a page again: the caret's own node goes)
  getSelection()!.removeAllRanges()
  t.rootOf(1)!.replaceChildren(document.createTextNode('E1FGH'))
  t.editor.keepCaret()
  expect(t.caret()).toEqual({ block: 1, offset: 4 })
  typeAtCaret(t, '2')
  await t.idle()
  expect(t.file()).toEqual(['ABCD', 'E1FG2H'])
})

it('letters typed over what was just copied, the copy not answered yet: drawn at once, and the copy asked for before their edit', async () => {
  installTestClipboard()
  const t = setUp(['ABCD', 'EFGH'])
  let answer!: () => void
  t.session.selectionCopy.mockImplementation(async () => { asked.push(t.file()[1]!); await new Promise<void>((go) => { answer = go }); return COPIED })
  const asked: string[] = []
  const node = t.rootOf(1)!.firstChild as Text
  getSelection()!.setBaseAndExtent(node, 1, node, 3)
  document.dispatchEvent(new Event('selectionchange'))
  t.host.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }))
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(t.send('insertText', '1')).toBe(true)      // (the browser draws it)
  node.replaceData(1, 2, '1')
  getSelection()!.collapse(node, 2)
  t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: '1', bubbles: true }))
  expect([asked, t.rootOf(1)!.textContent]).toEqual([['EFGH'], 'E1H'])
  answer()
  await t.idle()
  expect(t.file()).toEqual(['ABCD', 'E1H'])
})

describe('letters selected behind a letter the service puts in, then a press elsewhere before it is answered', () => {
  const soon = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))
  /** The caret in EF|GH, whose text the page has not read: the letter goes by the service, and what is pressed after it waits. */
  const pressed = async (keys: string[], command: (t: ReturnType<typeof setUp>) => void) => {
    vi.mocked(showToast).mockClear()
    const t = setUp(['ABCD', 'EFGH', 'IJKL'])
    t.caretAt(1, 2)
    t.forget(1)
    installTestClipboard()
    t.session.selectionCopy.mockImplementation(async () => COPIED)
    let open!: () => void
    t.state.editGate = new Promise((resolve) => { open = resolve })
    t.send('insertText', 'x')
    for (const key of keys) t.host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, shiftKey: true, bubbles: true, cancelable: true }))
    command(t)
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(0, 1)
    window.dispatchEvent(new Event('pointerup'))
    await soon()
    open()
    t.state.editGate = null
    await t.idle()
    return t
  }
  const cut = (t: ReturnType<typeof setUp>) => t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))

  it.each([
    [['ArrowRight'], 'EFxH'], [['ArrowRight', 'ArrowRight'], 'EFx'], [['ArrowLeft'], 'EFGH'], [['ArrowLeft', 'ArrowLeft', 'ArrowRight'], 'EFGH'], [['ArrowRight', 'ArrowLeft', 'ArrowLeft'], 'EFGH'],
  ])('Shift+%j and a cut: those letters go', async (keys, text) => {
    const t = await pressed(keys, cut)
    expect(t.file()).toEqual(['ABCD', text, 'IJKL'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('selected where only the drawn lines tell (Shift+End): a command and a cut are not made, and told', async () => {
    const command = vi.fn(), t = await pressed(['End'], (one) => { cut(one); one.editor.commandInTurn(command) })
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1), 2000)
    expect([command.mock.calls.length, t.file()[1]]).toEqual([0, 'EFxGH'])
  })
  it('selected so, and a copy: not made, and told', async () => {
    const t = await pressed(['End'], (one) => one.host.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true })))
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1), 2000)
    expect(t.file()[1]).toBe('EFxGH')
  })
})
