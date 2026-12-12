import { ref, computed } from 'vue'

/** How many ContextMenus are open right now, app-wide (every window). */
const openCount = ref(0)

/** True while any ContextMenu is open; the selection toolbar stays hidden then. */
export const anyContextMenuOpen = computed(() => openCount.value > 0)

/** Called by ContextMenu when its visibility changes. */
export function trackContextMenuOpen(open: boolean): void {
  openCount.value = Math.max(0, openCount.value + (open ? 1 : -1))
}
