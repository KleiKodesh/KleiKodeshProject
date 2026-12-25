import type { ZmanName } from 'kleikodesh-zmanim'
import type { DailyLearning } from './hebrewCalendarLearning'
import type { DayEventTime } from './timeSlots'
import type { DayTimedZmanim } from './zmanimPlaces'

/** Every library zman, printed HH:MM; null where the sun never reaches it that day. */
export type CalendarZmanim = Record<ZmanName, string | null>

/** i18n key of a zman's label (both locales; zmanLabels.test.ts checks every library name). */
export const zmanLabelKey = (name: ZmanName): string => `hebrewCalendar.zmanim.${name}`

/** Zmanim seen from the place's height; null (and hidden) where the place is not above sea level. */
export const ELEVATED_ZMANIM: ReadonlySet<string> = new Set(['sunriseElevated', 'sunsetElevated'])

/** Lines hidden (not shown as "not reached") when null: the elevated ones, and the terrain ones for a place without terrain data. */
export const OPTIONAL_ZMANIM: ReadonlySet<string> = new Set([...ELEVATED_ZMANIM, 'sunriseTerrain', 'sunsetTerrain'])

export interface CalendarDay {
  date: Date
  dayOfWeek: number // 0=Sun … 6=Sat
  gregDay: number
  hebGem: string // e.g. "כה"
  hebDayName: string // e.g. "שבת"
  isToday: boolean
  isShabbat: boolean
  isFriday: boolean
  // events
  holidays: string[]
  parasha: string | null
  omer: string | null
  chanukahCandles: string | null
  shabbatMevarchim: string | null
  molad: string | null
  yomKippurKatan: string | null
  // learning
  learning: DailyLearning
  // zmanim
  zmanim: DayTimedZmanim
  /** Candles are lit before sunset this day (Friday, the eve of Yom Tov). */
  hasCandles: boolean
  /** Candle lighting, end of Shabbat, fast start / end, erev Pesach, kiddush levana; shown at their own time. */
  events: DayEventTime[]
}

export interface CalendarWeek {
  hebrewLabel: string
  gregLabel: string
  days: CalendarDay[]
}
