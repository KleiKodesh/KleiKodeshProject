// A day's special times (candle lighting, end of Shabbat / Yom Tov, a fast, erev Pesach, kiddush levana) and the
// zmanim list they stand in: one source for the weekly view, the zmanim widget and the home popup.
// Pulls in hebcal: the home page loads it with a dynamic import.
import { HDate, months } from '@hebcal/hdate'
import { ZMAN_NAMES, type ZmanGroup, type ZmanName } from 'kleikodesh-zmanim'
import { t } from '@/i18n'
import { OPTIONAL_ZMANIM } from './calendarTypes'
import { fastEdges, fastLine, fastSign, fastTime, moreFastEnds } from './fastTimes'
import { alwaysShownEnds, holyDayEdges, notBeforeFirst, SHABBAT_END, shabbatEndLabelKey, shabbatEndLines } from './shabbatEnd'
import { specialDayRows, specialZmanLabelKey } from './specialDayZmanim'
import { inTimeSlots, type DayEventTime } from './timeSlots'
import { isCandleLine } from './zmanimShown'
import type { DayTimedZmanim, Place } from './zmanimPlaces'

type PrimaryGroups = Partial<Record<ZmanGroup, ZmanName>>

/** The library lines `dayEvents` reads on this day, for a caller that computes only the lines it needs. */
export function dayEventLines(date: Date, il: boolean, primary: PrimaryGroups): ZmanName[] {
  const hd = new HDate(date)
  const edges = holyDayEdges(hd, il)
  const names: ZmanName[] = []
  for (const edge of fastEdges(hd)) {
    names.push(fastLine(edge, primary))
    if (edge === 'end') names.push(SHABBAT_END, ...alwaysShownEnds(primary))
  }
  if (edges.ends || edges.candles === 'afterNightfall') names.push(...shabbatEndLines(primary))
  if (edges.candles === 'beforeSunset' && primary.candles) names.push(primary.candles)
  return names
}

/** The day's special times, and whether candles are lit before sunset. `primary` null = the preset is not loaded yet. */
export function dayEvents(
  place: Place | null, date: Date, il: boolean, timed: DayTimedZmanim, primary: PrimaryGroups | null,
): { events: DayEventTime[], hasCandles: boolean } {
  const hd = new HDate(date)
  const tzid = place?.tzid ?? 'Asia/Jerusalem'
  const edges = holyDayEdges(hd, il)
  const events: DayEventTime[] = []
  const addLine = (key: string, label: string, name: ZmanName, more: Partial<DayEventTime> = {}) => {
    const z = timed[name]
    events.push({ key, label, time: z?.printed ?? null, sign: z?.sign ?? null, ms: z?.time.getTime() ?? null, ...more })
  }

  if (primary) {
    for (const edge of fastEdges(hd)) {
      const time = fastTime(edge, timed, primary, tzid)
      const label = t(edge === 'end' ? 'hebrewCalendar.day.fastEnds' : 'hebrewCalendar.day.fastBegins')
      // A fast edge is rounded for its own use, not as its line is.
      if (time) addLine(`fast-${edge}`, label, fastLine(edge, primary), { time, sign: fastSign(edge, timed, primary), main: true })
      if (edge !== 'end') continue
      for (const m of moreFastEnds(timed, primary, tzid)) {
        addLine(`fast-end-${m.name}`, `${label} – ${t(shabbatEndLabelKey(m.name))}`, m.name, { time: m.time, sign: m.sign, main: m.main })
      }
    }

    const ends = notBeforeFirst(shabbatEndLines(primary), timed)
    if (edges.ends) {
      const yomKippur = hd.getMonth() === months.TISHREI && hd.getDate() === 10
      const label = t(yomKippur ? 'hebrewCalendar.day.yomKippurEnds' : hd.getDay() === 6 ? 'hebrewCalendar.day.havdalah' : 'hebrewCalendar.day.yomTovEnds')
      ends.forEach((name, i) => addLine(`end-${name}`, i === 0 ? label : `${label} – ${t(shabbatEndLabelKey(name))}`, name, { main: true }))
    }
    if (edges.candles === 'beforeSunset' && primary.candles) {
      addLine('candles', t('hebrewCalendar.day.candleLighting'), primary.candles, { zman: primary.candles, main: true })
    } else if (edges.candles === 'afterNightfall') {
      addLine('candles', t('hebrewCalendar.day.candleLightingAfterNightfall'), ends[0]!, { main: true })
    }
  }

  if (place) {
    for (const r of specialDayRows(place, date)) {
      events.push({ key: r.key, label: t(specialZmanLabelKey(r.key)), time: r.value, sign: r.sign, ms: r.ms })
    }
  }
  return { events, hasCandles: edges.candles === 'beforeSunset' }
}

/** A line of a day's zmanim list: a regular zman, or one of the day's special times. */
export interface DayListLine extends DayEventTime { special: boolean }

/** The shown zmanim in the library's order (chronological by opinion group, each variant beside its siblings), the day's special times among them. */
export function dayListLines(
  shown: ReadonlySet<string>, zmanim: DayTimedZmanim, { events, hasCandles }: { events: readonly DayEventTime[], hasCandles: boolean },
  label: (name: ZmanName) => string,
): DayListLine[] {
  const lines = ZMAN_NAMES.filter((name) => shown.has(name)
    && !(OPTIONAL_ZMANIM.has(name) && zmanim[name] == null)
    // Candle lighting only on days that have it (Friday, eve of Yom Tov), and once: as the special time.
    && !(isCandleLine(name) && (!hasCandles || events.some((e) => e.zman === name))))
    .map((name): DayListLine => {
      const z = zmanim[name]
      return { key: name, label: label(name), time: z?.printed ?? null, sign: z?.sign ?? null, ms: z?.time.getTime() ?? null, zman: name, special: false }
    })
  return inTimeSlots(lines, events.map((e): DayListLine => ({ ...e, special: true })))
}
