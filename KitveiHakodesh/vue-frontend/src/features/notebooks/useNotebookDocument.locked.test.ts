// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { effectScope } from 'vue'

/*
 * A file its owner locked, with edits an earlier session left unsaved, shown in a reading tab and in the notebook view at once: one
 * copy in the service for all (the real fastDocViewSharedOpens), so each shows the recovered edits, and the last to go closes it.
 */
const service = vi.hoisted(() => ({ text: 'first line', id: 'copy 1', opens: 0, closed: [] as string[], held: true }))
vi.mock('@/webview-host/fastDocViewApi', async (original) => {
  const summary = () => ({
    documentId: service.id, blockCount: 1, knownBlockCount: 1, isIndexComplete: true, isRightToLeft: false, stylesheet: '',
    headingCount: 0, footnoteCount: 0, endnoteCount: 0, sections: [],
  })
  return {
    ...await original<object>(),
    fastDocViewApi: {
      open: async () => { service.opens++; return summary() },
      blocks: async () => [{ index: 0, kind: 'paragraph', html: service.text, notes: [] }],
      headings: async () => [], weights: async () => Int32Array.from([10]), notes: async () => [], noteBlocks: async () => new Int32Array(),
      sections: async () => [], scan: async () => ({ knownBlockCount: 1, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0 }),
      close: async (id: string) => { service.closed.push(id) },
    },
  }
})
vi.mock('@/webview-host/notebooksApi', async (original) => ({
  ...await original<object>(),
  fastDocViewEdit: async (_id: string, { action }: { action: string }) => {
    if (action === 'start' && service.held) service.text = 'left first line'
    return { blockCount: 1, hasEdits: service.held, recovered: service.held && action === 'start', droppedEdits: false, protection: 'readOnly' }
  },
  fastDocViewSaveEdits: async () => {
    Object.assign(service, { held: false, id: 'copy 2' })
    return { summary: { documentId: 'copy 2', blockCount: 1, knownBlockCount: 1, isIndexComplete: true }, changedOutside: false }
  },
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))

import { fastDocViewApi } from '@/webview-host/fastDocViewApi'
import { useFastDocViewDocument } from '@/features/fast-doc-view/useFastDocViewDocument'
import { useNotebookDocument } from './useNotebookDocument'

const PATH = 'C:/locked.docx'

/** A page that reads PATH: a reader tab, or the view the notebook shows of a locked file. */
async function reading() {
  const scope = effectScope()
  const document = scope.run(() => useFastDocViewDocument({ api: fastDocViewApi }))!
  await document.open(PATH)
  const shows = async () => { await document.ensureBlocks(0, 1); return document.blockAt(0)?.html }
  return { document, shows, stop: () => scope.stop() }
}

it('shows the recovered edits in every view of the one copy, and closes it with the last view', async () => {
  const tab = await reading()
  expect(await tab.shows()).toBe('first line')

  const notebook = useNotebookDocument()
  const notices: string[] = []
  notebook.onNotice((notice) => notices.push(notice))
  await notebook.load({ folder: '', categoryPath: [], title: 'locked', filePath: PATH })
  expect([notebook.protection.value, notices]).toEqual(['readOnly', ['recovered']])
  const locked = await reading()
  expect(await locked.shows()).toBe('left first line')
  await vi.waitFor(async () => expect(await tab.shows()).toBe('left first line'))
  expect(service.opens).toBe(1)

  // the user keeps and saves them: every view follows the saved copy
  notebook.keepRecovered()
  expect(await notebook.saveHeld()).toBe(true)
  await vi.waitFor(() => expect([tab.document.summary.value?.documentId, locked.document.summary.value?.documentId]).toEqual(['copy 2', 'copy 2']))
  expect([await tab.shows(), await locked.shows(), service.opens]).toEqual(['left first line', 'left first line', 1])

  locked.stop()
  await notebook.close()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(service.closed).toEqual([])
  tab.stop()
  await vi.waitFor(() => expect(service.closed).toEqual(['copy 2']))
})
