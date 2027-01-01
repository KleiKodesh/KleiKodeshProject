/** The edits of a document while the service is away: each waits for it and is made once it is there, and a close is not held up by them. */
import { ServiceUnavailableError } from '@/webview-host/serviceAvailability'

/** The service is asked whether it is back after this (each time the page tries for some 1.5 s itself, serviceClient.ts postRpc, and the app up to 20 s, KitveiHakodeshServiceLauncher.cs). */
const ASKED_AGAIN_AFTER_MS = 500

/** `isThere`: settles once the service answers, or fails when it is not there. */
export function editsWaitForService(isThere: () => Promise<unknown>) {
  /** What the last call that found no service failed with; null: it answered since. */
  let away: ServiceUnavailableError | null = null
  /** The wait for the service, given up at once. */
  let stopWaiting = () => {}
  /** The closes under way: while there is one, an edit waits for no service, and fails as it did, and is told. */
  let closes = 0

  async function untilItAnswers(): Promise<void> {
    let isStopped = false
    const stopped = new Promise<void>((resolve) => { stopWaiting = () => { isStopped = true; resolve() } })
    for (let isBack = false; !isBack && !isStopped;) {
      await Promise.race([new Promise((resolve) => setTimeout(resolve, ASKED_AGAIN_AFTER_MS)), stopped])
      if (!isStopped) await Promise.race([isThere().then(() => { isBack = true }, () => {}), stopped])
    }
  }
  /**
   * `call`, made again once the service is back for as long as it is away: its letters stay drawn, what comes after it waits in the queue, and the app's banner tells that the service is away (serviceAvailability.ts). VS Code
   * keeps what the other side had not acknowledged and sends it again once it is there, for 3 hours (ipc.net.ts PersistentProtocol, ProtocolConstants.ReconnectionGraceTime); here as long as the document is open.
   */
  async function whenServiceIsBack<T>(call: () => Promise<T>): Promise<T> {
    for (;;) {
      if (away && closes > 0) throw away
      try {
        const made = await call()
        away = null
        return made
      } catch (error) {
        away = error instanceof ServiceUnavailableError ? error : null
        if (!away || closes > 0) throw error
      }
      await untilItAnswers()
    }
  }
  /** For a close, which would wait for ever: what waits for the service fails now, and so does what finds none until `work` is over. */
  async function withoutWaiting<T>(work: () => Promise<T>): Promise<T> {
    closes++
    stopWaiting()
    try {
      return await work()
    } finally {
      closes--
    }
  }
  return { whenServiceIsBack, withoutWaiting }
}
