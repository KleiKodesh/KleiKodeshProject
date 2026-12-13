import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

// A user-space root on a drive kept by its identity, opened in the page: when the drive is pulled out or comes back under
// another letter, the open view must follow at once (never keep the old letter's listing on screen).
const drive = vi.hoisted(() => ({
  path: 'R:\\docs' as string,                       // where the service says the folder is now ('' = not connected)
  frames: [] as Array<() => void>,                  // pending waits of the volumes stream
  listed: [] as string[],                           // folders listed, in order
}))
const VOLUME = vi.hoisted(() => ({ volumeId: '{0a0a0a0a-0000-4000-8000-00000000000a}', volumeSerial: 1, volumeLabel: 'STICK', relativePath: 'docs' }))

vi.mock('@/utils/persistence', () => {
  const data = new Map<string, unknown>([['roots', [{ kind: 'computer', path: 'R:\\docs', title: 'docs', volume: VOLUME }]]])
  return { dbGet: async (_db: string, key: string) => data.get(key) ?? null, dbSet: async (_db: string, key: string, v: unknown) => { data.set(key, v) } }
})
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
  listLocalFolder: async (path: string) => {
    drive.listed.push(path)
    return { folders: [], folderTitles: [], files: ['note.txt'], fileTitles: [''] }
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
  drive.frames.shift()?.()
  await settle()
}

describe('an open user-space root follows its drive live', () => {
  it('pulled out: the view leaves the root; back under another letter: the root opens under the new letter', async () => {
    setActivePinia(createPinia())
    await useUserSpaceStore().ensureLoaded()
    const space = useUserSpace()
    await settle()
    const root = space.ROOT.value.children[0]!
    space.enter(root)
    await settle()
    expect(space.treeItems.value.map((i) => (i.kind === 'file' ? i.file.path : ''))).toEqual(['R:\\docs\\note.txt'])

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
    expect(space.treeItems.value.map((i) => (i.kind === 'file' ? i.file.path : ''))).toEqual(['S:\\docs\\note.txt'])
  })
})
