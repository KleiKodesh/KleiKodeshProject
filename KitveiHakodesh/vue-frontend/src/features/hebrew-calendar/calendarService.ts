// The calendar library (kleikodesh_calendar.dll, calendar-rs/core) through the service: every
// method is the op `calendar.<method>`, MessagePack in and out, passed through as is
// (KitveiHakodeshService/Calendar/CalendarLibrary.Rpc). It is the same code the native calendar
// uses, so the widget can drop @hebcal, kleikodesh-zmanim.js and the zmanim/ data by calling these
// instead. Not used yet. Field names are the Rust side's (calendar-rs/types/src/lib.rs, core/src/api.rs).
import { serviceCall } from '@/webview-host/serviceClient'

/** [year, month 1-12, day]. */
export type Ymd = [number, number, number]

/** The zmanim choices; omitted fields take the library's defaults (Jerusalem, default community, its lines). */
export interface CalendarSettings { placeId?: number | null; community?: string; shown?: string[] | null }

export interface CalendarCell { date: Ymd; hebrew: string; holidays: string[]; parasha: string | null; in_month: boolean }
export interface CalendarExtra { text: string; sign: string; strong: boolean }
export interface CalendarWeekRow {
  date: Ymd; day_name: string; hebrew: string; parasha: string | null; holidays: string[]; chanukah: string | null; extras: CalendarExtra[]
}
export interface CalendarZman { name: string; label: string; time: string; sign: string; missing: boolean; next: boolean; passed: boolean }
export interface CalendarSpecial { label: string; time: string; sign: string }
export interface CalendarDay {
  title: string; place_path: string; zmanim: CalendarZman[]; tomorrow: boolean; primary: string[]; specials: CalendarSpecial[]
}
export interface CalendarLearningLine { key: string; label: string; review: number; location: string; date: Ymd; link: string }
export interface Named<K> { key: K; name: string }
export interface PlacePicker { place_country: string; countries: Named<string>[]; cities: Named<number>[]; city: number; places: Named<number>[] }
export interface OpinionGroup { label: string; lines: Array<{ name: string; label: string; shown: boolean }> }

const call = <T>(method: string, args: object = {}, signal?: AbortSignal) => serviceCall<T>(`calendar.${method}`, args, signal)

export const calendarService = {
  /** The month grid (6 weeks) of a Gregorian month; `place` decides Israel / diaspora holidays. */
  month: (year: number, month: number, place?: number) => call<CalendarCell[]>('month', { year, month, place }),
  /** Seven week rows from `start`: candle lighting, havdalah, fasts, omer, molad. */
  week: (start: Ymd, settings: CalendarSettings) => call<CalendarWeekRow[]>('week', { start, settings }),
  /** A day's zmanim; `now` (ms since 1970) marks passed / next and switches to tomorrow after the last zman. */
  day: (date: Ymd, settings: CalendarSettings, now?: number) => call<CalendarDay>('day', { date, settings, now }),
  /** The daily-learning lines of a date, with the four reviews when asked. */
  learning: (date: Ymd, reviews = false) => call<CalendarLearningLine[]>('learning', { date, reviews }),
  /** Header labels: a month (year + month) or a range (from + to). */
  monthLabels: (year: number, month: number) => call<{ hebrew: string; greg: string }>('labels', { year, month }),
  rangeLabels: (from: Ymd, to: Ymd) => call<{ hebrew: string; greg: string }>('labels', { from, to }),
  /** [day, month, year] of the Hebrew date. */
  hebrewParts: (date: Ymd) => call<[number, number, number]>('hebrew_parts', { date }),
  fromHebrew: (day: number, month: number, year: number) => call<Ymd>('from_hebrew', { day, month, year }),
  /** The Hebrew year's months: [month number, name]. */
  hebrewMonths: (year: number) => call<Array<[number, string]>>('hebrew_months', { year }),
  yearLabel: (year: number) => call<string>('year_label', { year }),
  placePicker: (place?: number, country = '') => call<PlacePicker>('place_picker', { place, country }),
  searchPlaces: (text: string, limit?: number) => call<Named<number>[]>('search_places', { text, limit }),
  communities: () => call<{ default: string; list: Named<string>[] }>('communities'),
  opinions: (settings: CalendarSettings) => call<OpinionGroup[]>('opinions', { settings }),
  /** The settings' shown lines with one zman turned on or off. */
  toggleOpinion: (settings: CalendarSettings, name: string) => call<string[]>('toggle_opinion', { settings, name }),
  disclaimer: () => call<string>('disclaimer'),
}
