import { computed, reactive, type ComputedRef } from 'vue'
import { useOnline } from '@vueuse/core'
import { serviceCall } from '@/webview-host/serviceClient'

/**
 * Whether a website can be reached, for the red broken-link badge on its icon.
 *
 * The service asks (Core WebsiteReachabilityProbe): a page fetch is opaque and a content filter's
 * block page would look like a working site. Unreachable = network failure, timeout, or the
 * filter's block answer (418). One check per site address,
 * shared by every icon of that site. Offline is known at once from the OS online state.
 * Re-checked every minute while unreachable (the badge clears without a restart) and every
 * 10 minutes while reachable.
 */
const TIMEOUT_MS = 8000
const RECHECK_UNREACHABLE_MS = 60_000
const RECHECK_REACHABLE_MS = 10 * 60_000

const answered = reactive<Record<string, boolean>>({})
const checkedAt: Record<string, number> = {}
const inFlight = new Set<string>()
const online = useOnline()

async function check(origin: string): Promise<void> {
  inFlight.add(origin)
  let ok: boolean
  try {
    // background: only a badge waits for it - a slow or blocked site must not hold the startup picture up for its whole timeout.
    const reply = await serviceCall<{ reachable: boolean }>(
      'websiteReachable', { url: origin }, AbortSignal.timeout(TIMEOUT_MS + 4000), { background: true })
    ok = reply.reachable
  } catch {
    // The service itself did not answer: say nothing about the site (its own banner covers that).
    inFlight.delete(origin)
    checkedAt[origin] = Date.now()
    return
  }
  inFlight.delete(origin)
  answered[origin] = ok
  checkedAt[origin] = Date.now()
}

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

export function useWebsiteUnreachable(url: () => string): ComputedRef<boolean> {
  return computed(() => {
    const origin = originOf(url())
    if (!origin) return false
    if (!online.value) return true
    const last = checkedAt[origin]
    const stale = last === undefined || Date.now() - last > (answered[origin] ? RECHECK_REACHABLE_MS : RECHECK_UNREACHABLE_MS)
    if (stale && !inFlight.has(origin)) void check(origin)
    return answered[origin] === false
  })
}
