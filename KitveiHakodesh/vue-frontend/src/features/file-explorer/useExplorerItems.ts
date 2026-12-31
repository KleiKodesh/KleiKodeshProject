import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import type { FileExplorerView } from '@/stores/settingsStore'
import type { ExplorerItem } from './useFileExplorer'

/** Windows' views, in its menu's order. */
export const EXPLORER_VIEWS: FileExplorerView[] = ['extraLarge', 'large', 'medium', 'small', 'list', 'details', 'tiles', 'content']

export type SortColumn = 'name' | 'modified' | 'type' | 'size'
/** Every order there is: Explorer's, and the file search's own two (best match, full path). */
export const SORT_KEYS = ['relevance', 'name', 'modified', 'created', 'type', 'size', 'path'] as const
export type SortKey = (typeof SORT_KEYS)[number]
/** Those of an open folder. */
export type FolderSortKey = Exclude<SortKey, 'relevance' | 'path'>

/** The folder's items as shown: sorted, folders first. */
export function useExplorerArrange(items: Ref<ExplorerItem[]>, order: Ref<{ by: FolderSortKey; descending: boolean }> = shallowRef({ by: 'name', descending: false })) {
  const sortBy = computed(() => order.value.by)
  const descending = computed(() => order.value.descending)

  const shown = computed(() => {
    const kept = items.value
    if (sortBy.value === 'name' && !descending.value) return kept
    // The list comes in Explorer's name order; the other columns keep it between equals.
    const order = new Map(kept.map((item, index) => [item, index]))
    const sign = descending.value ? -1 : 1
    const compare: Record<FolderSortKey, (a: ExplorerItem, b: ExplorerItem) => number> = {
      name: (a, b) => order.get(a)! - order.get(b)!,
      modified: (a, b) => a.modifiedMs - b.modifiedMs,
      created: (a, b) => (a.createdMs ?? 0) - (b.createdMs ?? 0),
      type: (a, b) => a.typeName.localeCompare(b.typeName),
      size: (a, b) => a.size - b.size,
    }
    return [...kept].sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || sign * (compare[sortBy.value] ?? compare.name)(a, b) || order.get(a)! - order.get(b)!)
  })

  function sort(column: FolderSortKey, down = sortBy.value === column ? !descending.value : false) {
    order.value = { by: column, descending: down }
  }
  return { sortBy, descending, shown, sort }
}

/** What is selected, by path, so it holds when the folder is read again or sorted; `active` is the item the keys are on. */
export function useExplorerSelection(items: Ref<ExplorerItem[]>) {
  const selected = shallowRef<ReadonlySet<string>>(new Set())
  const activePath = ref<string | null>(null)
  const indexOf = (path: string | null) => (path === null ? -1 : items.value.findIndex((item) => item.path === path))
  const active = computed(() => indexOf(activePath.value))

  function only(index: number) {
    const path = items.value[index]?.path
    if (path === undefined) return
    selected.value = new Set([path])
    activePath.value = path
  }
  function none() {
    selected.value = new Set()
    activePath.value = null
  }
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
  return { selected, selectedItems, active, only, none }
}
