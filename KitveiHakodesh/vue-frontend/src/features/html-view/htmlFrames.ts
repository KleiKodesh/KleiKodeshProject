import { markRaw, reactive } from 'vue'
import { releasePageAnchor } from './htmlPageAnchors'

/**
 * The live local-HTML-page iframes, one per html-view TAB - the same model as the website frames
 * (features/websites/siteFrames.ts). An iframe reloads whenever it is moved in the DOM, so each page's iframe lives in
 * one layer per app window (HtmlFrameLayer.vue) for as long as its tab, and is only positioned over the tab's
 * placeholder (HtmlViewPage.vue) while that tab is shown. Switching tabs hides it (visibility), so the page keeps
 * everything: its scroll, what it typed, a ZIM an offline reader opened. The tab closing removes the frame.
 */
export interface HtmlFrame {
  tabId: string
  /** CSS anchor the layer positions the iframe on (set on HtmlViewPage's placeholder). */
  anchor: string
  /** The address the iframe shows; a new address makes a new iframe. */
  src: string
  /** Hosted pages: the sandbox (htmlPageAddress.ts); its presence also names the frame for the host's guard. */
  sandbox: string | undefined
  shown: boolean
  owner: symbol | null
  /** The iframe element (set by the layer). */
  el: HTMLIFrameElement | null
  /** True once the current iframe fired its load event. */
  loaded: boolean
  /** The page origin whose anchor this frame holds (htmlPageAnchors.ts), released with the frame. */
  heldOrigin: string | null
}

export const htmlFrames = reactive(new Map<string, HtmlFrame>())

/** The page showing a tab's frame: told when the frame loads (while it is shown). */
const loadListeners = new Map<string, () => void>()

export function onHtmlFrameLoad(tabId: string, listener: (() => void) | null): void {
  if (listener) loadListeners.set(tabId, listener)
  else loadListeners.delete(tabId)
}

export function htmlFrameLoaded(tabId: string): void {
  const frame = htmlFrames.get(tabId)
  if (frame) frame.loaded = true
  loadListeners.get(tabId)?.()
}

/** The CSS anchor name of a tab's placeholder: a tab id such as "widget:3" is not a valid dashed identifier as is. */
export function htmlFrameAnchorName(tabId: string): string {
  return '--html-' + tabId.replace(/[^A-Za-z0-9_-]/g, '_')
}

/**
 * The layer's ref callback. A null (an old element going away, e.g. in the window the tab left) is ignored: the
 * element a frame keeps is only replaced by a new one, which also means a fresh iframe that has not loaded yet.
 */
export function setHtmlFrameElement(tabId: string, el: HTMLIFrameElement | null, src: string): void {
  const frame = htmlFrames.get(tabId)
  if (!frame || frame.src !== src || !el || frame.el === el) return
  frame.el = markRaw(el)
  frame.loaded = false
}

/** Shows the tab's page: creates its iframe (or a new one for a new address) and puts it over the placeholder. */
export function claimHtmlFrame(tabId: string, owner: symbol, src: string, sandbox: string | undefined): HtmlFrame {
  let frame = htmlFrames.get(tabId)
  if (!frame) {
    frame = { tabId, anchor: htmlFrameAnchorName(tabId), src, sandbox, shown: true, owner, el: null, loaded: false, heldOrigin: null }
    htmlFrames.set(tabId, frame)
    return htmlFrames.get(tabId)!
  }
  frame.owner = owner
  frame.shown = true
  if (frame.src !== src) {
    frame.src = src
    frame.sandbox = sandbox
    frame.el = null
    frame.loaded = false
  }
  return frame
}

/** Hides the tab's page (tab switched away). Only the current owner can release it. */
export function releaseHtmlFrame(tabId: string, owner: symbol): void {
  const frame = htmlFrames.get(tabId)
  if (!frame || frame.owner !== owner) return
  frame.owner = null
  frame.shown = false
  loadListeners.delete(tabId)
}

/** Which page origin's anchor this tab's frame holds (the page swaps it as the address changes). */
export function setHtmlFrameOrigin(tabId: string, origin: string | null): void {
  const frame = htmlFrames.get(tabId)
  if (!frame || frame.heldOrigin === origin) return
  if (frame.heldOrigin) releasePageAnchor(frame.heldOrigin)
  frame.heldOrigin = origin
}

/** The tab closed: its iframe goes, and the anchor it held. */
export function forgetHtmlFrame(tabId: string): void {
  const frame = htmlFrames.get(tabId)
  if (frame?.heldOrigin) releasePageAnchor(frame.heldOrigin)
  htmlFrames.delete(tabId)
  loadListeners.delete(tabId)
}
