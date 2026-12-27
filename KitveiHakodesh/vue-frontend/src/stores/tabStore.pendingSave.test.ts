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
