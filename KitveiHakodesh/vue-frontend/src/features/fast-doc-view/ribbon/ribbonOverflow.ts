/**
 * The ribbon never takes more than its two rows: when the open tab is wider than the window, its less used controls give up
 * their place one step at a time (the lowest `order` first) until the rest fits. A step is a group's <RibbonOverflow>
 * (its controls behind a "more" button) or a control drawn smaller (useRibbonStep).
 *
 * Each level's width is measured once, when that level is first drawn, and kept: a resize picks the level from the known
 * widths, so nothing is redrawn at a wider level only to be measured. The loop runs in microtasks after the resize
 * observer, before the paint.
 */
import { computed, inject, nextTick, onBeforeUnmount, provide, shallowRef, watch, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import { useHostElementSize } from '@/composables/useHostResizeObserver'

interface RibbonStep { order: number }
interface RibbonSteps {
  add(step: RibbonStep): void
  remove(step: RibbonStep): void
  given(step: RibbonStep): boolean
  /** Counts the fits: the row may have moved. */
  layout: Ref<number>
}
const STEPS: InjectionKey<RibbonSteps> = Symbol('fastDocViewRibbonSteps')

/** The smallest level whose width is known to fit; null when none is. */
export function knownLevel(widths: readonly (number | undefined)[], available: number): number | null {
  const level = widths.findIndex((width) => width !== undefined && width <= available)
  return level < 0 ? null : level
}

/** In the ribbon: `row` holds the groups; `content` changes when what they draw does (the tab, the styles). */
export function provideRibbonOverflow(row: Ref<HTMLElement | null>, content: () => unknown) {
  const steps = shallowRef<RibbonStep[]>([])
  const level = shallowRef(0)
  let widths: (number | undefined)[] = []
  let running = false
  let again = false
  const { width } = useHostElementSize(row)
  const layout = shallowRef(0)

  provide(STEPS, {
    add: (step) => { steps.value = [...steps.value, step].sort((a, b) => a.order - b.order) },
    remove: (step) => { steps.value = steps.value.filter((other) => other !== step) },
    given: (step) => { const at = steps.value.indexOf(step); return at >= 0 && at < level.value },
    layout,
  })

  // both in the row's own px: the app zoom (CSS zoom) scales getBoundingClientRect, not offsetWidth or the observed size
  function groupsWidth(element: HTMLElement): number {
    const rects = [...element.children].map((child) => child.getBoundingClientRect())
    const scale = element.getBoundingClientRect().width / element.offsetWidth || 1
    return rects.length ? Math.ceil((Math.max(...rects.map((r) => r.right)) - Math.min(...rects.map((r) => r.left))) / scale) : 0
  }
  /** The row's width inside its padding. */
  function roomIn(element: HTMLElement): number {
    const style = element.ownerDocument.defaultView?.getComputedStyle(element)
    return element.offsetWidth - (parseFloat(style?.paddingLeft ?? '') || 0) - (parseFloat(style?.paddingRight ?? '') || 0)
  }
  async function fit() {
    if (running) { again = true; return }
    running = true
    try {
      do {
        again = false
        for (;;) {
          await nextTick()
          if (!row.value) break
          const available = roomIn(row.value)
          if (available <= 0) break
          widths[level.value] = groupsWidth(row.value)
          const known = knownLevel(widths, available)
          if (known === level.value) break
          if (known !== null) { level.value = known; continue }
          if (level.value >= steps.value.length) break
          level.value++
        }
      } while (again)
    } finally {
      running = false
      layout.value++
    }
  }
  watch(width, () => { void fit() })
  watch([steps, content], () => { widths = []; level.value = 0; void fit() }, { flush: 'post' })
}

/** True once this step's place is given up (the ribbon too narrow for it). */
export function useRibbonStep(order: number): ComputedRef<boolean> {
  const steps = inject(STEPS, null)
  if (!steps) return computed(() => false)
  const step: RibbonStep = { order }
  steps.add(step)
  onBeforeUnmount(() => steps.remove(step))
  return computed(() => steps.given(step))
}

/** Changes after every fit (an open overflow panel places itself again). */
export const useRibbonLayout = (): Ref<number> => inject(STEPS, null)?.layout ?? shallowRef(0)
