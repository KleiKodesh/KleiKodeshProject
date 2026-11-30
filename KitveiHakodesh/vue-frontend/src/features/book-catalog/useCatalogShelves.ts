import { shallowRef } from 'vue'
import { getCategoryContents } from '@/webview-host/seforimApi'
import { logError } from '@/utils/errorLog'
import type { FilterPillItem } from '@/components/FilterPills.vue'

/** The catalog's top-level shelves as filter pills (key = category id). Read once, shared. */
const shelves = shallowRef<FilterPillItem[]>([])
let requested = false

export function useCatalogShelves() {
  if (!requested) {
    requested = true
    getCategoryContents(null).then(
      (c) => { shelves.value = c.folders.map((f) => ({ key: String(f.id), label: f.title })) },
      (e) => {
        requested = false
        logError('catalog shelves', e)
      },
    )
  }
  return shelves
}
