import type { Worker } from 'tesseract.js'
import type { OcrScript } from './pdfOcrTypes'
import { logged } from '@/utils/errorLog'

/**
 * Tesseract models per script, all from /tesseract/ beside the app (public/tesseract).
 * Rashi: Dicta's DictaRashi (CC BY-NC 4.0, see ThirdPartyNotices).
 */
const LANG_FILES: Record<OcrScript, string> = {
  hebrew: 'heb',
  rashi: 'DictaRashi',
  mixed: 'heb+DictaRashi',
  english: 'eng',
}

/**
 * Progress of the recognition running in any worker (0..1, with the worker's id), for whoever
 * listens (the text layer's progress line): Tesseract reports "recognizing text" with a progress
 * while it reads a page.
 */
const progressListeners = new Set<(progress: number, workerId: string) => void>()
export function onOcrProgress(listener: (progress: number, workerId: string) => void): () => void {
  progressListeners.add(listener)
  return () => progressListeners.delete(listener)
}

/** A worker nobody used for this long is terminated (its WASM heap and model are freed). */
const IDLE_TERMINATE_MS = 3 * 60_000

/**
 * Tesseract workers for the whole app: every PDF view in every window shares them (all windows run
 * in one page). A script has one worker (slot 0) for the select-area reading; a long job (the text
 * layer) asks for more slots of the same script to read several pages at once. Created on first use;
 * terminated when idle, when a job releases its extra slots, or when the last PDF view that uses OCR
 * unmounts.
 */
const workers = new Map<string, Promise<Worker>>()
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>()
let users = 0

const keyOf = (script: OcrScript, slot: number) => (slot === 0 ? script : `${script}#${slot}`)

function terminate(key: string) {
  const w = workers.get(key)
  workers.delete(key)
  const t = idleTimers.get(key)
  if (t != null) clearTimeout(t)
  idleTimers.delete(key)
  if (w) void w.then((worker) => worker.terminate()).catch(logged('ocrWorkerPool: worker.terminate'))
}

function touch(key: string) {
  const t = idleTimers.get(key)
  if (t != null) clearTimeout(t)
  idleTimers.set(key, setTimeout(() => terminate(key), IDLE_TERMINATE_MS))
}

/**
 * The core (the engine, WASM) every worker loads: the SIMD LSTM-only build, pinned (no detection,
 * no fallback: every current WebView2 / Chromium has SIMD). SIMD is several times faster than the
 * plain core this used to pin. Never the "relaxedsimd" builds of tesseract.js-core 7: they abort at
 * the first read with "missing function: DotProductSSE" (the symbol is left undefined in them), and a
 * core DIRECTORY as corePath would pick exactly those. File: public/tesseract.
 */
const CORE_FILE = '/tesseract/tesseract-core-simd-lstm.wasm.js'

/** The script's worker in a slot (0 = the default one), spawned once (concurrent callers share the spawn). */
export function ocrWorker(script: OcrScript, slot = 0): Promise<Worker> {
  const key = keyOf(script, slot)
  let w = workers.get(key)
  if (!w) {
    w = (async () => {
      const { createWorker } = await import('tesseract.js')
      return createWorker(LANG_FILES[script], 1, {
        langPath: '/tesseract/',
        gzip: false,
        workerPath: '/tesseract/worker.min.js',
        corePath: CORE_FILE,
        logger: (message) => {
          if (message.status === 'recognizing text') for (const listener of progressListeners) listener(message.progress, message.workerId)
        },
      })
    })()
    workers.set(key, w)
    w.catch(() => { if (workers.get(key) === w) workers.delete(key) })
  }
  touch(key)
  return w
}

/** Marks the script's worker as just used (restarts its idle countdown). */
export function ocrWorkerUsed(script: OcrScript, slot = 0) {
  const key = keyOf(script, slot)
  if (workers.has(key)) touch(key)
}

/**
 * A long job takes the script's extra workers (slots above 0; slot 0 stays for the select-area
 * reading). The returned function gives them back: when the LAST job using them is done they are
 * freed now, not after the idle time (two PDF views may run a job at once and share the slots).
 */
const extraLeases = new Map<OcrScript, number>()
export function leaseExtraOcrWorkers(script: OcrScript): () => void {
  extraLeases.set(script, (extraLeases.get(script) ?? 0) + 1)
  let given = false
  return () => {
    if (given) return
    given = true
    const left = (extraLeases.get(script) ?? 1) - 1
    if (left > 0) {
      extraLeases.set(script, left)
      return
    }
    extraLeases.delete(script)
    for (const key of [...workers.keys()]) if (key.startsWith(`${script}#`)) terminate(key)
  }
}

/** A PDF view joins; the returned function leaves (the last one out terminates every worker). */
export function joinOcrWorkerPool(): () => void {
  users++
  let left = false
  return () => {
    if (left) return
    left = true
    users--
    if (users <= 0) {
      users = 0
      for (const key of [...workers.keys()]) terminate(key)
    }
  }
}

/** Live worker count (diagnostics / tests). */
export function ocrWorkerCount() {
  return workers.size
}
