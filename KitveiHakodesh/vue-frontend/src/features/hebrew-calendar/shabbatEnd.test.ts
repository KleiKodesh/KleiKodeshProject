import { HDate } from '@hebcal/hdate'
import { describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en/hebrewCalendar.json'
import he from '@/i18n/locales/he/hebrewCalendar.json'
import type { DayTimedZmanim } from './zmanimPlaces'
import { holyDayEdges, notBeforeFirst, shabbatEndLines } from './shabbatEnd'

const edges = (y: number, m: number, d: number, il = true) => {
  const { candles, ends } = holyDayEdges(new HDate(new Date(y, m - 1, d)), il)
  return [candles, ends]
}

describe('holyDayEdges', () => {
  it('Friday, Shabbat, a weekday', () => {
    expect(edges(2026, 12, 25)).toEqual(['beforeSunset', false])
    expect(edges(2026, 12, 26)).toEqual([null, true])
    expect(edges(2026, 12, 27)).toEqual([null, false])
  })
  it('Rosh Hashana on Shabbat: never candles before sunset on the day itself', () => {
    expect(edges(2026, 9, 11)).toEqual(['beforeSunset', false])
    expect(edges(2026, 9, 12)).toEqual(['afterNightfall', true])
    expect(edges(2026, 9, 13)).toEqual([null, true])
  })
  it('first day of Pesach 5787: ends in Israel, a second night abroad', () => {
    expect(edges(2027, 4, 21)).toEqual(['beforeSunset', false])
    expect(edges(2027, 4, 22)).toEqual([null, true])
    expect(edges(2027, 4, 22, false)).toEqual(['afterNightfall', false])
  })
  it('Shavuot on Friday runs into Shabbat', () => expect(edges(2027, 6, 11)).toEqual(['beforeSunset', false]))
  it('erev Shavuot on Shabbat', () => expect(edges(2029, 5, 19)).toEqual(['afterNightfall', true]))
  it('Yom Kippur', () => {
    expect(edges(2026, 9, 20)).toEqual(['beforeSunset', false])
    expect(edges(2026, 9, 21)).toEqual([null, true])
  })
})

describe('shabbatEndLines', () => {
  it('a preset without a Shabbat line: three small stars, never the weekday nightfall', () => {
    expect(shabbatEndLines({ tzeit: 'tzeit18Sun' })).toEqual(['tzeit', 'tzeit45', 'tzeitRt72'])
  })
  it('the Rabbeinu Tam line of the preset itself replaces the 72 minutes', () => {
    expect(shabbatEndLines({ tzeitShabbat: 'tzeitRt96' })).toEqual(['tzeit', 'tzeit45', 'tzeitRt96'])
  })
  it('another line of the preset is the regular custom', () => {
    expect(shabbatEndLines({ tzeitShabbat: 'tzeit50' })).toEqual(['tzeit50', 'tzeit45', 'tzeitRt72'])
  })
  it('a custom that falls before the regular one is not shown', () => {
    const at = (m: number) => ({ time: new Date(2026, 5, 1, 21, m), printed: '', sign: null })
    const z = { tzeit: at(50), tzeit45: at(20), tzeitRt72: at(50) } as DayTimedZmanim
    expect(notBeforeFirst(['tzeit', 'tzeit45', 'tzeitRt72'], z)).toEqual(['tzeit', 'tzeitRt72'])
    expect(notBeforeFirst(['tzeit', 'tzeit45', 'tzeitRt72'], { ...z, tzeit: null, tzeitRt72: null })).toEqual(['tzeit', 'tzeit45'])
  })
  it('every line beside the regular custom has a label', () => {
    for (const file of [en, he]) expect(Object.keys(file.shabbatEnd)).toEqual(expect.arrayContaining(['tzeit', 'tzeit45', 'tzeitRt72', 'tzeitRt72Zmanis', 'tzeitRt96']))
  })
})
