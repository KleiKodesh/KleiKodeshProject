/** The result of the host action openServiceSetup (AppViewerMessageHandlers.HandleOpenServiceSetup). */
export interface OpenServiceSetupResult {
  ok: boolean
  /** SetupMissing, SetupAlreadyOpen, SetupDeclined or SetupFailed. */
  error?: string
  /** The host's full reason (path, exception) for the console. */
  detail?: string
}

const KNOWN_CODES = ['SetupMissing', 'SetupAlreadyOpen', 'SetupDeclined', 'SetupFailed']

/**
 * A failed openServiceSetup. The host bridge (JsBridge.cs) REJECTS every reply that carries an
 * `error` field, with Error(message = the code) and `detail` on it - so the code comes from the
 * rejection, not from a resolved reply. Anything else (no bridge, a thrown bug) is SetupFailed.
 */
export function openServiceSetupFailure(error: unknown): OpenServiceSetupResult {
  const message = error instanceof Error ? error.message : ''
  const detail = (error as { detail?: unknown } | null)?.detail
  return {
    ok: false,
    error: KNOWN_CODES.includes(message) ? message : 'SetupFailed',
    detail: typeof detail === 'string' ? detail : String(error),
  }
}
