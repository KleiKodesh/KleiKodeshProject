// @vitest-environment jsdom
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * The service ends while the document is edited, and is started again: its journal holds what it had made. The page goes on with the same text under the copy's new id, as after a save;
 * an edit it had no answer for is made once, whether the service had taken it or not, of whatever kind it is.
 */
const put = vi.hoisted(() => (texts: string[], at: number, count: number, ...lines: string[]) => [...texts.slice(0, at), ...lines, ...texts.slice(at + count)])
const service = vi.hoisted(() => ({ id: 0, stamp: 'file', texts: [] as string[], version: 0, place: '', saved: [] as string[], journal: [] as { place: string; texts: string[] }[], ends: null as null | 'before' | 'after', sent: [] as string[], opened: 0, away: 0, endsAtStart: null as null | 'started' | 'away' }))
vi.mock('@/webview-host/notebooksApi', async (original) => ({
  ...await original<object>(),
  fastDocViewEditHistory: async () => ({ undo: [], redo: [] }), fastDocViewKeptVersions: async () => [],
  fastDocViewParagraphText: async (_id: string, block: number) => service.texts[block],
  serviceIsThere: async () => { if (service.away > 0) { service.away--; throw new ServiceUnavailableError('NotRunning') } },
  fastDocViewEdit: async (id: string, action: FastDocViewEditAction) => {
    if (service.away > 0) { service.away--; throw new ServiceUnavailableError('NotRunning') }
    const notOpen = () => new Error('FastDocViewSourceChanged: the document is not open')
    if (id !== `copy ${service.id}`) throw notOpen()
    if (action.action === 'start') {
      if (service.endsAtStart) {
        const isAway = service.endsAtStart === 'away'
        service.endsAtStart = null
        service.id++
        if (!isAway) throw notOpen()
        service.away = 2
        throw new ServiceUnavailableError('NotRunning')
      }
      const at = service.journal.findIndex((one) => one.place === action.journalPlace)
      if (at >= 0) service.journal.length = at + 1
      else if (action.journalPlace === '') service.journal = []
      const last = service.journal.at(-1)
      service.texts = last?.texts ?? service.saved
      service.place = last?.place ?? ''
      service.version = action.version !== undefined && service.place === action.journalPlace ? action.version : last ? 1 : 0
    } else if (action.action !== 'flush') {
      service.sent.push(action.action)
      const ends = service.ends
      service.ends = null
      if (ends !== 'before') {
        const at = 'block' in action ? action.block : 0, one = service.texts[at] ?? ''
        if (action.action === 'text') service.texts = put(service.texts, at, 1, one.slice(0, action.offset) + action.text + one.slice(action.offset + action.length))
        else if (action.action === 'split') service.texts = put(service.texts, at, 1, one.slice(0, action.offset), one.slice(action.offset))
        else if (action.action === 'join') service.texts = put(service.texts, at, 2, one + service.texts[at + 1])
        else if (action.action === 'undo') service.texts = service.journal.at(-2)?.texts ?? service.saved
        else service.texts = put(service.texts, at, 1, `${one}+${action.action}`)
        service.place = `salt-${service.journal.length + 1}`
        service.journal.push({ place: service.place, texts: service.texts })
        service.version++
      }
      if (ends) { service.id++; throw notOpen() }
    }
    return { fileStamp: service.stamp, blockCount: service.texts.length, version: service.version, journalPlace: service.place, caretBlock: 'block' in action ? action.block : -1, caretOffset: 1,
      hasEdits: service.journal.length > 0, canUndo: service.journal.length > 0, canRedo: false, recovered: service.journal.length > 0, droppedEdits: false, unformattedRuns: 0, skippedTables: 0 }
  },
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/webview-host/fastDocViewApi', async (original) => ({ ...await original<object>(),
  fastDocViewApi: { open: async () => { service.opened++; return { documentId: `copy ${service.id}`, fileStamp: service.stamp, blockCount: service.saved.length, version: 0, sectionsVersion: 1, stylesheet: '' } }, close: async () => {} } }))

import { createPinia, setActivePinia } from 'pinia'
import { ServiceUnavailableError } from '@/webview-host/serviceAvailability'
import { fastDocViewApi } from '@/webview-host/fastDocViewApi'
import { acquireSharedOpen } from '@/features/fast-doc-view/fastDocViewSharedOpens'
import { heldFile, useNotebookDocument } from './useNotebookDocument'

describe('the service ended with an edit unanswered, and was started again', () => {
  let count = 0
  const open = async () => {
    setActivePinia(createPinia())
    Object.assign(service, { id: service.id + 1, texts: ['one', 'two', 'three'], saved: ['one', 'two', 'three'], journal: [], place: '', version: 0, ends: null, sent: [], stamp: 'file', away: 0, endsAtStart: null })
    const filePath = `ended-${++count}.docx`, notebook = useNotebookDocument(), redrawn = vi.fn(), opensAgain = vi.fn(() => ({ asked: [], count: 3 }))
    notebook.attachDrawer({ shapeOf: (action) => ({ before: service.texts.length, last: 'endBlock' in action ? action.endBlock : 'block' in action ? action.block : -1 }), beforeRedraw: () => {}, redrawn, opensAgain, flush: async () => {} })
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath })
    const reader = await acquireSharedOpen(fastDocViewApi, filePath, 'reader'), replaced = vi.fn(), changed = vi.fn()
    reader.onReplaced(replaced)
    reader.onContentChanged(changed)
    redrawn.mockClear()
    return { notebook, redrawn, opensAgain, replaced, changed, reader, filePath }
  }
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  const letter = { action: 'text', block: 1, offset: 1, length: 0, text: 'x' } as const
  const EDITS: [string, FastDocViewEditAction, string[]][] = [
    ['a letter', letter, ['one', 'txwo', 'three']],
    ['a letter over two', { action: 'text', block: 1, offset: 0, length: 2, text: 'x' }, ['one', 'xo', 'three']],
    ['the same letter over itself', { action: 'text', block: 1, offset: 0, length: 1, text: 't' }, ['one', 'two', 'three']],
    ['an Enter', { action: 'split', block: 1, offset: 1 }, ['one', 't', 'wo', 'three']],
    ['a join', { action: 'join', block: 0 }, ['onetwo', 'three']],
    ['a note', { action: 'insertNote', block: 1, offset: 1 }, ['one', 'two+insertNote', 'three']],
    ['an undo', { action: 'undo' }, ['one', 'two', 'three']],
  ]
  for (const ends of ['before', 'after'] as const) for (const [name, action, texts] of EDITS) it(`${name}, which it ${ends === 'after' ? 'had made' : 'had not'}: made once, nothing drawn again`, async () => {
    const t = await open()
    if (name === 'an undo') await t.notebook.edit({ action: 'text', block: 0, offset: 0, length: 0, text: 'Q' })
    t.changed.mockClear()
    service.ends = ends
    const opens = t.notebook.opens(), asked = vi.fn(() => action)
    const result = await t.notebook.edit(action, undefined, undefined, asked)
    expect(service.texts).toEqual(texts)
    expect(result.caretBlock).toBe('block' in action ? action.block : -1)      // (the edit's own answer)
    expect([t.redrawn, t.opensAgain].map((one) => one.mock.calls.length)).toEqual([0, 0])
    expect([t.notebook.opens(), t.notebook.summary.value!.documentId, t.replaced.mock.calls.length, t.reader.documentId]).toEqual([opens, `copy ${service.id}`, 1, `copy ${service.id}`])
    await t.notebook.edit({ ...letter, block: 0 }, undefined, undefined, () => ({ ...letter, block: 0 }))      // (and the next goes on)
    expect(service.texts[0]).toBe(texts[0]!.slice(0, 1) + 'x' + texts[0]!.slice(1))
    await t.notebook.close()
  })
  it('a window that only reads finds it first: the editor brings it back, both go on, and an edit over text pressed then is made', async () => {
    const t = await open(), opens = t.notebook.opens(), opened = service.opened
    await t.notebook.edit(letter, undefined, undefined, () => letter)
    service.id++
    const over = { action: 'text', block: 1, offset: 0, length: 2, text: 'Q' } as const
    await Promise.all([t.reader.bringsBack!(t.reader.documentId), t.notebook.edit(over, undefined, undefined, () => t.notebook.opens() === opens ? over : null)])
    expect(service.texts).toEqual(['one', 'Qwo', 'three'])
    expect([service.opened - opened, t.reader.documentId, t.redrawn.mock.calls.length]).toEqual([1, `copy ${service.id}`, 0])
    await t.notebook.close()
  })
  it.each(['started', 'away'] as const)('ended again as the file was opened again (%s): the same once more, the edit made once, nothing drawn again', async (how) => {
    const t = await open()
    await t.notebook.edit(letter, undefined, undefined, () => letter)
    service.ends = 'after'
    service.endsAtStart = how
    await t.notebook.edit({ action: 'split', block: 1, offset: 2 }, undefined, undefined, () => ({ action: 'split', block: 1, offset: 2 }))
    expect([service.texts, t.reader.documentId]).toEqual([['one', 'tx', 'wo', 'three'], `copy ${service.id}`])
    expect([t.redrawn.mock.calls.length, t.opensAgain.mock.calls.length]).toEqual([0, 0])
    await t.notebook.close()
  })
  it('the service away for longer than a call waits for it: the edits wait and are made in order, each once', async () => {
    const t = await open()
    service.id++
    service.away = 3
    const made = [t.notebook.edit(letter, undefined, undefined, () => letter), t.notebook.edit({ action: 'split', block: 1, offset: 2 }, undefined, undefined, () => ({ action: 'split', block: 1, offset: 2 }))]
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect([service.sent, heldFile({ folder: '', categoryPath: [], title: 'x', filePath: t.filePath }).hasUnsavedChanges()]).toEqual([[], true])
    await Promise.all(made)
    expect([service.texts, service.sent]).toEqual([['one', 'tx', 'wo', 'three'], ['text', 'split']])
    expect(t.redrawn).not.toHaveBeenCalled()
    await t.notebook.close()
  })
  it.each(['between two tries', 'during the first'])('a close asked for while it is away (%s) does not hang: what waits fails and is told, and what is typed after it waits again', async (asked) => {
    const t = await open(), file = heldFile({ folder: '', categoryPath: [], title: 'x', filePath: t.filePath })
    service.away = Infinity
    const edited = t.notebook.edit(letter, { text: 'txwo' }, undefined, () => letter).catch((error) => error)
    if (asked === 'between two tries') await new Promise((resolve) => setTimeout(resolve, 50))
    await expect(file.pendingSave()).rejects.toThrow('could not be put')
    expect(await edited).toBeInstanceOf(ServiceUnavailableError)
    const after = t.notebook.edit({ ...letter, block: 0 }, undefined, undefined, () => ({ ...letter, block: 0 }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    service.away = 0
    await after
    expect(service.texts).toEqual(['oxne', 'two', 'three'])
    await t.notebook.close()
  })
  it('the file another one meanwhile: opened again, the views asked where they are', async () => {
    const t = await open()
    service.ends = 'before'
    service.stamp = 'another'
    service.saved = ['new', 'one', 'two', 'three']
    service.texts = service.saved
    let asked = 0
    const over = { action: 'text', block: 1, offset: 0, length: 2, text: 'x' } as const, edited = t.notebook.edit(over, undefined, undefined, () => asked++ === 0 ? over : null)
    await expect(edited).rejects.toThrow()
    expect([t.notebook.opens(), t.opensAgain.mock.calls.length]).toEqual([1, 1])
    await t.notebook.close()
  })
})
