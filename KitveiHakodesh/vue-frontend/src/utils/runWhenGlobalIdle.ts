/**
 * Runs `callback` when the page has nothing to do; without requestIdleCallback after the tasks waiting now.
 * `timeout` (ms): run by then even when the page is never idle. As VS Code: base/common/async.ts runWhenGlobalIdle.
 */
export function runWhenGlobalIdle(callback: () => void, timeout?: number): void {
  if (typeof globalThis.requestIdleCallback === 'function') globalThis.requestIdleCallback(() => callback(), timeout === undefined ? undefined : { timeout })
  else setTimeout(callback, 0)
}
