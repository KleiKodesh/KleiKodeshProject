// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

const toasts: string[] = []
vi.mock('@/composables/useToast', () => ({ showToast: (text: string) => { toasts.push(text); return 1 } }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { useFastDocViewClipboard } from './useFastDocViewClipboard'

type Pasted = { lines: string[]; paragraphs?: unknown[] }

/** The clipboard feature on a host element, its editor a recorder of the pastes it is given. */
function mounted() {
  const host = document.createElement('div')
  document.body.append(host)
  const pastes: Pasted[] = []
  const editor = {
    pasteContent: async (lines: string[], paragraphs?: unknown[]) => { pastes.push({ lines, paragraphs }); return [{ block: 0, offset: 0 }, { block: 0, offset: 1 }] },
  }
  const scope = effectScope()
  let edited = () => {}
  const clipboard = scope.run(() => useFastDocViewClipboard({ editor: editor as never, formatting: {} as never, host: ref(host), onEdited: (listener) => { edited = listener } }))!
  /** A paste event holding these types, as Ctrl+V gives it; `files`: a picture's file (a screenshot). */
  const paste = async (data: Record<string, string>, files = false) => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { types: [...Object.keys(data), ...(files ? ['Files'] : [])], files: files ? [new File([], 'a.png', { type: 'image/png' })] : [], getData: (type: string) => data[type] ?? '' } })
    host.dispatchEvent(event)
    for (let i = 0; i < 5; i++) await nextTick()
    return event
  }
  return { clipboard, pastes, paste, host, edited: () => edited(), stop: () => { scope.stop(); host.remove() } }
}

const PICTURE = '<html><body><!--StartFragment--><img src="https://example.org/a.png"><!--EndFragment--></body></html>'

// Until pictures can be pasted (then the selection is replaced by the picture, as in LibreOffice)
describe('a paste that holds only a picture', () => {
  beforeEach(() => { toasts.length = 0 })

  for (const [name, data, files] of [
    ['a picture', { 'text/html': PICTURE }, true],
    ['a picture, empty plain text beside it', { 'text/html': PICTURE, 'text/plain': '' }, false],
    ['a drawing (SVG)', { 'text/html': '<svg><text>x</text></svg>' }, false],
    ['an empty paragraph around a picture', { 'text/html': `<p><img src="a.png"></p>` }, false],
    ['a screenshot (a file, no text type)', {}, true],
  ] as [string, Record<string, string>, boolean][])
    it(`${name}: the document stays, the user is told`, async () => {
      const page = mounted()
      const event = await page.paste(data, files)
      expect(event.defaultPrevented).toBe(true)
      expect(page.pastes).toEqual([])
      expect(toasts).toEqual(['fastDocView.clipboard.picturesNotPasted'])
      expect(page.clipboard.lastPaste.value).toBeNull()
      expect(page.clipboard.pasting.value).toBe(0)
      page.stop()
    })

  it('an empty clipboard: nothing, and nothing said', async () => {
    const page = mounted()
    await page.paste({})
    expect(page.pastes).toEqual([])
    expect(toasts).toEqual([])
    page.stop()
  })

  it('the right-click paste, each option', async () => {
    for (const option of [undefined, 'keepSource', 'merge', 'textOnly'] as const) {
      toasts.length = 0
      const page = mounted()
      const item = { types: ['text/html', 'image/png'], getType: async () => ({ text: async () => PICTURE }) }
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { read: async () => [item], readText: async () => '' } })
      await page.clipboard.pasteFromClipboard(option)
      expect(page.pastes).toEqual([])
      expect(toasts).toEqual(['fastDocView.clipboard.picturesNotPasted'])
      page.stop()
    }
  })

  it('the right-click paste of a picture alone (no HTML)', async () => {
    const page = mounted()
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { read: async () => [{ types: ['image/png'], getType: async () => ({ text: async () => '' }) }], readText: async () => '' } })
    await page.clipboard.pasteFromClipboard()
    expect(page.pastes).toEqual([])
    expect(toasts).toEqual(['fastDocView.clipboard.picturesNotPasted'])
    page.stop()
  })
})

describe('a picture together with text', () => {
  beforeEach(() => { toasts.length = 0 })

  it('the text is pasted, and the user is told the picture is not', async () => {
    const page = mounted()
    await page.paste({ 'text/html': '<p>before <img src="a.png">after</p>', 'text/plain': 'before after' })
    expect(page.pastes.map((paste) => paste.lines)).toEqual([['before after']])
    expect(toasts).toEqual(['fastDocView.clipboard.picturesNotPasted'])
    page.stop()
  })

  it('text without a picture says nothing', async () => {
    const page = mounted()
    await page.paste({ 'text/html': '<p>one</p><p></p><p>two</p>', 'text/plain': 'one' })
    expect(page.pastes.map((paste) => paste.lines)).toEqual([['one', '', 'two']])
    expect(toasts).toEqual([])
    page.stop()
  })
})

describe('the paste options button and the next key', () => {
  const RICH = { 'text/html': '<p><b>word</b></p>', 'text/plain': 'word' }
  /** Pasted, the button drawn; then a key. */
  async function pastedThen(key: KeyboardEventInit) {
    const page = mounted()
    await page.paste(RICH)
    page.clipboard.optionsAnchor.value = { x: 1, y: 1 }      // (jsdom draws no caret to place it at)
    expect(page.clipboard.optionsShown.value).toBe(true)
    page.host.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...key }))
    return page
  }

  it('an undo: over at the key, off the screen with the text that changes', async () => {
    const page = await pastedThen({ key: 'z', code: 'KeyZ', ctrlKey: true })
    expect(page.clipboard.lastPaste.value).toBeNull()
    await nextTick()
    expect(page.clipboard.optionsShown.value).toBe(true)      // nothing drawn in the key: the undo's answer is not held back
    page.clipboard.changeOption('textOnly')
    expect(page.pastes).toHaveLength(1)
    page.edited()
    await nextTick()
    expect([page.clipboard.optionsShown.value, page.clipboard.optionsAnchor.value]).toEqual([false, null])
    page.stop()
  })

  it('an edit made by no key (an undo from the ribbon, another window): gone, and choosing an option then undoes nothing', async () => {
    const page = mounted()
    await page.paste(RICH)
    page.clipboard.optionsAnchor.value = { x: 1, y: 1 }
    page.edited()
    expect([page.clipboard.lastPaste.value, page.clipboard.optionsShown.value]).toEqual([null, false])
    page.clipboard.changeOption('textOnly')      // (its editor has no undo: calling it would throw)
    expect(page.pastes).toHaveLength(1)
    page.stop()
  })

  it('an undo that changed nothing: gone with the next key or press', async () => {
    for (const next of [new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }), new Event('pointerdown', { bubbles: true })]) {
      const page = await pastedThen({ key: 'z', code: 'KeyZ', ctrlKey: true })
      page.host.dispatchEvent(next)
      expect(page.clipboard.optionsShown.value).toBe(false)
      page.stop()
    }
  })

  for (const [name, key] of [['a letter', { key: 'a', code: 'KeyA' }], ['an arrow', { key: 'ArrowLeft', code: 'ArrowLeft' }], ['a redo', { key: 'y', code: 'KeyY', ctrlKey: true }],
    ['Ctrl+Shift+Z', { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }]] as [string, KeyboardEventInit][])
    it(`${name}: gone at the key`, async () => {
      const page = await pastedThen(key)
      expect(page.clipboard.optionsShown.value).toBe(false)
      page.stop()
    })
})
