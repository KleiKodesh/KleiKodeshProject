// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useBookViewStore } from '@/stores/bookViewStore'
import { installUnsavedQuitGuard } from './unsavedQuitGuard'

/** The window's X with unsaved .docx edits (VS Code: electron-browser/workingCopyBackupTracker.ts). */
describe('quitting with unsaved edits', () => {
  let posted: string[]
  const confirmed = () => posted.filter((action) => action === 'unsavedQuitConfirmed').length
  const asked = () => useBookViewStore().pdfClosePending?.tabTitles ?? null
  const press = () => window.__khsAskUnsavedBeforeQuit!()
  /** A .docx whose save the test ends itself: with what it left unsaved, and whether it wrote the file. */
  function documentIn(tabId: string, savesByItself = false) {
    const file = { unsaved: true, saves: 0, discarded: 0, end: (_leaves: boolean, _isSaved = true) => {} }
    useBookViewStore().registerDocumentGuard(tabId, {
      key: tabId, title: tabId, hasUnsavedChanges: () => file.unsaved, pendingSave: () => null, savesByItself: () => savesByItself,
      save: () => new Promise((done) => { file.saves++; file.end = (leaves, isSaved = true) => { file.unsaved = leaves; done(isSaved) } }),
      discard: async () => { file.discarded++; file.unsaved = false }, revert: async () => {},
    })
    return file
  }
  const save = () => useBookViewStore().savePdfClosePending()
  beforeEach(() => {
    setActivePinia(createPinia())
    posted = []
    vi.stubGlobal('chrome', { webview: { postMessage: (message: { action: string }) => posted.push(message.action) } })
    installUnsavedQuitGuard()
  })

  it('a letter typed while "Save" saves keeps the app open, not asked again; the next X asks', async () => {
    const file = documentIn('a.docx')
    expect(press()).toBe('asked')
    let saved = save()
    file.end(true)                                // written, and a letter came meanwhile
    await saved
    expect([asked(), confirmed(), file.discarded]).toEqual([null, 0, 0])
    expect([press(), asked()]).toEqual(['asked', ['a.docx']])
    saved = save()
    file.end(false)
    await saved
    expect([asked(), confirmed(), file.discarded]).toEqual([null, 1, 0])
  })
  it('several files: "Save all" saves each, then closes', async () => {
    const files = [documentIn('a.docx'), documentIn('b.docx')]
    press()
    expect(asked()).toEqual(['a.docx', 'b.docx'])
    const saved = save()
    for (const file of files) { await vi.waitFor(() => expect(file.saves).toBe(1)); file.end(false) }
    await saved
    expect([confirmed(), files.map(({ discarded }) => discarded)]).toEqual([1, [0, 0]])
  })
  it('a save that failed keeps the app open', async () => {
    const file = documentIn('a.docx')
    press()
    const saved = save()
    file.end(true, false)
    await saved
    expect([asked(), confirmed(), file.discarded]).toEqual([null, 0, 0])
  })
  it('without saving: given up, then closed', async () => {
    const file = documentIn('a.docx')
    press()
    useBookViewStore().resolvePdfCloseConfirm(true)
    await vi.waitFor(() => expect(confirmed()).toBe(1))
    expect([file.discarded, file.saves]).toEqual([1, 0])
  })
  it('AutoSave on: saved without a question, one save for two presses', async () => {
    const file = documentIn('a.docx', true)
    expect([press(), press(), asked(), confirmed(), file.saves]).toEqual(['asked', 'asked', null, 0, 1])
    file.end(false)
    await vi.waitFor(() => expect(confirmed()).toBe(1))
    expect(asked()).toBeNull()
  })
  it('AutoSave on: only what is left after it is asked about', async () => {
    const [own, other] = [documentIn('a.docx', true), documentIn('b.docx')]
    press()
    own.end(false)
    await vi.waitFor(() => expect(asked()).toEqual(['b.docx']))
    expect([confirmed(), other.saves]).toEqual([0, 0])
  })
  it('nothing unsaved: closes at once', () => {
    expect([press(), confirmed()]).toEqual(['clean', 0])
  })
})
