import { describe, expect, it } from 'vitest'
import type { ZmanName } from 'kleikodesh-zmanim'
import { HDate } from '@hebcal/hdate'
import { FAST_EDGE_ROUNDING, fastEdges, fastLine, fastSign, fastTime, moreFastEnds } from './fastTimes'
import type { DayTimedZmanim } from './zmanimPlaces'

const TZ = 'Asia/Jerusalem'
/** A zman at hh:mm:30 Israel summer time (UTC+3), so up/down rounding differ by a minute. */
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return { time: new Date(Date.UTC(2026, 6, 1, h! - 3, m!, 30)), printed: '', sign: null }
}
const zmanim = {
  alot90: at('04:01'), alot72z: at('04:20'), sunset: at('19:47'), tzeit18Sun: at('20:23'), tzeit13p5z: at('20:01'), alot: at('04:11'), tzeit645: at('20:12'), tzeit7083: at('20:15'), tzeit: at('20:25'), tzeit45: at('20:32'), tzeitRt72: at('20:59'), tzeitRt72Zmanis: at('21:11'),
} as unknown as DayTimedZmanim
const mizrach = { alot: 'alot72z', tzeit: 'tzeit13p5z', tzeitShabbat: 'tzeitRt72Zmanis' } as Partial<Record<'alot' | 'tzeit' | 'tzeitShabbat', ZmanName>>

describe('fastEdges', () => {
  const on = (y: number, m: number, d: number) => fastEdges(new HDate(new Date(y, m - 1, d)))
  it('a minor fast starts and ends, on a Friday too', () => {
    expect(on(2026, 12, 20)).toEqual(['minorStart', 'end'])
    expect(on(2025, 1, 10)).toEqual(['minorStart', 'end'])
  })
  it("Tisha B'Av and Yom Kippur start the evening before; Yom Kippur's end is not a fast's end", () => {
    expect([on(2026, 7, 22), on(2026, 7, 23)]).toEqual([['majorStart'], ['end']])
    // 9 Av on Shabbat, kept on Sunday.
    expect([on(2025, 8, 2), on(2025, 8, 3)]).toEqual([['majorStart'], ['end']])
    expect([on(2026, 9, 20), on(2026, 9, 21)]).toEqual([['majorStart'], []])
  })
  it('eve of Pesach: a start only; Yom Kippur Katan and a plain day: none', () => {
    expect(on(2026, 4, 1)).toEqual(['minorStart'])
    expect(on(2026, 12, 21)).toEqual([])
  })
})

describe('fast times follow the preset lines', () => {
  it('minor fast: preset alot (rounded down, it ends the night) to three medium stars (rounded up), not the 13.5 minute nightfall', () => {
    expect(fastTime('minorStart', zmanim, mizrach, TZ)).toBe('04:20')
    expect(fastTime('end', zmanim, mizrach, TZ)).toBe('20:13')
  })
  it('preset without alot/tzeit lines uses the default list', () => {
    expect(fastTime('minorStart', zmanim, {}, TZ)).toBe('04:01')
    expect(fastTime('end', zmanim, {}, TZ)).toBe('20:13')
    expect(fastLine('end', { tzeit: 'tzeit7083' })).toBe('tzeit7083')
  })
  it('Tisha B\'Av / Yom Kippur start at sunset, rounded down', () => {
    expect(fastLine('majorStart', {})).toBe('sunset')
    expect(fastLine('majorStart', { sunset: 'sunsetBaalHatanya' })).toBe('sunset')
    expect(fastTime('majorStart', zmanim, {}, TZ)).toBe('19:47')
  })
  it('starts round down, the end rounds up', () => expect(FAST_EDGE_ROUNDING).toEqual({ minorStart: 'down', majorStart: 'down', end: 'up' }))
  it('further ends: three small stars, and as main lines the Chazon Ish and Rabbeinu Tam (rounded up)', () => {
    expect(moreFastEnds(zmanim, {}, TZ)).toEqual([
      { name: 'tzeit', time: '20:26', sign: 'later', main: false },
      { name: 'tzeit45', time: '20:33', sign: 'later', main: true },
      { name: 'tzeitRt72', time: '21:00', sign: 'later', main: true },
    ])
    expect(moreFastEnds(zmanim, mizrach, TZ).map((m) => m.name)).toEqual(['tzeit', 'tzeit45', 'tzeitRt72Zmanis'])
  })
  it('a line the preset already ends by is not repeated', () => {
    expect(moreFastEnds(zmanim, { tzeit: 'tzeit' }, TZ).map((m) => m.name)).toEqual(['tzeit45', 'tzeitRt72'])
  })
  it('sign: a start rounded down shows earlier, the end rounded up shows later', () => {
    expect(fastSign('minorStart', zmanim, {}, )).toBe('earlier')
    expect(fastSign('end', zmanim, {})).toBe('later')
    expect(fastSign('end', zmanim, null)).toBeNull()
  })
  it('no time until the preset is loaded', () => expect(fastTime('end', zmanim, null, TZ)).toBeNull())
})
