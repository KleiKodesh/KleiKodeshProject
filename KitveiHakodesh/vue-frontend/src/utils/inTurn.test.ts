import { describe, expect, it } from 'vitest'
import { GivenUp, inTurns } from './inTurn'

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
  it('given up: what waits is dropped, what runs is told, and what comes after waits for neither', async () => {
    const { inTurn, giveUp, busy } = inTurns(), told: string[] = []
    let end = () => {}
    const running = inTurn(async (isGivenUp) => { await new Promise<void>((done) => { end = done }); told.push(`given up: ${isGivenUp()}`); throw new Error('its own') })
    const waiting = inTurn(async () => { told.push('waiting') })
    await Promise.resolve()
    giveUp()
    expect(await inTurn(async (isGivenUp) => isGivenUp())).toBe(false)
    end()
    await expect(running).rejects.toBeInstanceOf(GivenUp)
    await expect(waiting).rejects.toBeInstanceOf(GivenUp)
    await Promise.resolve()
    expect([told, busy.value]).toEqual([['given up: true'], false])
  })
})
