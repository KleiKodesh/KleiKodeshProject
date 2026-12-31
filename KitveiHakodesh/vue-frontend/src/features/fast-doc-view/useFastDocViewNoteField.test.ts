// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useToast', () => ({ showToast }))

import { domPosition, domText } from '@/features/notebooks/notebookDomText'
import { COPY_ID_TYPE } from './fastDocViewClipboardWriting'
import type { FastDocViewNoteEdit, FastDocViewSelectionCopy } from '@/webview-host/notebooksApi'
import { THING } from '@/features/notebooks/notebookDomText'
import { placeAfterChange } from './fastDocViewNoteText'
import { RefusedEdit } from './fastDocViewEditing'
import { COPIED, installTestClipboard } from './testClipboard'
import { useFastDocViewNoteField, type NoteContent, type NoteRange } from './useFastDocViewNoteField'

const FIELD = '\uFFFC'
// as the service draws a note for editing (FastDocView.Tests DocxNoteFieldsTest)
const page = '<span class="field-object"><span class="field-page-placeholder" title="PAGE" data-field="PAGE">#</span></span>'
const reference = '<span class="field-object"><a class="link" href="#Mark">zero</a></span>'
const link = '<a class="link" href="http://a.example/" rel="noopener noreferrer" target="_blank">cdef</a><a class="link" href="http://a.example/" rel="noopener noreferrer" target="_blank"></a>'
const mark = '<span class="note-mark">1</span>'

let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null; document.body.innerHTML = ''; showToast.mockClear(); vi.useRealTimers() })

/** A note of `paragraphs` ([drawn HTML, the service's text]) in its field. */
function open(...paragraphs: [string, string | null][]) {
  const element = document.createElement('div')
  element.contentEditable = 'true'
  element.tabIndex = 0
  document.body.append(element)
  const content: NoteContent = { html: paragraphs.map(([html]) => `<p dir="ltr">${html}</p>`).join(''), paragraphs: paragraphs.map(([, text]) => text) }
  const sent: FastDocViewNoteEdit[][] = []
  const copied = vi.fn(async (_range: NoteRange, _shownFields: string[][]): Promise<FastDocViewSelectionCopy> => COPIED)
  scope = effectScope()
  const model = scope.run(() => useFastDocViewNoteField({
    field: ref(element), content, prepareHtml: (html) => html,
    send: async (edits) => { sent.push(edits); return true },
    copy: copied, undo: async () => null, read: async () => content, gone: () => {}, changed: () => {},
  }))!
  model.draw()
  const paragraph = (index: number) => element.children[index] as HTMLElement
  const select = (from: number, offset: number, to = from, endOffset = offset) => {
    element.focus()
    const start = domPosition(paragraph(from), offset)!, end = domPosition(paragraph(to), endOffset) ?? { node: paragraph(to), offset: paragraph(to).childNodes.length }
    getSelection()!.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
  }
  /** A key's beforeinput where the selection is; true: the browser draws it. */
  const press = (inputType: string, data: string | null = null, target?: Partial<StaticRange>) => {
    const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
    const range = getSelection()!.getRangeAt(0)
    Object.defineProperty(event, 'getTargetRanges', { value: () => [target ?? range] })
    element.dispatchEvent(event)
    return !event.defaultPrevented
  }
  const made = () => vi.waitFor(() => expect(sent.length).toBe(1), 2000)
  return { model, element, paragraph, select, press, sent, made, copied }
}
const replace = (block: number, offset: number, endBlock: number, endOffset: number, ...lines: string[]) => ({ action: 'replace', block, offset, endBlock, endOffset, lines })

describe('copy and cut: the service gives both, as of the text', () => {
  const event = (t: ReturnType<typeof open>, type: 'copy' | 'cut') => {
    const pressed = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clipboardData: { setData: vi.fn() } })
    t.element.dispatchEvent(pressed)
    return pressed
  }

  it('a part of one paragraph: its drawn letters at the key, then the service\'s; a cut takes it out after that', async () => {
    for (const type of ['copy', 'cut'] as const) {
      const clipboard = installTestClipboard(), t = open([`${mark}one two`, 'one two'])
      t.select(0, 4, 0, 7)
      const pressed = event(t, type)
      expect(pressed.defaultPrevented).toBe(true)
      expect(pressed.clipboardData.setData.mock.calls).toEqual([[COPY_ID_TYPE, expect.any(String)], ['text/plain', 'two']])
      expect(clipboard.write).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(clipboard.html).toEqual([COPIED.html]))
      expect(t.copied.mock.calls[0]![0]).toEqual([expect.objectContaining({ paragraph: 0, offset: 4 }), expect.objectContaining({ paragraph: 0, offset: 7 })])
      if (type === 'cut') { await t.made(); expect(t.sent).toEqual([[replace(0, 4, 0, 7, '')]]) }
      else { await new Promise((resolve) => setTimeout(resolve, 5)); expect(t.sent).toEqual([]) }
      scope!.stop()
    }
  })

  it('typing not sent yet goes first; nothing selected: the browser\'s', async () => {
    installTestClipboard()
    const t = open(['one two', 'one two'])
    t.select(0, 1)
    expect(event(t, 'copy').defaultPrevented).toBe(false)
    expect(t.press('insertText', 'x')).toBe(true)
    ;(t.paragraph(0).firstChild as Text).insertData(1, 'x')
    t.element.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'x', bubbles: true }))
    t.select(0, 0, 0, 4)
    t.copied.mockImplementation(async () => { expect(t.sent).toEqual([[replace(0, 1, 0, 1, 'x')]]); return COPIED })
    expect(await t.model.copy()).toBe(true)
  })

  it('what fields show goes along; the service does not model the paragraph: a copy has its drawn letters, a cut is not made and told', async () => {
    const clipboard = installTestClipboard(), t = open([`page ${page} end`, `page ${FIELD} end`], ['more', 'more'])
    t.select(0, 0, 1, 2)
    await t.model.copy()
    expect(t.copied.mock.calls[0]![1]).toEqual([['#'], []])
    t.copied.mockRejectedValue(new RefusedEdit())
    t.select(1, 0, 1, 2)
    const isTold = await t.model.cut()
    expect([isTold, t.sent, showToast.mock.calls.length, clipboard.html]).toEqual([false, [], 1, [COPIED.html]])
  })

  it('the clipboard not given: a cut is not made', async () => {
    installTestClipboard(async () => { throw new Error('Document is not focused.') })
    const t = open(['one two', 'one two'])
    t.select(0, 0, 0, 3)
    expect(await t.model.cut()).toBe(false)
    expect([t.sent, showToast.mock.calls.length]).toEqual([[], 1])
  })
})

const PICTURE = '<img src="" alt="" data-place>', CONTROL = '<fdv-place><span>in</span></fdv-place>'
describe('beside what has a place and no letter', () => {
  /** The paragraph's node `child`, the caret before (behind) it. */
  const beside = (t: ReturnType<typeof open>, child: number) => getSelection()!.collapse(t.paragraph(0), child)
  const key = (t: ReturnType<typeof open>, key: string, shiftKey = false) => {
    const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
    t.element.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('an arrow goes once over each of two that touch, and on from the text\'s start whatever side of the note\'s number the caret is', () => {
    const t = open([`${mark}ab${PICTURE}${PICTURE}cd`, 'abcd'])
    const places = () => t.model.selection()[0]
    getSelection()!.collapse(t.paragraph(0), 0)
    expect(key(t, 'ArrowRight')).toBe(true)
    document.dispatchEvent(new Event('selectionchange'))
    expect(places()).toEqual({ paragraph: 0, offset: 1 })
    getSelection()!.collapse(t.paragraph(0), 2)
    for (const count of [1, 2]) {
      expect(key(t, 'ArrowRight')).toBe(true)
      expect(places()).toEqual({ paragraph: 0, offset: 2, places: count })
    }
    expect(key(t, 'ArrowRight')).toBe(false)      // (a letter is the browser's)
    for (const count of [1, 0]) {
      expect(key(t, 'ArrowLeft')).toBe(true)
      expect(places()).toEqual({ paragraph: 0, offset: 2, places: count })
    }
    expect(key(t, 'ArrowLeft')).toBe(false)
  })
  it('Enter that comes as a line break is a paragraph, Shift+Enter a break', async () => {
    for (const [isShift, lines] of [[false, ['', '']], [true, ['\n']]] as const) {
      const t = open([`ab${PICTURE}cd`, 'abcd'])
      beside(t, 2)
      key(t, 'Enter', isShift)
      t.press('insertLineBreak')
      await t.made()
      expect(t.sent[0]).toEqual([{ ...replace(0, 2, 0, 2, ...lines), placesBefore: 1, endPlacesBefore: 1 }])
      scope?.stop()
    }
  })

  it('typed on each side of a picture: told which, the caret behind the letter', async () => {
    for (const [child, places] of [[1, 0], [2, 1], [3, 2]] as const) {
      const t = open([`ab${PICTURE}${CONTROL}cd`, 'abcd'])
      beside(t, child)
      expect(t.press('insertText', 'X')).toBe(false)
      await t.made()
      expect(t.sent[0]).toEqual([{ ...replace(0, 2, 0, 2, 'X'), placesBefore: places, endPlacesBefore: places }])
      scope?.stop()
    }
  })
  it('one press takes the thing alone, whatever the browser would take; the letter past it by its own edge', async () => {
    for (const [type, child, expected] of [
      ['deleteContentBackward', 2, { action: 'deleteBeside', block: 0, offset: 2, placesBefore: 1, backward: true }],
      ['deleteWordBackward', 3, { action: 'deleteBeside', block: 0, offset: 2, placesBefore: 2, backward: true }],
      ['deleteContentForward', 1, { action: 'deleteBeside', block: 0, offset: 2, placesBefore: 0, backward: false }],
      ['deleteWordForward', 3, { ...replace(0, 2, 0, 4, ''), placesBefore: 2 }],
      ['deleteSoftLineBackward', 3, { ...replace(0, 0, 0, 2, ''), endPlacesBefore: 2 }],
    ] as const) {
      const t = open([`ab${PICTURE}${CONTROL}cd`, 'abcd'])
      beside(t, child)
      const wide = document.createRange()
      wide.setStart(t.paragraph(0).firstChild!, 0)
      wide.setEnd(t.paragraph(0), child)
      const isPress = expected.action === 'deleteBeside'
      expect(t.press(type, null, isPress ? wide : undefined)).toBe(false)
      await t.made()
      expect(t.sent[0]).toEqual([expected])
      scope?.stop()
    }
  })
  it('a word\'s delete ends at one', async () => {
    const t = open([`ab${PICTURE}cd ef`, 'abcd ef'])
    t.select(0, 4)
    t.press('deleteWordBackward')
    await t.made()
    expect(t.sent[0]).toEqual([{ ...replace(0, 2, 0, 4, ''), placesBefore: 1 }])
  })
  it('inside what one shows nothing is typed', () => {
    const t = open([`ab${CONTROL}cd`, 'abcd'])
    getSelection()!.collapse(t.paragraph(0).querySelector('fdv-place span')!.firstChild!, 1)
    expect(t.press('insertText', 'X')).toBe(false)
    expect(t.sent).toEqual([])
    expect(showToast).toHaveBeenCalled()
  })
  it('letters the browser drew among equal ones are sent on their side of the picture', async () => {
    const t = open([`ab${PICTURE}bb`, 'abbb'])
    const text = t.paragraph(0).firstChild as Text
    getSelection()!.collapse(text, 1)
    expect(t.press('insertText', 'b')).toBe(true)
    text.insertData(1, 'b')
    t.element.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await t.made()
    expect(t.sent[0]).toEqual([{ ...replace(0, 2, 0, 2, 'b'), placesBefore: 0, endPlacesBefore: 0 }])
  })
  it('a field and a paste behind it', async () => {
    const t = open([`ab${PICTURE}`, 'ab'])
    beside(t, 2)
    t.model.insertField(t.model.selection(), 'PAGE', '1')
    await t.made()
    expect(t.sent[0]).toEqual([{ action: 'insertField', block: 0, offset: 2, endBlock: 0, endOffset: 2, fieldCode: 'PAGE', fieldResult: '1', placesBefore: 1, endPlacesBefore: 1 }])
  })
})

describe('a note that holds fields', () => {
  it('a field is one character of the text, whatever it shows', () => {
    const t = open([`aa ${page} b ${reference}`, `aa ${FIELD} b ${FIELD}`])
    expect(domText(t.paragraph(0))).toBe(`aa ${FIELD} b ${FIELD}`)
    expect(t.paragraph(0).hasAttribute('contenteditable')).toBe(false)
    expect(t.paragraph(0).querySelector('.field-object')!.getAttribute('contenteditable')).toBe('false')
    // the places on both sides of it
    expect([t.model.placeOf(t.paragraph(0), 1), t.model.placeOf(t.paragraph(0), 2)]).toEqual([{ paragraph: 0, offset: 3 }, { paragraph: 0, offset: 4 }])
  })
  it('typed right before and right after a field: made by the service, at that side', async () => {
    for (const offset of [3, 4]) {
      const t = open([`aa ${page} bb`, `aa ${FIELD} bb`])
      const node = offset === 3 ? t.paragraph(0).firstChild! : t.paragraph(0).lastChild!
      getSelection()!.collapse(node, offset === 3 ? 3 : 0)
      expect(t.press('insertText', 'X')).toBe(false)
      await t.made()
      expect(t.sent[0]).toEqual([replace(0, offset, 0, offset, 'X')])
      scope?.stop()
    }
  })
  it('typed one letter away from it: drawn by the browser, sent as the smallest change', async () => {
    const t = open([`aa ${page} bb`, `aa ${FIELD} bb`])
    const text = t.paragraph(0).lastChild as Text
    getSelection()!.collapse(text, 1)
    expect(t.press('insertText', 'X')).toBe(true)
    text.insertData(1, 'X')
    t.element.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await t.made()
    expect(t.sent[0]).toEqual([replace(0, 5, 0, 5, 'X')])
  })
  it('Backspace after a field and Delete before it take it whole; a selection over it too', async () => {
    const keys: [string, number, number, number, number][] = [['deleteContentBackward', 4, 4, 3, 4], ['deleteContentForward', 3, 3, 3, 4], ['deleteContentBackward', 1, 6, 1, 6]]
    for (const [type, from, to, start, end] of keys) {
      const t = open([`aa ${page} bb`, `aa ${FIELD} bb`])
      t.select(0, from, 0, to)
      if (from === to) getSelection()!.collapse(t.paragraph(0), from === 3 ? 1 : 2)
      const range = document.createRange()
      if (from === to) range.setStart(t.paragraph(0), 1), range.setEnd(t.paragraph(0), 2)
      expect(t.press(type, null, from === to ? range : undefined)).toBe(false)
      await t.made()
      expect(t.sent[0]).toEqual([replace(0, start, 0, end, '')])
      scope?.stop()
    }
  })
  it('Enter at a field, and a field alone after the note\'s number', async () => {
    const t = open([`${mark}${page}`, FIELD])
    getSelection()!.collapse(t.paragraph(0), 2)
    expect(t.press('insertParagraph')).toBe(false)
    await t.made()
    expect(t.sent[0]).toEqual([replace(0, 1, 0, 1, '', '')])
  })
  it('typed at a link\'s ends: made by the service (it is outside the link); inside it: the browser\'s', async () => {
    const t = open([`aa ${link} bb`, 'aa cdef bb'])
    const inLink = t.paragraph(0).querySelector('a')!.firstChild!
    getSelection()!.collapse(inLink, 2)
    expect(t.press('insertText', 'X')).toBe(true)
    getSelection()!.collapse(inLink, 4)
    expect(t.press('insertText', 'X')).toBe(false)
    await t.made()
    expect(t.sent[0]).toEqual([replace(0, 7, 0, 7, 'X')])
  })
  it('a field that runs over two paragraphs: a deletion over the paragraphs\' edge', async () => {
    const t = open(['aa cd', 'aa cd'], ['ef bb', 'ef bb'])
    t.select(0, 4, 1, 1)
    expect(t.press('deleteContentBackward')).toBe(false)
    await t.made()
    expect(t.sent[0]).toEqual([replace(0, 4, 1, 1, '')])
  })
  it('a paragraph the service does not edit is locked, the others are typed in', async () => {
    const t = open(['aa cd', null], ['gg', 'gg'])
    expect(t.paragraph(0).getAttribute('contenteditable')).toBe('false')
    t.select(1, 1)
    expect(t.press('insertText', 'X')).toBe(true)
    t.select(0, 1, 1, 1)
    expect(t.press('insertText', 'X')).toBe(false)
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(t.sent).toEqual([])
  })
  it('an IME\'s text beside a field: sent there, and the note drawn from the file', async () => {
    const t = open([`aa ${page} bb`, `aa ${FIELD} bb`])
    const text = t.paragraph(0).lastChild as Text
    getSelection()!.collapse(text, 0)
    t.element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    text.insertData(0, 'X')
    t.element.dispatchEvent(new CompositionEvent('compositionend', { data: 'X', bubbles: true }))
    await t.made()
    expect(t.sent[0]).toEqual([replace(0, 4, 0, 4, 'X')])
    await vi.waitFor(() => expect(domText(t.paragraph(0))).toBe(`aa ${FIELD} bb`))      // (the fake file never changes)
  })
})

describe('formatting a whole note', () => {
  const all: NoteRange = [{ paragraph: 0, offset: 0 }, { paragraph: 1, offset: 0 }], line: NoteRange = [all[0], { paragraph: 0, offset: 4 }]
  type Model = ReturnType<typeof open>['model']
  const commands: [string, (model: Model, range: NoteRange) => void][] = [
    ['bold', (model, range) => model.applyRunFormat(range, { bold: true })],
    ['clear all', (model, range) => model.clearFormatting(range, true)],
    ['an alignment', (model, range) => model.applyParagraphFormat(range, { alignment: 'center' })],
  ]
  for (const [what, act] of commands)
    it(`${what}: all of the note takes its empty last paragraph, a part does not`, async () => {
      for (const [range, isWhole] of [[all, true], [line, false]] as const) {
        const t = open([`one${page}`, `one${FIELD}`], ['', ''])
        act(t.model, range)
        await t.made()
        expect((t.sent[0]![0] as { toDocumentEnd?: boolean }).toDocumentEnd === true).toBe(isWhole)
        scope?.stop()
      }
    })
})

it('a triple click in a note is the clicked paragraph alone for a command, any other selection takes the paragraph it comes to', () => {
  for (const [clicks, end] of [[3, { paragraph: 0, offset: 3, places: 0x7fffffff }], [1, { paragraph: 1, offset: 0 }]] as const) {
    const t = open(['one', 'one'], ['two', 'two'])
    t.element.dispatchEvent(new MouseEvent('mousedown', { button: 0, detail: clicks, bubbles: true }))
    t.select(0, 0, 1, 0)
    expect(t.model.selection()).toEqual([{ paragraph: 0, offset: 0 }, end])
    scope?.stop()
  }
})

it('an undo leaves the caret behind what it brought back, on its side of the pictures there', () => {
  const T = THING
  for (const [before, after, place] of [
    [[`ab${T}xcd`], [`ab${T}cd`], { paragraph: 0, offset: 2, places: 1 }],
    [[`abx${T}cd`], [`ab${T}cd`], { paragraph: 0, offset: 2, places: 0 }],
    [['abcd'], [`ab${T}cd`], { paragraph: 0, offset: 2, places: 1 }],
    [['ab', 'cd'], ['abcd'], { paragraph: 0, offset: 2 }],
    [['ab'], ['ab'], null],
  ] as const) expect(placeAfterChange(before, after)).toEqual(place)
})
