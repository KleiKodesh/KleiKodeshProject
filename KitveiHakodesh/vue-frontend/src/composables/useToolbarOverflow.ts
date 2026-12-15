import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { computed, type ComputedRef, type Ref } from 'vue'

/**
 * Geometry the fit arithmetic mirrors from the page toolbars' CSS (BookViewToolbar,
 * FastDocViewToolbar and the `--toolbar-*` variables in main.css) - a 28px button with no gap between buttons.
 * Change it there, change it here.
 */
export const TOOLBAR_BUTTON_SIZE = 28
/**
 * How far the anchored more button sits from the edge it is pinned to. Mirrors
 * `--toolbar-edge-inset` in the toolbar CSS.
 */
const TOOLBAR_EDGE_INSET = 2
/**
 * How much MORE room than it strictly needs a collapsed control must see before it returns.
 *
 * Only the restoring direction is damped, so a control never sits half in and half out: a
 * width that collapses it is a width that keeps it collapsed until there is real room again.
 * Small enough not to be noticeable, large enough to cover a splitter resting on a boundary.
 */
const TOOLBAR_HYSTERESIS_PX = 6
/**
 * The room the toolbar reserves at each end for the anchored more button - the button plus
 * its inset on both sides. It is padding rather than a laid-out child, so the buttons never
 * run under it and the arithmetic never has to charge for it: it is simply not part of the
 * length they share. Mirrors `--toolbar-reserved-edge`.
 */
const TOOLBAR_RESERVED_EDGE = TOOLBAR_BUTTON_SIZE + 2 * TOOLBAR_EDGE_INSET
/**
 * What the toolbar spends on itself before any button gets a pixel, subtracted from the
 * measured border box to leave the room the buttons actually share.
 *
 * Only the end the more button sits at is reserved, on both axes. A horizontal toolbar with
 * nothing collapsed pads both ends equally to stay centred, but the row it centres is at most
 * this long, so it spills evenly into padding that only an invisible button occupies. Once
 * something collapses, the start padding drops to the inset (`.has-overflow`) and the row
 * runs right up to it. Charging both ends left a whole button-width standing empty.
 * A vertical toolbar: 2px at the top, and the reserved edge at the bottom.
 */
const TOOLBAR_HORIZONTAL_CHROME = 2 * TOOLBAR_EDGE_INSET
const TOOLBAR_VERTICAL_CHROME = 2 + TOOLBAR_EDGE_INSET

/**
 * Which controls have to collapse, worst-first, for a toolbar of `availableLengthPx` to fit.
 *
 * Pure and exported so the arithmetic can be tested at a boundary without a layout engine -
 * it failed once in a way review could not see and only the screen could: comparing a
 * FLOORED button count against a cost that carries the separators' fraction throws away up
 * to a whole button, so a second control collapsed alongside the first. Everything here is
 * therefore in pixels, with no rounding anywhere.
 *
 * Collapses one control at a time and stops the moment the rest fit, so a toolbar one button
 * short gives up one control. Working in widths rather than counts is what lets zoom pull
 * its own weight: it frees two buttons and costs one row, so collapsing it can end the loop
 * where collapsing a single button would not.
 *
 * @param availableLengthPx - room the toolbar's children share, along the axis they run on
 * @param pinnedInButtons   - what the non-collapsible children take, in button-widths
 * @param present           - the collapsible controls actually rendered, in collapse order
 * @param widthOf           - each control's width in button-widths
 */
export function keysToCollapse<Key extends string>(
  availableLengthPx: number,
  pinnedInButtons: number,
  present: readonly Key[],
  /** How much toolbar room a key is worth, in button-widths (a pair of buttons = 2). */
  widthOf: (key: Key) => number,
  /**
   * What is collapsed right now. Only used to hold a decision that is on the boundary - see
   * TOOLBAR_HYSTERESIS_PX - so it can be omitted by anything asking what a width alone
   * implies.
   */
  currentlyCollapsed: readonly Key[] = [],
  /** The length (px) these shown keys take, for a bar whose controls do not add up (two rows: the wider one counts); then `widthOf` is not used. */
  lengthOf?: (shown: readonly Key[]) => number,
): Key[] {
  // Zero length = not measured yet (first render): assume room for everything rather than
  // flashing a collapsed toolbar for a frame.
  if (availableLengthPx <= 0) return []

  // The more button is not charged here at all. It is anchored outside the flex flow and the
  // toolbar reserves its room in padding (see .overflow-btn), so `availableLengthPx` is
  // already the room left AFTER it - the same room whether anything has collapsed or not.
  //
  // That is what makes one button of deficit cost exactly one control. While the button was
  // laid out in the row and charged a slot on first collapse, the control that collapsed
  // freed a button and the more button took it straight back: the deficit never moved and a
  // second control had to go with it. Anchoring it settled the arithmetic as well as the
  // position.
  const costOf = (key: Key) => widthOf(key) * TOOLBAR_BUTTON_SIZE
  const pinned = pinnedInButtons * TOOLBAR_BUTTON_SIZE
  const neededWithout = (hidden: readonly Key[]) => {
    const shown = present.filter((key) => !hidden.includes(key))
    return pinned + (lengthOf ? lengthOf(shown) : shown.reduce((sum, key) => sum + costOf(key), 0))
  }
  let needed = neededWithout([])

  // A control comes BACK only once there is room for it plus the hysteresis margin. Without
  // it a pane parked within a pixel of a boundary - a splitter resting there, or the tail of
  // the collapse animation - flips a control in and out repeatedly, which is the one thing
  // worse than the jump this whole feature exists to avoid. Collapsing stays immediate: a
  // button that does not fit has to go now, not a few pixels later.
  const collapsed: Key[] = []
  for (const key of present) {
    const wasCollapsed = currentlyCollapsed.includes(key)
    const budget = wasCollapsed ? availableLengthPx - TOOLBAR_HYSTERESIS_PX : availableLengthPx
    if (needed <= budget) break
    collapsed.push(key)
    needed = neededWithout(collapsed)
  }

  // Zoom frees more than two buttons, so collapsing it can leave room for a cheaper control
  // that went before it. Give those back - latest first - while they fit, so nothing sits in
  // the flyout with its own room still free on the toolbar.
  for (let i = collapsed.length - 2; i >= 0; i--) {
    const key = collapsed[i]!
    const budget = currentlyCollapsed.includes(key)
      ? availableLengthPx - TOOLBAR_HYSTERESIS_PX
      : availableLengthPx
    if (neededWithout(collapsed.filter((other) => other !== key)) > budget) continue
    collapsed.splice(i, 1)
  }
  return collapsed
}

/**
 * Which of the toolbar's collapsible buttons fit its length, and which must collapse into
 * its "more" flyout.
 *
 * A toolbar too short for all its buttons does not clip them away invisibly (it has no
 * scrollbar): the buttons collapse into a "more" button, in the fixed worst-first order
 * above rather than in toolbar order, so what survives a squeeze is what a reader needs
 * most.
 *
 * The fit is computed from the toolbar's measured size, never observed off the buttons
 * themselves, so nothing has to render before it can be counted and the answer never
 * disagrees with itself mid-frame. Both axes are one arithmetic: the toolbar is a flex row
 * when docked top/bottom and a flex column when docked left/right, and its buttons are
 * square, so "how much room is there" is the width in one case and the height in the other.
 *
 * @param toolbarEl     - the toolbar's root element
 * @param presentKeys   - the collapsible controls the page actually renders, in its
 *                        collapse order. A control nothing renders must not be counted
 *                        against the fit.
 * @param widthOf       - each control's width in button-widths
 */
export function useToolbarOverflow<Key extends string>(
  toolbarEl: Ref<HTMLElement | null>,
  presentKeys: ComputedRef<Key[]>,
  isVertical: ComputedRef<boolean>,
  widthOf: (key: Key) => number,
  /** True while the more button shows anyway (menu-only controls): its room is then always taken. */
  moreAlwaysShown: () => boolean = () => false,
  /** See keysToCollapse; null = the widths add up. */
  lengthOf: () => ((shown: readonly Key[]) => number) | null = () => null,
) {
  // Measured as the BORDER box, then the toolbar's own chrome is taken off, rather than
  // asking for the content box directly: useElementSize seeds its refs from offsetWidth /
  // offsetHeight on mount and only switches to the observed box once the ResizeObserver
  // first fires, so a content-box read is a whole slot too large for that first frame. A
  // toolbar one button too long for one frame overflows its pane visibly, and the button is
  // not in the flyout either, because the arithmetic still counts it as fitting.
  //
  // Observed with the HOST window's ResizeObserver: an app window is a popup this page draws
  // into, and an observer from another window reports a popup's element once, then never again
  // (measured: resizing the popup fired only the popup's own observer). The toolbar kept its
  // first width, so narrowing the window collapsed nothing and the row ran off the edge.
  const { width, height } = useHostElementSize(toolbarEl, undefined, { box: 'border-box' })

  /** The room the toolbar's flex children actually share, along the axis they run on. */
  const availableLength = computed(() =>
    isVertical.value
      ? Math.max(0, height.value - TOOLBAR_VERTICAL_CHROME)
      : Math.max(0, width.value - TOOLBAR_HORIZONTAL_CHROME),
  )

  // Feeds the previous answer back in so the hysteresis has something to hold. Read off a
  // plain variable rather than the computed itself, which cannot depend on its own value.
  let lastCollapsed: Key[] = []

  /** The controls that had to collapse, worst-first - see keysToCollapse. */
  const overflowedKeys = computed<Key[]>(() => {
    // The more button takes its room only once something has collapsed: first ask whether
    // everything fits without it; if not, the button is there and its room comes off the length.
    // A more button shown anyway (menu-only controls) always takes its room, so skip the first ask.
    const everything = moreAlwaysShown()
      ? null
      : keysToCollapse(availableLength.value, 0, presentKeys.value, widthOf, lastCollapsed, lengthOf() ?? undefined)
    lastCollapsed = everything?.length === 0
      ? []
      : keysToCollapse(
          Math.max(1, availableLength.value - TOOLBAR_RESERVED_EDGE + TOOLBAR_EDGE_INSET),
          0,
          presentKeys.value,
          widthOf,
          lastCollapsed,
          lengthOf() ?? undefined,
        )
    return lastCollapsed
  })

  const hasToolbarOverflow = computed(() => overflowedKeys.value.length > 0)

  /** Whether a given collapsible button still has its place on the toolbar itself. */
  function toolbarButtonVisible(key: Key) {
    return !overflowedKeys.value.includes(key)
  }

  return { hasToolbarOverflow, overflowedKeys, toolbarButtonVisible }
}
