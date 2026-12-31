// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

const toasts: string[] = []
vi.mock('@/composables/useToast', () => ({ showToast: (text: string) => { toasts.push(text); return 1 } }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { copyUnderWay, startClipboardWriting } from './fastDocViewClipboardWriting'
import { installTestClipboard } from './testClipboard'
import { useFastDocViewClipboard } from './useFastDocViewClipboard'

type Pasted = { lines: string[]; paragraphs?: unknown[]; at?: unknown; tables?: { blocks: () => unknown[]; cells?: () => { rows: unknown[] } } }

/** The clipboard feature on a host element, its editor a recorder of the pastes it is given. */
function mounted(made: object = {}) {
  const host = document.createElement('div')
  document.body.append(host)
  const pastes: Pasted[] = []
  const editor = {
    pasteContent: async (read: string[] | (() => Promise<Pasted | null>), paragraphs?: unknown[], at?: unknown, tables?: Pasted['tables']) => {
      const built = typeof read === 'function' ? await read() : { lines: read, paragraphs, tables }
      if (!built) return null
      pastes.push({ ...built, at })
      return { over: [{ block: 0, offset: 0 }, { block: 0, offset: 3 }], ...made }
    },
    undo: async () => true,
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

describe('a table on the clipboard', () => {
  beforeEach(() => { toasts.length = 0 })
  const TABLE = '<table><tr><td>a</td><td>b</td></tr></table>'

  for (const [name, html, made, said] of [
    ['into a table', TABLE, { isOfCells: true, cellsLeftOut: 0 }, []],
    ['cells without a column', `${TABLE}<p>c</p>`, { isOfCells: true, cellsLeftOut: 2 }, ['fastDocView.clipboard.cellsLeftOut']],
    ['text after it', `${TABLE}<p>c</p>`, { isOfCells: true, cellsLeftOut: 0 }, ['fastDocView.clipboard.onlyTablePasted']],
    ['text after it, not into a table: all of it went in', `${TABLE}<p>c</p>`, {}, []],
  ] as [string, string, object, string[]][])
    it(name, async () => {
      const page = mounted(made)
      await page.paste({ 'text/html': html, 'text/plain': 'a\tb' })
      expect(page.pastes[0]!.tables?.cells?.().rows).toHaveLength(1)
      expect(page.pastes[0]!.tables?.blocks()).toHaveLength(html === TABLE ? 1 : 2)
      expect(page.pastes[0]!.lines[0]).toBe('a\tb')
      expect(toasts).toEqual(said)
      page.stop()
    })

  /** A copy event's clipboard, and what is on it then. */
  const copyEvent = () => { const held: Record<string, string> = {}; return { held, data: { setData: (type: string, text: string) => { held[type] = text } } as DataTransfer } }

  it('another program copied since, our copy still being made: what is on the clipboard, by the keys and by the menu', async () => {
    const clipboard = installTestClipboard(), other = { 'text/plain': 'from another program' }
    for (const event of [null, copyEvent()]) {
      const page = mounted(), writing = startClipboardWriting(window, event?.data, 'drawn')
      if (!event) window.dispatchEvent(new Event('blur'))      // (nothing of ours is there to tell: the user was elsewhere)
      await page.paste(other)
      await vi.waitFor(() => expect(page.pastes).toHaveLength(1))
      Object.assign(clipboard, { read: undefined, readText: async () => other['text/plain'] })
      await page.clipboard.pasteFromClipboard()
      void writing.give('ours', '')
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(page.pastes.map((one) => one.lines)).toEqual([['from another program'], ['from another program']])
      page.stop()
    }
  })

  it('no letters are drawn for it: nothing put on the clipboard, a paste by the keys or the menu waits for it; refused, what is there', async () => {
    const clipboard = installTestClipboard(), old = { 'text/plain': 'old' }
    Object.assign(clipboard, { read: undefined, readText: async () => 'old' })
    for (const isMade of [true, false]) {
      const page = mounted(), event = copyEvent(), writing = startClipboardWriting(window, event.data, '')
      expect(event.held).toEqual({})
      await page.paste(old)
      const pasting = page.clipboard.pasteFromClipboard()
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(page.pastes).toEqual([])
      if (isMade) void writing.give('ours', '')
      else writing.drop()
      await pasting
      await vi.waitFor(() => expect(page.pastes.map((one) => one.lines)).toEqual(isMade ? [['ours'], ['ours']] : [['old'], ['old']]))
      page.stop()
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  })

  it('no letters are drawn for it, and a field here copies by the browser since: the field\'s; its copy of nothing changes nothing', async () => {
    const clipboard = installTestClipboard()
    const page = mounted(), field = document.body.appendChild(document.createElement('div')), writing = startClipboardWriting(window, copyEvent().data, '')
    field.textContent = 'field'
    getSelection()!.removeAllRanges()
    field.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }))
    expect(copyUnderWay({ text: 'field', id: '' })).not.toBeNull()
    getSelection()!.selectAllChildren(field)
    field.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }))
    expect(copyUnderWay({ text: 'field', id: '' })).toBeNull()
    await expect(writing.give('ours', '')).resolves.toBeUndefined()      // (a cut goes on)
    expect(clipboard.writeText).not.toHaveBeenCalled()      // (the field's stays there)
    field.remove()
    page.stop()
  })

  it('by the menu, which the clipboard does not show the name: ours while it holds what the copy put there', async () => {
    const clipboard = installTestClipboard(), page = mounted(), event = copyEvent(), writing = startClipboardWriting(window, event.data, 'drawn\nlines')
    Object.assign(clipboard, { read: undefined, readText: async () => 'drawn\r\nlines' })
    const pasting = page.clipboard.pasteFromClipboard()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(page.pastes).toEqual([])
    void writing.give('ours', '')
    await pasting
    expect(page.pastes[0]!.lines).toEqual(['ours'])
    page.stop()
  })

  it('two copies on their way, the first one\'s letters on the clipboard over the second one\'s name: the second one\'s', async () => {
    installTestClipboard()
    const page = mounted(), first = startClipboardWriting(window, copyEvent().data, 'a'), second = startClipboardWriting(window, copyEvent().data, 'b')
    await first.give('first', '')
    await new Promise((resolve) => setTimeout(resolve, 5))
    await page.paste({ 'text/plain': 'first' })
    expect(page.pastes).toEqual([])
    void second.give('second', '')
    await vi.waitFor(() => expect(page.pastes.map((one) => one.lines)).toEqual([['second']]))
    page.stop()
  })

  it('pressed while a copy of ours is made: what that copy gives, asked for in the paste\'s turn; one with nothing to copy: what is there', async () => {
    installTestClipboard()
    const page = mounted(), event = copyEvent()
    const writing = startClipboardWriting(window, event.data, 'drawn')
    expect(event.held['text/plain']).toBe('drawn')
    await page.paste(event.held)
    expect(page.pastes).toEqual([])
    void writing.give('new', '<p><b>new</b></p>')
    await vi.waitFor(() => expect(page.pastes).toHaveLength(1))
    expect(page.pastes[0]).toMatchObject({ lines: ['new'], paragraphs: [{ runs: [{ text: 'new', bold: true }] }] })
    await new Promise((resolve) => setTimeout(resolve, 5))
    startClipboardWriting(window).drop()
    await page.paste({ 'text/plain': 'old' })
    await vi.waitFor(() => expect(page.pastes).toHaveLength(2))
    expect(page.pastes[1]!.lines).toEqual(['old'])
    await new Promise((resolve) => setTimeout(resolve, 5))
    await page.paste({ 'text/plain': 'old' })
    expect(page.pastes[2]!.lines).toEqual(['old'])
    page.stop()
  })

  it('another option: over what the first paste was put over; as text alone, no table', async () => {
    const page = mounted({ isOfCells: true, cellsLeftOut: 0 })
    await page.paste({ 'text/html': TABLE, 'text/plain': 'a\tb' })
    page.clipboard.changeOption('textOnly')
    for (let i = 0; i < 5; i++) await nextTick()
    expect(page.pastes).toHaveLength(2)
    expect(page.pastes[1]).toMatchObject({ lines: ['a\tb'], at: [{ block: 0, offset: 0 }, { block: 0, offset: 3 }] })
    expect(page.pastes[1]!.tables).toBeUndefined()
    page.stop()
  })

  it('more cells than a page can draw: the text, and it is told', async () => {
    const page = mounted()
    await page.paste({ 'text/html': `<table>${`<tr>${'<td>a</td>'.repeat(1000)}</tr>`.repeat(100)}</table>`, 'text/plain': 'a' })
    expect([page.pastes[0]!.tables !== undefined, toasts]).toEqual([true, []])
    await page.paste({ 'text/html': `<table>${`<tr>${'<td>a</td>'.repeat(1000)}</tr>`.repeat(100)}<tr><td>b</td></tr></table>`, 'text/plain': 'a' })
    expect([page.pastes[1]!.tables, page.pastes[1]!.lines.length, toasts]).toEqual([undefined, 101, ['fastDocView.clipboard.tableTooBig']])
    page.stop()
  })

  it('few cells in the copy, merged down over many rows', async () => {
    const page = mounted(), tall = (columns: number, rows: number) => `<table><tr>${'<td rowspan=65534>a</td>'.repeat(columns)}</tr>${'<tr></tr>'.repeat(rows - 1)}</table>`
    await page.paste({ 'text/html': tall(100, 1000), 'text/plain': 'a' })
    await page.paste({ 'text/html': tall(100, 1001), 'text/plain': 'a' })
    await page.paste({ 'text/html': `<table><tr><td>${tall(100, 1000)}</td></tr></table>`, 'text/plain': 'a' })
    expect(page.pastes.map(({ tables }) => tables !== undefined)).toEqual([true, false, false])
    expect(toasts).toEqual(Array(2).fill('fastDocView.clipboard.tableTooBig'))
    page.stop()
  })

  it('text before it: no cells for a place in a table; no table: neither', async () => {
    const page = mounted()
    await page.paste({ 'text/html': `<p>s</p>${TABLE}`, 'text/plain': 's' })
    await page.paste({ 'text/html': '<p>s</p>', 'text/plain': 's' })
    expect(page.pastes[0]!.tables?.blocks()).toHaveLength(2)
    expect(page.pastes[0]!.tables?.cells).toBeUndefined()
    expect(page.pastes[1]!.tables).toBeUndefined()
    page.stop()
  })
})
