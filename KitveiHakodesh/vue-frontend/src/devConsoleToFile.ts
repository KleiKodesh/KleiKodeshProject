/**
 * Dev only: every console line of the page is also posted to the dev server, which appends it to
 * logs/page-console.log (vite.config.ts devConsoleToFilePlugin), so a test the user drives can be read from disk.
 * Lines are batched (one post per 200 ms); objects are written as JSON. Errors and warnings are written whole, other
 * lines up to MAX_LINE characters (a call's arguments can be hundreds of thousands).
 */
const MAX_LINE = 2000
const LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const

/** Binary data as its size: a page picture written out as numbers was 17 MB of text and held the page up for 2 s. */
const withoutBytes = (_key: string, value: unknown) =>
  value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? `${value.byteLength} bytes` : value

function format(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack ?? ''}`
  if (value instanceof Element) return `<${value.tagName.toLowerCase()} class="${value.className}">`
  try { return JSON.stringify(value, withoutBytes) } catch { return String(value) }
}

export function forwardConsoleToFile(): void {
  let queue: string[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    timer = null
    if (!queue.length) return
    const body = queue.join('\n')
    queue = []
    fetch('/__dev-console', { method: 'POST', body }).catch(() => { /* the dev server is gone: nothing to tell */ })
  }
  for (const level of LEVELS) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      original(...args)
      const line = `${new Date().toISOString().slice(11, 23)} ${level.toUpperCase()} ${args.map(format).join(' ')}`
      const whole = level === 'error' || level === 'warn' || line.length <= MAX_LINE
      queue.push(whole ? line : `${line.slice(0, MAX_LINE)}... [${line.length} characters]`)
      timer ??= setTimeout(flush, 200)
    }
  }
  window.addEventListener('error', (event) => console.error('[uncaught]', event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => console.error('[unhandled rejection]', event.reason))
  console.log(`[dev console] page loaded ${location.href}`)
}
