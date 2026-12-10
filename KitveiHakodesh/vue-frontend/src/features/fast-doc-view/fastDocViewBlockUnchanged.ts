import type { VNode } from 'vue'

/**
 * A block element's directive `updated` hook ran because something else in the same render changed (another row, the
 * scroller): its HTML (v-html) and its style are the very same as before, so its laid-out tabs, equations, Fontwork
 * and shape text still hold - the hook has nothing to do. The page keeps a row's HTML string (blockHtml) while its inputs are unchanged.
 */
export function isFastDocViewBlockUnchanged(vnode: VNode, previous: VNode): boolean {
  return vnode.props?.innerHTML === previous.props?.innerHTML && vnode.props?.style === previous.props?.style
}
