import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import type { ExplorerItem } from './useFileExplorer'

export type SortColumn = 'name' | 'modified' | 'type' | 'size'
export const SORT_COLUMNS: SortColumn[] = ['name', 'modified', 'type', 'size']

/** The folder's items as shown: sorted (folders first) and narrowed to some file types. */
export function useExplorerArrange(items: Ref<ExplorerItem[]>) {
  const sortBy = ref<SortColumn>('name')
  const descending = ref(false)
  /** Type names to show; empty = all. */
  const types = ref<string[]>([])

  const allTypes = computed(() => [...new Set(items.value.map((item) => item.typeName).filter(Boolean))].sort((a, b) => a.localeCompare(b)))
  // A type that is no longer in the folder narrows nothing.
  const activeTypes = computed(() => types.value.filter((type) => allTypes.value.includes(type)))

  const shown = computed(() => {
    const kept = activeTypes.value.length ? items.value.filter((item) => activeTypes.value.includes(item.typeName)) : items.value
    if (sortBy.value === 'name' && !descending.value) return kept
    // The list comes in Explorer's name order; the other columns keep it between equals.
    const order = new Map(kept.map((item, index) => [item, index]))
    const sign = descending.value ? -1 : 1
    const compare: Record<SortColumn, (a: ExplorerItem, b: ExplorerItem) => number> = {
      name: (a, b) => order.get(a)! - order.get(b)!,
      modified: (a, b) => a.modifiedMs - b.modifiedMs,
      type: (a, b) => a.typeName.localeCompare(b.typeName),
      size: (a, b) => a.size - b.size,
    }
    return [...kept].sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || sign * compare[sortBy.value](a, b) || order.get(a)! - order.get(b)!)
  })

  function sort(column: SortColumn, down = sortBy.value === column ? !descending.value : false) {
    sortBy.value = column
    descending.value = down
  }
  function toggleType(type: string) {
    types.value = types.value.includes(type) ? types.value.filter((other) => other !== type) : [...types.value, type]
  }
  return { sortBy, descending, types, activeTypes, allTypes, shown, sort, toggleType }
}

/** What is selected, by path, so it holds when the folder is read again or sorted; `active` is the item the keys are on. */
export function useExplorerSelection(items: Ref<ExplorerItem[]>) {
  const selected = shallowRef<ReadonlySet<string>>(new Set())
  const activePath = ref<string | null>(null)
  let anchor: string | null = null
  const indexOf = (path: string | null) => (path === null ? -1 : items.value.findIndex((item) => item.path === path))
  const active = computed(() => indexOf(activePath.value))

  function only(index: number) {
    const path = items.value[index]?.path
    if (path === undefined) return
    selected.value = new Set([path])
    activePath.value = anchor = path
  }
  function toggle(index: number) {
    const path = items.value[index]?.path
    if (path === undefined) return
    const next = new Set(selected.value)
    if (!next.delete(path)) next.add(path)
    selected.value = next
    activePath.value = anchor = path
  }
  /** From the last item chosen alone to this one. */
  function rangeTo(index: number) {
    if (!items.value[index]) return
    const from = Math.max(0, indexOf(anchor))
    anchor ??= items.value[from]!.path
    selected.value = new Set(items.value.slice(Math.min(from, index), Math.max(from, index) + 1).map((item) => item.path))
    activePath.value = items.value[index]!.path
  }
  function none() {
    selected.value = new Set()
    activePath.value = anchor = null
  }
  /** The items a dragged box covers, with those chosen before it when Ctrl is held. */
  function box(indexes: number[], before: ReadonlySet<string>) {
    const paths = indexes.map((index) => items.value[index]?.path).filter((path): path is string => path !== undefined)
    selected.value = new Set([...before, ...paths])
    if (paths.length) activePath.value = anchor = paths[paths.length - 1]!
  }
  const all = () => { selected.value = new Set(items.value.map((item) => item.path)) }
  const invert = () => { selected.value = new Set(items.value.filter((item) => !selected.value.has(item.path)).map((item) => item.path)) }

  // What left the list leaves the selection: a command never reaches an item that is not on screen's list.
  watch(items, (now) => {
    if (selected.value.size) {
      const here = new Set(now.map((item) => item.path))
      const kept = [...selected.value].filter((path) => here.has(path))
      if (kept.length !== selected.value.size) selected.value = new Set(kept)
    }
    if (active.value < 0) activePath.value = null
  }, { flush: 'sync' })

  const selectedItems = computed(() => (selected.value.size ? items.value.filter((item) => selected.value.has(item.path)) : []))
  return { selected, selectedItems, active, only, toggle, rangeTo, none, box, all, invert }
}
