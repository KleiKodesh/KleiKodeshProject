// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

const service = vi.hoisted(() => ({ calls: [] as string[], finders: new Map<string, string>(), looks: new Map<string, number>() }))
vi.mock('@/webview-host/notebooksApi', async (original) => ({
  ...await original<object>(),
  fastDocViewEdit: vi.fn(async (_id: string, action: { action: string }) => {
    service.calls.push(action.action)
    return { blockCount: 10, hasEdits: false, recovered: false, droppedEdits: false }
  }),
  fastDocViewEditHistory: async () => ({ undo: [], redo: [] }),
  // a slow match: found in the third step of the same finder, each over when its time is
  fastDocViewFindPlain: vi.fn(async (_id: string, find: { query: string }, fromBlock: number, _from: number, _end: number, _to: number, _limit: number, more: { finder: string }) => {
    service.calls.push(find.query)
    service.finders.set(find.query, more.finder)
    const looks = (service.looks.get(more.finder) ?? 0) + 1
    service.looks.set(more.finder, looks)
    await new Promise((resolve) => setTimeout(resolve, 5))
    return looks < 3 ? { places: [], nextBlock: fromBlock } : { places: [fromBlock, 0], nextBlock: -1 }
  }),
}))
vi.mock('@/webview-host/fastDocViewApi', async (original) => ({
  ...await original<object>(),
  fastDocViewApi: {
    close: async () => {}, headings: async () => [], scan: async () => ({ knownBlockCount: 10, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0 }),
    blocks: async (_id: string, first: number, count: number) => ({ version: 0, blockCount: 10, blocks: Array.from({ length: Math.min(count, 10 - first) }, (_, i) => ({ index: first + i, kind: 'paragraph', html: '<p>a</p>', notes: [] })) }),
  },
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 10 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: vi.fn() })),
}))

import { useNotebookDocument } from './useNotebookDocument'

describe('two windows of one notebook, each at a slow match', () => {
  it('both searches get to their ends, in turn, each known as its own, and an edit goes in between', async () => {
    const views = [useNotebookDocument(), useNotebookDocument()]
    for (const view of views) await view.load({ folder: '', categoryPath: [], title: 'one', filePath: 'one.docx' })
    await views[0]!.settled()
    service.calls.length = 0
    const finds = views.map(async (view, i) => {
      for (let steps = 1; steps < 20; steps++) {
        const step = await view.findPlain({ query: `find ${i}`, matchCase: false, wholeWord: false, isRegex: true }, 3, 0, 9, 9, 10)
        if (step.nextBlock < 0) return [steps, step.places]
      }
      return 'without an end'
    })
    const edit = views[1]!.edit({ action: 'split', block: 0, offset: 0 })
    expect(await Promise.all(finds)).toEqual([[3, [3, 0]], [3, [3, 0]]])
    await edit
    expect(service.calls).toEqual(['find 0', 'find 1', 'split', 'find 0', 'find 1', 'find 0', 'find 1'])
    expect(service.finders.get('find 0')).not.toBe(service.finders.get('find 1'))
    for (const view of views) await view.close()
  })
})
