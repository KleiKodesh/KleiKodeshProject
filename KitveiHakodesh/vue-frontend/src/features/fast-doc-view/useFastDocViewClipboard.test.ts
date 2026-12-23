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
  let undone = 0
  const editor = {
    pasteContent: async (lines: string[], paragraphs?: unknown[]) => { pastes.push({ lines, paragraphs }); return [{ block: 0, offset: 0 }, { block: 0, offset: 1 }] },
    undo: () => { undone++ },
  }
  const scope = effectScope()
  const clipboard = scope.run(() => useFastDocViewClipboard({ editor: editor as never, formatting: {} as never, host: ref(host) }))!
  /** A paste event holding these types, as Ctrl+V gives it; `files`: a picture's file (a screenshot). */
  const paste = async (data: Record<string, string>, files = false) => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { types: [...Object.keys(data), ...(files ? ['Files'] : [])], getData: (type: string) => data[type] ?? '' } })
    host.dispatchEvent(event)
    for (let i = 0; i < 5; i++) await nextTick()
    return event
  }
  return { clipboard, pastes, paste, undone: () => undone, stop: () => { scope.stop(); host.remove() } }
}

const PICTURE = '<html><body><!--StartFragment--><img src="https://example.org/a.png"><!--EndFragment--></body></html>'

describe('a paste that holds no text', () => {
  beforeEach(() => { toasts.length = 0 })

  for (const [name, data, files] of [
    ['a picture', { 'text/html': PICTURE }, true],
    ['a picture, empty plain text beside it', { 'text/html': PICTURE, 'text/plain': '' }, false],
    ['a drawing (SVG)', { 'text/html': '<svg><text>x</text></svg>' }, false],
    ['only skipped tags', { 'text/html': '<style>p{}</style><button>b</button>' }, false],
    ['an empty paragraph around a picture', { 'text/html': `<p><img src="a.png"></p>` }, false],
    ['a screenshot (a file, no text type)', {}, true],
  ] as [string, Record<string, string>, boolean][])
    it(`${name}: the document stays, the user is told`, async () => {
      const page = mounted()
      const event = await page.paste(data, files)
      expect(event.defaultPrevented).toBe(true)
      expect(page.pastes).toEqual([])
      expect(toasts).toEqual(['fastDocView.clipboard.nothingToPaste'])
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
      expect(toasts).toEqual(['fastDocView.clipboard.nothingToPaste'])
      page.stop()
    }
  })

  it('the right-click paste of a picture alone (no HTML)', async () => {
    const page = mounted()
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { read: async () => [{ types: ['image/png'], getType: async () => ({ text: async () => '' }) }], readText: async () => '' } })
    await page.clipboard.pasteFromClipboard()
    expect(page.pastes).toEqual([])
    expect(toasts).toEqual(['fastDocView.clipboard.nothingToPaste'])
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

  it('Keep Text Only without plain text on the clipboard keeps the HTML\'s text', async () => {
    const page = mounted()
    await page.paste({ 'text/html': '<p>only <b>html</b></p>' })
    page.clipboard.changeOption('textOnly')
    for (let i = 0; i < 5; i++) await nextTick()
    expect(page.undone()).toBe(1)
    expect(page.pastes.at(-1)).toEqual({ lines: ['only html'], paragraphs: undefined })
    page.stop()
  })
})
