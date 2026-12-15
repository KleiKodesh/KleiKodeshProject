import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import appResetSource from '@/features/settings/appResetState.ts?raw'
import dbSwitchSource from '@/webview-host/dbSwitchCleanup.ts?raw'

// The default Torat Emet folders: added once, remembered in the roots' own database, back after a reset.
const plain = vi.hoisted(() => (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown)
const db = vi.hoisted(() => ({ data: new Map<string, unknown>(), found: [] as string[], covered: true, throws: false, failWrites: 0, titles: {} as Record<string, string> }))
vi.mock('@/utils/persistence', () => ({
  dbGet: async (_db: string, key: string) => db.data.get(key) ?? null,
  dbUpdate: async (_db: string, key: string, change: (v: unknown) => unknown) => { if (db.failWrites > 0) { db.failWrites--; throw new Error('write failed') } db.data.set(key, structuredClone(plain(change(db.data.get(key) ?? null)))) },
}))
vi.mock('@/webview-host/sharedData', () => ({ announceSharedChange: () => {}, onSharedChange: () => () => {} }))
vi.mock('@/webview-host/bridge', () => ({
  claimDefaultUserSpaceFolders: async () => db.found,
  userSpaceRootTitles: async (folders: string[]) => folders.map((f) => db.titles[f] ?? ''),
  checkUserSpaceFolder: async () => {
    if (db.throws) throw new Error('service down')
    return { covered: db.covered, reason: db.covered ? '' : 'notIndexedDrive', volume: null }
  },
  addUserSpaceVolumeFolders: async () => {},
  removeUserSpaceVolumeFolder: async () => {},
  resolveUserSpaceVolumeFolders: async (folders: unknown[]) => folders.map(() => ''),
  userSpaceVolumesStream: async function* () {},
}))

import { useUserSpaceStore } from './userSpaceStore'

const BOOKS = 'C:\\Docs\\ToratEmetInstall\\Books'
const MY = 'C:\\Docs\\ToratEmetUserData\\MyBooks'
const fresh = () => { setActivePinia(createPinia()); return useUserSpaceStore() }
const paths = (store: ReturnType<typeof useUserSpaceStore>) => store.roots.map((r) => (r as { path: string }).path)

describe('default Torat Emet folders', () => {
  beforeEach(() => { db.data.clear(); db.found = [BOOKS, MY]; db.covered = true; db.throws = false; db.titles = {} })

  it('adds both once, then not again after a restart', async () => {
    let store = fresh()
    await store.claimDefaultFolders()
    expect(paths(store)).toEqual([BOOKS, MY])
    store = fresh()
    await store.claimDefaultFolders()
    expect(store.roots.length).toBe(2)
  })

  it('a folder removed by hand does not come back', async () => {
    let store = fresh()
    await store.claimDefaultFolders()
    store.remove(`computer:${MY.toLowerCase()}`)
    store = fresh()
    await store.claimDefaultFolders()
    expect(paths(store)).toEqual([BOOKS])
  })

  it('a default missing from the roots without a removal (stale memory) comes back; a removed one does not', async () => {
    let store = fresh()
    await store.claimDefaultFolders()
    store.remove(`computer:${MY.toLowerCase()}`)
    db.data.set('roots', [])   // the roots store lost both; the memory still says they were handed out
    store = fresh()
    await store.claimDefaultFolders()
    expect(paths(store)).toEqual([BOOKS])
    store.addComputerFolder(MY)   // picked again on purpose: no longer removed
    store.remove(`computer:${MY.toLowerCase()}`)
    store.addComputerFolder(MY)
    expect(paths(store)).toEqual([BOOKS, MY])
  })

  it('a reset (the roots database wiped) brings them back', async () => {
    let store = fresh()
    await store.claimDefaultFolders()
    store.remove(`computer:${MY.toLowerCase()}`)
    db.data.clear()   // resetEverything / the pending-reset recovery drop the whole app-user-space database
    store = fresh()
    await store.claimDefaultFolders()
    expect(store.roots.length).toBe(2)
  })

  it('a default root shows the name Core gives it; a renamed or other root keeps its own', async () => {
    db.titles = { [BOOKS]: 'HE-BOOKS', [MY]: 'HE-MY' }
    const store = fresh()
    await store.claimDefaultFolders()
    await vi.waitFor(() => expect(store.rootTitle(store.roots[0]!)).toBe('HE-BOOKS'))
    expect(store.rootTitle(store.roots[1]!)).toBe('HE-MY')
    store.addComputerFolder('C:/Other/Books')
    store.roots[1]!.title = 'My own name'
    expect(store.rootTitle(store.roots[1]!)).toBe('My own name')
    await vi.waitFor(() => expect(store.rootTitle(store.roots[2]!)).toBe('Books'))
  })

  it('a folder added by hand is not added twice', async () => {
    const store = fresh()
    await store.ensureLoaded()
    store.addComputerFolder(BOOKS)
    await store.claimDefaultFolders()
    expect(paths(store).filter((p) => p === BOOKS).length).toBe(1)
  })

  it('a folder file search does not cover is rejected, not remembered, and checked again next time', async () => {
    db.covered = false
    let store = fresh()
    const rejected = await store.claimDefaultFolders()
    expect(rejected.length).toBe(2)
    expect(store.roots.length).toBe(0)
    db.covered = true
    store = fresh()
    await store.claimDefaultFolders()
    expect(store.roots.length).toBe(2)
  })
})

// The reset paths and what each clears (the database holds the roots AND the memory of the defaults):
//  - resetEverything (settings reset) and checkAndExecPendingReset (crash recovery) drop 'app-user-space' -> defaults return;
//  - the dev reset runs the same frontend wipe;
//  - the library switch (dbSwitchCleanup) keeps local-file data, so roots and the memory both stay.
describe('robustness', () => {
  beforeEach(() => { db.data.clear(); db.found = [BOOKS, MY]; db.covered = true; db.throws = false })

  it('a failing coverage check adds nothing, throws nothing, and is retried next time', async () => {
    db.throws = true
    let store = fresh()
    await expect(store.claimDefaultFolders()).resolves.toEqual([])
    expect(store.roots.length).toBe(0)
    db.throws = false
    store = fresh()
    await store.claimDefaultFolders()
    expect(store.roots.length).toBe(2)
  })

  it('two claims at once add each folder once and remember it once', async () => {
    const store = fresh()
    await Promise.all([store.claimDefaultFolders(), store.claimDefaultFolders()])
    expect(store.roots.length).toBe(2)
    expect((db.data.get('defaultsAdded') as string[]).length).toBe(2)
  })
})

// The Word pane and the desktop app: two pages (two stores) on one database, both open.
describe('two pages on one profile (issue 430)', () => {
  beforeEach(() => { db.data.clear(); db.found = []; db.covered = true; db.throws = false; db.titles = {} })
  const stored = () => (db.data.get('roots') as { path: string }[]).map((r) => r.path)
  async function twoPages() {
    const word = fresh(); await word.ensureLoaded()
    const app = fresh(); await app.ensureLoaded()
    return { word, app }
  }

  it('a failed write is tried again, and does not undo a later change that landed', async () => {
    const { app } = await twoPages()
    db.failWrites = 1
    app.addComputerFolder('C:\\A')
    app.addComputerFolder('C:\\B')
    app.remove('computer:c:\\a')
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(stored()).toEqual(['C:\\B'])
    expect(paths(app)).toEqual(['C:\\B'])
  })

  it('a folder whose write landed only on the second try is still shown', async () => {
    const { app } = await twoPages()
    db.failWrites = 1
    app.addComputerFolder('C:\\A')
    app.addComputerFolder('C:\\B')
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(stored().sort()).toEqual(['C:\\A', 'C:\\B'])
    expect(paths(app).sort()).toEqual(['C:\\A', 'C:\\B'])
  })

  it('a folder added in each is kept, and each page shows both', async () => {
    const { word, app } = await twoPages()
    app.addComputerFolder('C:\\A')
    await vi.waitFor(() => expect(stored()).toEqual(['C:\\A']))
    word.addComputerFolder('C:\\B')   // its copy never saw A
    await vi.waitFor(() => expect(paths(word)).toEqual(['C:\\A', 'C:\\B']))
    expect(stored()).toEqual(['C:\\A', 'C:\\B'])
    await app.reloadStored()   // the app's window gets the focus
    expect(paths(app)).toEqual(['C:\\A', 'C:\\B'])
  })

  it('a folder removed in one does not come back from the other', async () => {
    db.found = [BOOKS]
    const { word, app } = await twoPages()
    await app.claimDefaultFolders()
    await word.reloadStored()
    app.remove(`computer:${BOOKS.toLowerCase()}`)
    await vi.waitFor(() => expect(stored()).toEqual([]))
    await word.claimDefaultFolders()
    word.addComputerFolder('C:\\B')
    await vi.waitFor(() => expect(stored()).toEqual(['C:\\B']))
    expect(paths(word)).toEqual(['C:\\B'])
  })
})

describe('reset paths', () => {
  it('the full reset drops the roots database', () => {
    expect(appResetSource).toContain("'app-user-space'")
  })
  it('a library switch keeps it', () => {
    expect(dbSwitchSource).not.toContain('app-user-space')
  })
})
