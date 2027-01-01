// @vitest-environment jsdom
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

/*
 * Another program (Word) saved the file while nothing here was unsaved: the first call on it opens it again
 * (useNotebookDocument onOpenCopy), whatever call that is. An edit over text chosen before is not made on the new file.
 */
const service = vi.hoisted(() => ({ open: 0, stamp: 'file 0', version: 0, changed: false, edits: [] as Record<string, unknown>[], calls: [] as string[], reading: null as Promise<void> | null, opening: null as (() => void | Promise<void>) | null, fresh: true, texts: ['one', 'two', 'three'], newTexts: null as string[] | null, restarted: false, hasEdits: false }))
vi.mock('@/webview-host/notebooksApi', async (original) => {
  /** Refused on a copy the file changed under, as the service does. */
  const on = (documentId: string, call: string) => {
    service.calls.push(call)
    if (service.changed && documentId === `copy ${service.open}`) { service.changed = false; service.stamp = service.restarted ? service.stamp : `file ${service.open + 1}`; service.open++; service.version = 0; service.texts = service.newTexts ?? service.texts; throw new Error('FastDocViewSourceChanged: the file changed') }
    if (documentId !== `copy ${service.open}`) throw new Error('FastDocViewSourceChanged: not open')
  }
  return {
    ...await original<object>(),
    fastDocViewEdit: vi.fn(async (id: string, action: Record<string, unknown>) => {
      on(id, String(action.action))
      if (!['start', 'flush'].includes(String(action.action))) { service.edits.push(action); service.version++ }
      if (action.action === 'text') { const { block, offset, length, text } = action as { block: number; offset: number; length: number; text: string }; const was = service.texts[block]!; service.texts = service.texts.map((one, index) => index === block ? was.slice(0, offset) + text + was.slice(offset + length) : one) }
      if (action.action === 'split') { const { block, offset } = action as { block: number; offset: number }; service.texts = service.texts.flatMap((one, index) => index === block ? [one.slice(0, offset), one.slice(offset)] : one) }
      return { fileStamp: action.action === 'start' ? service.stamp : null, blockCount: service.texts.length, version: service.version, caretBlock: -1, hasEdits: service.hasEdits, canUndo: true, canRedo: false, recovered: false, droppedEdits: false, unformattedRuns: 0, skippedTables: 0 }
    }),
    fastDocViewEditHistory: vi.fn(async () => ({ hasEdits: service.hasEdits, canUndo: false, canRedo: false })),
    fastDocViewSaveEdits: vi.fn(async (id: string) => { on(id, 'save'); service.hasEdits = false; return { summary: { documentId: id, blockCount: service.texts.length, version: service.version } } }),
    fastDocViewSelectionCopy: vi.fn(async (id: string) => { on(id, 'selectionCopy'); return { text: `text of ${id}`, html: '<p></p>' } }),
    fastDocViewParagraphText: vi.fn(async (id: string, block: number) => { on(id, 'paragraphText'); const text = service.texts[block]; await service.reading; return text }),
  }
})
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => {
    await service.opening?.()
    const documentId = `copy ${service.open}`
    const summary = { documentId, blockCount: service.texts.length, version: service.version }
    return { documentId, summary, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(),
      noteContentChanged: (change: { version: number; kind?: string; blockCount?: number; oldLast?: number; newLast?: number }) => {
        summary.version = change.version
        if (change.kind === 'all') summary.blockCount = change.blockCount!
        else if (change.kind === 'blocks') summary.blockCount += change.newLast! - change.oldLast!
      } }
  }),
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
const showToast = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useToast', () => ({ showToast }))

import { useFastDocViewEditor } from '@/features/fast-doc-view/useFastDocViewEditor'
import { FastDocViewPlaceChanged, FastDocViewTextChanged } from '@/features/fast-doc-view/fastDocViewEditing'
import { isPutIn, paragraphNow } from '@/features/fast-doc-view/fastDocViewReopened'
import { installTestClipboard } from '@/features/fast-doc-view/testClipboard'
import { useNotebookDocument } from './useNotebookDocument'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

let stop: (() => Promise<void>) | null = null
// (what one test's editor tells late, tellKeysLost's 100 ms, is not the next one's)
afterEach(async () => { await stop?.(); stop = null; await new Promise((resolve) => setTimeout(resolve, 150)); showToast.mockClear(); Object.assign(service, { changed: false, edits: [], calls: [], opening: null, fresh: true, texts: ['one', 'two', 'three'], newTexts: null, restarted: false, hasEdits: false }) })

async function open(name: string) {
  const notebook = useNotebookDocument()
  let drawer: { redrawn: () => void } | null = null
  const blocks = [0, 1, 2].map(() => ({ kind: 'paragraph', html: '' }))
  await notebook.load({ folder: '', categoryPath: [], title: name, filePath: `${name}.docx` })
  notebook.attachDrawer({ shapeOf: (action) => ({ before: 3, last: 'endBlock' in action ? action.endBlock ?? 0 : 0 }), beforeRedraw: () => {}, redrawn: () => drawer?.redrawn(), flush: async () => {} })
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  host.innerHTML = ['one', 'two', 'three'].map((text, index) => `<div data-index="${index}"><div data-fast-doc-view-text-root><p>${text}</p></div></div>`).join('')
  document.body.append(host)
  const written: string[] = []
  const clipboard = installTestClipboard(async (text) => { written.push(text) })
  const scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({
    session: { ...notebook, filePath: 'x.docx', recoverCopy: notebook.recover, attachEditor: (attached: typeof drawer) => { drawer = attached } } as never,
    fastDocument: {
      blockAt: (index: number) => blocks[index], isBlockFresh: () => service.fresh, blockCount: ref(3),
      drawLocally: vi.fn(), redrawFromFile: vi.fn(), drawingAgainFailed: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(), onSpliced: () => () => {}, onWholeChange: () => () => {},
      readBlocks: vi.fn(async () => []), origin: {}, summary: ref(null),
    } as never,
    host: ref(host), revealIndex: () => {}, scrollToIndex: () => {},
  }))!
  stop = async () => { scope.stop(); host.remove(); await notebook.close() }
  const text = (index: number) => host.querySelector(`[data-index="${index}"] p`)!.firstChild!
  const select = (from: number, offset: number, to: number, endOffset: number) => {
    host.focus()
    getSelection()!.setBaseAndExtent(text(from), offset, text(to), endOffset)
  }
  const press = (inputType: string, data: string | null = null) => {
    const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'getTargetRanges', { value: () => [] })
    host.dispatchEvent(event)
  }
  const keyDown = (key: string, repeat = false, more: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, repeat, ...more, bubbles: true, cancelable: true })
    host.dispatchEvent(event)
    return !event.defaultPrevented
  }
  await notebook.settled()
  service.edits.length = 0
  return { notebook, editor, host, select, press, keyDown, written, clipboard }
}

/** The file saved by another program from here on. */
const savedOutside = () => { service.changed = true }
const told = async () => {
  await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 5000)
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(showToast).toHaveBeenCalledTimes(1)
}

describe('the file opened again with paragraphs more or fewer: what is put in goes to its paragraph where that is now', () => {
  const letter = (block: number, offset: number, text: string) => ({ action: 'text', block, offset, length: 0, text }) as const
  /** The view of the caret's paragraph `block`, as the editor answers: what it was told once the file was open. */
  const standsIn = (t: Awaited<ReturnType<typeof open>>, block: number, typed: string, inFile: string, before: string | null, after: string | null) => {
    const told: unknown[] = []
    t.notebook.attachDrawer({ shapeOf: (action) => ({ before: service.texts.length, last: 'block' in action ? action.block : block }), beforeRedraw: () => {}, redrawn: () => {}, flush: async () => {},
      opensAgain: (opened) => { void opened.then((now) => told.push([...now].map(([block, { now }]) => [block, now]))); return { asked: [{ block, typed, inFile, before, after, count: 3 }], count: 3 } } })
    return told
  }
  it.each([
    ['one put in above', ['new', 'one', 'two', 'three'], { block: 2, text: 'two' }, ['new', 'one', 'twxyo', 'three']], ['one gone above', ['two', 'three'], { block: 0, text: 'two' }, ['twxyo', 'three']],
    ['its own words changed', ['one', 'my two', 'three'], { block: 1, text: 'my two' }, ['one', 'my twxyo', 'three']], ['one below', ['one', 'two', 'three', 'four'], { block: 1, text: 'two' }, ['one', 'twxyo', 'three', 'four']],
  ])('the caret\'s, %s: two letters on their way go in there, in order', async (name, now, place, file) => {
    const t = await open(`again ${name}`)
    const told = standsIn(t, 1, 'twxyo', 'two', 'one', 'three')
    service.newTexts = now
    savedOutside()
    await Promise.all([t.notebook.edit(letter(1, 2, 'x'), { text: 'twxo' }), t.notebook.edit(letter(1, 3, 'y'), { text: 'twxyo' })])
    expect(service.texts).toEqual(file)
    expect(told).toEqual([[[1, place]]])
  })
  it('the caret\'s, gone: none of the letters is made, and that is told', async () => {
    const t = await open('again gone')
    const told = standsIn(t, 1, 'twxyo', 'two', 'one', 'three')
    service.newTexts = ['one', 'three']
    savedOutside()
    const made = await Promise.allSettled([t.notebook.edit(letter(1, 2, 'x'), { text: 'twxo' }), t.notebook.edit(letter(1, 3, 'y'), { text: 'twxyo' })])
    expect(made.map((one) => one.status === 'rejected' && one.reason.constructor.name)).toEqual(['FastDocViewPlaceChanged', 'NotebookTypingSkipped'])
    expect([service.texts, told]).toEqual([['one', 'three'], [[[1, null]]]])
  })
  it.each([
    ['a paragraph above', ['new', 'one', 'two', 'three'], ['new', 'one', 't', 'wxyo', 'three']], ['one gone above', ['two', 'three'], ['t', 'wxyo', 'three']], ['saved again', ['one', 'two', 'three'], ['one', 't', 'wxyo', 'three']],
    ['its own words changed', ['one', 'my two', 'three'], ['one', 'my t', 'wxyo', 'three']],
  ])('an Enter in the caret\'s and two letters behind it, %s: all in there, in order', async (name, now, file) => {
    const t = await open(`again Enter ${name}`)
    standsIn(t, 1, 'two', 'two', 'one', 'three')
    service.newTexts = now
    savedOutside()
    t.notebook.drawLocally(1, 1, 2, [[1, 't'], [2, 'wo']])
    await Promise.all([t.notebook.edit({ action: 'split', block: 1, offset: 1 }, {}), t.notebook.edit(letter(2, 1, 'x'), { text: 'wxo' }), t.notebook.edit(letter(2, 2, 'y'), { text: 'wxyo' })])
    expect(service.texts).toEqual(file)
  })
  it('an Enter the service makes, and lines pasted at the caret, take nothing: they go where the paragraph is now; over letters selected they are not made', async () => {
    const lines = (endOffset: number) => ({ action: 'replace', block: 1, offset: 1, endBlock: 1, endOffset, lines: ['', ''] as ['', ''] }) as const
    for (const isOver of [false, true]) {
      const t = await open(`again lines ${isOver}`)
      expect(await t.notebook.paragraphText(1)).toBe('two')
      service.newTexts = ['new', 'one', 'two', 'three']
      savedOutside()
      const opens = t.notebook.opens()
      // (as the editor gives it: not for text of another file)
      const made = t.notebook.edit(lines(isOver ? 2 : 1), undefined, undefined, () => !isPutIn(lines(isOver ? 2 : 1)) && t.notebook.opens() !== opens ? null : lines(isOver ? 2 : 1))
      if (isOver) await expect(made).rejects.toThrow(FastDocViewTextChanged)
      else await made
      expect(service.edits).toEqual(isOver ? [] : [{ ...lines(1), block: 2, endBlock: 2 }])
      await stop!()
      stop = null
      Object.assign(service, { changed: false, texts: ['one', 'two', 'three'], newTexts: null, edits: [] })
    }
  })
  it('an Enter in a paragraph above the caret\'s, a letter in the caret\'s: there, not in the paragraph before it', async () => {
    const t = await open('again Enter above')
    standsIn(t, 2, 'three', 'three', 'two', null)
    service.newTexts = ['new', 'one', 'two', 'three']
    savedOutside()
    t.notebook.drawLocally(0, 1, 2, [[0, 'o'], [1, 'ne']])
    await Promise.all([t.notebook.edit({ action: 'split', block: 0, offset: 1 }, {}), t.notebook.edit(letter(3, 1, 'x'), { text: 'txhree' })])
    expect(service.texts).toEqual(['new', 'o', 'ne', 'two', 'txhree'])
  })
  it('the same, the Enter another window\'s', async () => {
    const t = await open('again Enter elsewhere')
    standsIn(t, 2, 'three', 'three', 'two', null)
    const other = useNotebookDocument()
    await other.load({ folder: '', categoryPath: [], title: 'again Enter elsewhere', filePath: 'again Enter elsewhere.docx' })
    service.newTexts = ['new', 'one', 'two', 'three']
    savedOutside()
    other.drawLocally(0, 1, 2, [[0, 'o'], [1, 'ne']])
    await Promise.all([other.edit({ action: 'split', block: 0, offset: 1 }, {}), t.notebook.edit(letter(2, 1, 'x'), { text: 'txhree' })])
    expect(service.texts).toEqual(['new', 'o', 'ne', 'two', 'txhree'])
  })
  /** The view stands in the paragraph 'three' (or as given), 'new' is put in on top by another program; `other`: another window of the document. */
  const newOnTop = async (name: string, stand: [number, string, string, string | null, string | null] = [2, 'three', 'three', 'two', null]) => {
    const t = await open(name), other = useNotebookDocument()
    standsIn(t, ...stand)
    await other.load({ folder: '', categoryPath: [], title: name, filePath: `${name}.docx` })
    service.newTexts = ['new', 'one', 'two', 'three']
    savedOutside()
    return { t, other }
  }
  const ENTER = { action: 'split', block: 0, offset: 1 } as const, HALVES: [number, string][] = [[0, 'o'], [1, 'ne']]
  /** Each letter in the paragraph it was typed in, or in none and refused. */
  const eachInItsOwn = async (edits: Promise<unknown>[], right: string[]) => {
    const made = await Promise.allSettled(edits)
    expect(made.map((one) => one.status)).toEqual(edits.map(() => 'fulfilled'))
    expect(service.texts).toEqual(right)
  }
  it('a letter beside the caret\'s paragraph, its number after another window\'s Enter the one the caret\'s had: in its own', async () => {
    const { t, other } = await newOnTop('again number elsewhere')
    other.drawLocally(0, 1, 2, HALVES)
    await eachInItsOwn([other.edit(ENTER, {}), t.notebook.edit(letter(1, 1, 'x'), { text: 'txwo' }, undefined, () => letter(2, 1, 'x'))], ['new', 'o', 'ne', 'txwo', 'three'])
  })
  it('the same behind an own Enter, a letter in the caret\'s before it', async () => {
    const { t } = await newOnTop('again number own')
    const z = t.notebook.edit(letter(2, 5, 'z'), { text: 'threez' })
    t.notebook.drawLocally(0, 1, 2, HALVES)
    await eachInItsOwn([z, t.notebook.edit(ENTER, {}), t.notebook.edit(letter(2, 1, 'x'), { text: 'txwo' })], ['new', 'o', 'ne', 'txwo', 'threez'])
  })
  it('two letters in the second half of an own Enter, whose number the caret\'s paragraph had: there', async () => {
    const { t } = await newOnTop('again number halves', [1, 'two', 'two', 'one', 'three'])
    const z = t.notebook.edit(letter(1, 3, 'z'), { text: 'twoz' })
    t.notebook.drawLocally(0, 1, 2, HALVES)
    await eachInItsOwn([z, t.notebook.edit(ENTER, {}), t.notebook.edit(letter(1, 1, 'x'), { text: 'nxe' }), t.notebook.edit(letter(1, 2, 'y'), { text: 'nxye' })], ['new', 'o', 'nxye', 'twoz', 'three'])
  })
  it('two windows type in the same paragraph as the file is opened again: the letters of both', async () => {
    const { t, other } = await newOnTop('again both')
    await eachInItsOwn([other.edit(letter(2, 0, 'A'), { text: 'Athree' }), t.notebook.edit(letter(2, 5, 'x'), { text: 'threex' }, undefined, () => letter(2, 6, 'x'))], ['new', 'one', 'two', 'Athreex'])
  })
  it('the same, theirs between two of ours', async () => {
    const { t, other } = await newOnTop('again between')
    await eachInItsOwn([t.notebook.edit(letter(2, 5, 'x'), { text: 'threex' }), other.edit(letter(2, 0, 'A'), { text: 'Athree' }), t.notebook.edit(letter(2, 6, 'y'), { text: 'threexy' }, undefined, () => letter(2, 7, 'y'))], ['new', 'one', 'two', 'Athreexy'])
  })
  it('two equal paragraphs side by side, one gone above and one put in below: not the other twin', async () => {
    const t = await open('again twins')
    service.texts = ['one', 'same', 'same', 'three']
    for (const block of [0, 1, 2, 3]) await t.notebook.paragraphText(block)
    service.newTexts = ['same', 'same', 'three', 'last']
    savedOutside()
    await t.notebook.edit(letter(1, 4, 'x')).catch(() => {})
    expect([['same', 'same', 'three', 'last'], ['samex', 'same', 'three', 'last']]).toContainEqual(service.texts)
  })
  it('equal paragraphs side by side: by what is the same from the start, and to the end, as far as it was drawn', async () => {
    const at = async (was: string[], block: number, now: string[], drawnFrom = 0, drawnTo = was.length) => (await paragraphNow({ block, typed: was[block]!, inFile: was[block]!, before: was[block - 1] ?? null, after: was[block + 1] ?? null,
      drawn: new Map(was.slice(drawnFrom, drawnTo).map((text, i) => [i + drawnFrom, [text, text]])), count: was.length }, now.length, async (block) => now[block]))?.block ?? null
    const was = ['one', 'same', 'same', 'same', 'two']
    for (const block of [1, 2, 3]) {
      expect(await at(was, block, ['new', ...was])).toBe(block + 1)
      expect(await at(was, block, was.slice(1))).toBe(block - 1)
      expect(await at(was, block, [...was, 'new'])).toBe(block)
      expect(await at(was, block, was)).toBe(block)
      expect(await at(was, block, ['new', ...was.slice(0, -1)])).toBeNull()      // (moved by one, the count the same)
      expect(await at(was, block, [...was.slice(1), 'last'])).toBeNull()
      expect(await at(was, block, ['new', ...was], 1, 4)).toBeNull()      // (only they were drawn)
      expect(await at(was, block, ['new', ...was], 1, 5)).toBe(block + 1)
    }
    // one more among them: those before it stay (_commonPrefix goes first)
    expect(await at(was, 2, ['one', 'same', 'same', 'same', 'same', 'two'])).toBe(2)
    expect(await at(['', '', 'x', '', ''], 4, ['new', '', '', 'x', '', ''])).toBe(5)
  })
  it('equal paragraphs, and only the text beside them known to the owner: not made', async () => {
    const t = await open('again three alike')
    service.texts = ['same', 'same', 'same']
    for (const block of [0, 1, 2]) await t.notebook.paragraphText(block)
    service.newTexts = ['new', 'same', 'same']
    savedOutside()
    await expect(t.notebook.edit(letter(1, 4, 'x'))).rejects.toThrow(FastDocViewPlaceChanged)
    expect(service.texts).toEqual(['new', 'same', 'same'])
  })
  /** The service ended with the edit out, and was started again: its journal brings the unsaved edits back, `texts` with them. */
  const startedAnew = (texts: string[]) => { service.hasEdits = service.restarted = true; service.newTexts = texts; savedOutside() }
  it.each([['had it already', 'twxo'], ['had not', 'two']])('the service ended before its answer to a letter, which it %s: the letter is there once, and the next one behind it', async (_, then) => {
    const t = await open(`anew ${then}`)
    standsIn(t, 1, 'twxyo', 'two', 'one', 'three')
    startedAnew(['one', then, 'three'])
    await Promise.all([t.notebook.edit(letter(1, 2, 'x'), { text: 'twxo' }), t.notebook.edit(letter(1, 3, 'y'), { text: 'twxyo' })])
    expect(service.texts).toEqual(['one', 'twxyo', 'three'])
  })
  it.each([['had made it', ['one', 't', 'wo', 'three']], ['had not', ['one', 'two', 'three']]])('the service ended before its answer to an Enter, which it %s: it is made once, and the letter goes behind it', async (_, then) => {
    const t = await open(`anew Enter ${then.length}`)
    standsIn(t, 1, 'two', 'two', 'one', 'three')
    startedAnew(then)
    t.notebook.drawLocally(1, 1, 2, [[1, 't'], [2, 'wo']])
    await Promise.all([t.notebook.edit({ action: 'split', block: 1, offset: 1 }, {}), t.notebook.edit(letter(2, 1, 'x'), { text: 'wxo' })])
    expect(service.texts).toEqual(['one', 't', 'wxo', 'three'])
  })
  it('the same in another paragraph than the caret\'s, and for an Enter', async () => {
    const t = await open('anew elsewhere')
    startedAnew(['oxne', 'two', 'three'])
    await t.notebook.edit(letter(0, 1, 'x'), { text: 'oxne' })
    expect(service.texts).toEqual(['oxne', 'two', 'three'])
    startedAnew(['o', 'xne', 'two', 'three'])
    t.notebook.drawLocally(0, 1, 2, [[0, 'o'], [1, 'xne']])
    await t.notebook.edit({ action: 'split', block: 0, offset: 1 }, {})
    expect(service.texts).toEqual(['o', 'xne', 'two', 'three'])
    expect(service.edits).toEqual([])
  })
  it('a paragraph that reads neither as before the letter nor as with it, a note: whether it is there is not known, it is not made again and told', async () => {
    const t = await open('anew unsure')
    standsIn(t, 1, 'twxo', 'two', 'one', 'three')
    startedAnew(['one', 'twxxo', 'three'])
    await expect(t.notebook.edit(letter(1, 2, 'x'), { text: 'twxo' })).rejects.toThrow(FastDocViewPlaceChanged)
    await t.notebook.paragraphText(2)
    startedAnew(['one', 'twxxo', 'three'])
    await expect(t.notebook.edit({ action: 'insertNote', block: 2, offset: 1 })).rejects.toThrow(FastDocViewPlaceChanged)
    expect(service.edits).toEqual([])
  })
  it('another program wrote the same letter there: ours is one more', async () => {
    const t = await open('again same letter')
    standsIn(t, 1, 'twxo', 'two', 'one', 'three')
    service.hasEdits = true
    service.newTexts = ['one', 'twxo', 'three']
    savedOutside()
    await t.notebook.edit(letter(1, 2, 'x'), { text: 'twxo' })
    expect(service.texts).toEqual(['one', 'twxxo', 'three'])
  })
  it('two letters at two places of a paragraph whose words another program changed: each at its own', async () => {
    const t = await open('again two places')
    standsIn(t, 1, 'tQwoR', 'two', 'one', 'three')
    service.newTexts = ['one', 'tw NEW o', 'three']
    savedOutside()
    await Promise.all([t.notebook.edit(letter(1, 1, 'Q'), { text: 'tQwo' }), t.notebook.edit(letter(1, 4, 'R'), { text: 'tQwoR' })])
    expect(service.texts).toEqual(['one', 'tQw NEW oR', 'three'])
  })
  it('another paragraph than the caret\'s: by its text, at one of the two numbers it can have', async () => {
    const t = await open('again another')
    await t.notebook.paragraphText(0)
    service.newTexts = ['new', 'one', 'two', 'three']
    savedOutside()
    await t.notebook.edit(letter(0, 1, 'x'))
    expect(service.texts).toEqual(['new', 'oxne', 'two', 'three'])
  })
  it('the unsaved edits given up: the views are asked and told there too', async () => {
    const t = await open('again given up')
    const told = standsIn(t, 1, 'two', 'two', 'one', 'three')
    service.texts = ['new', 'one', 'two', 'three']
    await t.notebook.revertToFile()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(told).toEqual([[[1, { block: 2, text: 'two' }]]])
  })
})

describe('the file saved by another program, and an edit over text chosen before', () => {
  it('a cut whose own read opens it again: nothing copied or deleted, told', async () => {
    const t = await open('read')
    t.select(0, 1, 1, 2)
    savedOutside()
    t.editor.cutSelection()
    await told()
    expect(service.calls).toContain('selectionCopy')
    expect([t.written, service.edits]).toEqual([[], []])
  })
  it('a cut, the file saved between the clipboard and the delete: not deleted, told', async () => {
    const t = await open('write')
    t.select(0, 1, 1, 2)
    t.clipboard.writeText.mockImplementationOnce(async () => savedOutside())
    t.editor.cutSelection()
    await told()
    expect(service.edits).toEqual([])
  })
  it('what is typed while a cut drawn in the page writes the clipboard is made after its delete; refused, neither is made', async () => {
    for (const isRefused of [false, true]) {
      const t = await open(`typed meanwhile ${isRefused}`), cut = { action: 'replace', block: 0, offset: 1, endBlock: 1, endOffset: 2, lines: [''], ofSelection: true } satisfies FastDocViewEditAction
      let end!: () => void
      const written = new Promise<void>((go, refuse) => { end = isRefused ? () => refuse(new Error('no clipboard')) : go })
      let copied = ''
      const made = t.notebook.edit(cut, {}, undefined, undefined, async (action, read) => { copied = (await read(0, 1, 1, 2)).text; await written })
      const typed = t.notebook.edit({ action: 'text', block: 0, offset: 1, length: 0, text: 'x' }, { text: 'oxo' })
      const both = Promise.allSettled([made, typed])
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect([copied.startsWith('text of'), service.edits]).toEqual([true, []])
      end()
      expect((await both).map((one) => one.status)).toEqual(isRefused ? ['rejected', 'rejected'] : ['fulfilled', 'fulfilled'])
      expect(service.edits.map((one) => one.action)).toEqual(isRefused ? [] : ['replace', 'text'])
      await stop?.()
      stop = null
    }
  })
  it('a cut after the file was opened again deletes what is selected now', async () => {
    const t = await open('after')
    savedOutside()
    await t.notebook.selectionCopy(0, 0, 0, 1)
    t.select(0, 1, 1, 2)
    t.editor.cutSelection()
    await vi.waitFor(() => expect(service.edits.length).toBe(1), 3000)
    expect(service.edits[0]).toMatchObject({ action: 'replace', block: 0, offset: 1, endBlock: 1, endOffset: 2 })
  })
  const acts: Record<string, (t: Awaited<ReturnType<typeof open>>) => void> = {
    'Delete': (t) => t.press('deleteContentForward'),
    'typing over it': (t) => t.press('insertText', 'x'),
    'a paste over it': (t) => t.editor.pasteText('x'),
    'bold': (t) => t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true }),
  }
  for (const [name, act] of Object.entries(acts)) it(`${name}: not made, told`, async () => {
    const t = await open(name)
    t.select(0, 1, 1, 2)
    savedOutside()
    act(t)
    await told()
    expect(service.edits).toEqual([])
  })
  const atCaret = {
    'a letter': { action: 'text', block: 1, offset: 1, length: 0, text: 'x' },
    'Enter': { action: 'split', block: 1, offset: 1 },
    'a table': { action: 'insertTable', block: 1, offset: 1, rows: 2, columns: 2 },
    'a note': { action: 'insertNote', block: 1, offset: 1 },
  } as const
  for (const [name, action] of Object.entries(atCaret)) {
    it(`${name} at a caret goes in where the paragraph reads the same`, async () => {
      const t = await open(`${name} same`)
      await t.notebook.paragraphText(1)
      savedOutside()
      service.newTexts = ['another first', 'two', 'three']
      await t.notebook.edit(action)
      expect(service.edits).toEqual([action])
    })
    it(`${name} at a caret: made in its paragraph moved by one put in above; not made where it is not known`, async () => {
      for (const [texts, isMade] of [[['a new first', 'one', 'two', 'three'], true], [['two'], false], [['new', 'one', 'two', 'three', 'four'], false], [['two', 'two', 'two', 'three'], false]] as const) {
        const t = await open(`${name} moved ${texts.join()}`)
        await t.notebook.paragraphText(1)
        savedOutside()
        service.newTexts = [...texts]
        if (isMade) await t.notebook.edit(action)
        else await expect(t.notebook.edit(action)).rejects.toThrow(FastDocViewTextChanged)
        expect(service.edits).toEqual(isMade ? [{ ...action, block: 2 }] : [])
        await stop!()
        Object.assign(service, { texts: ['one', 'two', 'three'], newTexts: null, edits: [] })
      }
      stop = null
    })
    it(`${name} at a caret in a paragraph whose text was not known: not made`, async () => {
      const t = await open(`${name} unknown`)
      savedOutside()
      await expect(t.notebook.edit(action)).rejects.toThrow(FastDocViewTextChanged)
      expect(service.edits).toEqual([])
    })
  }
  it('at a caret whose text was not known: made where the service was started again and the file is the same', async () => {
    for (const [name, action] of Object.entries(atCaret)) {
      const t = await open(`${name} restarted`)
      savedOutside()
      service.restarted = true
      await t.notebook.edit(action)
      expect(service.edits).toEqual([action])
      await stop!()
      Object.assign(service, { restarted: false, texts: ['one', 'two', 'three'] })
    }
    stop = null
  })
  it('in an empty paragraph: made only where the paragraphs beside it, as far as they are known, read the same', async () => {
    for (const [texts, isMade] of [[['one', '', 'three'], true], [['other', '', 'three'], false], [['one', '', 'other'], false]] as const) {
      for (const drawn of [false, true]) {
        const t = await open(`empty ${texts.join()} ${drawn}`)
        service.texts = ['one', '', 'three']
        for (const block of [0, 1, 2]) await t.notebook.paragraphText(block)
        savedOutside()
        service.newTexts = [...texts]
        const made = t.notebook.edit({ action: 'text', block: 1, offset: 0, length: 0, text: 'x' }, drawn ? { text: 'x' } : undefined)
        if (isMade) await made
        else await expect(made).rejects.toThrow(FastDocViewTextChanged)
        expect(service.edits.length).toBe(isMade ? 1 : 0)
        await stop!()
        Object.assign(service, { texts: ['one', 'two', 'three'], newTexts: null, edits: [] })
      }
    }
    stop = null
  })
  const letters = (t: Awaited<ReturnType<typeof open>>) => [
    t.notebook.edit({ action: 'text', block: 0, offset: 1, length: 0, text: 'x' }, { text: 'oxne' }),
    t.notebook.edit({ action: 'text', block: 0, offset: 2, length: 0, text: 'y' }, { text: 'oxyne' }),
  ]
  it('letters drawn and waiting go in one after the other where the paragraph reads the same', async () => {
    const t = await open('letters')
    savedOutside()
    await Promise.all(letters(t))
    expect(service.texts[0]).toBe('oxyne')
  })
  it('letters drawn and waiting: in their paragraph moved by one put in above', async () => {
    const t = await open('letters moved')
    savedOutside()
    service.newTexts = ['new', 'one', 'two', 'three']
    await Promise.all(letters(t))
    expect(service.texts).toEqual(['new', 'oxyne', 'two', 'three'])
  })
  it('letters drawn and waiting: none goes in another paragraph', async () => {
    const t = await open('letters gone')
    savedOutside()
    service.newTexts = ['new', 'two', 'three']
    expect((await Promise.allSettled(letters(t))).map((one) => one.status)).toEqual(['rejected', 'rejected'])
    expect(service.edits).toEqual([])
  })
  it('an Enter drawn here: made in its paragraph, there or moved; not made in another one', async () => {
    for (const [texts, block] of [[['new', 'one', 'two', 'three'], 1], [null, 0], [['new', 'two', 'three'], null]] as const) {
      const t = await open(`Enter drawn ${block}`)
      savedOutside()
      service.newTexts = texts && [...texts]
      t.notebook.drawLocally(0, 1, 2, [[0, 'o'], [1, 'ne']])
      const made = t.notebook.edit({ action: 'split', block: 0, offset: 1 }, {})
      if (block === null) await expect(made).rejects.toThrow(FastDocViewTextChanged)
      else await made
      expect(service.edits).toEqual(block === null ? [] : [{ action: 'split', block, offset: 1 }])
      await stop!()
      stop = null
      Object.assign(service, { texts: ['one', 'two', 'three'], newTexts: null, edits: [] })
    }
  })
  it('an Enter and a join drawn here: the texts beside them stay known under their new numbers, the rest is asked again', async () => {
    Object.assign(service, { texts: ['one', 'two', 'three', 'four', 'five'] })
    const t = await open('texts beside')
    for (const block of [0, 1, 2, 3, 4]) await t.notebook.paragraphText(block)
    const known = (count: number) => Array.from({ length: count }, (_, block) => t.notebook.knownText(block))
    t.notebook.drawLocally(2, 1, 2, [[2, 'th'], [3, 'ree']])
    expect(known(6)).toEqual([undefined, 'two', 'th', 'ree', 'four', undefined])
    t.notebook.drawLocally(1, 2, 1, [[1, 'twoth']])
    expect(known(5)).toEqual([undefined, 'twoth', 'ree', undefined, undefined])
  })
  it('a paragraph read ahead slowly, an Enter or a join drawn meanwhile: the answer, by the old numbers, is not taken for the text there now', async () => {
    for (const [first, removed, texts, action] of [
      [1, 1, [[1, ''], [2, 'two']], { action: 'split', block: 1, offset: 0 }],      // the caret at the start of "two": an Enter there, then a Backspace joins the empty one
      [0, 2, [[0, 'onetwo']], { action: 'join', block: 0 }],
    ] as [number, number, [number, string][], Parameters<ReturnType<typeof useNotebookDocument>['edit']>[0]][]) {
      const t = await open(`slow ${action.action}`)
      let answer = () => {}
      service.reading = new Promise((resolve) => { answer = resolve })
      const asked = [0, 1, 2].map((block) => t.notebook.paragraphText(block))
      await new Promise((resolve) => setTimeout(resolve, 20))      // the first is at the service, the others wait their turn
      t.notebook.drawLocally(first, removed, texts.length, texts)
      const made = t.notebook.edit(action, {}).catch(() => {})      // (this service does not take the paragraphs apart)
      const now = [0, 1, 2, 3].map((block) => t.notebook.knownText(block))
      service.reading = null
      answer()
      await Promise.all(asked)
      const then = [0, 1, 2, 3].map((block) => t.notebook.knownText(block))
      expect(now.filter((text) => text !== undefined)).toEqual(texts.map(([, text]) => text))
      expect(then).toEqual(now)
      await made
      await stop!()
    }
  })
  it('a letter typed before another call opened the file again', async () => {
    const t = await open('another call')
    await t.notebook.paragraphText(1)
    savedOutside()
    service.newTexts = ['new', 'one', 'two', 'three']
    const read = t.notebook.selectionCopy(0, 0, 0, 1)
    await t.notebook.edit(atCaret['a letter'])
    await read
    expect(service.texts).toEqual(['new', 'one', 'txwo', 'three'])
  })

  const deletes: Record<string, (t: Awaited<ReturnType<typeof open>>) => void> = {
    'Delete': (t) => t.press('deleteContentForward'),
    'Backspace': (t) => t.press('deleteContentBackward'),
    'a cut': (t) => t.editor.cutSelection(),
    'a word of another spelling': (t) => t.editor.replaceText(0, 0, 2, 'x'),
  }
  for (const [name, act] of Object.entries(deletes)) {
    it(`${name} pressed while the file is being opened again: not made, told once`, async () => {
      const t = await open(`${name} opening`)
      savedOutside()
      let release!: () => void
      const isOpening = new Promise<void>((begun) => { service.opening = () => { begun(); return new Promise<void>((go) => { release = go }) } })
      const read = t.notebook.selectionCopy(0, 0, 0, 1)
      await isOpening
      t.select(0, 1, 1, 2)
      act(t)
      release()
      await read
      await told()
      expect(service.edits).toEqual([])
    })
    it(`${name} over rows still drawn from the old file: not made, told once; made once they are read`, async () => {
      const t = await open(`${name} old rows`)
      savedOutside()
      service.fresh = false
      await t.notebook.selectionCopy(0, 0, 0, 1)
      t.select(0, 1, 1, 2)
      act(t)
      await told()
      expect(service.edits).toEqual([])
      service.fresh = true
      t.keyDown('Delete')
      t.select(0, 1, 1, 2)
      act(t)
      await vi.waitFor(() => expect(service.edits.length).toBe(1), 3000)
    })
  }
  it('an open that failed midway counts too', async () => {
    const t = await open('failed')
    savedOutside()
    service.opening = () => { throw new Error('busy') }
    await t.notebook.selectionCopy(0, 0, 0, 1).catch(() => {})
    expect(t.notebook.opens()).toBe(1)
  })
  it('a held Backspace stops at the refusal until a key is pressed anew', async () => {
    const t = await open('held')
    t.select(0, 1, 1, 2)
    savedOutside()
    t.keyDown('Backspace')
    t.press('deleteContentBackward')
    t.keyDown('Backspace', true)
    t.press('deleteContentBackward')      // waits behind the first
    await told()
    expect(t.keyDown('Backspace', true)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(service.edits).toEqual([])
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(t.keyDown('Backspace')).toBe(true)
  })
  it('a letter that waited behind the refused key: not typed, told as one action', async () => {
    const t = await open('waited')
    t.select(0, 1, 1, 2)
    savedOutside()
    t.keyDown('Delete')
    t.press('deleteContentForward')
    t.keyDown('x')
    t.press('insertText', 'x')
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2), 3000)
    expect(service.edits).toEqual([])
    expect(showToast.mock.calls[1]![0]).not.toMatch(/[|{0-9]/)
  })
  const late: Record<string, (t: Awaited<ReturnType<typeof open>>) => () => void> = {
    'a format': (t) => { const target = t.editor.captureFormatTarget(); return () => t.editor.applyRunFormat(target, { bold: true }) },
    'a style deleted': (t) => { const target = t.editor.captureFormatTarget(); return () => t.editor.changeOwnStyle(target, 'Own', null) },
    'a selection put back': (t) => { t.editor.selectAll(); const kept = t.editor.selectionOrCaret()!; return () => { kept.selected!.start = { block: 0, offset: 1 }; t.editor.selectionTo(kept); setTimeout(() => t.press('deleteContentForward'), 20) } },
  }
  for (const [name, capture] of Object.entries(late)) it(`${name}, chosen before the file was opened again: not made, told`, async () => {
    const t = await open(name)
    t.select(0, 1, 1, 2)
    const act = capture(t)
    savedOutside()
    await t.notebook.selectionCopy(0, 0, 0, 1)
    act()
    await told()
    expect(service.edits).toEqual([])
  })
  it('a selection to the document\'s end is refused once: the caret alone stays, and what is selected anew is deleted', async () => {
    const t = await open('to the end')
    t.select(0, 1, 0, 1)
    t.keyDown('End', false, { ctrlKey: true, shiftKey: true })
    expect(getSelection()!.isCollapsed).toBe(false)
    savedOutside()
    t.keyDown('Delete')
    t.press('deleteContentForward')
    await told()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(getSelection()!.isCollapsed).toBe(true)
    expect(service.edits).toEqual([])
    t.select(0, 1, 1, 2)
    t.keyDown('Delete')
    t.press('deleteContentForward')
    await vi.waitFor(() => expect(service.edits.length).toBe(1), 3000)
    expect(showToast).toHaveBeenCalledTimes(1)
  })
  it('a paste from the ribbon behind a refused key: not made, and it ends', async () => {
    const t = await open('ribbon')
    t.select(0, 1, 1, 2)
    savedOutside()
    t.press('deleteContentForward')
    expect(await t.editor.pasteContent(['y'])).toBe(null)
    expect(service.edits).toEqual([])
  })
  it('a menu paste over a selection, waiting behind a refused key: not made', async () => {
    const t = await open('menu')
    t.select(0, 1, 1, 2)
    savedOutside()
    t.keyDown('Delete')
    t.press('deleteContentForward')
    t.press('insertText', 'x')
    t.editor.pasteText('y')
    // why the first was not made, and one count of the two behind it (keydown and beforeinput are one key)
    await vi.waitFor(() => expect(showToast.mock.calls.length).toBeGreaterThan(1), 5000)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(showToast.mock.calls.map(([message]) => message)).toEqual([expect.stringMatching(/^[^0-9]+$/), expect.stringMatching(/2/)])
    expect(service.edits).toEqual([])
  })
  it('matches found before: not replaced', async () => {
    const t = await open('matches')
    const opens = t.notebook.opens()
    savedOutside()
    await t.notebook.selectionCopy(0, 0, 0, 1)
    const action = { action: 'replaceEach' as const, block: 0, endBlock: 0, places: [0, 0, 0, 1], replacements: ['x'] }
    await expect(t.editor.replaceMatches(action, opens)).rejects.toThrow()
    expect(service.edits).toEqual([])
    await t.editor.replaceMatches(action, t.notebook.opens())
    expect(service.edits.length).toBe(1)
  })
})
