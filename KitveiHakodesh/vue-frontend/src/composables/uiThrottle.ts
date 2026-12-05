/** Quiet time before a list on screen is replaced while answers keep arriving (the home dropdown's value). */
export const UI_UPDATE_MS = 120

/**
 * The UI side of instant search: every keystroke searches at once, but the list on screen changes
 * only when answers stop arriving. The first answer after a pause shows at once (leading); while the
 * user types fast, each newer answer replaces the waiting one and the newest shows UI_UPDATE_MS
 * after the last (trailing), so the list does not flicker between states.
 */
export function uiThrottle<T>(apply: (value: T) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastPushAt = -Infinity
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  return {
    push(value: T) {
      const now = performance.now()
      const idle = now - lastPushAt >= UI_UPDATE_MS
      lastPushAt = now
      cancel()
      if (idle) { apply(value); return }
      timer = setTimeout(() => { timer = undefined; apply(value) }, UI_UPDATE_MS)
    },
    /** Drops the waiting answer (a newer state was set another way, or the owner is gone). */
    cancel,
    immediate(value: T) {
      cancel()
      lastPushAt = performance.now()
      apply(value)
    },
  }
}
