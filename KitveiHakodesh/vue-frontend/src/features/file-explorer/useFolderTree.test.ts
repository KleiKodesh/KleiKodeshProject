import { beforeEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
const app = vi.hoisted(() => ({ frequent: [] as object[], own: [] as object[], drives: ['C', 'D'] }))
const disk = vi.hoisted(() => ({ asked: [] as string[], folders: {} as Record<string, string[]> }))
vi.mock('@/webview-host/fileExplorerApi', () => ({
  explorerPlaces: async () => [...app.own, ...app.drives.map((name) => ({ path: `${name[0]}:\\`, name, kind: 'drive' }))],
  explorerList: async (path: string) => {
    disk.asked.push(path)
    const names = disk.folders[path]
    return names ? { entries: [...names.map((name) => ({ name, isFolder: true })), { name: 'a.pdf', isFolder: false }] } : { entries: [], error: 'noAccess' }
  },
}))
vi.mock('@/stores/frequentFoldersStore', async () => ({
  frequentFoldersRevision: (await import('vue')).ref(0),
  isCatalogCategoryEntry: (entry: { kind?: string }) => entry.kind === 'catalogCategory',
  useFrequentFoldersStore: () => ({ getList: async () => app.frequent }),
}))
import { frequentFoldersRevision } from '@/stores/frequentFoldersStore'
import { useFolderTree } from './useFolderTree'

const settle = async () => { await nextTick(); await new Promise((done) => setTimeout(done)) }
const shown = (tree: ReturnType<typeof useFolderTree>) => tree.rows.value.map((r) => '.'.repeat(r.depth) + r.name)
beforeEach(() => { app.own = []; app.drives = ['C', 'D']; app.frequent = [{ path: 'D:\\Books', name: 'Books' }]; disk.asked = []; disk.folders = { 'D:\\': ['Books', 'Other'], 'D:\\Books': ['Gemara', 'Halacha'], 'D:\\Books\\Gemara': [] } })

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
it('at the top the six folders used most and every pinned one, without the catalog\'s; followed when another page changes them', async () => {
  const folder = (name: string, pinned = false) => ({ path: `D:\\${name}`, name, pinned })
  app.frequent = [{ path: 'catalog-category:1', name: 'Tanach', kind: 'catalogCategory' }, ...'1234567'.split('').map((n) => folder(n, true)), folder('8')]
  const tree = useFolderTree(ref(''), 'PC')
  await tree.start()
  expect(shown(tree)).toEqual([...'1234567', 'PC', '.C', '.D'])
  app.frequent = [...'12345678'].map((n) => folder(n))
  frequentFoldersRevision.value++
  await settle()
  expect(shown(tree)).toEqual([...'123456', 'PC', '.C', '.D'])
})
it("the reader's own folders come first, and once", async () => {
  app.own = [{ path: 'C:\\Desk', name: 'Desk', kind: 'folder' }, { path: 'd:\\books', name: 'Books', kind: 'folder' }]
  app.frequent = [{ path: 'D:\\Books', name: 'Books' }, { path: 'D:\\Other', name: 'Other' }]
  const tree = useFolderTree(ref(''), 'PC')
  await tree.start()
  expect(shown(tree)).toEqual(['Desk', 'Books', 'Other', 'PC', '.C', '.D'])
})
it('a drive that comes joins, one that goes leaves with all under it, and another card in its place starts folded', async () => {
  const tree = useFolderTree(ref(''), 'PC')
  await tree.start(); await tree.toggle('D:\\')
  app.drives = ['C', 'D', 'E']
  await tree.readDrives()
  expect(shown(tree)).toEqual(['Books', 'PC', '.C', '.D', '..Books', '..Other', '.E'])
  app.drives = ['C']
  await tree.readDrives()
  expect(shown(tree)).toEqual(['Books', 'PC', '.C'])
  app.drives = ['C', 'D2']
  await tree.readDrives()
  expect(shown(tree)).toEqual(['Books', 'PC', '.C', '.D2'])
})
