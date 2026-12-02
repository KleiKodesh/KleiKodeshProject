import { computed } from 'vue'
import { useSettingsStore, type HbEditionSide } from '@/stores/settingsStore'
import type { CommentarySlot } from './bookViewTypes'
import { useSideBySideRoom } from '@/layout/useSideBySideRoom'

/** Where a picked edition opens: a new tab, the book's own place, or a side column. One list, one pick. */
export type HbEditionTarget = 'tab' | HbEditionSide
export const HB_EDITION_TARGETS: readonly { value: HbEditionTarget; labelKey: string }[] = [
  { value: 'tab', labelKey: 'bookView.hebrewBooks.openInTab' },
  { value: 'right', labelKey: 'bookView.hebrewBooks.openInRight' },
  { value: 'replace', labelKey: 'bookView.hebrewBooks.openInPlace' },
  { value: 'left', labelKey: 'bookView.hebrewBooks.openInLeft' },
]

/**
 * Whether a HebrewBooks edition picked in the book view opens side by side (in the
 * side panel the reader chose - left or right, one setting for all books and panes) or in
 * a new tab.
 *
 * Side by side needs room - never in the VSTO task pane, and only on
 * a wide window - so it shares that rule. Where it is not available the toggle is hidden and
 * every pick opens a new tab, whatever the persisted toggle says.
 */
export function useHebrewBooksSideEditionMode() {
  const settingsStore = useSettingsStore()
  const isSideBySideAvailable = useSideBySideRoom()

  const isToggleOn = computed({
    get: () => settingsStore.getHbEditionInSidePanel(),
    set: (value: boolean) => settingsStore.setHbEditionInSidePanel(value),
  })

  const opensSideBySide = computed(() => isSideBySideAvailable.value && isToggleOn.value)

  /** The physical side the edition shows in: 'left' or 'right'. */
  const side = computed({
    get: () => settingsStore.hbEditionSide,
    set: (value: HbEditionSide) => { settingsStore.hbEditionSide = value },
  })
  /** The one pick over the toggle and the side: 'tab' = the toggle off, else the toggle on and that side. */
  const target = computed<HbEditionTarget>({
    get: () => (isToggleOn.value ? side.value : 'tab'),
    set: (value) => {
      if (value === 'tab') { isToggleOn.value = false; return }
      side.value = value
      isToggleOn.value = true
    },
  })
  /** The edition takes the place of the book's text instead of a side column. */
  const replacesBook = computed(() => opensSideBySide.value && side.value === 'replace')
  /** The book view's commentary slot that side is: 'side' hugs the right edge. (Unused while replacesBook.) */
  const slot = computed<CommentarySlot>(() => (side.value === 'right' ? 'side' : 'side-left'))

  return { isSideBySideAvailable, isToggleOn, opensSideBySide, side, slot, replacesBook, target }
}
