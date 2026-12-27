/**
 * One save of a file at a time: a save asked for while one runs joins it, and writes again what was changed since (VS Code: textFileEditorModel.ts doSave: a running save of the
 * same version is returned, of an older one the new save is queued). A failed one is not tried again by those who joined it. True: the file holds everything.
 */
export function oneSaveAtATime(isDirty: () => boolean, save: () => Promise<boolean>): () => Promise<boolean> {
  let running: Promise<boolean> | null = null
  return async () => {
    while (running) {
      if (!(await running)) return false
      if (!isDirty()) return true
    }
    const mine: Promise<boolean> = save().finally(() => { if (running === mine) running = null })
    running = mine
    return mine
  }
}
