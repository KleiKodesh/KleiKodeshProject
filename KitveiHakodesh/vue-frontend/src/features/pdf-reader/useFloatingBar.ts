import { nextTick, onMounted, ref, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

/**
 * A floating bar on the window's body (position: fixed), dragged anywhere in the app window
 * by its grip or its own background (never by its controls), kept fully on screen.
 * It starts at the top corner of the element that holds `anchor` (a hidden span left in place) -
 * or, given `startUnder` (a toolbar button, on screen), right under it as a dropdown would: its
 * start edge (right in Hebrew) in line with the button's.
 */
export function useFloatingBar(
  bar: Ref<HTMLElement | null>,
  anchor: Ref<HTMLElement | null>,
  offset = { x: 12, y: 12 },
  startUnder?: () => DOMRect | null,
) {
  const hostWindow = useHostWindow()
  const pos = ref({ x: offset.x, y: offset.y })

  function clamp() {
    const el = bar.value
    if (!el) return
    pos.value = {
      x: Math.min(Math.max(0, pos.value.x), hostWindow.innerWidth - el.offsetWidth),
      y: Math.min(Math.max(0, pos.value.y), hostWindow.innerHeight - el.offsetHeight),
    }
  }
  /** Placed once, when the bar first exists (a bar shown by a v-if is placed when it first appears). */
  let placed = false
  function place() {
    const button = startUnder?.()
    const el = bar.value
    if (button && el && button.width > 0) {
      placed = true
      const rtl = hostWindow.getComputedStyle(el).direction === 'rtl'
      // Under the button; a toolbar at the window's bottom: above it.
      const under = button.bottom + 4
      const y = under + el.offsetHeight <= hostWindow.innerHeight ? under : button.top - 4 - el.offsetHeight
      // A touch to the right of the button's edge (8px), as the user placed it.
      pos.value = { x: (rtl ? button.right - el.offsetWidth : button.left) + 8, y }
      clamp()
      return
    }
    const r = (anchor.value?.parentElement ?? anchor.value)?.getBoundingClientRect()
    if (r) pos.value = { x: r.left + offset.x, y: r.top + offset.y }
    if (el) placed = true
  }
  onMounted(place)
  watch(bar, (el) => {
    if (el && !placed) void nextTick(place)
  })
  useEventListener(hostWindow, 'resize', clamp)

  let drag: { dx: number; dy: number } | null = null
  function onPointerDown(ev: PointerEvent) {
    const t = ev.target as HTMLElement
    // ([tabindex]: a custom control such as the font picker's box - pointer capture would steal its click)
    if (ev.button !== 0 || (t.closest('button, input, label, select, [tabindex]') && !t.closest('.grip'))) return
    ev.preventDefault()
    drag = { dx: ev.clientX - pos.value.x, dy: ev.clientY - pos.value.y }
    bar.value?.setPointerCapture(ev.pointerId)
  }
  function onPointerMove(ev: PointerEvent) {
    if (!drag) return
    pos.value = { x: ev.clientX - drag.dx, y: ev.clientY - drag.dy }
    clamp()
  }
  const onPointerUp = () => (drag = null)
  // Clicking the bar's buttons leaves focus where it was (in the viewer), so the viewer's
  // shortcuts keep working; fields (colour, sliders, text) still take focus.
  function onMouseDown(ev: MouseEvent) {
    if (!(ev.target as HTMLElement).closest('input, select, textarea, [contenteditable="true"]')) ev.preventDefault()
  }

  /** Bind on the bar: v-on="dragHandlers". */
  const dragHandlers = { mousedown: onMouseDown, pointerdown: onPointerDown, pointermove: onPointerMove, pointerup: onPointerUp, pointercancel: onPointerUp }
  return { hostWindow, pos, dragHandlers }
}
