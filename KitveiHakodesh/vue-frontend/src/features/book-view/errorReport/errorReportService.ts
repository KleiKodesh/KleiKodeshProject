/**
 * Sending error reports, and the queue that holds the ones that could not go out yet.
 *
 * THE RULE THE WHOLE FILE IS BUILT ON: a report the user wrote is never lost. Every
 * failure that might not be the user's fault — offline, a timeout, a 5xx, a missing
 * endpoint — leaves the report on the pending queue and retries later. Only a server
 * saying "this is wrong and will stay wrong" (a 4xx that isn't the id conflict) drops it.
 */

import { ref, computed, readonly, watch } from 'vue'
import { useOnline } from '@vueuse/core'
import { serviceCall } from '@/webview-host/serviceClient'
import { lsGet, lsSet, registerLocalStorageReclaimer } from '@/utils/persistence'
import { announceSharedChange, onSharedChange, withSharedLock } from '@/webview-host/sharedData'
import {
  ERROR_REPORT_SCHEMA_VERSION,
  encodeErrorReportBody,
  reissueReportId,
  withContentDigest,
  type ErrorReportPayload,
} from './errorReportPayload'
import {
  ERROR_REPORT_TIMEOUT_MS,
  hasErrorReportEndpoint,
} from './errorReportEndpoint'

/** Namespaced `area.name` like every other key in this app — see utils/persistence. */
const PENDING_REPORTS_KEY = 'errorReport.pending'
/** The queue and the sent list, as announced to the other pages. */
const SHARED_NAME = 'errorReport'

/**
 * What a send attempt concluded.
 *   sent        — the server took it; it is off the queue.
 *   duplicate   — taken, and the server already had this content_digest.
 *   queued      — not sent, but kept: offline, timeout, 5xx, or no endpoint configured.
 *   rejected    — the server refused it permanently (4xx); it is off the queue.
 */
export type ErrorReportOutcome = 'sent' | 'duplicate' | 'queued' | 'rejected'

export interface ErrorReportResult {
  outcome: ErrorReportOutcome
  /**
   * The server refused THIS CONTENT under THIS id (409). The report stays on the queue
   * under a fresh id so the user can resubmit it deliberately, but no automatic flush
   * will ever send it — resending refused content on a timer is how an app turns into
   * a spammer.
   */
  needsManualResend?: boolean
  /** The server's answer to "can I apply a textCorrection automatically?", when it said. */
  correctionSupported?: boolean
  /** After a 'sent' or 'duplicate': how many reports this user has sent so far, this one included. */
  sentTotal?: number
}

/** The 200 body both apps' collectors answer with. Everything in it is optional. */
interface ErrorReportResponse {
  duplicate?: boolean
  correction_supported?: boolean
}

// ── The pending queue ─────────────────────────────────────────────────────────

/**
 * Anything but an array means the key was never written, was written by an older
 * build, or was half-written — and a non-array here would throw on the first enqueue,
 * losing the report the user just typed. Start empty instead.
 */
/** What the key held, before any filtering — so a load that dropped something can tell. */
const storedReportCount = (() => {
  const stored = lsGet<unknown[]>(PENDING_REPORTS_KEY)
  return Array.isArray(stored) ? stored.length : 0
})()

function readPendingReports(): ErrorReportPayload[] {
  const stored = lsGet<ErrorReportPayload[]>(PENDING_REPORTS_KEY)
  return Array.isArray(stored) ? stored.filter(isCurrentShape) : []
}

/** A queued report from an older schema (or a half-written one) cannot be digested or
 *  sent — it would throw inside every flush. Dropped on load, never migrated. */
function isCurrentShape(p: unknown): p is ErrorReportPayload {
  const report = p as Partial<ErrorReportPayload> | null
  return typeof report === 'object' && report !== null
    && typeof report.report_id === 'string'
    && report.schema_version === ERROR_REPORT_SCHEMA_VERSION
    && typeof report.location === 'object' && report.location !== null
}

/** The queue shares localStorage's ~5 MB with every other key: past this many reports the
 *  oldest are dropped, so a long offline spell cannot fill the quota and block every write. */
const MAX_PENDING_REPORTS = 20
/** A refused (409) report waits this long for a manual resend, then is dropped. */
const MANUAL_RESEND_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** Drop expired manual-resend reports, then the oldest past MAX_PENDING_REPORTS. */
function trimPendingReports(reports: ErrorReportPayload[]): ErrorReportPayload[] {
  const now = Date.now()
  const live = reports.filter(
    (p) => !p.manualResendOnly || !(now - Date.parse(p.created_at) > MANUAL_RESEND_TTL_MS),
  )
  return live.slice(-MAX_PENDING_REPORTS)
}

const pendingReports = ref<ErrorReportPayload[]>(trimPendingReports(readPendingReports()))

function savePendingReports(): void {
  lsSet(PENDING_REPORTS_KEY, pendingReports.value)
  const stored = new Set(readPendingReports().map((p) => p.report_id))
  unsavedIds = new Set(pendingReports.value.map((p) => p.report_id).filter((id) => !stored.has(id)))
  announceSharedChange(SHARED_NAME)
}
/** Reports only this page holds, as the last save did not land (localStorage full). One that WAS stored and is gone was sent by another page. */
let unsavedIds = new Set<string>()

/** The stored queue: the Word pane and the desktop app share it, so every change starts from it. */
function readStoredPending(): void {
  const stored = trimPendingReports(readPendingReports())
  stored.push(...pendingReports.value.filter((p) => unsavedIds.has(p.report_id) && !stored.some((s) => s.report_id === p.report_id)))
  if (JSON.stringify(stored) !== JSON.stringify(pendingReports.value)) pendingReports.value = stored
}
// The load dropped or trimmed something: write the queue back now, not on the next enqueue.
if (pendingReports.value.length !== storedReportCount) savePendingReports()

// localStorage is full: the older half of the queue goes — the newest reports stay.
registerLocalStorageReclaimer(() => {
  if (pendingReports.value.length < 2) return
  pendingReports.value = pendingReports.value.slice(Math.floor(pendingReports.value.length / 2))
  savePendingReports()
})

function enqueue(payload: ErrorReportPayload): void {
  // Keyed by report_id, so re-queueing a report that already failed once replaces it
  // rather than piling up a copy per retry.
  readStoredPending()
  const existing = pendingReports.value.findIndex((p) => p.report_id === payload.report_id)
  if (existing >= 0) pendingReports.value[existing] = payload
  else pendingReports.value.push(payload)
  pendingReports.value = trimPendingReports(pendingReports.value)
  savePendingReports()
}

function dequeue(reportId: string): void {
  readStoredPending()
  pendingReports.value = pendingReports.value.filter((p) => p.report_id !== reportId)
  savePendingReports()
}

/** Statuses that mean "do not send this again" — the collector's contract 2.4. */
const PERMANENT_STATUSES = new Set([400, 409, 413, 422])

/**
 * At most this many queued reports go out per flush.
 *
 * The collector rate-limits to 8 per minute per IP and answers 429 beyond that. Six
 * leaves headroom for a report the user sends by hand while a flush is running, so a
 * backlog drains steadily instead of tripping the limit it just caused.
 */
const MAX_FLUSH_PER_RUN = 6

/** How often a pending queue is retried while the app is running. */
const FLUSH_INTERVAL_MS = 5 * 60 * 1000

// ── Sent history (this device only) ───────────────────────────────────────────

const SENT_HISTORY_KEY = 'errorReport.sentHistory'
const SENT_TOTAL_KEY = 'errorReport.sentTotal'
/** The history list is capped; the total keeps counting past it. */
const MAX_SENT_HISTORY = 100

/** What the device remembers of a report that went out (or was refused). Never synced. */
export interface SentErrorReportEntry {
  report_id: string
  book_title: string
  current_ref: string
  selected_text: string
  error_details: string
  proposed_text: string | null
  /** ISO8601 UTC, when the server answered. */
  sent_at: string
  /** 'rejected' = the server refused it; there is no later status from the team. */
  status: 'sent' | 'duplicate' | 'rejected'
}

function readSentHistory(): SentErrorReportEntry[] {
  const stored = lsGet<SentErrorReportEntry[]>(SENT_HISTORY_KEY)
  return Array.isArray(stored)
    ? stored.filter((e) => typeof e === 'object' && e !== null && typeof e.report_id === 'string')
    : []
}

const sentHistory = ref<SentErrorReportEntry[]>(readSentHistory())
const sentTotal = ref<number>(Math.max(Number(lsGet<number>(SENT_TOTAL_KEY)) || 0, 0))

registerLocalStorageReclaimer(() => {
  if (sentHistory.value.length < 2) return
  sentHistory.value = sentHistory.value.slice(0, Math.floor(sentHistory.value.length / 2))
  lsSet(SENT_HISTORY_KEY, sentHistory.value)
})

/** What the other pages sent or cleared, read again before each change here. */
function readStoredSent(): void {
  const stored = readSentHistory()
  if (JSON.stringify(stored) !== JSON.stringify(sentHistory.value)) sentHistory.value = stored
  sentTotal.value = Math.max(Number(lsGet<number>(SENT_TOTAL_KEY)) || 0, 0)
}

onSharedChange(SHARED_NAME, () => { readStoredPending(); readStoredSent() },
  (key) => key === PENDING_REPORTS_KEY || key === SENT_HISTORY_KEY || key === SENT_TOTAL_KEY)

/** Newest first. Returns the running total after a successful send. */
function recordSent(payload: ErrorReportPayload, status: SentErrorReportEntry['status']): number {
  const entry: SentErrorReportEntry = {
    report_id: payload.report_id,
    book_title: payload.book_title,
    current_ref: payload.current_ref,
    selected_text: payload.selected_text,
    error_details: payload.error_details,
    proposed_text: payload.correction?.proposed_text ?? null,
    sent_at: new Date().toISOString(),
    status,
  }
  readStoredSent()
  sentHistory.value = [entry, ...sentHistory.value.filter((e) => e.report_id !== entry.report_id)]
    .slice(0, MAX_SENT_HISTORY)
  lsSet(SENT_HISTORY_KEY, sentHistory.value)
  if (status !== 'rejected') {
    sentTotal.value += 1
    lsSet(SENT_TOTAL_KEY, sentTotal.value)
  }
  announceSharedChange(SHARED_NAME)
  return sentTotal.value
}

// ── The POST ──────────────────────────────────────────────────────────────────

/**
 * One attempt. Decides ONLY what the server said; the queue is managed by the callers
 * below, which is what keeps "did it go out?" and "what do we keep?" separable.
 *
 * The content digest is stamped here rather than when the payload was built: it is a
 * SHA-256 over the canonical encoding, so computing it is async, and the dialog
 * rebuilds its payload on every keystroke.
 */
async function postReport(
  draft: ErrorReportPayload,
): Promise<ErrorReportResult & { sent: ErrorReportPayload }> {
  const payload = await withContentDigest(draft)
  const body = encodeErrorReportBody(payload)
  // Over the body cap even after the per-field caps: only correction text can be this
  // large, and correction text is never truncated. Nothing retrying will fix it.
  if (body === null) return { outcome: 'rejected', sent: payload }

  // Posted by the service, not fetch(): the collector sends no CORS headers, so a
  // fetch from the page is always blocked and every report looked like "offline".
  let response: Response
  try {
    const r = await serviceCall<{ status: number, body: string, error: string }>(
      'errorReportPost', { body }, AbortSignal.timeout(ERROR_REPORT_TIMEOUT_MS + 5_000))
    // Status 0: the server was not reached (offline, DNS, timeout) - transient.
    if (r.status < 200 || r.status > 599) return { outcome: 'queued', sent: payload }
    const noBody = r.status === 204 || r.status === 205 || r.status === 304 || !r.body
    response = new Response(noBody ? null : r.body, { status: r.status })
  } catch {
    return { outcome: 'queued', sent: payload }
  }

  if (response.ok) {
    // A collector that answers 200 with no body, or with something that isn't JSON,
    // still accepted the report — the flags are extra information, not the verdict.
    let parsed: ErrorReportResponse = {}
    try {
      parsed = (await response.json()) as ErrorReportResponse
    } catch { /* no body; the 200 is the answer */ }
    return {
      outcome: parsed.duplicate ? 'duplicate' : 'sent',
      correctionSupported: parsed.correction_supported,
      sent: payload,
    }
  }

  // The collector's contract: 400/409/413/422 are permanent, everything else is
  // transient. A 409 means THIS CONTENT was refused, so re-sending it under a new id
  // would just manufacture a second copy of a report that was already turned down.
  // The report keeps a fresh id so the user can resubmit deliberately, but nothing
  // sends it again automatically.
  if (response.status === 409) {
    return { outcome: 'rejected', needsManualResend: true, sent: reissueReportId(payload) }
  }
  if (PERMANENT_STATUSES.has(response.status)) {
    return { outcome: 'rejected', sent: payload }
  }

  // 408 and 429 land here with the 5xx family: the server is busy or rate-limiting,
  // which is the most likely answer during a queue flush. Dropping those would throw
  // away exactly the reports a flush exists to deliver.
  return { outcome: 'queued', sent: payload }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Send now. Whatever the result, the queue ends up correct: a report that did not get
 * through is on it, a report that did (or was refused outright) is not.
 */
export async function sendErrorReport(payload: ErrorReportPayload): Promise<ErrorReportResult> {
  if (!hasErrorReportEndpoint()) {
    enqueue(payload)
    return { outcome: 'queued' }
  }
  const { sent, ...result } = await postReport(payload)
  // Queue what was actually SENT, not what was handed in: a 409 reissues the report
  // under a fresh id, and re-queueing the original would replay the id the server has
  // already refused — a collision re-paid on every retry, forever.
  if (result.outcome === 'queued') enqueue(sent)
  else if (result.needsManualResend) enqueue({ ...sent, manualResendOnly: true })
  else dequeue(sent.report_id)
  if (sent.report_id !== payload.report_id) dequeue(payload.report_id)
  if (result.outcome === 'sent' || result.outcome === 'duplicate') {
    result.sentTotal = recordSent(sent, result.outcome)
  } else if (result.outcome === 'rejected' && !result.needsManualResend) {
    recordSent(sent, 'rejected')
  }
  return result
}

/** "שמור לשליחה מאוחרת" — straight onto the queue, no attempt made. */
export function queueErrorReport(payload: ErrorReportPayload): void {
  enqueue(payload)
}

/** How many reports are still waiting. For a UI that wants to say so. */
export const pendingErrorReportCount = computed(() => pendingReports.value.length)

/** The saved (not yet sent) reports, oldest first. Change them only through the functions below. */
export const pendingErrorReportList = readonly(pendingReports)
/** Reports this device sent, newest first (capped at MAX_SENT_HISTORY). */
export const sentErrorReportList = readonly(sentHistory)
/** Every report this user ever sent from this device; not reduced by clearing the list. */
export const sentErrorReportTotal = readonly(sentTotal)

/** Cancel a saved report: it is never sent. */
export function removePendingErrorReport(reportId: string): void {
  dequeue(reportId)
}

/**
 * Edit a saved report's description, and its proposed fix when it carries one. The
 * fix stays a string (an edited correction is still a correction), so report_kind holds.
 */
export function updatePendingErrorReport(
  reportId: string,
  changes: { errorDetails: string; proposedText?: string },
): void {
  const report = pendingReports.value.find((p) => p.report_id === reportId)
  if (!report) return
  const updated: ErrorReportPayload = { ...report, error_details: changes.errorDetails }
  if (report.correction && changes.proposedText !== undefined) {
    updated.correction = { ...report.correction, proposed_text: changes.proposedText }
  }
  enqueue(updated)
}

/** Send one saved report now (also the way to resend one the server refused under its old id). */
export async function sendPendingErrorReport(reportId: string): Promise<ErrorReportResult | null> {
  return withSharedLock(sendLock(reportId), () => sendPendingNow(reportId), { ifFree: true })
}

/** One report is sent by one page at a time (Word pane / desktop app), so it never goes out twice. */
const sendLock = (reportId: string) => `errorReport.send.${reportId}`

async function sendPendingNow(reportId: string): Promise<ErrorReportResult | null> {
  readStoredPending()   // another page may have sent it already
  const report = pendingReports.value.find((p) => p.report_id === reportId)
  if (!report) return null
  if (inFlight.has(reportId)) return null
  const { manualResendOnly: _ignored, ...payload } = report
  inFlight.add(reportId)
  try {
    return await sendErrorReport(payload)
  } finally {
    inFlight.delete(reportId)
  }
}

/** Forget the sent list on this device. The total stays. */
export function clearSentErrorReportHistory(): void {
  sentHistory.value = []
  lsSet(SENT_HISTORY_KEY, sentHistory.value)
  announceSharedChange(SHARED_NAME)
}

let flushing = false
/** Ids being posted right now (by a flush or by "send now"), so one report never goes out twice. */
const inFlight = new Set<string>()

/**
 * Try the pending reports, oldest first, up to MAX_FLUSH_PER_RUN.
 *
 * Serial rather than parallel on purpose: the queue is tiny and a collector receiving
 * one report at a time can deduplicate by content_digest without racing itself. The
 * `flushing` latch stops the timer and the online watcher from running together and
 * sending every report twice. The per-run cap matters for the same reason the 429
 * handling does — a long queue that bursts is what earns a rate-limit.
 */
export async function flushPendingErrorReports(): Promise<void> {
  if (flushing || !hasErrorReportEndpoint()) return
  flushing = true
  try {
    readStoredPending()
    const sweepable = pendingReports.value
      .filter((p) => !p.manualResendOnly)
      .slice(0, MAX_FLUSH_PER_RUN)
    for (const { report_id } of sweepable)
      await withSharedLock(sendLock(report_id), () => flushOne(report_id), { ifFree: true })
  } finally {
    flushing = false
  }
}

/** Sends one queued report and settles its place in the queue. */
async function flushOne(reportId: string): Promise<void> {
  readStoredPending()   // another page may have sent it already
  const payload = pendingReports.value.find((p) => p.report_id === reportId)
  if (!payload || payload.manualResendOnly || inFlight.has(reportId)) return
  const sentAs = JSON.stringify(payload)
  let posted: Awaited<ReturnType<typeof postReport>>
  inFlight.add(payload.report_id)
  try {
    posted = await postReport(payload)
  } catch (err) {
    // A report that cannot even be built into a request never will be: drop it, or it
    // throws again on every flush and holds up the reports behind it.
    console.warn('[errorReport] dropping a queued report that cannot be sent:', err)
    dequeue(payload.report_id)
    return
  } finally {
    inFlight.delete(payload.report_id)
  }
  const { sent, outcome, needsManualResend } = posted
  readStoredPending()
  // Edited while this send was in flight: the old text went out; keep the edit saved.
  const edited = JSON.stringify(pendingReports.value.find((p) => p.report_id === payload.report_id)) !== sentAs
  if (edited && outcome !== 'queued') {
    if (outcome === 'sent' || outcome === 'duplicate') recordSent(sent, outcome)
    // The kept edit needs its own id: the server already has this one with the old text.
    const kept = pendingReports.value.find((p) => p.report_id === payload.report_id)
    if (kept) {
      dequeue(payload.report_id)
      enqueue(reissueReportId(kept))
    }
    return
  }
  // A reissued id replaces the queued entry rather than joining it, so a report
  // that keeps failing transiently does not accumulate one copy per 409.
  if (needsManualResend) {
    dequeue(payload.report_id)
    enqueue({ ...sent, manualResendOnly: true })
  } else if (outcome === 'queued') {
    if (sent.report_id !== payload.report_id) {
      dequeue(payload.report_id)
      enqueue(sent)
    }
  } else {
    dequeue(payload.report_id)
    dequeue(sent.report_id)
    recordSent(sent, outcome === 'rejected' ? 'rejected' : outcome)
  }
}

/**
 * Retry the queue on a timer, and again whenever the machine comes back online.
 *
 * BOTH triggers are needed. Coming back online catches the laptop-reopened case, but a
 * report queued by a 5xx or a rate-limit while the machine never lost connectivity
 * would otherwise sit untouched until the next app start — useOnline never fires.
 *
 * Called once, from the app root. Module-level rather than a composable so this exists
 * exactly once however many book panes are open — each pane mounting its own would
 * mean one flush per pane the moment connectivity returned.
 */
export function startErrorReportRetries(): void {
  // VueUse's useOnline is a reactive wrapper over the online/offline events, so this
  // watch needs no listeners of our own.
  const online = useOnline()
  if (online.value) void flushPendingErrorReports()
  // Deliberately never stopped: neither has an owning component, and both must live as
  // long as the app does.
  watch(online, (isOnline) => {
    if (isOnline) void flushPendingErrorReports()
  })
  setInterval(() => {
    if (online.value) void flushPendingErrorReports()
  }, FLUSH_INTERVAL_MS)
}
