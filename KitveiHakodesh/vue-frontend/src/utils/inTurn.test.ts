import { describe, expect, it } from 'vitest'
import { inTurns } from './inTurn'

describe('inTurns', () => {
  it('runs one at a time, in the order asked for, on after one that failed; busy till the last is over', async () => {
    const { inTurn, busy } = inTurns(), told: string[] = []
    let end = () => {}
    const first = inTurn(() => { told.push('first'); return new Promise<void>((done) => { end = done }) })
    const second = inTurn(async () => { told.push('second'); throw new Error('no') })
    const third = inTurn(async () => { told.push('third'); return 3 })
    await Promise.resolve()
    expect([told, busy.value]).toEqual([['first'], true])
    end()
    await first
    await expect(second).rejects.toThrow('no')
    expect(await third).toBe(3)
    await Promise.resolve()
    expect([told, busy.value]).toEqual([['first', 'second', 'third'], false])
  })
})
