import { shallowRef, type ShallowRef } from 'vue'

/** What waited, or ran, for a thing that was given up (`giveUp`): nothing is told of it. */
export class GivenUp extends Error {}

/**
 * Work on one thing, one after the other, in the order asked for, a failed one too (VS Code: async.ts TaskSequentializer, textFileEditorModel.ts doSave, "never ever
 * must 2 saves execute at the same time"). `busy`: something runs or waits. What runs in its turn must not wait for another turn.
 * `giveUp`: what waits is dropped, what comes from now on waits for nothing before it, and what runs is told by `isGivenUp` (its first argument): it ends as GivenUp.
 */
export function inTurns(): { inTurn: <T>(work: (isGivenUp: () => boolean) => Promise<T>) => Promise<T>; giveUp: () => void; busy: Readonly<ShallowRef<boolean>> } {
  const busy = shallowRef(false)
  let last: Promise<unknown> = Promise.resolve(), count = 0, round = 0
  function inTurn<T>(work: (isGivenUp: () => boolean) => Promise<T>): Promise<T> {
    const mine = round, isGivenUp = () => mine !== round
    count++
    busy.value = true
    const run = async () => {
      if (isGivenUp()) throw new GivenUp()
      try {
        return await work(isGivenUp)
      } catch (error) {
        throw isGivenUp() ? new GivenUp() : error
      }
    }
    const done = last.then(run)
    const over = () => { if (--count === 0) busy.value = false }
    last = done.then(over, over)
    return done
  }
  function giveUp() {
    round++
    last = Promise.resolve()
  }
  return { inTurn, giveUp, busy }
}
