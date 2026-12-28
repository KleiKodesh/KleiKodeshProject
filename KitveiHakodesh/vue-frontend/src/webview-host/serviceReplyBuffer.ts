/**
 * The service's answer to a click, read in the click's own frame (hosted app only).
 *
 * A released button asks for a frame, and until that frame is drawn Chromium holds back every task of the page, a fetch's answer too
 * (main_thread_scheduler_impl.cc, kDeferRendererTasksAfterInput): an answer that came in 3 ms was drawn a frame late. Frame callbacks run
 * inside the frame itself, so there the page looks in memory it shares with the host, where the relay put the answer as soon as it
 * had it (ServiceReplyBuffer.cs; its layout is told there). Once that frame is drawn nothing is held back any more, so it is looked for once.
 *
 * The ordinary answer always comes as well (serviceClient.ts takes the first). A key asks for no such frame, and does not use this.
 */
import { allHostWindows, onDetachedWindowOpened, type HostWindow } from '@/composables/detachedWindow/hostWindow'
import { logged } from '@/utils/errorLog'

const HEADER_BYTES = 8
let shared: ArrayBuffer | null = null
let isAsked = false
let lastNumber = 0
/** A request that may still be written there: only one at a time, so nothing is written over what is read. */
let isOut = false
/** The rig's counts, and its switch back to the ordinary answer alone. */
const isTested = import.meta.env.VITE_KH_TEST_HOOKS === '1'
export const replyCounts = { taken: 0, missed: 0, isOff: false }
if (isTested) (globalThis as { __khReplies?: typeof replyCounts }).__khReplies = replyCounts

/** The window whose click came last, null once a key was pressed. */
let clicked: HostWindow | null = null
function watchInput(hostWindow: HostWindow): void {
  hostWindow.addEventListener('pointerup', () => { clicked = hostWindow }, { capture: true, passive: true })
  hostWindow.addEventListener('keydown', () => { clicked = null }, { capture: true, passive: true })
}

interface SharedBufferEvent { additionalData: unknown; getBuffer(): ArrayBuffer }
interface Webview { addEventListener(type: 'sharedbufferreceived', listener: (event: SharedBufferEvent) => void): void }

/** Asks the host for the memory, once a page: at the first edit, whose own answer comes the ordinary way. */
function askOnce(): void {
  if (isAsked) return
  isAsked = true
  const webview = (window as unknown as { chrome?: { webview?: Webview } }).chrome?.webview
  if (typeof window.__webviewAction !== 'function' || !webview) return
  allHostWindows().forEach(watchInput)
  onDetachedWindowOpened(watchInput)
  webview.addEventListener('sharedbufferreceived', (event) => {
    if ((event.additionalData as { event?: string } | null)?.event === 'serviceReplyBuffer') shared = event.getBuffer()
  })
  fetch('http://kitvei-service/reply-buffer', { method: 'POST' }).catch(logged('serviceReplyBuffer: ask'))
}

/** The window to read the answer of an edit in: the one just clicked, null for a key's. */
export function clickedWindow(): HostWindow | null {
  askOnce()
  return shared && !replyCounts.isOff && clicked && !clicked.closed ? clicked : null
}

/** The reply numbered so, copied out, or null: not here (yet). The host writes the number last: what stands under it is whole. */
export function readReply(memory: ArrayBuffer, number: number): Uint8Array | null {
  const head = new Int32Array(memory, 0, HEADER_BYTES / 4)
  return Atomics.load(head, 0) === number ? new Uint8Array(memory, HEADER_BYTES, head[1]).slice() : null
}

/**
 * A number for a request about to be sent, and its answer as `frameOf`'s next frame begins (null: not there by then). `over`: its ordinary
 * answer came, or failed. Null while another such request is out: it goes the ordinary way.
 */
export function replyInFrame(frameOf: Window): { number: number; bytes: Promise<Uint8Array | null>; over: () => void } | null {
  const memory = shared
  if (!memory || isOut) return null
  isOut = true
  const number = ++lastNumber
  const bytes = new Promise<Uint8Array | null>((resolve) => {
    frameOf.requestAnimationFrame(() => {
      const reply = readReply(memory, number)
      if (isTested) reply ? replyCounts.taken++ : replyCounts.missed++
      resolve(reply)
    })
  })
  return { number, bytes, over: () => { isOut = false } }
}
