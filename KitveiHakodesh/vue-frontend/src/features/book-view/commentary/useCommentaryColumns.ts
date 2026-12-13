/**
 * Where a reading view's three commentary panels are: open in their place (a side column
 * on either side of the text, or the bottom row), in a window of their own, or closed.
 * One instance per view that shows the panels (the book view, the PDF viewer, FastDocView),
 * with CommentaryPanelsLayout drawing what this decides.
 *
 * The side columns need a pane wide enough to sit beside the text: they open only on a
 * wide pane, and a pane that narrows closes them (debounced - a fullscreen toggle passes
 * through a narrow moment). Both columns at their saved widths may leave the text too
 * little room: they shrink together the moment that happens.
 */
import { computed, watch, type Ref } from 'vue'
import { watchDebounced } from '@vueuse/core'
import { COMMENTARY_SLOTS, SIDE_COMMENTARY_SLOTS, isSideCommentarySlot, type CommentarySlot } from '../bookViewTypes'
import type { CommentaryPanel } from './useCommentaryPanelSlot'

/** Share of the split row the text keeps when both side columns are open. */
export const MIN_TEXT_FRACTION = 0.2

export function useCommentaryColumns(panels: Record<CommentarySlot, CommentaryPanel>, isWideScreen: Ref<boolean>) {
  function isDetached(slot: CommentarySlot): boolean {
    return panels[slot].visible.value && panels[slot].detachment.isDetached.value
  }
  const detachedSlots = computed(() => COMMENTARY_SLOTS.filter(isDetached))

  /** Open in its place in the view (not closed, not in its own window). */
  function isOpenInPlace(slot: CommentarySlot): boolean {
    return panels[slot].visible.value && !panels[slot].detachment.isDetached.value
  }
  const bottomOpen = computed(() => isOpenInPlace('bottom'))
  const sideOpen = computed(() => isOpenInPlace('side') && isWideScreen.value)
  const sideLeftOpen = computed(() => isOpenInPlace('side-left') && isWideScreen.value)
  /** Changes when either side column opens or closes: the text re-wraps (a view may re-key on it). */
  const sideColumnsKey = computed(() => `${sideOpen.value}:${sideLeftOpen.value}`)

  function toggle(slot: CommentarySlot) {
    // A side panel needs a wide pane to OPEN in; closing one (its own window included) never does.
    if (isSideCommentarySlot(slot) && !isWideScreen.value && !panels[slot].visible.value) return
    panels[slot].visible.value = !panels[slot].visible.value
  }

  // A pane too narrow for the side columns closes them rather than leaving one open but
  // not drawn, so their buttons and the search bar's modes stay truthful. Watching
  // `visible` too: a restore on an already narrow pane opens them with no width change.
  watchDebounced(
    // A panel in its own window does not depend on this view's width.
    [() => SIDE_COMMENTARY_SLOTS.map((slot) => panels[slot].visible.value && !isDetached(slot)), isWideScreen],
    () => {
      if (isWideScreen.value) return
      for (const slot of SIDE_COMMENTARY_SLOTS) if (!isDetached(slot)) panels[slot].visible.value = false
    },
    { debounce: 300 },
  )

  // Both columns opened at their saved widths can leave the text too little room.
  watch([sideOpen, sideLeftOpen], ([rightOpen, leftOpen]) => {
    if (!rightOpen || !leftOpen) return
    const total = panels.side.fraction.value + panels['side-left'].fraction.value
    const max = 1 - MIN_TEXT_FRACTION
    if (total <= max) return
    const scale = max / total
    for (const slot of SIDE_COMMENTARY_SLOTS) panels[slot].fraction.value *= scale
  })

  return { isDetached, detachedSlots, isOpenInPlace, bottomOpen, sideOpen, sideLeftOpen, sideColumnsKey, toggle }
}

export type CommentaryColumns = ReturnType<typeof useCommentaryColumns>
