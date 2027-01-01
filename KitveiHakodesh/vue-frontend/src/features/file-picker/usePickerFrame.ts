import { computed, ref, shallowRef } from 'vue'
import { storeToRefs } from 'pinia'
import { useEventListener, useWindowSize } from '@vueuse/core'
import { useSettingsStore } from '@/stores/settingsStore'

interface Place { left: number; top: number; width: number; height: number }
const MIN_WIDTH = 480, MIN_HEIGHT = 320
/** What stays in the window, so that the title can always be caught again. */
const KEPT = 80, TITLE = 28
/** The size the user chose for a start. */
const FIRST_SIZE = { width: 730, height: 446 }
/** The edges a press takes hold of, by the compass. */
export const EDGES = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'] as const
export type Edge = (typeof EDGES)[number]

const between = (value: number, least: number, most: number) => Math.max(least, Math.min(Math.max(least, most), value))

/** Where the dialog stands: moved by its title, sized by its edges and corners; and the tree's width. Both are kept for the next time. */
export function usePickerFrame(hostWindow: Window, isRtl: () => boolean) {
  const { filePickerPlace, filePickerTreeWidth } = storeToRefs(useSettingsStore())
  const { width: windowWidth, height: windowHeight } = useWindowSize({ window: hostWindow })
  /** While it is dragged; kept when the button is let go. */
  const moving = shallowRef<Place | null>(null)
  const movingTree = ref<number | null>(null)
  const treeWidth = computed(() => movingTree.value ?? filePickerTreeWidth.value)
  const card = computed<Place>(() => {
    const stored = moving.value ?? filePickerPlace.value
    const place = stored && [stored.left, stored.top, stored.width, stored.height].every(Number.isFinite) ? stored : null
    const width = Math.min(place?.width ?? FIRST_SIZE.width, windowWidth.value - 16), height = Math.min(place?.height ?? FIRST_SIZE.height, windowHeight.value - 16)
    if (!place) return { left: (windowWidth.value - width) / 2, top: (windowHeight.value - height) / 2, width, height }
    return { left: between(place.left, KEPT - width, windowWidth.value - KEPT), top: between(place.top, 0, windowHeight.value - TITLE), width, height }
  })
  const cardStyle = computed(() => ({ left: `${card.value.left}px`, top: `${card.value.top}px`, width: `${card.value.width}px`, height: `${card.value.height}px` }))

  let drag: { how: 'move' | 'tree' | Edge; x: number; y: number; from: Place; tree: number; rtl: boolean } | null = null
  function startDrag(how: 'move' | 'tree' | 'corner' | Edge, event: PointerEvent) {
    if (event.button !== 0) return
    const rtl = isRtl()
    drag = { how: how === 'corner' ? (rtl ? 'sw' : 'se') : how, x: event.clientX, y: event.clientY, from: card.value, tree: treeWidth.value, rtl };
    // Kept while the pointer is over a frame (a PDF, a website) under the dialog.
    (event.currentTarget as Element).setPointerCapture(event.pointerId)
  }
  useEventListener(hostWindow, 'pointermove', (event: PointerEvent) => {
    if (!drag) return
    if (!event.buttons) return endDrag()
    const { how, from, rtl } = drag, x = event.clientX - drag.x, y = event.clientY - drag.y
    if (how === 'tree') movingTree.value = between(drag.tree + (rtl ? -x : x), 140, 480)
    else if (how === 'move') moving.value = { ...from, left: from.left + x, top: from.top + y }
    else {
      // The opposite edge stays where it is.
      const west = how.includes('w'), north = how.includes('n')
      const width = between(from.width + (west ? -x : how.includes('e') ? x : 0), MIN_WIDTH, windowWidth.value - 16)
      const height = between(from.height + (north ? -y : how.includes('s') ? y : 0), MIN_HEIGHT, north ? Math.min(from.top + from.height, windowHeight.value - 16) : windowHeight.value - 16)
      moving.value = { left: west ? from.left + from.width - width : from.left, top: north ? from.top + from.height - height : from.top, width, height }
    }
  })
  function endDrag() {
    drag = null
    if (moving.value) filePickerPlace.value = moving.value
    if (movingTree.value !== null) filePickerTreeWidth.value = movingTree.value
    moving.value = movingTree.value = null
  }
  useEventListener(hostWindow, ['pointerup', 'pointercancel'], endDrag)

  return { cardStyle, treeWidth, startDrag }
}
