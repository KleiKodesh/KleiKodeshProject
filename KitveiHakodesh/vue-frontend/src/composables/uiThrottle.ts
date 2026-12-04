/** The list on screen redraws at most this often while answers keep arriving (same as the home dropdown). */
export const UI_UPDATE_MS = 120

/** Runs `apply` at once the first time, then at most once per UI_UPDATE_MS with the newest pushed value. */
export function uiThrottle<T>(apply: (value: T) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let latest: { value: T } | null = null
  let lastAt = 0
  const now = (value: T) => { lastAt = performance.now(); apply(value) }
  return {
    push(value: T) {
      const wait = UI_UPDATE_MS - (performance.now() - lastAt)
      if (wait <= 0 && timer === undefined) { now(value); return }
      latest = { value }
      timer ??= setTimeout(() => { timer = undefined; const l = latest; latest = null; if (l) now(l.value) }, Math.max(0, wait))
    },
    immediate(value: T) {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      latest = null
      now(value)
    },
  }
}
