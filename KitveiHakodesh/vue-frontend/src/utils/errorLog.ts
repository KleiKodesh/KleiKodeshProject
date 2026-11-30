/**
 * Every error reaches the console with its full details - nothing is swallowed silently.
 *
 * - `logError(where, err)`: print it (the Error object itself, so the console shows its stack,
 *   plus any backend `detail` it carries).
 * - `logged(where, fallback)`: for a best-effort promise - `.catch(logged('close document'))`
 *   or `.catch(logged('notes', []))` - prints, then carries on with the fallback.
 * - `installErrorConsole(win)`: the window's uncaught errors and unhandled rejections, and
 *   (once) Vue's own errors, printed the same way. Every app window installs it.
 *
 * A cancelled request (AbortError) is not a failure: it prints at debug level.
 */
import type { App } from 'vue'

function isAbort(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === 'AbortError'
}

/** The backend's full exception text, when the error carries one (service envelope Detail, host reply detail). */
function detailOf(err: unknown): string | undefined {
  const d = (err as { detail?: unknown } | null)?.detail
  return typeof d === 'string' && d ? d : undefined
}

export function logError(where: string, err: unknown, ...context: unknown[]): void {
  if (isAbort(err)) {
    console.debug(`[${where}] cancelled`, err)
    return
  }
  const detail = detailOf(err)
  if (detail) console.error(`[${where}]`, err, ...context, '\n' + detail)
  else console.error(`[${where}]`, err, ...context)
}

/** A `.catch` handler that prints the error, then resolves to `fallback`. */
export function logged<T = undefined>(where: string, fallback?: T): (err: unknown) => T {
  return (err) => {
    logError(where, err)
    return fallback as T
  }
}

const installed = new WeakSet<object>()

/** Uncaught errors and unhandled promise rejections of one window, printed with full details. */
export function installErrorConsole(win: Window): void {
  if (installed.has(win)) return
  installed.add(win)
  win.addEventListener('error', (e) => {
    // A resource that failed to load (img/script) fires 'error' with no `error` object.
    const target = e.target as { tagName?: string; src?: string; href?: string } | null
    if (!e.error && target && target !== (win as unknown) && target.tagName)
      console.error(`[uncaught] ${target.tagName} failed to load`, target.src || target.href || target)
    else logError('uncaught', e.error ?? e.message, `${e.filename}:${e.lineno}:${e.colno}`)
  }, true)
  win.addEventListener('unhandledrejection', (e) => logError('unhandled rejection', e.reason))
}

/** Vue's errors (render, watchers, lifecycle hooks, event handlers): printed, with the component. */
export function installVueErrorConsole(app: App): void {
  app.config.errorHandler = (err, instance, info) => {
    const name = instance?.$options?.name || instance?.$options?.__name || 'anonymous component'
    logError(`vue ${name}: ${info}`, err)
  }
}
