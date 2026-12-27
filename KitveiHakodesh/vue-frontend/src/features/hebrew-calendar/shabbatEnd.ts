// When Shabbat / Yom Tov ends and when candles are lit. The days come from one rule (is the day holy, is the
// night after it holy), not from hebcal's candle events, which mark a second night like the eve of Yom Tov.
// The end is never the weekday nightfall: Shabbat waits for three small stars (Shulchan Aruch OC 293:2, Biur
// Halacha there), the library's 8.5 deg line, about 40 minutes after sunset in Eretz Yisrael.
import { HDate } from '@hebcal/hdate'
import { HebrewCalendar } from '@hebcal/core/dist/esm/hebcal'
import { flags } from '@hebcal/core/dist/esm/event'
import type { ZmanGroup, ZmanName } from 'kleikodesh-zmanim'
import type { DayTimedZmanim } from './zmanimPlaces'

type PrimaryGroups = Partial<Record<ZmanGroup, ZmanName>>

/** Shabbat or Yom Tov (Yom Kippur too). */
export function isHoly(hd: HDate, il: boolean): boolean {
  return hd.getDay() === 6 || (HebrewCalendar.getHolidaysOnDate(hd, il) ?? []).some((e) => (e.getFlags() & flags.CHAG) !== 0)
}

/** Candles: before sunset, only after nightfall (the day itself is holy), or none; and whether the day's holiness ends. */
export function holyDayEdges(hd: HDate, il: boolean): { candles: 'beforeSunset' | 'afterNightfall' | null, ends: boolean } {
  const today = isHoly(hd, il)
  const tonight = isHoly(hd.next(), il)
  const day = hd.getDay()
  return {
    // Friday is always before sunset, a Yom Tov Friday too.
    candles: !tonight ? null : today && day !== 5 ? 'afterNightfall' : 'beforeSunset',
    // Shabbat ends even when Yom Tov follows it.
    ends: today && (!tonight || day === 6),
  }
}

/** Three small stars, the sun 8.5 deg below the horizon. */
export const SHABBAT_END: ZmanName = 'tzeit'

/** The Chazon Ish's 45 minutes, kept by many: shown in every preset. */
const CHAZON_ISH: ZmanName = 'tzeit45'

/** Rabbeinu Tam's line: the preset's own (72 seasonal, 96 minutes), else 72 minutes. */
export const rabbeinuTamLine = (primary: PrimaryGroups): ZmanName =>
  primary.tzeitShabbat?.startsWith('tzeitRt') ? primary.tzeitShabbat : 'tzeitRt72'

/** The customs shown in every preset, at the end of Shabbat and of a fast alike, beside the community's regular one. */
export const alwaysShownEnds = (primary: PrimaryGroups): ZmanName[] => [CHAZON_ISH, rabbeinuTamLine(primary)]

/** i18n key of an opinion's label (both locales). */
export const shabbatEndLabelKey = (name: ZmanName): string => `hebrewCalendar.shabbatEnd.${name}`

/** The regular custom first (three small stars, or the preset's own line when it is not Rabbeinu Tam), then the Chazon Ish and Rabbeinu Tam. */
export function shabbatEndLines(primary: PrimaryGroups): ZmanName[] {
  const own = primary.tzeitShabbat
  return [own && !own.startsWith('tzeitRt') ? own : SHABBAT_END, ...alwaysShownEnds(primary)]
}

/**
 * The first line, and of the rest those not before it: far north, and by Rav Moshe's 50 minutes, a custom counted in
 * minutes comes before the regular one, and a time earlier than the community's own must not be shown as an end.
 */
export function notBeforeFirst(lines: readonly ZmanName[], zmanim: DayTimedZmanim): ZmanName[] {
  const first = zmanim[lines[0]!]
  return lines.filter((n, i) => {
    const z = zmanim[n]
    return i === 0 || (z && (!first || z.time >= first.time))
  })
}
