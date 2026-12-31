// @vitest-environment jsdom
// The ribbon's buttons after a key: lit 50 ms later, as the selection is by then; the next command never goes by them.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { useFastDocViewFormatting, type FastDocViewFormatEditor } from './useFastDocViewFormatting'

let scope: EffectScope | null = null
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { scope?.stop(); scope = null; document.body.innerHTML = ''; vi.useRealTimers() })

/** Two paragraphs; the editor answers for the one the caret is in, with the formats sent to it. */
function opened() {
  const host = document.createElement('div')
  host.innerHTML = '<p class="fast-doc-view-block-text">one</p><p class="fast-doc-view-block-text">two</p>'
  document.body.append(host)
  const bold = [false, false], sent: unknown[] = []
  const at = () => getSelection()!.anchorNode!.parentElement === host.children[0] ? 0 : 1
  const caret = (paragraph: number) => getSelection()!.collapse(host.children[paragraph]!.firstChild!, 1)
  caret(0)
  const editor = {
    commandInTurn: (command: () => void) => command(),
    captureFormatTarget: () => ({ places: [{ block: at(), offset: 1 }, { block: at(), offset: 1 }] }), pendingFormatHere: () => null, caretFormatVersion: ref(0), caretBlock: ref(0),
    firstTextInSelection: () => host.children[at()], selectionLooks: () => ({ bold: bold[at()], italic: false, underline: false }),
    applyRunFormat: (_: unknown, format: { bold: boolean }) => { sent.push(format.bold); bold[at()] = format.bold }, applyParagraphStyle: () => {}, clearFormatting: () => {},
  } as unknown as FastDocViewFormatEditor
  scope = effectScope()
  const formatting = scope.run(() => useFastDocViewFormatting({ editor, host: ref(host), headings: ref([]), contentVersion: () => 0, barShown: () => true, openFontDialog: () => {} }))!
  const by = (type: string) => { const run = () => formatting.toggle('bold'); host.addEventListener(type, run, { once: true }); host.dispatchEvent(new Event(type)) }
  return { formatting, sent, caret, by }
}

it('a click lights it at once, a key 50 ms later', () => {
  const { formatting, by } = opened()
  by('click')
  expect(formatting.looks.value.bold).toBe(true)
  by('keydown')
  expect(formatting.looks.value.bold).toBe(true)
  vi.advanceTimersByTime(50)
  expect(formatting.looks.value.bold).toBe(false)
})

it('Ctrl+B twice within it: on, then off, and not lit', () => {
  const { formatting, sent, by } = opened()
  by('keydown')
  vi.advanceTimersByTime(10)
  by('keydown')
  expect(sent).toEqual([true, false])
  for (let ms = 0; ms < 60; ms += 5) { vi.advanceTimersByTime(5); expect(formatting.looks.value.bold).toBe(false) }
})

it('Ctrl+B, then the caret elsewhere: the button is of the text there', () => {
  const { formatting, caret, by } = opened()
  by('keydown')
  caret(1)
  vi.advanceTimersByTime(60)
  expect(formatting.looks.value.bold).toBe(false)
  caret(0)
  vi.advanceTimersByTime(400)
  expect(formatting.looks.value.bold).toBe(true)
})
