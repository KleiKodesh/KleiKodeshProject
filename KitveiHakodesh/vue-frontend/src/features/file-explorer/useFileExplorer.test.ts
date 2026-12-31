import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({ folders: {} as Record<string, string[]>, held: {} as Record<string, () => void>, hold: new Set<string>(), nearest: undefined as string | undefined }))
vi.mock('@/webview-host/fileExplorerApi', () => ({
  explorerList: async (path: string) => {
    if (disk.hold.has(path)) await new Promise<void>((done) => (disk.held[path] = done))
    const names = disk.folders[path]
    if (!names) return { entries: [], otherFiles: 0, error: /gone|^Z:/.test(path) ? 'notFound' : 'noAccess' }
    return { entries: names.map((name) => ({ name, isFolder: true, size: 0, modifiedMs: 1, typeName: 'File folder' })), otherFiles: 3 }
  },
  explorerPlaces: async () => [{ path: 'C:\\Users', name: 'Users', kind: 'quick' }, { path: 'D:\\', name: 'Data (D:)', kind: 'drive' }],
  explorerNearest: async (path: string) => disk.nearest ?? path,
}))
import { useFileExplorer } from './useFileExplorer'
import { crumbsOf, normalizePath, parentOf } from './explorerPaths'

const landed: string[] = []
const explorer = (savedPath = '') => useFileExplorer({ savedPath, onPath: (path) => landed.push(path) })
beforeEach(() => {
  landed.length = 0
  disk.hold.clear(); disk.held = {}; disk.nearest = undefined
  disk.folders = { 'D:\\': ['A', 'B'], 'D:\\A': ['in A'], 'D:\\B': ['in B'], 'D:\\A\\in A': [] }
})

describe('useFileExplorer', () => {
  it('a late answer for an earlier folder is dropped', async () => {
    const e = explorer()
    disk.hold.add('D:\\A')
    const slow = e.open('D:\\A')
    await e.open('D:\\B')
    disk.held['D:\\A']!()
    await slow
    expect(e.path.value).toBe('D:\\B')
    expect(e.entries.value.map((i) => i.path)).toEqual(['D:\\B\\in B'])
    expect(e.loading.value).toBe(false)
    expect(landed).toEqual(['D:\\B'])
  })
  it('opens at the saved path', async () => {
    const e = explorer('D:\\A')
    await e.start()
    expect(e.path.value).toBe('D:\\A')
    expect(e.otherFiles.value).toBe(3)
  })
  it('a deleted saved path opens the nearest parent', async () => {
    disk.nearest = 'D:\\'
    const e = explorer('D:\\gone\\x')
    await e.start()
    expect(e.path.value).toBe('D:\\')
  })
  it('no drive: This PC, with the drives', async () => {
    disk.nearest = ''
    const e = explorer('Z:\\x')
    await e.start()
    expect(e.path.value).toBe('')
    expect(e.entries.value).toMatchObject([{ name: 'Data (D:)', path: 'D:\\', isFolder: true }])
    expect(e.canUp.value).toBe(false)
  })
  it('a folder opened while the saved one is looked for wins', async () => {
    const e = explorer('D:\\A')
    const starting = e.start()
    await e.open('D:\\B')
    await starting
    expect(e.path.value).toBe('D:\\B')
  })
  it('so it does when the saved one is gone, and back does not lead to the missing one', async () => {
    disk.nearest = 'D:\\'
    const e = explorer('D:\\gone')
    const starting = e.start()
    await e.open('D:\\B')
    await starting
    expect(e.path.value).toBe('D:\\B')
    const alone = explorer('D:\\gone')
    await alone.start()
    expect([alone.path.value, alone.canBack.value]).toEqual(['D:\\', false])
  })
  it('only what changed is put into the list', async () => {
    const e = explorer()
    disk.folders['D:\\n'] = ['2', '10']
    await e.open('D:\\n')
    const kept = e.entries.value[1]
    const now = (name: string, isFolder = true, size = 0) => ({ name, isFolder, size, modifiedMs: 1, typeName: 'File folder' })
    const change = (name: string, entry: ReturnType<typeof now> | null, isOther = false, cameOrWent = true) => ({ name, entry, isOther, cameOrWent })
    const names = () => e.entries.value.map((i) => i.name).join(',')
    expect(e.apply('D:\\n', [change('3', now('3')), change('1.pdf', now('1.pdf', false)), change('2', null)])).toBe(true)
    expect(names()).toBe('3,10,1.pdf')
    expect(e.entries.value[1]).toBe(kept)
    expect(e.apply('D:\\n', [change('1.pdf', null), change('4.pdf', now('4.pdf', false))]) && names()).toBe('3,10,4.pdf')
    expect(e.apply('D:\\n', [change('4.pdf', now('4.pdf', false, 7), false, false)]) && e.entries.value[2]!.size).toBe(7)
    const before = e.entries.value
    expect(e.apply('D:\\n', [change('4.pdf', now('4.pdf', false, 7), false, false), change('x.tmp', null, true, false)])).toBe(true)
    expect(e.entries.value).toBe(before)
    expect(e.apply('D:\\n', [change('2', null)])).toBe(true)   // taken out above: told twice
    // The count of the files not shown changed, or another folder: read again.
    expect(e.apply('D:\\n', [change('x.mp3', null, true)])).toBe(false)
    expect(e.apply('D:\\A', [])).toBe(false)
  })
  it('back, forward and up', async () => {
    const e = explorer()
    await e.open('D:\\A'); await e.open('D:\\B')
    await e.back(); expect(e.path.value).toBe('D:\\A')
    await e.forward(); expect(e.path.value).toBe('D:\\B')
    await e.up(); expect(e.path.value).toBe('D:\\')
    await e.up(); expect(e.path.value).toBe('')
  })
  it('opening a folder after back drops the forward steps', async () => {
    const e = explorer()
    await e.open('D:\\A'); await e.open('D:\\B'); await e.back()
    expect(e.canForward.value).toBe(true)
    await e.open('D:\\')
    expect(e.canForward.value).toBe(false)
  })
  it('an unreadable folder shows its error, is not saved, and back works', async () => {
    const e = explorer()
    await e.open('D:\\A'); await e.open('D:\\locked')
    expect(e.error.value).toBe('noAccess')
    expect(e.entries.value).toEqual([])
    expect(landed).toEqual(['D:\\A'])
    await e.back()
    expect(e.error.value).toBe(null)
  })
})

describe('paths', () => {
  it('crumbs of a drive path and of a network path', () => {
    expect(crumbsOf('D:\\A\\b')).toEqual([{ name: 'D:', path: 'D:\\' }, { name: 'A', path: 'D:\\A' }, { name: 'b', path: 'D:\\A\\b' }])
    expect(crumbsOf('\\\\srv\\share\\a').map((c) => c.path)).toEqual(['\\\\srv\\share', '\\\\srv\\share\\a'])
    expect(parentOf('\\\\srv\\share')).toBe('')
  })
  it('typed paths', () => {
    expect(normalizePath(' "d:/Books/" ')).toBe('d:\\Books')
    expect(normalizePath('d:')).toBe('D:\\')
    expect(normalizePath('D:\\')).toBe('D:\\')
  })
})
