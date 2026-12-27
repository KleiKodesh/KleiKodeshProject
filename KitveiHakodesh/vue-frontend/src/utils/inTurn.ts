import { shallowRef, type ShallowRef } from 'vue'

/**
 * Work on one thing, one after the other, in the order asked for, a failed one too (VS Code: async.ts TaskSequentializer, textFileEditorModel.ts doSave, "never ever
 * must 2 saves execute at the same time"). `busy`: something runs or waits. What runs in its turn must not wait for another turn.
 */
export function inTurns(): { inTurn: <T>(work: () => Promise<T>) => Promise<T>; busy: Readonly<ShallowRef<boolean>> } {
  const busy = shallowRef(false)
  let last: Promise<unknown> = Promise.resolve(), count = 0
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    count++
    busy.value = true
    const mine = last.then(work)
    const over = () => { if (--count === 0) busy.value = false }
    last = mine.then(over, over)
    return mine
  }
  return { inTurn, busy }
}
