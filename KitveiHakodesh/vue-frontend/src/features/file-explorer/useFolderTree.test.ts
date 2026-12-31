import { beforeEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
const disk = vi.hoisted(() => ({ asked: [] as string[], folders: {} as Record<string, string[]> }))
vi.mock('@/webview-host/fileExplorerApi', () => ({
  explorerPlaces: async () => [{ path: 'D:\\Books', name: 'Books', kind: 'quick' }, { path: 'C:\\', name: 'C', kind: 'drive' }, { path: 'D:\\', name: 'D', kind: 'drive' }],
  explorerList: async (path: string) => {
    disk.asked.push(path)
    const names = disk.folders[path]
    return names ? { entries: [...names.map((name) => ({ name, isFolder: true })), { name: 'a.pdf', isFolder: false }], otherFiles: 0 } : { entries: [], otherFiles: 0, error: 'noAccess' }
  },
}))
import { useFolderTree } from './useFolderTree'

const settle = async () => { await nextTick(); await new Promise((done) => setTimeout(done)) }
const shown = (tree: ReturnType<typeof useFolderTree>) => tree.rows.value.map((r) => '.'.repeat(r.depth) + r.name)
beforeEach(() => { disk.asked = []; disk.folders = { 'D:\\': ['Books', 'Other'], 'D:\\Books': ['Gemara', 'Halacha'], 'D:\\Books\\Gemara': [] } })

it('nothing is read until a folder unfolds; files are not in the tree', async () => {
  const tree = useFolderTree(ref(''), 'PC')
  await tree.start()
  expect(disk.asked).toEqual([])
  expect(shown(tree)).toEqual(['Books', 'PC', '.C', '.D'])
  await tree.toggle('D:\\')
  expect(disk.asked).toEqual(['D:\\'])
  expect(shown(tree)).toEqual(['Books', 'PC', '.C', '.D', '..Books', '..Other'])
})
it('folding hides all that is under it', async () => {
  const tree = useFolderTree(ref(''), 'PC')
  await tree.start(); await tree.toggle('D:\\'); await tree.toggle('D:\\Books'); await tree.toggle('D:\\')
  expect(shown(tree)).toEqual(['Books', 'PC', '.C', '.D'])
})
it('unfolds to the folder the page opens, reading only the way to it', async () => {
  const current = ref('')
  const tree = useFolderTree(current, 'PC')
  await tree.start()
  current.value = 'D:\\Books\\Gemara'
  await settle()
  expect(disk.asked).toEqual(['D:\\', 'D:\\Books'])
  expect(shown(tree)).toEqual(['Books', 'PC', '.C', '.D', '..Books', '...Gemara', '...Halacha', '..Other'])
})
it('a folder that cannot be read stays folded, the others as they were', async () => {
  const tree = useFolderTree(ref(''), 'PC')
  await tree.start(); await tree.toggle('D:\\'); await tree.toggle('C:\\')
  expect(tree.rows.value.find((r) => r.path === 'C:\\')).toMatchObject({ expanded: false, loading: false })
  expect(shown(tree)).toEqual(['Books', 'PC', '.C', '.D', '..Books', '..Other'])
})
it('knows the folders each row is in', async () => {
  const tree = useFolderTree(ref('D:\\Books\\Gemara'), 'PC')
  await tree.start()
  const index = tree.rows.value.findIndex((r) => r.name === 'Gemara')
  expect(tree.above(index).map((r) => r.name)).toEqual(['PC', 'D', 'Books'])
  expect(tree.above(0)).toEqual([])
})
it('a folder with no folders in it loses its arrow', async () => {
  const tree = useFolderTree(ref('D:\\Books\\Gemara'), 'PC')
  await tree.start(); await tree.toggle('D:\\Books\\Gemara')
  expect(tree.rows.value.find((r) => r.name === 'Gemara')?.empty).toBe(true)
})
