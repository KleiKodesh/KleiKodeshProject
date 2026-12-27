// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

/** The service: 300 paragraphs; `failing`: the actions it refuses now; `breaks`: a split is made, then fails; blocks from `hangsFrom` on are never answered. */
const service = vi.hoisted(() => ({
  texts: [] as string[], version: 0, failing: new Set<string>(), breaks: false, hangsFrom: Infinity, saves: 0, asked: [] as [number, number][],
  counted() { return { documentId: 'one', blockCount: this.texts.length, knownBlockCount: this.texts.length, isIndexComplete: true, isRightToLeft: true, stylesheet: '', headingCount: 0, footnoteCount: 0, endnoteCount: 0, version: this.version } },
}))
vi.mock('@/webview-host/fastDocViewApi', async (original) => ({
  ...await original<object>(),
  fastDocViewApi: {
    open: async () => service.counted(), close: async () => {}, headings: async () => [],
    scan: async () => ({ knownBlockCount: service.texts.length, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0 }),
    weights: async () => new Int32Array(service.texts.length),
    blocks: async (_id: string, first: number, count: number) => {
      service.asked.push([first, count])
      if (first >= service.hangsFrom) return new Promise(() => {})
      return { version: service.version, blockCount: service.texts.length, blocks: service.texts.slice(first, first + count).map((text, i) => ({ index: first + i, kind: 'paragraph', html: `<p>${text}</p>`, notes: [] })) }
    },
  },
}))
vi.mock('@/webview-host/notebooksApi', async (original) => ({
  ...await original<object>(),
  fastDocViewParagraphText: async (_id: string, block: number) => service.texts[block],
  fastDocViewParagraphLooks: async () => null, fastDocViewQuickStyles: async () => null,
  fastDocViewEdit: async (_id: string, action: { action: string; block: number; offset: number }) => {
    if (service.failing.has(action.action)) throw new Error(`${action.action} failed`)
    if (action.action === 'split') {
      service.version++
      service.texts.splice(action.block, 1, service.texts[action.block]!.slice(0, action.offset), service.texts[action.block]!.slice(action.offset))
      if (service.breaks) throw new Error('split broke')
    }
    return { blockCount: service.texts.length, version: service.version, caretBlock: -1, hasEdits: action.action === 'split', canUndo: false, canRedo: false, recovered: false, droppedEdits: false, unformattedRuns: 0, skippedTables: 0 }
  },
  fastDocViewEditHistory: async () => {
    if (service.failing.has('history')) throw new Error('history failed')
    return { undo: [], redo: [] }
  },
  fastDocViewSaveEdits: async () => {
    service.saves++
    return { summary: { ...service.counted(), documentId: `saved-${service.saves}` }, changedOutside: false, cannotOverwrite: false, historyKept: true }
  },
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { fastDocViewApi } from '@/webview-host/fastDocViewApi'
import { useFastDocViewDocument } from '@/features/fast-doc-view/useFastDocViewDocument'
import { useFastDocViewEditor } from '@/features/fast-doc-view/useFastDocViewEditor'
import type { FastDocViewEditingSession } from '@/features/fast-doc-view/fastDocViewEditing'
import { useNotebookDocument } from './useNotebookDocument'

let scope = effectScope()
beforeEach(() => {
  scope = effectScope()
  service.texts = Array.from({ length: 300 }, (_, i) => `p${i}`)
  service.failing.clear()
  service.breaks = false
  service.hangsFrom = Infinity
  service.asked.length = service.version = service.saves = 0
})
afterEach(() => { scope.stop(); document.body.innerHTML = '' })

const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

/** The notebook open in an editor, the caret in block 4. `pressEnter(drawn)`: an Enter there; `drawn` runs once it is drawn, before the file has it. */
async function openedEditor(filePath = 'C:/again.docx') {
  const notebook = scope.run(() => useNotebookDocument())!
  await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath })
  const session = {
    filePath, edit: notebook.edit, drawLocally: notebook.drawLocally, paragraphText: notebook.paragraphText, knownText: notebook.knownText,
    save: notebook.save, noteTyped: notebook.noteTyped, isLocked: () => false, reloadAll: notebook.reloadAll, recoverCopy: notebook.recover, selectionText: notebook.selectionText,
    paragraphLooks: notebook.paragraphLooks, quickStyles: notebook.quickStyles, editHistory: notebook.editHistory, settled: notebook.settled,
    attachEditor: notebook.attachDrawer,
  } as unknown as FastDocViewEditingSession
  const view = scope.run(() => useFastDocViewDocument({ api: fastDocViewApi, recoverCopy: session.recoverCopy }))!
  await view.open(filePath)
  await view.ensureBlocks(0, 20)
  const host = document.createElement('div')
  host.contentEditable = 'true'
  const row = document.createElement('div')
  row.className = 'paged-block'
  row.dataset.block = '4'
  row.setAttribute('data-fast-doc-view-text-root', '')
  row.innerHTML = '<p>p4</p>'
  host.append(row)
  document.body.append(host)
  scope.run(() => useFastDocViewEditor({
    session, fastDocument: view, host: ref(host), blockElement: (index) => index === 4 ? row : null, revealIndex: () => {}, scrollToIndex: () => {},
  }))
  await wait()
  const text = row.querySelector('p')!.firstChild!
  getSelection()!.collapse(text, 1)
  document.dispatchEvent(new Event('selectionchange'))
  await notebook.paragraphText(4)
  const pressEnter = (drawn: () => void) => {
    const event = new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true })
    Object.defineProperty(event, 'getTargetRanges', { value: () => [{ startContainer: text, startOffset: 1, endContainer: text, endOffset: 1, collapsed: true }] })
    const stop = view.onSpliced(() => { stop(); queueMicrotask(drawn) })
    host.dispatchEvent(event)
  }
  return { notebook, view, pressEnter }
}

it('an Enter the service fails and the drawing again after it fails too: the reader sees the error, no ask waits for ever, "try again" draws the file', async () => {
  const { notebook, view, pressEnter } = await openedEditor()
  service.failing.add('split').add('flush').add('history')
  service.asked.length = 0
  let there = 'not drawn'
  pressEnter(() => {
    there = 'waits'          // the Enter drawn at once: asked for right then
    void view.ensureBlocks(200, 220).then(() => { there = 'had' }, () => { there = 'failed' })
  })
  await wait(100)
  expect(there).toBe('had')
  expect(view.unacknowledgedDraws()).toBe(0)
  expect(view.asksUnderWay()).toBe(0)
  expect(String(view.readError.value)).toContain('history failed')
  expect(view.blockCount.value).toBe(300)          // the file has no such paragraph
  expect(view.isBlockFresh(200)).toBe(false)          // drawn one row down: the scroller asks for its window again (refetchVersion)
  await view.ensureBlocks(200, 220)
  await wait()
  expect(view.blockAt(200)?.html).toBe('<p>p200</p>')

  await view.retryRead()          // still failing: still told
  await wait()
  expect(String(view.readError.value)).toContain('history failed')

  service.failing.clear()
  await view.retryRead()
  await wait()
  expect(view.readError.value).toBeNull()
  await view.ensureBlocks(0, 20)
  await wait()
  expect(view.asksUnderWay()).toBe(0)
  expect(view.blockAt(4)?.html).toBe('<p>p4</p>')
  await notebook.close()
})

it('a read of blocks that is never answered holds back neither the next edit nor the save', async () => {
  const { notebook, view, pressEnter } = await openedEditor()
  service.hangsFrom = 150
  pressEnter(() => { void view.ensureBlocks(200, 220).catch(() => {}) })          // a jump while the Enter is on its way
  await wait(50)
  expect(service.asked.some(([first]) => first >= 150)).toBe(true)
  const inTime = <T>(work: Promise<T>) => Promise.race([work, wait(1000).then(() => { throw new Error('held back') })])
  await inTime(notebook.edit({ action: 'split', block: 10, offset: 1 }))
  expect(service.texts).toHaveLength(302)
  await inTime(notebook.save())
  expect(service.saves).toBe(1)
  await notebook.close()
})

for (const isKnown of [true, false])
  it(`an edit that fails after the service made it${isKnown ? '' : ', and asking what it left fails too'}: the view shows what the file holds`, async () => {
    const { notebook, view } = await openedEditor()
    service.breaks = true
    if (!isKnown) service.failing.add('flush')
    const textBefore = await notebook.paragraphText(31)
    await expect(notebook.edit({ action: 'split', block: 30, offset: 1 })).rejects.toThrow('split broke')
    expect(await notebook.paragraphText(31)).toBe(service.texts[31])          // what the next typing there is worked out on
    expect(service.texts[31]).not.toBe(textBefore)
    await view.ensureBlocks(20, 40)          // the scroller's, as refetchVersion tells it
    await wait()
    expect(view.blockCount.value).toBe(301)
    await view.ensureBlocks(20, 40)
    await wait()
    expect(view.blockAt(31)?.html).toBe('<p>30</p>')
    expect(view.asksUnderWay()).toBe(0)
    service.breaks = false
    service.failing.clear()
    await notebook.close()
  })

it('an edit that failed after the service made it and was never told: the next edit draws the view whole, not by its own blocks', async () => {
  const { notebook, view } = await openedEditor()
  await view.ensureBlocks(20, 40)
  service.breaks = true
  service.failing.add('flush')
  await expect(notebook.edit({ action: 'split', block: 30, offset: 1 })).rejects.toThrow('split broke')
  service.breaks = false
  service.failing.clear()
  await notebook.edit({ action: 'split', block: 100, offset: 1 })
  expect(view.blockCount.value).toBe(302)
  await view.ensureBlocks(20, 40)
  await wait()
  expect(view.blockAt(31)?.html).toBe('<p>30</p>')
  expect(view.blockAt(35)?.html).toBe('<p>p34</p>')
  await notebook.close()
})

it('an Enter drawn in one view: another view of the file keeps and moves its blocks, and reads again only the two the Enter made', async () => {
  const file = 'C:/two views.docx'          // its own: a file closed with edits not saved (AutoSave off, the tests above) stays open as it was
  const other = scope.run(() => useNotebookDocument())!
  await other.load({ folder: '', categoryPath: [], title: 'x', filePath: file })
  const { notebook, pressEnter } = await openedEditor(file)
  const shown = scope.run(() => useFastDocViewDocument({ api: fastDocViewApi }))!
  await shown.open(file)
  await shown.ensureBlocks(0, 20)
  await wait()
  const redrawn = vi.fn(() => shown.redrawFromFile())
  other.attachDrawer({ shapeOf: () => ({ before: shown.blockCount.value, last: -1 }), beforeRedraw: () => {}, redrawn, flush: async () => {} })
  pressEnter(() => {})
  await wait(50)
  expect(service.texts).toHaveLength(301)
  expect(redrawn).not.toHaveBeenCalled()
  expect(shown.blockCount.value).toBe(301)
  expect(shown.isBlockFresh(2)).toBe(true)          // before the Enter: nothing of it changed
  expect(shown.blockAt(6)?.html).toBe('<p>p5</p>')          // after it: in its new place, and as the file has it
  expect(shown.isBlockFresh(6)).toBe(true)
  expect([4, 5].map((index) => shown.isBlockFresh(index))).toEqual([false, false])
  service.asked.length = 0
  await shown.ensureBlocks(0, 20)
  await wait()
  expect(service.asked).toEqual([[4, 2]])
  expect([3, 4, 5, 6].map((index) => shown.blockAt(index)?.html)).toEqual(['<p>p3</p>', '<p>p</p>', '<p>4</p>', '<p>p5</p>'])
  await notebook.close()
  await other.close()
})
