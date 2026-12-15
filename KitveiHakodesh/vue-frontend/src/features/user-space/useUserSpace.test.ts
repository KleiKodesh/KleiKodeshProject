import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

// A user-space root on a drive kept by its identity, opened in the page: when the drive is pulled out or comes back under
// another letter, the open view must follow at once (never keep the old letter's listing on screen).
const drive = vi.hoisted(() => ({
  path: 'R:\\docs' as string,                       // where the service says the folder is now ('' = not connected)
  frames: [] as Array<() => void>,                  // pending waits of the volumes stream
  listed: [] as string[],                           // folders listed, in order
  deep: true,                                       // docs\sub\deep exists
  held: [] as Array<() => void>,                    // listings held back while hold is on
  hold: false,
  file: 'note.txt',                                 // the file each folder holds, as of the moment it is listed
}))
const VOLUME = vi.hoisted(() => ({ volumeId: '{0a0a0a0a-0000-4000-8000-00000000000a}', volumeSerial: 1, volumeLabel: 'STICK', relativePath: 'docs' }))

vi.mock('@/utils/persistence', () => {
  const data = new Map<string, unknown>([['roots', [{ kind: 'computer', path: 'R:\\docs', title: 'docs', volume: VOLUME }]]])
  return { dbGet: async (_db: string, key: string) => data.get(key) ?? null, dbUpdate: async (_db: string, key: string, change: (v: unknown) => unknown) => { data.set(key, change(data.get(key) ?? null)) } }
})
vi.mock('@/webview-host/sharedData', () => ({ announceSharedChange: () => {}, onSharedChange: () => () => {} }))
vi.mock('@/webview-host/bridge', () => ({
  claimDefaultUserSpaceFolders: async () => [],
  userSpaceRootTitles: async (folders: string[]) => folders.map(() => ''),
  checkUserSpaceFolder: async () => ({ covered: true, reason: '', volume: null }),
  addUserSpaceVolumeFolders: async () => {},
  removeUserSpaceVolumeFolder: async () => {},
  resolveUserSpaceVolumeFolders: async () => [drive.path],
  // one frame at once, then one per volume change the test announces
  userSpaceVolumesStream: async function* () {
    yield { version: 0 }
    for (let v = 1; ; v++) {
      await new Promise<void>((resolve) => drive.frames.push(resolve))
      yield { version: v }
    }
  },
  // docs > sub > deep on every letter, unless the test took "deep" away
  listLocalFolder: async (path: string) => {
    drive.listed.push(path)
    const file = drive.file
    if (drive.hold) await new Promise<void>((resolve) => drive.held.push(resolve))
    const folders = /\\docs$/i.test(path) ? ['sub'] : /\\sub$/i.test(path) && drive.deep ? ['deep'] : []
    return { folders, folderTitles: folders.map(() => ''), files: [file], fileTitles: [''], fileDates: [0] }
  },
}))
vi.mock('@/webview-host/seforimApi', () => ({ getCategoryContents: async () => ({ folders: [], books: [] }), getCategoryChain: async () => [] }))
vi.mock('@/stores/bookSummaries', () => ({ summaryBook: () => null }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))

import { useUserSpaceStore } from '@/stores/userSpaceStore'
import { useUserSpace } from './useUserSpace'

const settle = async () => { for (let i = 0; i < 20; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)) } }
async function volumeChange(path: string) {
  drive.path = path
  for (const resolve of drive.frames.splice(0)) resolve()   // earlier tests' streams wait here too
  await settle()
}

describe('an open user-space root follows its drive live', () => {
  beforeEach(() => { drive.listed = []; drive.deep = true; drive.hold = false; drive.held = []; drive.file = 'note.txt' })

  it('pulled out: the view leaves the root; back under another letter: the root opens under the new letter', async () => {
    setActivePinia(createPinia())
    await useUserSpaceStore().ensureLoaded()
    const space = useUserSpace()
    await settle()
    const root = space.ROOT.value.children[0]!
    space.enter(root)
    await settle()
    expect(space.treeItems.value.filter((i) => i.kind === 'file').map((i) => (i.kind === 'file' ? i.file.path : ''))).toEqual(['R:\\docs\\note.txt'])

    await volumeChange('')   // pulled out
    expect(space.path.value.length).toBe(1)
    expect(space.ROOT.value.children[0]!.offline).toBe(true)

    await volumeChange('R:\\docs')   // back
    expect(space.ROOT.value.children[0]!.offline).toBeFalsy()
    space.enter(space.ROOT.value.children[0]!)
    await settle()

    // the root list recomputed with nothing changed for it (a frame with the same answer): the open path stays as it is
    const open = space.path.value[1]
    await volumeChange('R:\\docs')
    expect(space.path.value[1]).toBe(open)

    await volumeChange('S:\\docs')   // another letter while open: the view moves to the new letter's listing
    expect(space.path.value.length).toBe(2)
    expect(drive.listed.at(-1)).toBe('S:\\docs')
    expect(space.treeItems.value.filter((i) => i.kind === 'file').map((i) => (i.kind === 'file' ? i.file.path : ''))).toEqual(['S:\\docs\\note.txt'])
  })

  const openPath = (space: ReturnType<typeof useUserSpace>) => space.path.value.slice(1).map((n) => n.title)
  async function openDeep(space: ReturnType<typeof useUserSpace>) {
    space.enter(space.ROOT.value.children[0]!)
    await settle()
    space.enter(space.path.value.at(-1)!.children.find((c) => c.title === 'sub')!)
    await settle()
    space.enter(space.path.value.at(-1)!.children.find((c) => c.title === 'deep')!)
    await settle()
  }

  it('a new letter while folders below the root are open: each level opens again under the new letter', async () => {
    setActivePinia(createPinia())
    drive.path = 'S:\\docs'; drive.deep = true
    await useUserSpaceStore().ensureLoaded()
    const space = useUserSpace()
    await settle()
    await openDeep(space)
    expect(openPath(space)).toEqual(['docs', 'sub', 'deep'])
    await volumeChange('T:\\docs')
    expect(openPath(space)).toEqual(['docs', 'sub', 'deep'])
    expect(drive.listed.slice(-3)).toEqual(['T:\\docs', 'T:\\docs\\sub', 'T:\\docs\\sub\\deep'])
    expect(space.treeItems.value.filter((i) => i.kind === 'file').map((i) => (i.kind === 'file' ? i.file.path : ''))).toEqual(['T:\\docs\\sub\\deep\\note.txt'])
  })

  it('a level that no longer exists under the new letter: the deepest one that does stays open', async () => {
    setActivePinia(createPinia())
    drive.path = 'T:\\docs'; drive.deep = true
    await useUserSpaceStore().ensureLoaded()
    const space = useUserSpace()
    await settle()
    await openDeep(space)
    drive.deep = false
    await volumeChange('U:\\docs')
    expect(openPath(space)).toEqual(['docs', 'sub'])
    expect(space.path.value.slice(1).map((n) => space.pathOf(n))).toEqual(['U:\\docs', 'U:\\docs\\sub'])
    expect(space.treeItems.value.filter((i) => i.kind === 'file').map((i) => (i.kind === 'file' ? i.file.path : ''))).toEqual(['U:\\docs\\sub\\note.txt'])
  })

  it('the letter changes again before the reopen is done: the whole open path still opens under the newest letter', async () => {
    setActivePinia(createPinia())
    drive.path = 'V:\\docs'
    await useUserSpaceStore().ensureLoaded()
    const space = useUserSpace()
    await settle()
    await openDeep(space)
    drive.hold = true
    await volumeChange('W:\\docs')   // the reopen waits on the root listing
    drive.hold = false
    await volumeChange('X:\\docs')
    for (const resolve of drive.held.splice(0)) resolve()
    await settle()
    expect(openPath(space)).toEqual(['docs', 'sub', 'deep'])
    expect(space.pathOf(space.path.value.at(-1)!)).toBe('X:\\docs\\sub\\deep')
  })

  it('two reads of one folder: a caller during a read waits on it, and an answer of a read dropped meanwhile never fills the folder', async () => {
    setActivePinia(createPinia())
    drive.path = 'Y:\\docs'
    await useUserSpaceStore().ensureLoaded()
    const space = useUserSpace()
    await settle()
    const root = space.ROOT.value.children[0]!
    drive.hold = true
    drive.file = 'old.txt'
    const first = space.ensureLoaded(root)
    const joined = space.ensureLoaded(root)        // same read, not a second listing
    expect(drive.held.length).toBe(1)
    space.unload(root)                              // closed while the read is in flight
    drive.file = 'new.txt'
    const second = space.ensureLoaded(root)
    expect(drive.held.length).toBe(2)
    const [oldRead, newRead] = drive.held.splice(0)
    newRead!(); await second
    oldRead!(); await first; await joined
    expect(root.files!.map((f) => f.name)).toEqual(['new.txt'])
  })
})
