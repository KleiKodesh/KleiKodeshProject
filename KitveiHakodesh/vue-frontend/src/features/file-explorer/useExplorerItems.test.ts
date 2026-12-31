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
it('narrows to types; a type that left the folder narrows nothing', () => {
  const items = list(), a = useExplorerArrange(items)
  a.toggleType('Word'); expect(names(a.shown.value)).toBe('b')
  items.value = items.value.filter((i) => i.name !== 'b')
  expect(names(a.shown.value)).toBe('dir,a,c')
})
it('one, ctrl, shift, all, invert', () => {
  const s = useExplorerSelection(list())
  s.only(1); s.rangeTo(3); expect(names(s.selectedItems.value)).toBe('a,b,c')
  s.rangeTo(0); expect(names(s.selectedItems.value)).toBe('dir,a')
  s.toggle(3); s.toggle(1); expect(names(s.selectedItems.value)).toBe('dir,c')
  s.invert(); expect(names(s.selectedItems.value)).toBe('a,b')
  s.all(); expect(s.selected.value.size).toBe(4)
})
it('a box selects what it covers, over what was chosen before', () => {
  const s = useExplorerSelection(list())
  s.box([1, 2, 9], new Set(['D:\\dir'])); expect(names(s.selectedItems.value)).toBe('dir,a,b')
  s.box([3], new Set()); expect(names(s.selectedItems.value)).toBe('c')
})
it('holds when the folder is read again; what is gone or filtered out is not selected', () => {
  const items = list(), s = useExplorerSelection(items)
  s.only(1); s.rangeTo(2)
  items.value = [item('new'), item('b')]
  expect(names(s.selectedItems.value)).toBe('b')
  expect(s.active.value).toBe(1)
  items.value = []
  expect(s.selected.value.size).toBe(0)
  expect(s.active.value).toBe(-1)
})
