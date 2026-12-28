import type { VNode } from 'vue'
import { layoutFontwork } from '@fast-doc-view-paged'
import { isFastDocViewBlockUnchanged } from './fastDocViewBlockUnchanged'

/** On the element holding a FastDocView block's HTML: its text effects (WordArt / Fontwork) are laid out once the fonts have loaded (FastDocView paged-view/src/fontwork.ts; the Pages view lays out its own). */
export const vFastDocViewFontwork = {
  mounted: schedule,
  updated(element: HTMLElement, _binding: unknown, vnode: VNode, previous: VNode) { if (!isFastDocViewBlockUnchanged(vnode, previous)) schedule(element) },
}

function schedule(element: HTMLElement) {
  if (!element.querySelector('g[data-fontwork-shape]:not([data-fontwork-done])')) return
  const run = () => { if (element.isConnected) layoutFontwork(element) }
  const fonts = element.ownerDocument.fonts // the element's own window: an app window is a popup with its own font set
  if (fonts?.ready) fonts.ready.then(run)
  else run()
}
