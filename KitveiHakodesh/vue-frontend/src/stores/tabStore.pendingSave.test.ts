// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// The host bridge probes window.__webviewAction at module load; a native-tabs host is
// what makes openTab add a tab (the single-tab path navigates in place instead).
vi.mock('@/webview-host/bridge', () => ({
  hasNativeChromeTabs: true,
  isVstoEnvironment: false,
  navigatesDestinationsInPlace: false,
  disposeLocalFileHost: vi.fn(),
  openLocalFile: vi.fn(async () => null),
  getCaptionAreas: vi.fn(() => Promise.resolve([])),
  getHbLocalFolderFromRegistry: vi.fn(async () => null),
  setHbLocalFolderInRegistry: vi.fn(async () => undefined),
}))
vi.mock('@/utils/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/persistence')>(),
  idbTabsGet: async () => null, idbTabsSet: async () => {}, idbTabsDelete: async () => {}, idbTabsDeleteByPrefix: async () => {},
  idbUpdate: async () => undefined, idbDelete: async () => {},
  dbGet: async () => null, dbSet: async () => undefined, dbDelete: async () => undefined,
}))

import { installUnsavedQuitGuard } from '@/webview-host/unsavedQuitGuard'
import { useBookViewStore } from './bookViewStore'
import { useTabStore } from './tabStore'

/** A .docx whose save the test ends itself. */
function documentIn(tabId: string, key = `${tabId}.docx`) {
  const file = { unsaved: true, saving: null as Promise<void> | null, end: () => {}, discarded: () => {}, onSave: async () => true, reverted: 0 }
  useBookViewStore().registerDocumentGuard(tabId, {
    key, title: key, hasUnsavedChanges: () => file.unsaved, pendingSave: () => file.saving,
    savesByItself: () => false, save: () => file.onSave(), discard: async () => { file.discarded(); file.unsaved = false }, revert: async () => { file.reverted++; file.unsaved = false },
  })
  return Object.assign(file, {
    /** Ctrl+S: running until `end`; `written`: the file holds everything then. */
    save() { file.saving = new Promise((done) => { file.end = () => { file.saving = null; done() } }) },
  })
}
const over = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

describe('closing a tab while its .docx is being saved (VS Code editorGroupView.ts handleCloseConfirmation)', () => {
  let tabs: ReturnType<typeof useTabStore>, id: string
  const isOpen = (tabId = id) => tabs.tabs.some((one) => one.id === tabId)
  const asked = () => useBookViewStore().pdfClosePending !== null
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    tabs = useTabStore()
    tabs.openTab({ route: '/settings', title: 'other' })
    id = tabs.openTab({ route: '/fast-doc-view', title: 'a', localFilePath: 'C:\\a.docx' }).id
  })

  it('waits for the save, then closes without a question', async () => {
    const file = documentIn(id)
    file.save()
    tabs.closeTab(id, false, true)
    expect([isOpen(), asked()]).toEqual([true, false])
    file.unsaved = false
    file.end()
    await over()
    expect([isOpen(), asked()]).toEqual([false, false])
  })

  it('asks when something is unsaved after it: the save failed, or a letter was typed meanwhile - and does not wait again', async () => {
    const file = documentIn(id)
    file.save()
    tabs.closeTab(id, false, true)
    file.end()
    file.save()                                   // the next one, by AutoSave
    await over()
    expect([isOpen(), asked()]).toEqual([true, true])
    useBookViewStore().resolvePdfCloseConfirm(true)
    expect(isOpen()).toBe(false)
  })

  it('a key still waiting in the editor of a file with nothing unsaved: waited for, then asked about', async () => {
    const file = documentIn(id)
    file.unsaved = false
    file.save()
    tabs.closeTab(id, false, true)
    expect([isOpen(), asked()]).toEqual([true, false])
    file.unsaved = true                           // its edit was made
    file.end()
    await over()
    expect([isOpen(), asked()]).toEqual([true, true])
  })

  it('asks at once with no save running', () => {
    documentIn(id)
    tabs.closeTab(id, false, true)
    expect([isOpen(), asked()]).toEqual([true, true])
  })

  it('a second close meanwhile joins the first: one question', async () => {
    const file = documentIn(id)
    file.save()
    tabs.closeTab(id, false, true)
    tabs.closeTab(id, false, true)
    file.end()
    await over()
    expect(asked()).toBe(true)
    useBookViewStore().resolvePdfCloseConfirm(false)
    expect([isOpen(), asked()]).toEqual([true, false])
  })

  it('does nothing more when the tab is gone meanwhile', async () => {
    const file = documentIn(id)
    file.save()
    tabs.closeTab(id, false, true)
    tabs.tabs.splice(tabs.tabs.findIndex((one) => one.id === id), 1)
    const left = tabs.tabs.length
    file.end()
    await over()
    expect([tabs.tabs.length, asked()]).toEqual([left, false])
  })

  it('waits for both panes of a split tab; its second pane closed alone waits for its own', async () => {
    tabs.openSplitPane(id, { route: '/fast-doc-view', title: 'b', localFilePath: 'C:\\b.docx' })
    const paneId = tabs.splitPaneOf(id)!.id
    const first = documentIn(id), second = documentIn(paneId)
    second.save()
    tabs.closeSplitPane(id)
    expect([isOpen(paneId), asked()]).toEqual([true, false])
    second.unsaved = false
    second.end()
    await over()
    expect([isOpen(paneId), isOpen(), asked()]).toEqual([false, true, false])

    tabs.openSplitPane(id, { route: '/fast-doc-view', title: 'b', localFilePath: 'C:\\b.docx' })
    const third = documentIn(tabs.splitPaneOf(id)!.id)
    first.save()
    third.save()
    tabs.closeTab(id, false, true)
    first.unsaved = false
    first.end()
    await over()
    expect([isOpen(), asked()]).toEqual([true, false])
    third.unsaved = false
    third.end()
    await over()
    expect([isOpen(), asked()]).toEqual([false, false])
  })

  it('several tabs closed together ask without waiting, and none closes before the answer', async () => {
    const file = documentIn(id)
    file.save()
    const other = tabs.openTab({ route: '/fast-doc-view', title: 'c', localFilePath: 'C:\\c.docx' }).id
    tabs.closeTabs([id, other])
    expect([isOpen(), isOpen(other), asked()]).toEqual([true, true, true])
    file.unsaved = false
    await save()
    await over()
    expect([isOpen(), isOpen(other), asked()]).toEqual([false, false, false])
  })
  describe('closed together, each asked about in turn (VS Code: editorGroupView.ts closeEditors, handleCloseConfirmation)', () => {
    let ids: string[], files: ReturnType<typeof documentIn>[]
    const titles = () => useBookViewStore().pdfClosePending?.tabTitles ?? null
    const open = () => ids.map((one) => isOpen(one))
    beforeEach(() => {
      ids = [id, ...['b', 'c', 'd'].map((name) => tabs.openTab({ route: '/fast-doc-view', title: name, localFilePath: `C:\\${name}.docx` }).id)]
      files = ids.slice(0, 3).map((one) => documentIn(one))      // (the last one has nothing unsaved)
      files[0]!.onSave = async () => { files[0]!.unsaved = false; return true }
      tabs.closeTabs(ids)
    })
    it('Cancel: no more is asked and none closes; what was answered before is saved, or back to the file', async () => {
      expect(titles()).toEqual([`${ids[0]}.docx`])
      await save()
      await over()
      expect(titles()).toEqual([`${ids[1]}.docx`])
      useBookViewStore().resolvePdfCloseConfirm(true)
      await over()
      expect(titles()).toEqual([`${ids[2]}.docx`])
      useBookViewStore().resolvePdfCloseConfirm(false)
      await over()
      expect([titles(), open()]).toEqual([null, [true, true, true, true]])
      expect(files.map(({ unsaved, reverted }) => [unsaved, reverted])).toEqual([[false, 0], [false, 1], [true, 0]])
    })
    it('all answered: all close, one step to reopen', async () => {
      for (let i = 0; i < 3; i++) { useBookViewStore().resolvePdfCloseConfirm(true); await over() }
      expect([titles(), open()]).toEqual([null, [false, false, false, false]])
      tabs.reopenClosedTab()
      expect(tabs.tabs.filter((one) => one.route === '/fast-doc-view').length).toBe(4)
    })
    it('a save that failed keeps them all, and no more is asked', async () => {
      files[0]!.onSave = async () => false
      await save()
      await over()
      expect([titles(), open()]).toEqual([null, [true, true, true, true]])
    })
    it('closed again while asked: the same question, and Cancel stops both', async () => {
      tabs.closeTabs(ids)
      useBookViewStore().resolvePdfCloseConfirm(false)
      await over()
      expect([titles(), open()]).toEqual([null, [true, true, true, true]])
    })
  })
  describe('two tabs closed together', () => {
    let twin: string, first: ReturnType<typeof documentIn>, second: ReturnType<typeof documentIn>
    const question = () => useBookViewStore().pdfClosePending
    const open = () => [isOpen(), isOpen(twin)]
    const both = (secondKey = 'same.docx') => {
      twin = tabs.openTab({ route: '/fast-doc-view', title: 'twin', localFilePath: 'C:\\a.docx' }).id
      first = documentIn(id, 'same.docx')
      second = documentIn(twin, secondKey)
    }
    it('one file in both, the only one unsaved: asked before either closes, and Cancel keeps both', async () => {
      both()
      tabs.closeTabs([id, twin])
      await over()
      expect([question()?.tabTitles, open()]).toEqual([['same.docx'], [true, true]])
      useBookViewStore().resolvePdfCloseConfirm(false)
      await over()
      expect([question(), open()]).toEqual([null, [true, true]])
    })
    it('a replace runs in the second: asked about it before the first closes', async () => {
      vi.useFakeTimers()
      try {
        both('other.docx')
        first.unsaved = second.unsaved = false
        let end = () => {}
        useBookViewStore().noteRunningReplace(twin, { over: new Promise<void>((done) => { end = done }), stop: () => {} })
        tabs.closeTabs([id, twin])
        await vi.advanceTimersByTimeAsync(1000)
        expect([question()?.isReplaceRunning, open()]).toEqual([true, [true, true]])
        useBookViewStore().resolvePdfCloseConfirm(false)
        await over()
        expect(open()).toEqual([true, true])
        tabs.closeTabs([id, twin])
        end()
        await vi.advanceTimersByTimeAsync(1000)
        expect([question(), open()]).toEqual([null, [false, false]])
      } finally { vi.useRealTimers() }
    })
    it('edits that cannot be taken back: the next is asked about, and both close', async () => {
      both('other.docx')
      const store = useBookViewStore()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      store.registerDocumentGuard(id, { ...store.unsavedDocuments(id)[0]!, revert: async () => { throw new Error('the service is gone') } })
      tabs.closeTabs([id, twin])
      expect(question()?.tabTitles).toEqual(['same.docx'])
      useBookViewStore().resolvePdfCloseConfirm(true)
      await over()
      expect([question()?.tabTitles, open()]).toEqual([['other.docx'], [true, true]])
      useBookViewStore().resolvePdfCloseConfirm(true)
      await over()
      expect([question(), open(), second.reverted]).toEqual([null, [false, false], 1])
    })
    it('the app quits while the edits are taken back: not asked about them again', async () => {
      both('other.docx')
      second.unsaved = false
      const posted: { action: string }[] = []
      Object.assign(window, { chrome: { webview: { postMessage: (message: { action: string }) => posted.push(message) } } })
      installUnsavedQuitGuard()
      let end = () => {}
      const store = useBookViewStore()
      store.registerDocumentGuard(id, { ...store.unsavedDocuments(id)[0]!, revert: () => new Promise((done) => { end = () => { first.unsaved = false; done() } }) })
      tabs.closeTabs([id, twin])
      store.resolvePdfCloseConfirm(true)
      window.__khsAskUnsavedBeforeQuit!()
      await over()
      expect(question()).toBeNull()
      end()
      await over()
      expect([question(), posted.at(-1)?.action]).toEqual([null, 'unsavedQuitConfirmed'])
    })
  })
  it('one file in two of the tabs closed together is asked about once', async () => {
    const twin = tabs.openTab({ route: '/fast-doc-view', title: 'twin', localFilePath: 'C:\\a.docx' }).id
    const [first, second] = [documentIn(id, 'same.docx'), documentIn(twin, 'same.docx')]
    first.onSave = second.onSave = async () => { first.unsaved = second.unsaved = false; return true }
    tabs.closeTabs([id, twin])
    expect(useBookViewStore().pdfClosePending?.tabTitles).toEqual(['same.docx'])
    await save()
    await over()
    expect([isOpen(), isOpen(twin), asked()]).toEqual([false, false, false])
  })

  const save = () => useBookViewStore().savePdfClosePending()
  it('Save answered, and a letter typed while it saves: the tab stays, not asked again (doHandleCloseConfirmation: veto while dirty)', async () => {
    const file = documentIn(id)
    const discard = vi.spyOn(file, 'discarded')
    tabs.closeTab(id, false, true)
    await save()      // `unsaved` stays: the letter
    expect([isOpen(), asked(), discard.mock.calls.length]).toEqual([true, false, 0])
    tabs.closeTab(id, false, true)
    file.unsaved = false
    await save()
    expect([isOpen(), asked(), discard.mock.calls.length]).toEqual([false, false, 0])
  })
  it('Close All: "Save all" saves each file, one that fails is asked about alone, and nothing closes before', async () => {
    const other = tabs.openTab({ route: '/fast-doc-view', title: 'c', localFilePath: 'C:\\c.docx' }).id
    const [first, second] = [documentIn(id), documentIn(other)]
    const saves: string[] = []
    first.onSave = async () => { saves.push('first'); throw new Error('the disk is full') }
    second.onSave = async () => { saves.push('second'); second.unsaved = false; return true }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    tabs.closeAllTabs()
    expect(useBookViewStore().pdfClosePending?.tabTitles).toEqual([`${id}.docx`, `${other}.docx`])
    await save()
    expect([saves, isOpen(), isOpen(other), useBookViewStore().pdfClosePending?.tabTitles]).toEqual([['first', 'second'], true, true, [`${id}.docx`]])
    first.onSave = async () => { first.unsaved = false; return true }
    await save()
    expect([asked(), tabs.tabs.map((one) => one.route)]).toEqual([false, ['/']])
  })
  it('both panes of a split tab: "Save all", and what is unsaved still keeps it open', async () => {
    tabs.openSplitPane(id, { route: '/fast-doc-view', title: 'b', localFilePath: 'C:\\b.docx' })
    const [host, pane] = [documentIn(id), documentIn(tabs.splitPaneOf(id)!.id)]
    host.onSave = async () => { host.unsaved = false; return true }
    tabs.closeTab(id, false, true)
    expect(useBookViewStore().pdfClosePending?.tabIds.length).toBe(2)
    await save()
    expect([isOpen(), asked(), host.unsaved, pane.unsaved]).toEqual([true, false, false, true])
  })

  it('one question for a tab closed again, alone or with others, while it is up', () => {
    documentIn(id)
    tabs.closeTab(id, false, true)
    tabs.closeTabs([id])
    useBookViewStore().resolvePdfCloseConfirm(false)
    expect([isOpen(), asked()]).toEqual([true, false])
    tabs.closeTab(id, false, true)
    expect(asked()).toBe(true)
  })

  it('a close of more tabs, while the question about one of them is up, goes on after its answer', () => {
    documentIn(id)
    const other = tabs.openTab({ route: '/settings', title: 'c' }).id
    tabs.closeTab(id, false, true)
    tabs.closeTabs([id, other])
    tabs.closeAllTabs()
    expect([isOpen(), useBookViewStore().pdfClosePending?.tabTitles]).toEqual([true, [`${id}.docx`]])
    useBookViewStore().resolvePdfCloseConfirm(true)
    expect([isOpen(), isOpen(other), asked(), tabs.tabs.map((one) => one.route)]).toEqual([false, false, false, ['/']])
  })
  it('the same close asked twice while the question is up does it once: all tabs, a window', () => {
    documentIn(id)
    for (let i = 0; i < 3; i++) tabs.closeAllTabs()
    useBookViewStore().resolvePdfCloseConfirm(true)
    expect([asked(), tabs.tabs.map((one) => one.route)]).toEqual([false, ['/']])

    const inWindow = tabs.openTab({ route: '/fast-doc-view', title: 'w', localFilePath: 'C:\\w.docx', windowKey: 'second' }).id
    const beside = tabs.openTab({ route: '/settings', title: 'x', windowKey: 'second' }).id
    documentIn(inWindow)
    for (let i = 0; i < 3; i++) tabs.closeWindow('second')
    useBookViewStore().resolvePdfCloseConfirm(true)
    expect([asked(), isOpen(inWindow), isOpen(beside), tabs.tabs.map((one) => one.route)]).toEqual([false, false, false, ['/']])
  })
  it('the same after Save, and none of them when it is cancelled', async () => {
    const file = documentIn(id)
    tabs.closeTab(id, false, true)
    tabs.closeAllTabs()
    useBookViewStore().resolvePdfCloseConfirm(false)
    expect([isOpen(), asked()]).toEqual([true, false])
    tabs.closeTab(id, false, true)
    tabs.closeAllTabs()
    file.unsaved = false
    await save()
    expect([isOpen(), asked(), tabs.tabs.map((one) => one.route)]).toEqual([false, false, ['/']])
  })
  it('a close behind the question about leaving a PDF asks about a .docx the tab holds too', () => {
    documentIn(id)
    let isPdfDirty = true
    useBookViewStore().registerPdfBridge(id, { outlineEntries: [], navigateToEntry: () => {}, hasUnsavedChanges: () => isPdfDirty, save: async () => true, revert: async () => {} } as never)
    tabs.guardPdfLeave(id, () => { isPdfDirty = false })
    tabs.closeTab(id, false, true)
    useBookViewStore().resolvePdfCloseConfirm(true)
    expect([isOpen(), asked()]).toEqual([true, true])
  })

  it('"Save" about leaving a PDF saves the PDF alone, not a .docx the tab holds behind it, which the question did not name', async () => {
    const file = documentIn(id)
    const saved = vi.spyOn(file, 'onSave')
    let isPdfDirty = true, left = 0
    useBookViewStore().registerPdfBridge(id, { outlineEntries: [], navigateToEntry: () => {}, hasUnsavedChanges: () => isPdfDirty, save: async () => { isPdfDirty = false; return true }, revert: async () => {}, asksUser: () => false })
    tabs.guardPdfLeave(id, () => { left++ })
    expect(useBookViewStore().pdfClosePending?.tabTitles).toEqual(['a'])
    await save()
    expect([left, saved.mock.calls.length, file.unsaved]).toEqual([1, 0, true])
  })
  it('stays when it shows something else after the save, or what was typed meanwhile was lost', async () => {
    const file = documentIn(id)
    file.save()
    tabs.closeTab(id, false, true)
    tabs.tabs.find((one) => one.id === id)!.localFilePath = 'C:\\other.docx'
    file.unsaved = false
    file.end()
    await over()
    expect([isOpen(), asked()]).toEqual([true, false])

    vi.spyOn(console, 'error').mockImplementation(() => {})
    file.saving = Promise.reject(new Error('lost'))
    file.unsaved = true
    tabs.closeTab(id, false, true)
    file.unsaved = false
    await over()
    expect([isOpen(), asked()]).toEqual([true, false])
    file.saving = null
    tabs.closeTab(id, false, true)
    expect(isOpen()).toBe(false)
  })

  it('a split tab closed while its second pane waits closes too', async () => {
    tabs.openSplitPane(id, { route: '/fast-doc-view', title: 'b', localFilePath: 'C:\\b.docx' })
    const pane = documentIn(tabs.splitPaneOf(id)!.id)
    pane.save()
    tabs.closeSplitPane(id)
    tabs.closeTab(id, false, true)
    pane.unsaved = false
    pane.end()
    await over()
    expect([isOpen(), tabs.splitPaneOf(id) ?? null, asked()]).toEqual([false, null, false])
  })
})

describe('what is asked while a replace runs comes after it', () => {
  let tabs: ReturnType<typeof useTabStore>, id: string, other: string, stopped: number, end: () => void
  const isOpen = () => tabs.tabs.some((one) => one.id === id)
  const question = () => useBookViewStore().pdfClosePending
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0) }
  const doc = (title: string) => tabs.openTab({ route: '/fast-doc-view', title, localFilePath: 'C:\\a.docx' }).id
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    setActivePinia(createPinia())
    tabs = useTabStore()
    other = tabs.openTab({ route: '/settings', title: 'other' }).id
    id = tabs.openTab({ route: '/fast-doc-view', title: 'a', localFilePath: 'C:\\a.docx' }).id
    stopped = 0
    const over = new Promise<void>((resolve) => { end = resolve })
    useBookViewStore().noteRunningReplace(id, { over, stop: () => { stopped++; end() } })
    return () => vi.useRealTimers()
  })

  it('an ordinary one: the close waits, asks nothing, and never stops it', async () => {
    tabs.closeTab(id, false, true)
    tabs.closeTab(id, false, true)
    vi.advanceTimersByTime(900)
    expect([isOpen(), question()]).toEqual([true, null])
    end()
    await settle()
    vi.advanceTimersByTime(5000)
    expect([isOpen(), question(), stopped]).toEqual([false, null, 0])
  })
  it('another tab of the same file closed meanwhile: at once, and the replace runs on', async () => {
    const second = doc('a')
    documentIn(id, 'one')
    documentIn(second, 'one')
    tabs.closeTab(second, false, true)
    expect([tabs.tabs.some((one) => one.id === second), isOpen(), question(), stopped]).toEqual([false, true, null, 0])
  })
  it('one that goes on: asked after a second; cancelled, the tab stays and it runs on; asked again by the next close', async () => {
    tabs.closeTab(id, false, true)
    vi.advanceTimersByTime(1000)
    expect(question()).toMatchObject({ isReplaceRunning: true, tabIds: [id] })
    useBookViewStore().resolvePdfCloseConfirm(false)
    tabs.closeTab(id, false, true)
    vi.advanceTimersByTime(1000)
    expect([question()?.isReplaceRunning, stopped]).toEqual([true, 0])
    useBookViewStore().resolvePdfCloseConfirm(false)
    end()
    await settle()
    expect([isOpen(), question()]).toEqual([true, null])
  })
  it('over while the question is up: the question goes, the close goes on, a click on its way answering nothing', async () => {
    documentIn(id)
    tabs.closeTab(id, false, true)
    vi.advanceTimersByTime(1000)
    end()
    await settle()
    expect([isOpen(), question(), stopped]).toEqual([true, null, 0])
    await vi.advanceTimersByTimeAsync(500)
    expect([isOpen(), question()?.isReplaceRunning, question()?.tabTitles]).toEqual([true, undefined, [`${id}.docx`]])
  })
  it('stopped, but it goes on: asked again', async () => {
    end()                                                 // (the first one: a tab shown in its place would wait for it)
    await settle()
    const forEver = doc('b')
    let stops = 0
    useBookViewStore().noteRunningReplace(forEver, { over: new Promise(() => {}), stop: () => { stops++ } })
    tabs.closeTab(forEver, false, true)
    for (let i = 1; i <= 2; i++) {
      await vi.advanceTimersByTimeAsync(1000)
      expect([question()?.isReplaceRunning, stops]).toEqual([true, i - 1])
      useBookViewStore().resolvePdfCloseConfirm(true)
      expect(question()).toBe(null)
    }
  })
  it('stopped by the answer: then closed as any other, what is unsaved asked about', async () => {
    documentIn(id)
    tabs.closeTab(id, false, true)
    vi.advanceTimersByTime(1000)
    useBookViewStore().resolvePdfCloseConfirm(true)
    await settle()
    await vi.advanceTimersByTimeAsync(500)
    expect([isOpen(), stopped, question()?.isReplaceRunning, question()?.tabTitles]).toEqual([true, 1, undefined, [`${id}.docx`]])
  })
  it.each([
    ['another tab', () => tabs.switchTab(other), () => tabs.activeTabId === other],
    ['another page in the tab', () => tabs.updateTab(id, { route: '/settings' }), () => tabs.tabs.find((one) => one.id === id)!.route === '/settings'],
    ['another hit in the same file', () => tabs.updateTab(id, { navNonce: 77 } as never), () => tabs.tabs.find((one) => one.id === id)!.navNonce === 77],
    ['all tabs closed', () => tabs.closeAllTabs(), () => !isOpen()],
  ])('the page left (%s): after it, and nothing asked', async (_, leave, isLeft) => {
    leave()
    expect(isLeft()).toBe(false)
    end()
    await settle()
    expect([isLeft(), question(), stopped]).toEqual([true, null, 0])
  })
  it('its page went without waiting (a new tab, moved to another window): a close still finds it, waits and may stop it', async () => {
    doc('c')
    tabs.moveTabToWindow(id, null)
    tabs.closeTab(id, false, true)
    await vi.advanceTimersByTimeAsync(1000)
    useBookViewStore().resolvePdfCloseConfirm(true)
    await settle()
    await vi.advanceTimersByTimeAsync(500)
    expect([isOpen(), stopped]).toEqual([false, 1])
  })
  it('a split pane closed, and its tab left, wait for the replace in the pane too', async () => {
    const pane = tabs.openSplitPane(id, { route: '/fast-doc-view', title: 'b', localFilePath: 'C:\\b.docx' })
    expect(pane).toBeTruthy()
    let endPane = () => {}
    const paneId = tabs.tabs.find((one) => one.splitOf === id)!.id
    useBookViewStore().noteRunningReplace(paneId, { over: new Promise<void>((resolve) => { endPane = resolve }), stop: () => {} })
    tabs.closeSplitPane(id)
    tabs.switchTab(other)
    const isPaneOpen = () => tabs.tabs.some((one) => one.id === paneId)
    end()
    await settle()
    expect([isPaneOpen(), tabs.activeTabId]).toEqual([true, id])
    endPane()
    await settle()
    expect([isPaneOpen(), tabs.activeTabId]).toEqual([false, other])
  })
  it('the app quits while a close waits too: the close asks first, then the quit, whatever the answer was (VS Code: dialog.contribution.ts processDialogs)', async () => {
    const posted: { action: string }[] = []
    Object.assign(window, { chrome: { webview: { postMessage: (message: { action: string }) => posted.push(message) } } })
    installUnsavedQuitGuard()
    const file = documentIn(id)
    const confirmed = () => posted.filter((one) => one.action === 'unsavedQuitConfirmed').length
    tabs.closeTab(id, false, true)
    window.__khsAskUnsavedBeforeQuit!()
    window.__khsAskUnsavedBeforeQuit!()
    end()
    await settle()
    expect(question()?.tabTitles).toEqual([`${id}.docx`])
    useBookViewStore().resolvePdfCloseConfirm(false)
    await settle()
    expect([question()?.tabTitles, confirmed(), isOpen()]).toEqual([[`${id}.docx`], 0, true])
    useBookViewStore().resolvePdfCloseConfirm(false)
    await settle()
    expect([question(), confirmed(), isOpen()]).toEqual([null, 0, true])
    // given up with the close: the quit goes on
    let over = () => {}
    useBookViewStore().noteRunningReplace(id, { over: new Promise<void>((resolve) => { over = resolve }), stop: () => {} })
    tabs.closeTab(id, false, true)
    window.__khsAskUnsavedBeforeQuit!()
    over()
    await settle()
    file.unsaved = false
    useBookViewStore().resolvePdfCloseConfirm(true)
    await settle()
    expect([question(), confirmed(), isOpen()]).toEqual([null, 1, false])
  })
  it('the app quits while the question about a tab\'s replace is up, and it goes by itself: the tab closes, then the app', async () => {
    const posted: { action: string }[] = []
    Object.assign(window, { chrome: { webview: { postMessage: (message: { action: string }) => posted.push(message) } } })
    installUnsavedQuitGuard()
    tabs.closeTab(id, false, true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(question()?.isReplaceRunning).toBe(true)
    window.__khsAskUnsavedBeforeQuit!()
    end()
    await settle()
    await vi.advanceTimersByTimeAsync(500)
    expect([isOpen(), question(), stopped, posted.at(-1)?.action]).toEqual([false, null, 0, 'unsavedQuitConfirmed'])
  })
  it('the app quits behind another tab\'s question, and a replace begun meanwhile: it goes on after both', async () => {
    const posted: { action: string }[] = []
    Object.assign(window, { chrome: { webview: { postMessage: (message: { action: string }) => posted.push(message) } } })
    installUnsavedQuitGuard()
    const beside = doc('b'), file = documentIn(beside)
    tabs.closeTab(beside, false, true)
    window.__khsAskUnsavedBeforeQuit!()
    end()
    await settle()
    let endLater = () => {}
    useBookViewStore().noteRunningReplace(id, { over: new Promise<void>((resolve) => { endLater = resolve }), stop: () => {} })
    file.onSave = async () => { file.unsaved = false; return true }
    await useBookViewStore().savePdfClosePending()
    await settle()
    expect(posted.some((one) => one.action === 'unsavedQuitConfirmed')).toBe(false)
    endLater()
    await settle()
    expect([question(), posted.at(-1)?.action]).toEqual([null, 'unsavedQuitConfirmed'])
  })
  it('the app quits while one tab replaces, another that replaces too is closed, and both end by themselves: closed once', async () => {
    const posted: { action: string }[] = []
    Object.assign(window, { chrome: { webview: { postMessage: (message: { action: string }) => posted.push(message) } } })
    installUnsavedQuitGuard()
    const beside = doc('b')
    let endBeside = () => {}
    useBookViewStore().noteRunningReplace(beside, { over: new Promise<void>((resolve) => { endBeside = resolve }), stop: () => {} })
    window.__khsAskUnsavedBeforeQuit!()
    await vi.advanceTimersByTimeAsync(500)
    tabs.closeTab(beside, false, true)
    await vi.advanceTimersByTimeAsync(400)
    end()
    await vi.advanceTimersByTimeAsync(1000)
    endBeside()
    await vi.advanceTimersByTimeAsync(1000)
    expect([question(), posted.filter((one) => one.action === 'unsavedQuitConfirmed').length]).toEqual([null, 1])
  })
  it('the app quits, and Cancel is answered: nothing closes, and the next quit asks again', async () => {
    const posted: { action: string }[] = []
    Object.assign(window, { chrome: { webview: { postMessage: (message: { action: string }) => posted.push(message) } } })
    installUnsavedQuitGuard()
    window.__khsAskUnsavedBeforeQuit!()
    await vi.advanceTimersByTimeAsync(1000)
    useBookViewStore().resolvePdfCloseConfirm(false)
    await settle()
    expect([window.__khsAskUnsavedBeforeQuit!(), question()]).toEqual(['asked', null])
    await vi.advanceTimersByTimeAsync(1000)
    expect(question()?.isReplaceRunning).toBe(true)
    useBookViewStore().resolvePdfCloseConfirm(false)
    end()
    await settle()
    expect([window.__khsAskUnsavedBeforeQuit!(), posted.some((one) => one.action === 'unsavedQuitConfirmed')]).toEqual(['clean', false])
  })
  it('the app quits: asked, and told to the host once it is over', async () => {
    const posted: unknown[] = []
    Object.assign(window, { chrome: { webview: { postMessage: (message: unknown) => posted.push(message) } } })
    installUnsavedQuitGuard()
    expect(posted).toEqual([expect.objectContaining({ action: 'unsavedPdfState', dirty: true })])
    expect(window.__khsAskUnsavedBeforeQuit!()).toBe('asked')
    end()
    await settle()
    expect(posted.at(-1)).toMatchObject({ action: 'unsavedQuitConfirmed' })
    expect(stopped).toBe(0)
  })
})

describe('a PDF with something unsaved: whatever takes its page off the screen asks first', () => {
  let tabs: ReturnType<typeof useTabStore>, id: string, unsaved: Set<string>
  const question = () => useBookViewStore().pdfClosePending
  const answer = (confirmed: boolean) => useBookViewStore().resolvePdfCloseConfirm(confirmed)
  const inWindow = (tabId: string) => tabs.tabs.find((one) => one.id === tabId)?.windowKey ?? ''
  const pdfIn = (tabId: string) => {
    unsaved.add(tabId)
    useBookViewStore().registerPdfBridge(tabId, { outlineEntries: [], navigateToEntry: () => {}, hasUnsavedChanges: () => unsaved.has(tabId), save: async () => { unsaved.delete(tabId); return true } } as never)
  }
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    tabs = useTabStore()
    unsaved = new Set()
    id = tabs.openTab({ route: '/pdf-view', title: 'a', localFilePath: 'C:\\a.pdf' }).id
    pdfIn(id)
  })

  const home = { route: '/', title: 'home' } as const
  const ways: Record<string, () => void> = {
    'a new tab': () => { tabs.openTab(home) },
    'a new home tab': () => { tabs.openNewHomeTab() },
    'a copy of the tab': () => { tabs.duplicateTab(id) },
    'a tab opened again': () => { tabs.reopenClosedTab() },
    'a tab from another program': () => { tabs.adoptMovedTab({ id: 'x', ...home }, 0, () => {}) },
    'a tab moved into its window': () => { tabs.moveTabToWindow(tabs.tabs.find((one) => one.windowKey)!.id, '') },
    'another tab chosen': () => { tabs.switchTab(tabs.tabs.find((one) => !one.windowKey && one.id !== id)!.id) },
    'another tab made the active one': () => { tabs.activeTabId = tabs.tabs.find((one) => !one.windowKey && one.id !== id)!.id },
  }
  for (const [name, way] of Object.entries(ways)) {
    it(`${name}: Cancel stays, and nothing opened is dropped; "Don't save" shows it`, () => {
      // a tab beside it, one in another window, and one that was closed
      unsaved.clear()
      const closed = tabs.openTab({ route: '/book-view', title: 'closed', bookId: 5 }).id
      tabs.closeTab(closed, false, true)
      tabs.openNewWindow()
      tabs.switchTab(id)
      unsaved.add(id)
      expect([tabs.activeTabId, question()]).toEqual([id, null])
      const before = tabs.tabs.length
      way()
      expect([tabs.activeTabId, question()?.tabTitles]).toEqual([id, ['a']])
      const after = tabs.tabs.length
      answer(false)
      expect([tabs.activeIdIn(''), tabs.tabs.length, question()]).toEqual([id, after, null])
      expect(after - before).toBe(/new|copy|again|program/.test(name) ? 1 : 0)
      const waiting = tabs.tabs.find((one) => !one.windowKey && one.id !== id)!.id
      tabs.switchTab(waiting)
      answer(true)
      expect(tabs.activeIdIn('')).toBe(waiting)
    })
  }
  it('it goes to another window, a new one or an open one', () => {
    tabs.openNewWindow()
    const key = tabs.extraWindowKeys[0]!
    for (const to of [null, key]) {
      expect(tabs.moveTabToWindow(id, to)).toBe('')
      expect([inWindow(id), question()?.tabTitles]).toEqual(['', ['a']])
      answer(false)
    }
    expect(tabs.extraWindowKeys).toEqual([key])
    tabs.moveTabToWindow(id, key)
    answer(true)
    expect([inWindow(id), tabs.activeIdIn(key), tabs.activeTabId]).toEqual([key, id, id])
  })
  it('in the second pane of the tab left, and nothing in the first', () => {
    unsaved.clear()
    const pane = tabs.openSplitPane(id, { route: '/pdf-view', title: 'beside', localFilePath: 'C:\\b.pdf' })
    pdfIn(pane)
    tabs.openTab(home)
    expect([tabs.activeTabId, question()?.tabTitles]).toEqual([id, ['beside']])
    answer(false)
    expect(tabs.moveTabToWindow(id, null)).toBe('')
    expect(question()?.tabTitles).toEqual(['beside'])
  })
  it('the second pane closed, or shows something else', () => {
    unsaved.clear()
    const pane = tabs.openSplitPane(id, { route: '/pdf-view', title: 'beside', localFilePath: 'C:\\b.pdf' })
    pdfIn(pane)
    for (const way of [() => tabs.closeSplitPane(id), () => { tabs.openSplitPane(id, home) }, () => { tabs.showBeside(id, home) }]) {
      way()
      expect([question()?.tabTitles, tabs.tabs.find((one) => one.id === pane)?.route]).toEqual([['beside'], '/pdf-view'])
      answer(false)
    }
  })
  it('another page in its tab, and the same file shown anew there (a new navNonce mounts the page again)', () => {
    for (const patch of [home, { navNonce: tabs.nextNavNonce() }, { route: '/pdf-view', localFilePath: 'C:\\a.pdf', navNonce: tabs.nextNavNonce() }] as const) {
      const was = tabs.activeTab.navNonce
      tabs.updateTab(id, patch)
      expect([question()?.tabTitles, tabs.activeTab.route, tabs.activeTab.navNonce]).toEqual([['a'], '/pdf-view', was])
      answer(false)
    }
  })
  it('what only changes beside the page asks nothing', () => {
    tabs.updateTab(id, { title: 'b' })
    tabs.updateTabWithoutHistory(id, { tocPath: 'x' } as never)
    tabs.openSplitPane(id, home)
    tabs.reorderTab(id, 0)
    tabs.togglePinTab(id)
    tabs.openNewWindow()
    tabs.closeSplitPane(id)
    expect(question()).toBe(null)
  })
})
