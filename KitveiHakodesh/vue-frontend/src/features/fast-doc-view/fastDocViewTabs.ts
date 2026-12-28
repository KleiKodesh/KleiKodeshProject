import type { VNode } from 'vue'
import { isFastDocViewBlockUnchanged } from './fastDocViewBlockUnchanged'
import { FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, lockDrawnPartsIfEditable, syncDrawnPartLocks } from './fastDocViewEditableParts'
import { placeTabs } from '@fast-doc-view-paged'

/** The spans the tab layout adds (FastDocView paged-view/src/tabs.ts): drawn, not typed. */
const TAB_SPANS = '.tab-space, .tab-bar, .tab-break'

/** Lays out the tabs of every marked paragraph inside `root`; in editable text what that adds is locked. */
export function layoutTabs(root: Element) {
  placeTabs(root)
  lockDrawnPartsIfEditable(root, TAB_SPANS)
}

/** `v-fast-doc-view-tabs` on the element that holds block HTML: lays out its tabs after each render and when its width changes. */
export const vFastDocViewTabs = {
  mounted(element: HTMLElement) { run(element) },
  updated(element: HTMLElement, _binding: unknown, vnode: VNode, previous: VNode) {
    if (!isFastDocViewBlockUnchanged(vnode, previous)) run(element)
    // the same HTML, `editable` switched: the tab spans follow it
    else if (vnode.props?.[FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE] !== previous.props?.[FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE]) syncDrawnPartLocks(element, TAB_SPANS)
  },
  unmounted(element: HTMLElement) { widthObserverFor(element).unobserve(element); widths.delete(element) },
}

function run(element: HTMLElement) {
  if (!element.querySelector('[data-tabs], [data-ptab]')) return
  layoutTabs(element)
  watchWidth(element)
  // web fonts still loading change every width: once more when they are in
  // the element's own window's fonts: an app window is a popup with its own font set
  const fonts = element.ownerDocument.fonts
  if (fonts?.status === 'loading') fonts.ready.then(() => { if (element.isConnected) layoutTabs(element) })
}

const widths = new WeakMap<Element, number>()
const pending = new Set<HTMLElement>()
let frame = 0
// a width change moves line breaks; the pass runs in the next frame (inside the observer callback a height change of the
// scroller's rows would be an observer loop)
// One observer per window: an app window is a popup of this page, and an observer from another
// window stops reporting its elements' sizes (only the element's own window's observer keeps up).
const widthObservers = new WeakMap<Window, ResizeObserver>()
function widthObserverFor(element: Element): ResizeObserver {
  const win = element.ownerDocument.defaultView ?? window
  let observer = widthObservers.get(win)
  if (!observer) widthObservers.set(win, (observer = new win.ResizeObserver(onWidths)))
  return observer
}
function onWidths(entries: ResizeObserverEntry[]) {
  for (const entry of entries) {
    const width = Math.round(entry.contentRect.width)
    if (widths.get(entry.target) === width) continue
    widths.set(entry.target, width)
    pending.add(entry.target as HTMLElement)
  }
  if (pending.size && !frame) frame = (entries[0]!.target.ownerDocument.defaultView ?? window).requestAnimationFrame(() => {
    frame = 0
    for (const element of pending) if (element.isConnected) run(element)
    pending.clear()
  })
}

/** Watches a block that has tabs; its width now is the one the pass just used (a change before the first observation counts too). */
function watchWidth(element: HTMLElement) {
  if (widths.has(element)) return
  const style = getComputedStyle(element)          // the content box, as the observer's contentRect measures it
  widths.set(element, Math.round(element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)))
  widthObserverFor(element).observe(element)
}
