// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const service = vi.hoisted(() => ({ calls: [] as string[], running: new Map<string, () => void>() }))
vi.mock('@/webview-host/notebooksApi', async (original) => ({
  ...await original<object>(),
  fastDocViewEdit: vi.fn(async (_id: string, action: { action: string }) => {
    service.calls.push(action.action)
    return { blockCount: 1, hasEdits: false, recovered: false, droppedEdits: false }
  }),
  // a step at a match without an end: it answers once it is stopped
  fastDocViewFindPlain: vi.fn((_id: string, _find: object, fromBlock: number, _from: number, _end: number, _to: number, _limit: number, more: { stopId: string }) => {
    service.calls.push('find')
    return new Promise((resolve) => service.running.set(more.stopId, () => resolve({ places: [], nextBlock: fromBlock })))
  }),
  fastDocViewStop: vi.fn(async (stopId: string) => { service.calls.push('stop'); service.running.get(stopId)?.() }),
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: vi.fn() })),
}))

import { useNotebookDocument } from './useNotebookDocument'

afterEach(() => { service.calls.length = 0; service.running.clear() })

describe('a find step at a match without an end', () => {
  const find = { query: '(a+)+b', matchCase: false, wholeWord: false, isRegex: true }
  async function open(name: string) {
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: name, filePath: `${name}.docx` })
    await notebook.settled()
    service.calls.length = 0
    return notebook
  }

  it('does not hold up an edit given while it runs, nor one given before it began', async () => {
    const notebook = await open('edit')
    const step = notebook.findPlain(find, 3, 0, 9, 9, 10)
    await vi.waitFor(() => expect(service.calls).toEqual(['find']))
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    expect(service.calls).toEqual(['find', 'stop', 'split'])
    expect(await step).toEqual({ places: [], nextBlock: 3 })
    service.calls.length = 0
    const second = notebook.findPlain(find, 4, 0, 9, 9, 10)
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    expect([service.calls, (await second).nextBlock]).toEqual([['find', 'stop', 'split'], 4])
    await notebook.close()
  })

  it('is ended when it is not wanted any more, once; one that is over is not', async () => {
    const notebook = await open('end')
    notebook.endFindStep()
    const step = notebook.findPlain(find, 3, 0, 9, 9, 10)
    await vi.waitFor(() => expect(service.calls).toEqual(['find']))
    notebook.endFindStep()
    notebook.endFindStep()
    await step
    notebook.endFindStep()
    expect(service.calls).toEqual(['find', 'stop'])
    await notebook.close()
  })
})
