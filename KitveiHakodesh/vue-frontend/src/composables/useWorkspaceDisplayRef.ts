import { effectScope, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { lsGet } from '@/utils/persistence'
import { useWorkspaceStore, workspaceDisplayKey } from '@/stores/workspaceStore'

// One ref per stored key: every view asking for the same choice (all open books, in every
// window the page draws) shares it, as they shared the one localStorage entry before.
const shared = new Map<string, Ref<unknown>>()

/**
 * A display choice each workspace keeps for itself (a side panel's mode, say): read from the
 * active workspace's slot when first asked for, written back on every change. Switching
 * workspace reloads the page, so the slot never changes under a live ref.
 */
export function useWorkspaceDisplayRef<T>(name: string, fallback: T): Ref<T> {
  const key = workspaceDisplayKey(name)
  let value = shared.get(key) as Ref<T> | undefined
  if (!value) {
    value = ref(lsGet<T>(key) ?? fallback) as Ref<T>
    const created = value
    // A detached scope: the watcher must outlive the first view that asked for the ref.
    effectScope(true).run(() => watch(created, (next) => useWorkspaceStore().saveDisplaySetting(name, next)))
    shared.set(key, created)
  }
  return value
}
