import { afterEach, expect, it, vi } from 'vitest'
import { nextTick, ref, shallowRef } from 'vue'
import type { LocalFileSearchResult, LocalFileSearchSortOrder } from '@/features/local-file-search/useLocalFileSearch'

const asked: string[][] = []
/** Paths that are not on the disk. */
const missing = new Set<string>()
vi.mock('@/webview-host/fileExplorerApi', () => ({
  explorerEntries: async (_folder: string, paths: string[]) => {
    asked.push(paths)
    return paths.map((name) => ({ name, entry: missing.has(name) ? null : { name: name.split('\\').pop()!, isFolder: false, size: 7, modifiedMs: 1, typeName: 'Text' } }))
  },
}))
const { useFoundItems } = await import('./useFoundItems')
const hit = (name: string): LocalFileSearchResult => ({ fileName: name, path: 'C:\\a', fullPath: `C:\\a\\${name}`, modifiedDate: 5, addinName: '', displayName: '', displayFolder: '' })
const settled = () => new Promise((done) => setTimeout(done))
function make(rows: (LocalFileSearchResult | undefined)[]) {
  const results = shallowRef(rows), version = ref(0), loadRow = vi.fn(), order = ref<LocalFileSearchSortOrder>('relevance')
  return { results, version, loadRow, order, found: useFoundItems(results, version, loadRow, order) }
}
afterEach(() => { asked.length = 0; missing.clear() })

it('reads size and type of the drawn rows only, in one question, once', async () => {
  const { found } = make(Array.from({ length: 5000 }, (_, i) => hit(`${i}.txt`)))
  expect(found.list.itemAt(3)).toMatchObject({ name: '3.txt', path: 'C:\\a\\3.txt', modifiedMs: 5, size: -1 })
  found.list.itemAt(4)
  await settled()
  expect(asked).toEqual([['C:\\a\\3.txt', 'C:\\a\\4.txt']])
  expect(found.list.itemAt(3)).toMatchObject({ size: 7, typeName: 'Text' })
  await settled()
  expect(asked.length).toBe(1)
})
it('a row chosen before it is there is chosen when it comes; a new list starts with none', async () => {
  const rows: (LocalFileSearchResult | undefined)[] = [hit('a.txt'), undefined]
  const { found, results, version, loadRow } = make(rows)
  found.choose(1)
  await settled()
  expect(loadRow).toHaveBeenCalledWith(1)
  expect(found.chosen).toBeNull()
  rows[1] = hit('b.txt')
  version.value++
  await nextTick()
  expect(found.chosen?.name).toBe('b.txt')
  const before = found.listNumber
  results.value = [hit('c.txt')]
  expect([found.index, found.chosen, found.listNumber]).toEqual([-1, null, before + 1])
})
it('sorts both ways, the index giving each order in one; not by what it does not know', async () => {
  const { found, order, results } = make([hit('a.txt'), hit('b.txt'), hit('c.txt')])
  const first = () => found.list.itemAt(0)?.name
  found.sort('name')
  expect([order.value, found.descending, first()]).toEqual(['fileName', false, 'a.txt'])
  found.sort('name')
  expect([order.value, found.descending, first()]).toEqual(['fileName', true, 'c.txt'])
  found.sort('size')
  expect(order.value).toBe('fileName')
  // The index has the newest first: that is "descending".
  found.sort('modified', true)
  expect([order.value, found.descending, first()]).toEqual(['date', true, 'a.txt'])
  found.sort('modified')
  expect([found.descending, first(), found.column]).toEqual([false, 'c.txt', 'modified'])
  found.sort('relevance')
  expect([order.value, first(), found.column]).toEqual(['relevance', 'a.txt', null])
  results.value = []
  expect(found.list.count).toBe(0)
})
it('a deleted file leaves the list, the others stay in their places both ways round, and an undo brings it back', async () => {
  const { found } = make(['a', 'b', 'c', 'd'].map((name) => hit(`${name}.txt`)))
  const names = () => Array.from({ length: found.list.count }, (_, i) => found.list.itemAt(i)!.name[0]).join('')
  for (const at of [1, 1]) {
    const item = found.list.itemAt(at)!
    missing.add(item.path)
    await found.changed(item)
  }
  expect(names()).toBe('ad')
  found.sort('name', true)
  expect(names()).toBe('da')
  missing.clear()
  await found.recheck()
  expect(names()).toBe('dcba')
})
it('a renamed file stands under its new name, and under the old one after an undo', async () => {
  const { found } = make([hit('a.txt'), hit('b.txt')])
  missing.add('C:\\a\\a.txt')
  await found.changed(found.list.itemAt(0)!, 'z.txt')
  expect(found.list.itemAt(0)).toMatchObject({ name: 'z.txt', path: 'C:\\a\\z.txt' })
  missing.clear()
  missing.add('C:\\a\\z.txt')
  await found.recheck()
  expect(found.list.itemAt(0)!.path).toBe('C:\\a\\a.txt')
})
it('a delete that Windows was told not to do changes nothing', async () => {
  const { found } = make([hit('a.txt')])
  await found.changed(found.list.itemAt(0)!)
  expect(found.list.count).toBe(1)
})
