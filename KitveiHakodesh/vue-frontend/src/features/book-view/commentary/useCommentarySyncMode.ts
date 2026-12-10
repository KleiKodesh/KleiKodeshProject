/**
 * How ONE commentary panel follows the book's scroll: by line, by TOC section, or not
 * at all (the sync menu in its toolbar). The choice is remembered per panel (bottom /
 * side / left side) for every book; a panel never chosen for follows the app setting
 * "sync commentaries by default" (by line, or off).
 */
import { ref } from 'vue'
import { lsGet, lsSet } from '@/utils/persistence'
import { useSettingsStore } from '@/stores/settingsStore'
import type { CommentarySlot } from '../bookViewTypes'
import type { CommentarySyncMode } from '../useBookViewScrollSync'

const syncModeKey = (slot: CommentarySlot) => `commentary-sync-mode.${slot}`
const MODES: readonly CommentarySyncMode[] = ['line', 'section', 'off']

export function useCommentarySyncMode(slot: CommentarySlot) {
  const stored = lsGet<CommentarySyncMode>(syncModeKey(slot))
  const syncMode = ref<CommentarySyncMode>(
    stored != null && MODES.includes(stored) ? stored : useSettingsStore().defaultAutoSyncCommentary ? 'line' : 'off',
  )

  function setSyncMode(mode: CommentarySyncMode) {
    syncMode.value = mode
    lsSet(syncModeKey(slot), mode)
  }

  return { syncMode, setSyncMode }
}
