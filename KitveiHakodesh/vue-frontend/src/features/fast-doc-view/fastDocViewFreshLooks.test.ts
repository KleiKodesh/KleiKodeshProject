// @vitest-environment jsdom
// A command that depends on how the text is now, pressed right after the caret moved: it acts on the new place, not on the look
// the ribbon still shows (read a moment after the caret).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { useFastDocViewEditor } from './useFastDocViewEditor'
import { useFastDocViewFormatting } from './useFastDocViewFormatting'
import { DEFAULT_LOOKS, useFastDocViewParagraph } from './useFastDocViewParagraph'
import type { FastDocViewParagraphLooks } from '@/webview-host/notebooksApi'

const TEXTS = ['אבג', 'דהו']
let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null; document.body.innerHTML = '' })

/** Two paragraphs drawn as `html`, the caret or selection in the first and its look shown; `looks`: the service's, per paragraph. */
async function opened(html: [string, string], looks: [Partial<FastDocViewParagraphLooks>, Partial<FastDocViewParagraphLooks>], isSelected = false) {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  host.innerHTML = html.map((text, index) => `<div class="paged-block" data-block="${index}" data-fast-doc-view-text-root><p class="fast-doc-view-block-text">${text}</p></div>`).join('')
  document.body.append(host)
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => TEXTS[block]!), knownText: (block: number) => TEXTS[block]!,
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: () => ({ kind: 'paragraph', html: '<p></p>' }), isBlockFresh: () => true, blockCount: ref(2),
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
    return { formatting, paragraph }
  })!
  select(0)
  await new Promise((resolve) => setTimeout(resolve, 400))       // the ribbon shows the first paragraph's look
  const edit = async () => {
    await vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
    return (session.edit.mock.calls as unknown[][])[0]!.find((one) => !!one && typeof one === 'object' && 'action' in one)
  }
  return { ...page, select, edit, asked, version }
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
