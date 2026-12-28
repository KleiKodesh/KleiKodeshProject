/**
 * The service's answer to a click, read in the click's own frame (hosted app only).
 *
 * A released button asks for a frame, and until that frame is drawn Chromium holds back every task of the page, a fetch's answer too
 * (main_thread_scheduler_impl.cc MainThreadSchedulerImpl::Policy::IsQueueEnabled, kDeferRendererTasksAfterInput): an answer that came in 3 ms was drawn a frame late. Frame callbacks run
 * inside the frame itself, so there the page looks in memory it shares with the host, where the relay put the answer as soon as it
 * had it (ServiceReplyBuffer.cs; its layout is told there).
 *
 * The page never waits for it: it looks once, as the frame begins. Not there by then (a slow service, one that died, a refusal, a reply larger
 * than the memory): the ordinary answer, which always comes as well, is drawn as ever (serviceClient.ts takes the first). Nothing is held
 * back once that frame is drawn, so a second look would not be sooner.
 *
 * Only for what a click shows by the service's answer (an edit, the blocks jumped to). Not for a key, which holds nothing back, nor for
 * a click the page has drawn itself (shownByPage): its answer changes nothing on screen, and taken in the frame it only made that longer (4 ms).
 */
import { allHostWindows, onDetachedWindowOpened, type HostWindow } from '@/composables/detachedWindow/hostWindow'
import { logged } from '@/utils/errorLog'

const HEADER_BYTES = 8
let shared: ArrayBuffer | null = null
let isAsked = false
let lastNumber = 0
/** A request that may still be written there: only one at a time, so nothing is written over what is read. */
let isOut = false
/** The rig's counts. */
const isTested = import.meta.env.VITE_KH_TEST_HOOKS === '1'
const replyCounts = { taken: 0, missed: 0 }
if (isTested) (globalThis as { __khReplies?: typeof replyCounts }).__khReplies = replyCounts

/** The window of a click whose frame is not drawn yet. */
let clicked: HostWindow | null = null
/** (a task is held back as the answers are: once this one runs they come by themselves) */
let clicks = 0
function watchInput(hostWindow: HostWindow): void {
  hostWindow.addEventListener('pointerup', () => {
    clicked = hostWindow
    const click = ++clicks
    setTimeout(() => { if (click === clicks) clicked = null })
  }, { capture: true, passive: true })
}

/** The page has drawn what the click does. */
export function shownByPage(): void {
  clicked = null
}

interface SharedBufferEvent { additionalData: unknown; getBuffer(): ArrayBuffer }
interface Webview { addEventListener(type: 'sharedbufferreceived', listener: (event: SharedBufferEvent) => void): void }

/** Asks the host for the memory, once a page: at the first blocks or edit, whose own answer comes the ordinary way. */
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

/** The window to read an answer in: the one just clicked, null when nothing is held back for a click, or the page has drawn it. */
export function clickedWindow(): HostWindow | null {
  askOnce()
  return shared && clicked && !clicked.closed ? clicked : null
}

/**
 * The reply numbered so, copied out, or null: not here (yet). The host takes the number away before it writes and puts it there last: what stands under it is whole, and still is
 * when the number is there after the copy (a request sent again is answered under the same number).
 */
function readReply(memory: ArrayBuffer, number: number): Uint8Array | null {
  const head = new Int32Array(memory, 0, HEADER_BYTES / 4)
  if (Atomics.load(head, 0) !== number) return null
  const reply = new Uint8Array(memory, HEADER_BYTES, head[1]).slice()
  return Atomics.load(head, 0) === number ? reply : null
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
