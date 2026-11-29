import { hostDiagLog } from './hostDiagLog'

/**
 * The service worker that gives an opened PDF a SAME-ORIGIN address (public/khs-file-sw.js): a frame may only be
 * printed by the page when it is of the page's own origin, and the host serves opened files from another one
 * (http://kitvei-localfile-open/<token>/<name>). The worker answers /khs-open/<token>/<name> from it, in ranges,
 * without holding the file.
 */
const OPENED_FILE = /^http:\/\/kitvei-localfile-open\/([0-9a-f]{32})\/(.+)$/i

/** Registered once at start (desktop host); registration is persistent, so later starts only check for an update. */
export function registerFileStreamWorker(): void {
  if (!('serviceWorker' in navigator)) return
  navigator.serviceWorker.register('/khs-file-sw.js', { scope: '/' })
    .catch((error) => hostDiagLog('file stream worker', `registration failed: ${error instanceof Error ? error.message : String(error)}`))
}

/**
 * The same-origin address of an opened file, or null when `fileUrl` is not one served by the host or the worker
 * is not available. Waits for the worker to be active (the first open after the very first start).
 */
export async function streamedAddressOf(fileUrl: string | null | undefined): Promise<string | null> {
  const match = fileUrl ? OPENED_FILE.exec(fileUrl) : null
  if (!match || !('serviceWorker' in navigator)) return null
  const ready = await Promise.race([
    navigator.serviceWorker.ready.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
  ])
  if (!ready) {
    hostDiagLog('file stream worker', 'not active after 5 s: no same-origin address')
    return null
  }
  return `${window.location.origin}/khs-open/${match[1]}/${match[2]}`
}
