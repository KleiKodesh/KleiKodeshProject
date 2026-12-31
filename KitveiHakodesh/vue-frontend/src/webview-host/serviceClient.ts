/**
 * The ONE client for the KitveiHakodesh service, dev and hosted alike.
 *
 * The app asks the service for *what it needs* by op name — it never constructs SQL, opens
 * sockets, or knows which backend answers. Only the base URL differs per runtime:
 *
 *   dev     — the browser talks DIRECTLY to the service's loopback HTTP host at `<base>/rpc`, and
 *             all streams share one WebSocket to it (serviceStreamSocket.ts).
 *             That base is discovered at runtime from the dev server's `/khs-endpoint` route:
 *             the service's port is PRIVATE (handed to the dev server over an ACL'd named pipe,
 *             never a file), and the dev server relays only the port — not the data.
 *   hosted  — the same `/rpc` and `/rpc-stream` POSTs go to `http://kitvei-service`, a virtual
 *             host the C# host (KitveiHakodeshLib ServiceRpcRelay) answers by relaying the
 *             bytes to the service's named pipe. No token: the pipe's ACL is the boundary.
 *
 * Wire format: **MessagePack** (compact binary — smaller + faster than JSON, which matters
 * most for the large FTS result sets).
 *   request  → msgpack { Op, Args }   where Args = nested msgpack bytes of the args object
 *   response ← msgpack { Ok, Result?, Error? }   where Result = nested msgpack bytes
 *
 * The service's DTOs use PascalCase keys on the wire (keyAsPropertyName); this module
 * transforms keys transparently so the rest of the app stays camelCase.
 */
import { encode as mpEncode, decode as mpDecode, Decoder } from '@msgpack/msgpack'
import { hasHostBridge, onWebviewEvent } from './seforimDb'
import { serviceCallEnded, serviceCallStarted } from './serviceIdle'
import { replyInFrame } from './serviceReplyBuffer'
import { ServiceStreamSocket } from './serviceStreamSocket'
import {
  isPersistentReason,
  markServiceAvailable,
  markServiceUnavailable,
  parseUnavailableReason,
  ServiceUnavailableError,
  type ServiceUnavailableReason,
} from './serviceAvailability'
import { logged } from '@/utils/errorLog'

// Cached endpoint of the service's HTTP host — base URL + the per-instance bearer token every
// data request must carry (the host 401s without it) — discovered once from /khs-endpoint and
// reused. Invalidated on failure so a service restart (new port AND new token) is picked up.
interface KhsEndpoint { base: string; token: string }
let khsEndpoint: KhsEndpoint | null = null
let khsEndpointPending: Promise<KhsEndpoint> | null = null

async function discoverEndpoint(): Promise<KhsEndpoint> {
  // The dev server answers 503 until the service has reported its endpoint over the pipe; retry.
  const t0 = performance.now()
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch('/khs-endpoint', { cache: 'no-store' })
      if (res.ok) {
        const { base, token } = (await res.json()) as { base: string; token: string }
        if (base && token) {
          console.info(`[service] endpoint ${base} found after ${attempt + 1} tries, ${Math.round(performance.now() - t0)} ms`)
          return { base, token }
        }
      }
      if (attempt % 10 === 0) console.warn(`[service] /khs-endpoint try ${attempt + 1}: ${res.status} (service not reported yet)`)
    } catch (e) {
      if (attempt % 10 === 0) console.warn(`[service] /khs-endpoint try ${attempt + 1}: dev server unreachable`, e)
    }
    await new Promise((r) => setTimeout(r, Math.min(1000, 100 + attempt * 100)))
    if (attempt > 80) {
      console.error(`[service] endpoint never became available (${Math.round(performance.now() - t0)} ms)`)
      throw new Error('KitveiHakodesh service endpoint never became available')
    }
  }
}

/** The virtual host KitveiHakodeshLib relays to the service pipe (ServiceRpcRelay.BaseUrl). */
const HOSTED_RELAY_ENDPOINT: KhsEndpoint = { base: 'http://kitvei-service', token: '' }

function getEndpoint(): Promise<KhsEndpoint> {
  if (typeof window.__webviewAction === 'function') return Promise.resolve(HOSTED_RELAY_ENDPOINT)
  if (khsEndpoint) return Promise.resolve(khsEndpoint)
  return (khsEndpointPending ??= discoverEndpoint().then((e) => {
    khsEndpoint = e
    khsEndpointPending = null
    return e
  }))
}

/**
 * POST a request body to the service, riding out a brief outage. The service can be momentarily
 * down — its own setSeforimDbPath self-restart, or the dev supervisor respawning it (which also
 * changes the ephemeral port AND the bearer token) — during which a direct fetch to the loopback
 * host rejects with a TypeError. A 401 means our token is stale (new service instance). Either
 * way we invalidate the cached endpoint, re-discover, and retry. A retried fetch replays the
 * same ArrayBuffer body safely (it is not a consumed stream). `isAnswered`: the answer came another way, so the request is
 * never sent again (an edit would be made twice).
 */
async function postRpc(path: string, body: BodyInit, signal?: AbortSignal, isAnswered?: () => boolean): Promise<Response> {
  let lastReason: ServiceUnavailableReason = 'NotRunning'
  let lastDetail = ''
  for (let attempt = 0; attempt < 6; attempt++) {
    if (isAnswered?.()) throw new Error('answered in the frame')
    // Checked at the top of every attempt, not only around the fetch: the caller can abort
    // while we are in a backoff delay or inside endpoint discovery's own retry loop.
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    try {
      const { base, token } = await getEndpoint()
      if (signal?.aborted) throw signal.reason ?? new Error('aborted')
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        // Hosted (no token): a CORS "simple" request - a safelisted content type and no custom header - so the
        // browser sends no OPTIONS preflight first, which was a second trip through the host per call. The
        // body is the same msgpack bytes; the relay ignores the content type. Dev keeps its token header.
        headers: token
          ? { 'Content-Type': 'application/octet-stream', 'X-KHS-Token': token }
          : { 'Content-Type': 'text/plain' },
        body,
        signal,
      })
      if (res.status === 401 || res.status === 503) {
        // 401: stale token (service restarted onto the same port) — re-discover and retry.
        // 503: the hosted relay could not reach the service. X-KHS-Unavailable says why; only
        // NotRunning (it is restarting) is worth retrying - the others need the user to act.
        khsEndpoint = null
        lastReason = res.status === 503 ? parseUnavailableReason(res.headers.get('X-KHS-Unavailable')) : 'NotRunning'
        lastDetail = res.status === 401 ? 'service rejected the token (401)' : await res.text()
        console.warn(`[service] ${path} attempt ${attempt + 1}: ${res.status} ${lastReason} ${lastDetail}`)
        if (isPersistentReason(lastReason)) break
        await new Promise((r) => setTimeout(r, 60 + attempt * 80))
        continue
      }
      markServiceAvailable()
      return res
    } catch (err) {
      if (signal?.aborted) throw err // a real cancel, not a transient outage — don't retry
      lastReason = 'NotRunning'
      lastDetail = err instanceof Error ? err.message : String(err)
      console.warn(`[service] ${path} attempt ${attempt + 1}: fetch failed (${lastDetail})`)
      khsEndpoint = null // force re-discovery — port/token may have changed on a respawn
      await new Promise((r) => setTimeout(r, 60 + attempt * 80))
    }
  }
  // Out of attempts: one banner for the whole app says what is wrong (ServiceUnavailableBanner).
  console.error(`[service] ${path} gave up after 6 attempts: ${lastReason} ${lastDetail}`)
  markServiceUnavailable(lastReason)
  throw new ServiceUnavailableError(lastReason, lastDetail)
}

let streamSocket: ServiceStreamSocket | null = null
let streamSocketPending: Promise<ServiceStreamSocket> | null = null

/** Dev: the page's one stream socket, connected on first use and again after it was lost. */
function getStreamSocket(): Promise<ServiceStreamSocket> {
  if (streamSocket?.isOpen) return Promise.resolve(streamSocket)
  return (streamSocketPending ??= connectStreamSocket()
    .then((socket) => (streamSocket = socket))
    .finally(() => { streamSocketPending = null }))
}

/** Rides out a brief outage as postRpc does: a new endpoint and token are looked up before each new try. */
async function connectStreamSocket(): Promise<ServiceStreamSocket> {
  let lastDetail = ''
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const { base, token } = await getEndpoint()
      const socket = await ServiceStreamSocket.connect(base, token)
      markServiceAvailable()
      return socket
    } catch (err) {
      lastDetail = err instanceof Error ? err.message : String(err)
      console.warn(`[service] stream socket attempt ${attempt + 1}: ${lastDetail}`)
      khsEndpoint = null
      await new Promise((r) => setTimeout(r, 60 + attempt * 80))
    }
  }
  console.error(`[service] stream socket gave up after 6 attempts: ${lastDetail}`)
  markServiceUnavailable('NotRunning')
  throw new ServiceUnavailableError('NotRunning', lastDetail)
}

const lowerFirst = (k: string) => (k ? k.charAt(0).toLowerCase() + k.slice(1) : k)
const upperFirst = (k: string) => (k ? k.charAt(0).toUpperCase() + k.slice(1) : k)

/** Wire key -> app key, memoised: the same few dozen DTO keys recur across every row of
 *  every reply, so each key string is converted once per process rather than per object. */
const decodedKeyByWireKey = new Map<string, string>()
function decodeMapKey(key: unknown): string | number {
  if (typeof key === 'number') return key
  if (typeof key !== 'string') throw new Error(`service reply map key must be string or number, got ${typeof key}`)
  let out = decodedKeyByWireKey.get(key)
  if (out === undefined) {
    out = lowerFirst(key)
    decodedKeyByWireKey.set(key, out)
  }
  return out
}

/** Decodes a reply payload with its keys already camelCased: the rename happens while
 *  msgpack builds each object, so there is no second pass and no copy of the decoded tree.
 *  The Decoder is safe to share - it clones itself when re-entered. Envelopes are decoded
 *  with the plain `mpDecode` because their keys (Ok/Result/Error) are read in PascalCase. */
const replyDecoder = new Decoder({ mapKeyConverter: decodeMapKey })
const decodeReply = (bytes: Uint8Array): unknown => replyDecoder.decode(bytes)

/** Recursively PascalCase the keys of an outgoing args object (arrays + nested objects);
 *  leaves values, including binary (Uint8Array/ArrayBuffer), untouched. An array whose
 *  first element is a primitive is returned as-is: wire arrays are homogeneous. */
function transformKeys(v: any, fn: (k: string) => string): any {
  if (Array.isArray(v)) {
    if (v.length > 0 && (typeof v[0] !== 'object' || v[0] === null)) return v
    return v.map((x) => transformKeys(x, fn))
  }
  if (v && typeof v === 'object' && !(v instanceof Uint8Array) && !(v instanceof ArrayBuffer)) {
    const out: Record<string, unknown> = {}
    for (const k in v) out[fn(k)] = transformKeys((v as Record<string, unknown>)[k], fn)
    return out
  }
  return v
}

function encodeRequest(op: string, args: object): ArrayBuffer {
  // (msgpack refuses past 100 levels of its own; 32 pasted tables in one another are over 200: fastDocViewPasteHtml.ts)
  const argsBytes = mpEncode(transformKeys(args ?? {}, upperFirst), { maxDepth: 500 })
  // Copy to an exact-size ArrayBuffer: msgpack's Uint8Array may be a view into a larger
  // pooled buffer, and it types cleanly as a BodyInit for fetch.
  return mpEncode({ Op: op, Args: argsBytes }).slice().buffer
}

interface Envelope {
  Ok: boolean
  Result?: Uint8Array
  Error?: string
  /** Full C# exception (ToString) for the console; Error is the short message. */
  Detail?: string
  /** Errors the service handled since its last reply (Core HandledErrorLog), each in full. */
  HandledErrors?: string[]
  /** A typed error's code (Core ITypedServiceError); absent for any other error. */
  ErrorCode?: string
  /** A typed error's fields (e.g. block). */
  ErrorData?: Record<string, string>
}

/**
 * A service op's failure. `code` and `data`: a typed error's code and fields (the service's ITypedServiceError), so a
 * caller tells it by its code, never by parsing the message; undefined for errors not typed yet.
 */
export class ServiceError extends Error {
  constructor(message: string, readonly code?: string, readonly data?: Readonly<Record<string, string>>) {
    super(message)
  }
}

/** A typed service error's code and fields, or null for any other error. */
export function typedServiceError(error: unknown): { code: string; data: Readonly<Record<string, string>> } | null {
  return error instanceof ServiceError && error.code ? { code: error.code, data: error.data ?? {} } : null
}

/** The service's handled errors that ride on a reply: each printed in full. */
function printHandledErrors(env: Envelope): void {
  for (const text of env.HandledErrors ?? []) console.error(`[service] handled error: ${text}`)
}

/** A failed envelope: print the service's full failure to the console, then throw the short message. */
function throwEnvelopeError(op: string, env: Envelope, fallback: string): never {
  // A FastDocView copy replaced meanwhile (a save opens it anew under a new id): the document views reopen or drop the stale
  // reply (isFastDocViewSourceChangedError), so a call in flight across a save is expected - a warning, not an error
  // An edit refused (FAST_DOC_VIEW_EDIT_REFUSED) is the service's answer, which the page tells the user: a warning too
  const log = env.ErrorCode === 'FastDocViewEditRefused' || (env.Error ?? '').startsWith('FastDocViewSourceChanged') ? console.warn : console.error
  log(`[service] '${op}' failed:\n${env.Detail || env.Error || fallback}`)
  throw new ServiceError(env.Error || fallback, env.ErrorCode, env.ErrorData)
}

/**
 * Call a service op and return its result, throwing on a service-side error.
 *
 * `signal` is optional but worth passing from any view that can be torn down while a call is
 * in flight: without it there is no way out of the retry ladder, and a service that is
 * genuinely down leaves the call pending for minutes (six attempts, each re-entering
 * endpoint discovery's own retry loop).
 */
export async function serviceCall<T = unknown>(
  op: string,
  args: object = {},
  signal?: AbortSignal,
  options?: ServiceCallOptions,
): Promise<T> {
  const counted = !options?.background
  if (counted) serviceCallStarted()
  const t0 = performance.now()
  try {
    return await serviceCallCore<T>(op, args, signal, options?.frameOf)
  } finally {
    if (counted) serviceCallEnded()
    noteStartupCall(op, t0)
  }
}

export interface ServiceCallOptions {
  /** Nothing on screen waits for this answer (diagnostics, an offer, an icon, a setting only one page
   *  uses): it does not hold the startup snapshot up (serviceIdle's whenStartupContentDrawn). */
  background?: boolean
  /** The window whose click this answers: the answer is also read in that click's own frame (serviceReplyBuffer.ts). Not with a signal. */
  frameOf?: Window | null
}

/** Every service call made before the first content is drawn (op, start, ms), for the speed rig. Recorded only where the rig
 *  can read it (the desktop host's bridge, or a test-hook build), at most STARTUP_CALLS_MAX entries, and only until contentReady
 *  (stopStartupCallLog) or STARTUP_CALLS_MS after load, whichever comes first: a startup that never draws keeps no growing list. */
export const startupCalls: { op: string; at: number; ms: number }[] = []
const STARTUP_CALLS_MAX = 500
const STARTUP_CALLS_MS = 60_000
let startupCallLogOpen = hasHostBridge || import.meta.env.DEV || import.meta.env.VITE_KH_TEST_HOOKS === '1'
export function stopStartupCallLog(): void { startupCallLogOpen = false }
function noteStartupCall(op: string, t0: number): void {
  if (!startupCallLogOpen) return
  if (startupCalls.length >= STARTUP_CALLS_MAX || performance.now() > STARTUP_CALLS_MS) { stopStartupCallLog(); return }
  startupCalls.push({ op, at: Math.round(t0), ms: Math.round(performance.now() - t0) })
}

/** A good answer read in the frame; anything else, bytes that are no answer too, never ends: the ordinary answer brings it. */
async function envelopeInFrame(read: Promise<Uint8Array | null>): Promise<Envelope> {
  try {
    const bytes = await read
    const env = bytes && mpDecode(bytes) as Envelope
    if (env?.Ok) return env
  } catch (error) {
    console.warn('[service] the answer in shared memory could not be read: the ordinary one is taken', error)
  }
  return new Promise<never>(() => {})
}

async function serviceCallCore<T>(op: string, args: object, signal?: AbortSignal, frameOf?: Window | null): Promise<T> {
  const t0 = performance.now()
  console.debug(`[service] -> ${op}`, args)
  // Hosted: the op rides in the URL so the host's relay can name it in its timing log (RelayTiming).
  // Not in dev: the service's own HTTP host matches the path with its query.
  const path = typeof window.__webviewAction === 'function' ? `/rpc?op=${encodeURIComponent(op)}` : '/rpc'
  // (one given up may still be answered, over a later one's: not there)
  const inFrame = frameOf && !signal ? replyInFrame(frameOf) : null
  let isAnswered = false
  const ordinary = async (): Promise<Envelope> => {
    const res = await postRpc(inFrame ? `${path}&reply=${inFrame.number}` : path, encodeRequest(op, args), signal, () => isAnswered)
    if (!res.ok) {
      const msg = `service '${op}' failed: ${res.status} ${res.statusText}`
      console.error(`[service] ${msg}\n${await res.text().catch(logged('serviceClient: res.text', ''))}`)
      throw new Error(msg)
    }
    return mpDecode(new Uint8Array(await res.arrayBuffer())) as Envelope
  }
  // The first of the two is the answer, the other is dropped; the ordinary one always comes, and alone tells of a failure.
  const env = inFrame ? await Promise.race([ordinary().finally(inFrame.over), envelopeInFrame(inFrame.bytes)]) : await ordinary()
  isAnswered = true
  printHandledErrors(env)
  if (!env.Ok) throwEnvelopeError(op, env, `service '${op}' error`)
  // An op that caught its own failure still answers Ok; Detail carries the exception.
  if (env.Detail) console.error(`[service] '${op}' failed:\n${env.Detail}`)
  const ms = Math.round(performance.now() - t0)
  if (!env.Result || env.Result.length === 0) {
    console.debug(`[service] <- ${op} ${ms} ms, EMPTY result`)
    return undefined as T
  }
  console.debug(`[service] <- ${op} ${ms} ms, ${env.Result.length} bytes`)
  return decodeReply(env.Result) as T
}

/**
 * Dev only: an absolute URL on the service's loopback HTTP host for a tokenless GET whose path
 * carries its own capability (as `/file/<handle>`); null in the hosted app, whose relay serves
 * the POST legs only.
 */
export async function serviceGetUrl(path: string): Promise<string | null> {
  if (typeof window.__webviewAction === 'function') return null
  return `${(await getEndpoint()).base}${path}`
}

/** Fire-and-forget variant (warmups etc.) — swallows every error. */
export function serviceCallVoid(op: string, args: object = {}): void {
  postRpc('/rpc', encodeRequest(op, args)).catch(logged('serviceClient: encodeRequest'))
}

/**
 * The hosted leg of serviceStream. WebView2 cannot deliver a response body progressively, so
 * the C# relay (ServiceRpcRelay) does not answer `/rpc-stream` with the frames: it pushes them
 * as SHARED BUFFERS (`sharedbufferreceived`) holding the raw MessagePack frames — every frame
 * that arrived since the previous push, laid out [u32 count] then per frame [u32 len][bytes],
 * little-endian — tagged `{ streamId, ended, error }`. A plain `serviceStreamEnd` message is
 * only the relay's fallback when a buffer could not be posted. The stream id is chosen HERE
 * and sent with the POST,
 * so the listener below is registered before the first frame can possibly arrive. Aborting
 * posts `/rpc-stream-cancel`, which closes the pipe — the service's cancel signal.
 */
/** WebView2's `sharedbufferreceived` event: the buffer must be released once read. */
interface SharedBufferReceivedEvent {
  additionalData: unknown
  getBuffer(): ArrayBuffer
}
interface HostedWebview {
  addEventListener(type: 'sharedbufferreceived', fn: (e: SharedBufferReceivedEvent) => void): void
  removeEventListener(type: 'sharedbufferreceived', fn: (e: SharedBufferReceivedEvent) => void): void
  releaseBuffer(buffer: ArrayBuffer): void
}

/** Frames consumed between credits returned (hosted `/rpc-stream-ack`, dev socket ack); below the sender's window
 *  (ServiceRpcRelay.StreamFrameWindow, StreamSocket.FrameWindow). */
const STREAM_ACK_EVERY = 8
/** Tries of one ack before it is reported as an error (each failure carries its credits to the next). */
const STREAM_ACK_ATTEMPTS = 6

async function* hostedRelayStream<T>(
  op: string,
  args: object,
  signal?: AbortSignal,
): AsyncGenerator<T, void, void> {
  const streamId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  const queue: Uint8Array[] = []
  let ended = false
  let endError: string | null = null
  let wake: (() => void) | null = null
  const notify = () => { wake?.(); wake = null }

  const endStream = (error: unknown) => {
    ended = true
    endError = error ? String(error) : null
    notify()
  }
  const webview = (window as unknown as { chrome?: { webview?: HostedWebview } }).chrome?.webview
  const onSharedBuffer = (e: SharedBufferReceivedEvent) => {
    const tag = e.additionalData as { streamId?: string; ended?: boolean; error?: string } | null
    if (tag?.streamId !== streamId) return
    const shared = e.getBuffer()
    try {
      // Copied out, because the shared memory is released below and frames are decoded later.
      const bytes = new Uint8Array(shared.slice(0))
      const view = new DataView(bytes.buffer)
      const count = view.getUint32(0, true)
      let at = 4
      for (let i = 0; i < count; i++) {
        const len = view.getUint32(at, true)
        queue.push(bytes.subarray(at + 4, at + 4 + len))
        at += 4 + len
      }
    } finally {
      webview?.releaseBuffer(shared)
    }
    if (tag.ended) endStream(tag.error)
    else notify()
  }
  webview?.addEventListener('sharedbufferreceived', onSharedBuffer)
  const unregisterFallbackEnd = onWebviewEvent((msg) => {
    if (msg.streamId === streamId && msg.event === 'serviceStreamEnd') endStream(msg.error)
  })
  const unregister = () => {
    webview?.removeEventListener('sharedbufferreceived', onSharedBuffer)
    unregisterFallbackEnd()
  }
  // The relay pushes only while it holds credits, which the page returns as it CONSUMES
  // frames (after each yield resumes). That carries the pipe's backpressure through the
  // fire-and-forget push, so a slow consumer holds back the service instead of piling
  // every frame of a huge result set up in the queue (renderer out of memory).
  // A lost ack would stall the stream (the relay waits for credits it never gets back), so a failed one is
  // sent again with its credits, like postRpc's retries. One ack is in flight at a time; credits consumed
  // meanwhile go with the next. A stream that ended or was closed (a page going away cancels every fetch in
  // flight) needs none. A run of failures ends the stream with an error instead of a silent hang.
  let unacked = 0
  let acking = false // an ack in flight, or a failed one waiting for its retry
  let ackFailures = 0
  let ackGaveUp = false
  let closed = false
  const ack = () => {
    if (acking || closed || ended || !unacked) return
    acking = true
    const n = unacked
    unacked = 0
    const failed = (why: string): number => {
      unacked += n
      if (closed || ended) return 0
      if (++ackFailures >= STREAM_ACK_ATTEMPTS) {
        ackGaveUp = true // the relay still holds the stream: the finally below cancels it
        endStream(`service '${op}' stream: credits not returned (${why})`)
        return 0
      }
      console.warn(`[service] stream ${op} ack attempt ${ackFailures}: ${why}`)
      return 60 + ackFailures * 80
    }
    fetch(`${HOSTED_RELAY_ENDPOINT.base}/rpc-stream-ack?id=${encodeURIComponent(streamId)}&n=${n}`, { method: 'POST' })
      .then(
        (res) => res.ok ? (ackFailures = 0, 0) : failed(`${res.status} ${res.statusText}`),
        (e: unknown) => failed(e instanceof Error ? e.message : String(e)),
      )
      .then((retryIn) => {
        if (retryIn) { setTimeout(() => { acking = false; ack() }, retryIn); return }
        acking = false
        ack() // credits consumed while this one was in flight
      })
  }
  const onAbort = () => { ended = true; notify() }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const res = await postRpc(`/rpc-stream?id=${encodeURIComponent(streamId)}`, encodeRequest(op, args), signal)
    if (!res.ok) throw new Error(`service '${op}' stream failed: ${res.status} ${res.statusText}`)
    for (;;) {
      while (queue.length) {
        const frame = queue.shift()!
        const env = mpDecode(frame) as Envelope
        printHandledErrors(env)
        if (!env.Ok) throwEnvelopeError(op, env, `service '${op}' stream error`)
        if (env.Result && env.Result.length > 0)
          yield decodeReply(env.Result) as T
        if (++unacked >= STREAM_ACK_EVERY) ack()
      }
      if (unacked) ack() // queue drained: hand back the rest so the relay never stalls
      if (signal?.aborted) return
      if (ended) {
        if (endError) throw new Error(endError)
        return
      }
      await new Promise<void>((resolve) => { wake = resolve })
    }
  } finally {
    closed = true // no more acks: the stream is over or cancelled below
    unregister()
    signal?.removeEventListener('abort', onAbort)
    // Closing early (abort, or the consumer broke out of the loop) must close the pipe, or the
    // service keeps streaming into nobody. A stream that ended on its own is already closed.
    if (!ended || signal?.aborted || ackGaveUp)
      fetch(`${HOSTED_RELAY_ENDPOINT.base}/rpc-stream-cancel?id=${encodeURIComponent(streamId)}`, { method: 'POST' })
        .catch(logged('serviceClient: if'))
  }
}

/**
 * Call a STREAMING service op: the service pushes many result frames and this generator yields each
 * decoded frame as it arrives - no polling anywhere. Each frame is a normal {Ok, Result, Error} envelope.
 * Aborting `signal` (or breaking out of the loop) cancels the op in the service.
 */
export async function* serviceStream<T = unknown>(
  op: string,
  args: object = {},
  signal?: AbortSignal,
): AsyncGenerator<T, void, void> {
  if (typeof window.__webviewAction === 'function') {
    const t0 = performance.now()
    try { yield* hostedRelayStream<T>(op, args, signal) } finally { noteStartupCall('stream ' + op, t0) }
    return
  }
  console.debug(`[service] -> stream ${op}`, args)
  yield* devSocketStream<T>(op, args, signal)
}

/** `work`'s result, or the signal's reason as soon as it aborts; `work` itself goes on. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** The dev leg of serviceStream: one stream of the page's shared WebSocket. An abort throws the signal's reason. */
async function* devSocketStream<T>(op: string, args: object, signal?: AbortSignal): AsyncGenerator<T, void, void> {
  signal?.throwIfAborted()
  // An abort stops only this stream's wait: the other streams wait for the same connection.
  const socket = await (signal ? unlessAborted(getStreamSocket(), signal) : getStreamSocket())

  const queue: Uint8Array[] = []
  let ended = false
  let endError: Error | null = null
  let wake: (() => void) | null = null
  const notify = () => { wake?.(); wake = null }
  const id = socket.open(encodeRequest(op, args), {
    frame: (envelope) => { queue.push(envelope); notify() },
    end: (error) => { ended = true; endError = error; notify() },
  })
  signal?.addEventListener('abort', notify, { once: true })
  let unacked = 0
  try {
    for (;;) {
      while (queue.length) {
        signal?.throwIfAborted()
        const env = mpDecode(queue.shift()!) as Envelope
        printHandledErrors(env)
        if (!env.Ok) throwEnvelopeError(op, env, `service '${op}' stream error`)
        if (env.Result && env.Result.length > 0)
          yield decodeReply(env.Result) as T
        // Returned only once consumed, so a slow consumer holds the service back.
        if (++unacked >= STREAM_ACK_EVERY) { socket.ack(id, unacked); unacked = 0 }
      }
      signal?.throwIfAborted()
      if (endError) throw endError
      if (ended) return
      await new Promise<void>((resolve) => { wake = resolve })
    }
  } finally {
    signal?.removeEventListener('abort', notify)
    socket.cancel(id) // the consumer stopped early; nothing for a stream that ended
  }
}
