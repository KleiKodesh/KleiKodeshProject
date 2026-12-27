// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  function documentIn(tabId: string, savesByItself = false, name = tabId) {
    const file = { unsaved: true, saves: 0, discarded: 0, end: (_leaves: boolean, _isSaved = true) => {}, running: null as Promise<void> | null, discard: async () => { file.discarded++; file.unsaved = false } }
    useBookViewStore().registerDocumentGuard(tabId, {
      key: tabId, title: name, hasUnsavedChanges: () => file.unsaved, pendingSave: () => file.running, savesByItself: () => savesByItself,
      save: () => new Promise((done) => { file.saves++; file.end = (leaves, isSaved = true) => { file.unsaved = leaves; done(isSaved) } }),
      discard: () => file.discard(), revert: async () => {},
    })
    return file
  }
  /** A PDF in a tab; `place`: what its save asks for (a file it has none of), answered by the test: false = cancelled. */
  function pdfIn(tabId: string, asksUser = false) {
    const file = { unsaved: true, saves: 0, end: (_isSaved: boolean) => {} }
    useBookViewStore().registerPdfBridge(tabId, {
      outlineEntries: [], navigateToEntry: () => {}, hasUnsavedChanges: () => file.unsaved, asksUser: () => asksUser, revert: async () => {},
      save: () => new Promise((done) => { file.saves++; file.end = (isSaved) => { file.unsaved = !isSaved; done(isSaved) } }),
    })
    return file
  }
  const over = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
  const wait = () => useBookViewStore().longWaitShown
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
  it('X pressed again while "Save" saves is part of the same quit: no second question, closed once', async () => {
    const file = documentIn('a.docx')
    press()
    const saved = save()
    expect([press(), press(), asked()]).toEqual(['asked', 'asked', null])
    file.end(false)
    await saved
    expect([asked(), confirmed(), file.saves]).toEqual([null, 1, 1])
  })
  it('X while a tab that closes saves its files: waited for, and nothing is asked about what is saved then', async () => {
    const file = documentIn('a.docx')
    useBookViewStore().requestPdfCloseConfirm(useBookViewStore().unsavedFiles(), { proceed: () => {} })
    void save()
    press()
    await over()
    expect([asked(), confirmed()]).toEqual([null, 0])
    file.end(false)
    await over()
    expect([asked(), confirmed(), file.saves]).toEqual([null, 1, 1])
  })
  it('X while a tab\'s question is up goes on after its answer, with what is left', async () => {
    const [first, second] = [documentIn('a.docx'), documentIn('b.docx')]
    useBookViewStore().requestPdfCloseConfirm(useBookViewStore().unsavedFiles().slice(0, 1), { proceed: () => {} })
    press()
    await over()
    expect(asked()).toEqual(['a.docx'])
    void save()
    first.end(false)
    await over()
    expect([asked(), confirmed()]).toEqual([['b.docx'], 0])
    void save()
    second.end(false)
    await over()
    expect(confirmed()).toBe(1)
  })
  it('AutoSave on, X, and a tab closed while it saves: the X is not lost', async () => {
    const [own, other] = [documentIn('a.docx', true), documentIn('b.docx')]
    press()
    useBookViewStore().requestPdfCloseConfirm(useBookViewStore().unsavedFiles().slice(1), { proceed: () => {} })
    own.end(false)
    void save()
    await over()
    expect(confirmed()).toBe(0)
    other.end(false)
    await over()
    expect([asked(), confirmed()]).toEqual([null, 1])
  })
  it('an input still in the editor is given first, then asked about; one that was lost keeps the app open', async () => {
    const file = documentIn('a.docx')
    let given!: () => void
    file.running = new Promise((done) => { given = () => { file.running = null; done() } })
    press()
    await over()
    expect(asked()).toBeNull()
    given()
    await over()
    expect(asked()).toEqual(['a.docx'])
    useBookViewStore().resolvePdfCloseConfirm(false)
    await over()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    file.running = Promise.reject(new Error('lost'))
    press()
    await over()
    expect([asked(), confirmed()]).toEqual([null, 0])
  })
  describe('a save that takes long (VS Code: withProgressAndCancellation, 800 ms)', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })
    it('AutoSave: shown with a Cancel; stopped, the rest is asked about, and "Don\'t save" does not wait for it for ever either', async () => {
      const file = documentIn('a.docx', true)
      file.discard = () => new Promise(() => {})      // (behind the save that hangs)
      press()
      await vi.advanceTimersByTimeAsync(799)
      expect(wait()).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect([wait()?.title, asked()]).toEqual(['saving', null])
      wait()!.stop()
      await over()
      expect([wait(), asked()]).toEqual([null, ['a.docx']])
      useBookViewStore().resolvePdfCloseConfirm(true)
      await vi.advanceTimersByTimeAsync(800)
      expect([wait()?.title, confirmed()]).toEqual(['reverting', 0])
      wait()!.stop()
      await over()
      expect([wait(), confirmed()]).toEqual([null, 1])
    })
    it('"Save" stopped keeps the app open; the next X asks again', async () => {
      const file = documentIn('a.docx')
      press()
      void save()
      await vi.advanceTimersByTimeAsync(800)
      wait()!.stop()
      await over()
      file.end(true)
      await over()
      expect([asked(), confirmed()]).toEqual([null, 0])
      press()
      expect(asked()).toEqual(['a.docx'])
    })
    it('beside a file that asks for a place: shown all the same, as a strip that covers no question, and it can be stopped', async () => {
      pdfIn('new.pdf', true)
      documentIn('a.docx')
      press()
      void save()
      await vi.advanceTimersByTimeAsync(800)
      expect([wait()?.title, wait()?.isBeside]).toEqual(['saving', true])
      wait()!.stop()
      await over()
      expect([wait(), confirmed(), press()]).toEqual([null, 0, 'asked'])
    })
  })
  it('two files of one name are both named', () => {
    documentIn('C:\\1\\a.docx', false, 'a.docx')
    documentIn('C:\\2\\a.docx', false, 'a.docx')
    press()
    expect(asked()).toEqual(['a.docx', 'a.docx'])
  })
  it('"Save all": a cancelled Save As ends the ones that need a place, those with a file are all saved', async () => {
    const [placed, first, second] = [documentIn('a.docx'), pdfIn('1.pdf', true), pdfIn('2.pdf', true)]
    press()
    void save()
    expect([placed.saves, first.saves]).toEqual([1, 0])
    placed.end(false)
    await over()
    expect([first.saves, second.saves]).toEqual([1, 0])
    first.end(false)
    await over()
    expect([placed.unsaved, first.saves, second.saves, asked(), confirmed()]).toEqual([false, 1, 0, null, 0])
  })
  it('nothing unsaved: closes at once', () => {
    expect([press(), confirmed()]).toEqual(['clean', 0])
  })
})
