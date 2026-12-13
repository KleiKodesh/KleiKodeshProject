/**
 * The notebook editor's edit trail (keys, edits sent, redraws) for the live test's log: on only in a build made with
 * VITE_KH_EDIT_TRAIL=1 (notebook-live.yml), so no other build (the release, the speed audit) logs typed text or pays for it.
 */
export const EDIT_TRAIL_ON = import.meta.env.VITE_KH_EDIT_TRAIL === '1'

/** Logs one trail line; `data` is only built when the trail is on. */
export function editTrail(label: string, data: () => unknown): void {
  if (EDIT_TRAIL_ON) console.debug(`[edit-trail] ${label}`, JSON.stringify(data()))
}
