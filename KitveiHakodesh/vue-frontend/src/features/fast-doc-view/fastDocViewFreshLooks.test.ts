// @vitest-environment jsdom
// A command that depends on how the text is now, pressed right after the caret moved: it acts on the new place, not on the look
// the ribbon still shows (read a moment after the caret).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, effectScope, h, nextTick, ref, type App, type EffectScope } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { useFastDocViewEditor } from './useFastDocViewEditor'
import { useFastDocViewFormatting } from './useFastDocViewFormatting'
import { DEFAULT_LOOKS, useFastDocViewParagraph } from './useFastDocViewParagraph'
import type { FastDocViewParagraphLooks } from '@/webview-host/notebooksApi'
import { i18n, t } from '@/i18n'
import { provideRibbonContext } from './ribbon/fastDocViewRibbon'
import TextGroup from './ribbon/groups/TextGroup.vue'

const TEXTS = ['אבג', 'דהו']
let scope: EffectScope | null = null
let app: App | null = null
afterEach(() => { app?.unmount(); app = null; scope?.stop(); scope = null; document.body.innerHTML = '' })

/** Two paragraphs drawn as `html`, the caret or selection in the first and its look shown; `looks`: the service's, per paragraph. */
async function opened(html: [string, string], looks: [Partial<FastDocViewParagraphLooks>, Partial<FastDocViewParagraphLooks>], isSelected = false) {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  host.innerHTML = html.map((text, index) => `<div class="paged-block" data-block="${index}" data-fast-doc-view-text-root><p class="fast-doc-view-block-text">${text}</p></div>`).join('')
  document.body.append(host)
  const answers: { resolve: () => void; reject: (error: unknown) => void }[] = []
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise((resolve, reject) => { answers.push({ resolve: () => resolve({ caretBlock: 0, unformattedRuns: 0, skippedTables: 0 }), reject }) })), drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => TEXTS[block]!), knownText: (block: number) => TEXTS[block]!,
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fileHtml = ref('<p></p>'), isFresh = ref(true)
  const fastDocument = {
    blockAt: () => ({ kind: 'paragraph', html: fileHtml.value }), isBlockFresh: () => isFresh.value, blockCount: ref(2),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  const select = (block: number) => {
    const text = document.createTreeWalker(host.querySelector(`[data-block="${block}"]`)!, NodeFilter.SHOW_TEXT).nextNode()!
    getSelection()!.setBaseAndExtent(text, isSelected ? 0 : 1, text, isSelected ? 3 : 1)
  }
  const asked = vi.fn()
  const version = ref(0)
  scope = effectScope()
  const page = scope.run(() => {
    const editor = useFastDocViewEditor({
      session: session as never, fastDocument: fastDocument as never, host: ref(host),
      blockElement: (index) => host.querySelector<HTMLElement>(`[data-block="${index}"]`), revealIndex: () => {}, scrollToIndex: () => {},
    })
    const formatting = useFastDocViewFormatting({ editor, host: ref(host), headings: ref([]), contentVersion: () => 0, barShown: () => true, openFontDialog: () => {} })
    const paragraph = useFastDocViewParagraph({
      editor, host: ref(host), marksHost: ref(null), looksOf: async (block) => { asked(block); return { ...DEFAULT_LOOKS, ...looks[block] } }, contentVersion: () => version.value, isOneParagraph: () => true,
    })
    return { formatting, paragraph, editor }
  })!
  select(0)
  await new Promise((resolve) => setTimeout(resolve, 400))       // the ribbon shows the first paragraph's look
  const edit = async () => {
    await vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
    return (session.edit.mock.calls as unknown[][])[0]!.find((one) => !!one && typeof one === 'object' && 'action' in one)
  }
  const edits = () => (session.edit.mock.calls as unknown[][]).map((call) => call.find((one) => !!one && typeof one === 'object' && 'action' in one))
  return { ...page, host, select, edit, edits, answers, asked, version, fileHtml, isFresh }
}

describe('a command pressed at once after the caret moved to another paragraph', () => {
  const PARAGRAPH: [string, Partial<FastDocViewParagraphLooks>, Partial<FastDocViewParagraphLooks>, (p: ReturnType<typeof useFastDocViewParagraph>) => void, object][] = [
    ['bullets, onto an item: the list goes', {}, { listKind: 'bullet' }, (p) => p.toggleBullets(), { list: 'none' }],
    ['bullets, off an item: a list comes', { listKind: 'bullet' }, {}, (p) => p.toggleBullets(), { list: 'bullet:•' }],
    ['numbering, onto an item: the list goes', {}, { listKind: 'number' }, (p) => p.toggleNumbering(), { list: 'none' }],
    ['a border it has: taken away', {}, { borders: ['bottom'] }, (p) => p.border('bottom'), { borders: 'bottom-' }],
    ['a box it has not: put on', { borders: ['top', 'bottom', 'left', 'right'] }, {}, (p) => p.border('outside'), { borders: 'top+,bottom+,left+,right+' }],
    ['space before it has: taken away', {}, { spaceBefore: 240 }, (p) => p.toggleSpace('before'), { spaceBefore: 0 }],
    ['align left in a left-to-right paragraph', { rightToLeft: true }, { rightToLeft: false }, (p) => p.align('left'), { alignment: 'left' }],
  ]
  for (const [name, first, second, press, expected] of PARAGRAPH)
    it(name, async () => {
      const page = await opened(['אבג', 'דהו'], [first, second])
      page.select(1)
      press(page.paragraph)
      expect(await page.edit()).toMatchObject({ action: 'paragraph', block: 1, endBlock: 1, ...expected })
    })

  const RUN: [string, string, (f: ReturnType<typeof useFastDocViewFormatting>) => void, object][] = [
    ['strikethrough, onto struck text: off', 'background-image: linear-gradient(red, red)', (f) => f.toggleStrike(), { strike: false }],
    ['superscript, onto superscript: off', 'vertical-align: super', (f) => f.toggleVertAlign('superscript'), { vertAlign: 'baseline' }],
    ['grow font: a step from its own size', 'font-size: 32px', (f) => f.growFont(1), { growSteps: 1, growBaseHalfPoints: 48 }],
  ]
  for (const [name, style, press, expected] of RUN)
    it(name, async () => {
      const page = await opened(['<span style="font-size: 16px">אבג</span>', `<span style="${style}">דהו</span>`], [{}, {}], true)
      page.select(1)
      press(page.formatting)
      expect(await page.edit()).toMatchObject({ action: 'format', block: 1, endBlock: 1, ...expected })
    })
})

describe('the ribbon\'s look while keys and caret moves go on', () => {
  const HTML: [string, string] = ['<span style="font-size: 16px">אבג</span>', '<span style="font-size: 32px">דהו</span>']

  it('the run\'s look is read once, when they rest', async () => {
    const page = await opened(HTML, [{}, {}])
    const read = vi.spyOn(window, 'getComputedStyle')
    for (let move = 0; move < 12; move++) {
      page.select(move % 2 ? 1 : 0)
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    expect(read).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(page.formatting.runLooks.value.sizePt).toBe(24))
    read.mockRestore()
  })

  it('the paragraph\'s look is asked from the service once, when they rest, and not again for the same paragraph', async () => {
    const page = await opened(HTML, [{}, { listKind: 'bullet' }])
    expect(page.asked).toHaveBeenCalledTimes(1)
    for (let move = 0; move < 12; move++) {
      page.select(move % 2 ? 1 : 0)
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    expect(page.asked).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(page.paragraph.looks.value?.listKind).toBe('bullet'))
    expect(page.asked).toHaveBeenCalledTimes(2)
    getSelection()!.collapse(getSelection()!.anchorNode, 2)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(page.asked).toHaveBeenCalledTimes(2)
    page.version.value++       // drawn again (an undo, a style): it may look otherwise
    await vi.waitFor(() => expect(page.asked).toHaveBeenCalledTimes(3))
  })

  it('a button pressed shows at once', async () => {
    const page = await opened(HTML, [{}, {}], true)
    page.formatting.toggle('bold')
    expect(page.formatting.looks.value.bold).toBe(true)
    page.formatting.toggleStrike()
    expect(page.formatting.runLooks.value.strike).toBe(true)
    page.formatting.applyFontSize(20)
    expect(page.formatting.runLooks.value.sizePt).toBe(20)
  })
})

describe('a command pressed again before the first is drawn', () => {
  const HTML: [string, string] = ['אבג', 'דהו']
  const PRESSES: [string, (f: ReturnType<typeof useFastDocViewFormatting>) => void, (f: ReturnType<typeof useFastDocViewFormatting>) => boolean, object, object][] = [
    ['bold', (f) => f.toggle('bold'), (f) => f.looks.value.bold, { bold: true }, { bold: false }],
    ['strikethrough', (f) => f.toggleStrike(), (f) => f.runLooks.value.strike, { strike: true }, { strike: false }],
    ['raised', (f) => f.toggleVertAlign('superscript'), (f) => f.runLooks.value.superscript, { vertAlign: 'superscript' }, { vertAlign: 'baseline' }],
    ['lowered', (f) => f.toggleVertAlign('subscript'), (f) => f.runLooks.value.subscript, { vertAlign: 'subscript' }, { vertAlign: 'baseline' }],
  ]
  for (const [name, press, lit, on, off] of PRESSES)
    it(`${name}: on, then off, the button with it however slow the answer`, async () => {
      const page = await opened(HTML, [{}, {}], true)
      press(page.formatting)
      expect(lit(page.formatting)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 500))      // the ribbon reads the look again meanwhile
      expect(lit(page.formatting)).toBe(true)
      press(page.formatting)
      expect(lit(page.formatting)).toBe(false)
      await vi.waitFor(() => expect(page.answers).toHaveLength(1), 5000)
      page.answers[0]!.resolve()
      await vi.waitFor(() => expect(page.edits()).toHaveLength(2))
      expect(page.edits()[0]).toMatchObject(on)
      expect(page.edits()[1]).toMatchObject(off)
    })

  it('drawn late (the pages laid out after the text came): lit until its row is drawn, not only until the text is here', async () => {
    const page = await opened(HTML, [{}, {}], true)
    page.formatting.toggleStrike()
    await vi.waitFor(() => expect(page.answers).toHaveLength(1), 5000)
    page.fileHtml.value = '<p>new</p>'
    page.answers[0]!.resolve()
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(page.formatting.runLooks.value.strike).toBe(true)
    // the drawing decides from here: drawn without it (another edit since), it is out
    page.host.querySelector('[data-block="0"] p')!.innerHTML = 'אבג'
    page.select(0)
    await vi.waitFor(() => expect(page.formatting.runLooks.value.strike).toBe(false), 5000)
  })

  it('text typed before the word meanwhile: its second press still turns it off', async () => {
    const page = await opened(HTML, [{}, {}], true)
    page.formatting.toggle('bold')
    const text = page.host.querySelector('[data-block="0"] p')!.firstChild as Text
    text.insertData(0, 'שש ')
    getSelection()!.setBaseAndExtent(text, 3, text, 6)
    page.formatting.toggle('bold')
    expect(page.formatting.looks.value.bold).toBe(false)
    getSelection()!.setBaseAndExtent(text, 0, text, 2)
    page.formatting.toggle('bold')
    expect(page.formatting.looks.value.bold).toBe(true)
  })

  it('formatting cleared, then a command at once: it acts on plain text', async () => {
    const page = await opened(['<span style="vertical-align: super; font-size: 32px; background-image: linear-gradient(red, red)">אבג</span>', 'דהו'], [{}, {}], true)
    await vi.waitFor(() => expect(page.formatting.runLooks.value).toMatchObject({ strike: true, superscript: true, sizePt: 24 }), 5000)      // (its row read)
    page.formatting.clearFormatting(false)
    expect(page.formatting.runLooks.value).toMatchObject({ strike: false, superscript: false, sizePt: null })
    page.formatting.toggleStrike()
    page.formatting.toggleVertAlign('superscript')
    page.formatting.applyFontSize(24)
    expect(page.formatting.runLooks.value).toMatchObject({ strike: true, superscript: true, sizePt: 24 })
    for (let answered = 0; answered < 4; answered++) {
      await vi.waitFor(() => expect(page.answers.length).toBeGreaterThan(answered), 5000)
      page.answers[answered]!.resolve()
    }
    expect(page.edits().slice(1)).toMatchObject([{ strike: true }, { vertAlign: 'superscript' }, { fontSizeHalfPoints: 48 }])
  })

  for (const isSelected of [true, false])
    it(`formatting cleared ${isSelected ? 'on a range' : 'at a caret'}, then grow font at once: a step from the size drawn`, async () => {
      const page = await opened(['<span style="font-size: 32px">אבג</span>', 'דהו'], [{}, {}], isSelected)
      page.formatting.clearFormatting(false)
      page.formatting.growFont(1)
      if (!isSelected) { expect(page.formatting.runLooks.value.sizePt).toBe(26); return }
      await vi.waitFor(() => expect(page.answers).toHaveLength(1), 5000)
      page.answers[0]!.resolve()
      await vi.waitFor(() => expect(page.edits()).toHaveLength(2), 5000)
      expect(page.edits()[1]).toMatchObject({ growSteps: 1, growBaseHalfPoints: 48 })
    })

  it('cleared and grown, the text never read again: what is typed after it is sent, the save ends', async () => {
    const page = await opened(HTML, [{}, {}], true)
    page.isFresh.value = false      // its read failed: the block stays as it was
    page.formatting.clearFormatting(false)
    page.formatting.growFont(1)
    for (let answered = 0; answered < 2; answered++) {
      await vi.waitFor(() => expect(page.answers.length).toBeGreaterThan(answered), 5000)
      page.answers[answered]!.resolve()
    }
    page.select(1)
    const typed = new InputEvent('beforeinput', { inputType: 'insertText', data: 'ש', bubbles: true, cancelable: true })
    page.host.dispatchEvent(typed)
    const saved = page.editor.flush()
    await vi.waitFor(() => expect(page.answers).toHaveLength(3), 5000)
    page.answers[2]!.resolve()
    await saved
    expect(page.edits()[2]).toMatchObject({ action: 'text', block: 1, text: 'ש' })
  })

  it('raised text and a note\'s number show the size of their run, not the smaller one they are drawn at', async () => {
    const raised = '<span style="font-size: 16px"><span style="vertical-align:super;font-size: 9.28px;line-height:0;">דהו</span></span>'
    const mixed = await opened([`<span style="font-size: 16px">אבג</span>${raised}<sup class="note-reference" style="font-size: 9.28px">1</sup>`, raised], [{}, {}], true)
    const [first, last] = [mixed.host.querySelector('span')!.firstChild!, mixed.host.querySelector('sup')!.firstChild!]
    getSelection()!.setBaseAndExtent(first, 0, last, 1)
    await vi.waitFor(() => expect(mixed.formatting.runLooks.value.sizePt).toBe(12))
    const inner = mixed.host.querySelector('[data-block="1"] span span')!.firstChild!
    getSelection()!.setBaseAndExtent(inner, 0, inner, 3)
    await vi.waitFor(() => expect(mixed.formatting.runLooks.value).toMatchObject({ sizePt: 12, superscript: true }))
  })

  it('text in a box anchored in raised text shows its own size', async () => {
    const page = await opened(['<span style="vertical-align:super;font-size: 9.28px;line-height:0;"><span class="text-box"><span style="font-size: 16px">אבג</span></span></span>', 'דהו'], [{}, {}], true)
    expect(page.formatting.runLooks.value.sizePt).toBe(12)
  })

  it('grow font: the new size shows at once, a second step from it', async () => {
    const page = await opened(['<span style="font-size: 16px">אבג</span>', 'דהו'], [{}, {}], true)
    page.formatting.growFont(1)
    expect(page.formatting.runLooks.value.sizePt).toBe(14)
    page.formatting.growFont(1)
    expect(page.formatting.runLooks.value.sizePt).toBe(16)
    page.formatting.applyFontSize(20)
    expect(page.formatting.runLooks.value.sizePt).toBe(20)
    page.formatting.growFont(-1)
    expect(page.formatting.runLooks.value.sizePt).toBe(18)
  })

  it('not made: the button is out again', async () => {
    const page = await opened(HTML, [{}, {}], true)
    page.formatting.toggleStrike()
    await vi.waitFor(() => expect(page.answers).toHaveLength(1))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    page.answers[0]!.reject(new Error('refused'))
    await vi.waitFor(() => expect(page.formatting.runLooks.value.strike).toBe(false))
  })
})

it('the document closed while its format is on the way: the selection of what is shown next stays', async () => {
  const page = await opened(['אבג', 'דהו'], [{}, {}], true)
  page.formatting.toggle('bold')
  await vi.waitFor(() => expect(page.answers).toHaveLength(1), 5000)
  page.host.remove()
  const next = document.body.appendChild(document.createElement('p'))
  next.textContent = 'xyz'
  getSelection()!.setBaseAndExtent(next.firstChild!, 0, next.firstChild!, 2)
  page.answers[0]!.resolve()
  await new Promise((resolve) => setTimeout(resolve, 1500))
  expect(getSelection()!.toString()).toBe('xy')
})

describe('the ribbon\'s boxes and menus, pressed at once after the caret moved', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  const HTML: [string, string] = ['<span style="font-size: 16px; font-family: Arial">אבג</span>', '<span style="font-size: 32px; font-family: David">דהו</span>']
  async function shown(looks: [Partial<FastDocViewParagraphLooks>, Partial<FastDocViewParagraphLooks>] = [{}, {}], isSelected = false) {
    const page = await opened(HTML, looks, isSelected)
    const root = document.body.appendChild(document.createElement('div'))
    root.className = 'fdv-ribbon'
    app = createApp({
      setup: () => { provideRibbonContext({ formatting: page.formatting, paragraph: page.paragraph, clipboard: null, editing: null, notes: null, styles: null, table: null }) },
      render: () => h(TextGroup),
    }).use(i18n)
    app.mount(root)
    await nextTick()
    return { ...page, control: (test: string) => root.querySelector<HTMLInputElement>(`[data-test="${test}"]`)! }
  }
  const pressOn = async (control: HTMLElement) => {
    // the ribbon keeps the focus in the text for all but its fields (FastDocViewRibbon keepFocusInText); jsdom's focus() moves the selection too
    control.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    if (control.matches('input, select, textarea')) control.focus()
    control.click()
    await nextTick()
  }

  it('the size and font boxes show the new place\'s, and Enter leaves it so', async () => {
    const page = await shown([{}, {}], true)
    expect(page.control('ribbon-font-size').value).toBe('12')
    page.select(1)
    const size = page.control('ribbon-font-size')
    await pressOn(size)
    expect([size.value, page.control('ribbon-font-name').value]).toEqual(['24', 'David'])
    size.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(await page.edit()).toMatchObject({ block: 1, fontSizeHalfPoints: 48 })
  })

  it('the list button takes a numbered paragraph\'s numbers off, the last kind shown being bullets', async () => {
    const page = await shown([{}, { listKind: 'number' }])
    page.select(1)
    page.control('ribbon-list').click()
    expect(await page.edit()).toMatchObject({ block: 1, list: 'none' })
  })

  it('the spacing menu says remove where the new paragraph has space', async () => {
    const page = await shown([{}, { spaceBefore: 240 }])
    page.select(1)
    await pressOn(page.control('ribbon-line-spacing'))
    const labels = (): string[] => [...document.querySelectorAll('.context-menu .item-label')].map((label) => label.textContent ?? '')
    await vi.waitFor(() => expect(labels()).toContain(t('fastDocView.paragraphGroup.removeSpaceBefore')), 3000)
  })
})
