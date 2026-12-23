// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

/*
 * Another program (Word) saved the file while nothing here was unsaved: the first call on it opens it again
 * (useNotebookDocument onOpenCopy), whatever call that is. An edit over text chosen before is not made on the new file.
 */
const service = vi.hoisted(() => ({ open: 0, changed: false, edits: [] as Record<string, unknown>[], calls: [] as string[] }))
vi.mock('@/webview-host/notebooksApi', async (original) => {
  /** Refused on a copy the file changed under, as the service does. */
  const on = (documentId: string, call: string) => {
    service.calls.push(call)
    if (service.changed && documentId === `copy ${service.open}`) { service.changed = false; service.open++; throw new Error('FastDocViewSourceChanged: the file changed') }
    if (documentId !== `copy ${service.open}`) throw new Error('FastDocViewSourceChanged: not open')
  }
  return {
    ...await original<object>(),
    fastDocViewEdit: vi.fn(async (id: string, action: Record<string, unknown>) => {
      on(id, String(action.action))
      if (!['start', 'flush'].includes(String(action.action))) service.edits.push(action)
      return { blockCount: 3, caretBlock: -1, hasEdits: false, canUndo: true, canRedo: false, recovered: false, droppedEdits: false, unformattedRuns: 0, skippedTables: 0 }
    }),
    fastDocViewSelectionText: vi.fn(async (id: string) => { on(id, 'selectionText'); return `text of ${id}` }),
    fastDocViewSelectionHtml: vi.fn(async (id: string) => { on(id, 'selectionHtml'); return '<p></p>' }),
    fastDocViewParagraphText: vi.fn(async (id: string, block: number) => { on(id, 'paragraphText'); return ['one', 'two', 'three'][block] }),
  }
})
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => {
    const documentId = `copy ${service.open}`
    return { documentId, summary: { documentId, blockCount: 3 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), noteContentChanged: vi.fn() }
  }),
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
const showToast = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useToast', () => ({ showToast }))

import { useFastDocViewEditor } from '@/features/fast-doc-view/useFastDocViewEditor'
import { useNotebookDocument } from './useNotebookDocument'

let stop: (() => Promise<void>) | null = null
afterEach(async () => { await stop?.(); stop = null; showToast.mockClear(); Object.assign(service, { changed: false, edits: [], calls: [] }) })

async function open(name: string) {
  const notebook = useNotebookDocument()
  await notebook.load({ folder: '', categoryPath: [], title: name, filePath: `${name}.docx` })
  notebook.attachDrawer({ shapeOf: (action) => ({ before: 3, last: 'endBlock' in action ? action.endBlock ?? 0 : 0 }), beforeRedraw: () => {}, redrawn: () => {}, flush: async () => {} })
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  host.innerHTML = ['one', 'two', 'three'].map((text, index) => `<div data-index="${index}"><div data-fast-doc-view-text-root><p>${text}</p></div></div>`).join('')
  document.body.append(host)
  const written: string[] = []
  const clipboard = { writeText: vi.fn(async (text: string) => { written.push(text) }) }
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: clipboard })
  const scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({
    session: { ...notebook, selectionHtml: undefined, filePath: 'x.docx', recoverCopy: notebook.recover, attachEditor: () => {} } as never,
    fastDocument: {
      blockAt: (index: number) => index < 3 ? { kind: 'paragraph', html: '' } : undefined, isBlockFresh: () => true, blockCount: ref(3),
      drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(), onSpliced: () => () => {}, onWholeChange: () => () => {},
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
  await notebook.settled()
  service.edits.length = 0
  return { notebook, editor, host, select, press, written, clipboard }
}

/** The file saved by another program from here on. */
const savedOutside = () => { service.changed = true }
const told = () => vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(1), 3000)

describe('the file saved by another program, and an edit over text chosen before', () => {
  it('a cut whose own read opens it again: nothing copied or deleted, told', async () => {
    const t = await open('read')
    t.select(0, 1, 1, 2)
    savedOutside()
    t.editor.cutSelection()
    await told()
    expect(service.calls).toContain('selectionText')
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
  it('a cut after the file was opened again deletes what is selected now', async () => {
    const t = await open('after')
    savedOutside()
    await t.notebook.selectionText(0, 0, 0, 1)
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
  it('text typed at a caret goes in', async () => {
    const t = await open('caret')
    savedOutside()
    await t.notebook.edit({ action: 'text', block: 0, offset: 1, length: 0, text: 'x' })
    expect(service.edits.length).toBe(1)
  })
})
