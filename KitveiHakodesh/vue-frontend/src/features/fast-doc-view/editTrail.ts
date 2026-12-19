/**
 * The notebook editor's edit trail (keys, edits sent, redraws) for the live test's log: on only in a build made with
 * VITE_KH_EDIT_TRAIL=1 (notebook-live.yml), so no other build (the release, the speed audit) logs typed text or pays for it.
 */
export const EDIT_TRAIL_ON = import.meta.env.VITE_KH_EDIT_TRAIL === '1'

/** Logs one trail line; `data` is only built when the trail is on. */
export function editTrail(label: string, data: () => unknown): void {
  if (EDIT_TRAIL_ON) console.debug(`[edit-trail] ${label}`, JSON.stringify(data()))
}

/**
 * Logs how long a stage took since `start` (a performance.now()), as a trail line the live test's log keeps, and leaves a
 * performance measure of it, so the rig can tell what ran in a long frame. Only in a trail build.
 */
export function editTiming(stage: string, start: number): void {
  if (!EDIT_TRAIL_ON) return
  const end = performance.now()
  console.debug(`[edit-timing] page ${stage}: ${(end - start).toFixed(1)}ms`)
  performance.measure(`edit-timing ${stage}`, { start, end })
}
