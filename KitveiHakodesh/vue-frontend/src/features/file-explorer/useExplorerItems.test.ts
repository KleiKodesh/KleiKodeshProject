import { expect, it } from 'vitest'
import { shallowRef } from 'vue'
import { useExplorerArrange, useExplorerSelection } from './useExplorerItems'
import type { ExplorerItem } from './useFileExplorer'

const item = (name: string, o: Partial<ExplorerItem> = {}): ExplorerItem => ({ name, path: `D:\\${name}`, isFolder: false, size: 1, modifiedMs: 1, typeName: 'PDF', ...o })
const list = () => shallowRef([item('dir', { isFolder: true, typeName: 'Folder' }), item('a', { size: 5 }), item('b', { size: 9, typeName: 'Word' }), item('c', { size: 5 })])
const names = (items: ExplorerItem[]) => items.map((i) => i.name).join()

it('sorts with the folders first, equals in name order, and the second click turns it round', () => {
  const a = useExplorerArrange(list())
  a.sort('size'); expect(names(a.shown.value)).toBe('dir,a,c,b')
  a.sort('size'); expect(names(a.shown.value)).toBe('dir,b,a,c')
  a.sort('name', true); expect(names(a.shown.value)).toBe('dir,c,b,a')
})
it('holds when the folder is read again; what is gone is not selected', () => {
  const items = list(), s = useExplorerSelection(items)
  s.only(2)
  items.value = [item('new'), item('b')]
  expect(names(s.selectedItems.value)).toBe('b')
  expect(s.active.value).toBe(1)
  items.value = []
  expect(s.selected.value.size).toBe(0)
  expect(s.active.value).toBe(-1)
})
