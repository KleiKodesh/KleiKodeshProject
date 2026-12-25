// Fast start / end times. hebcal only says WHICH days are fasts; the times come from our library,
// on the chosen preset's lines: a minor fast runs from alot to tzeit; Tisha B'Av and Yom Kippur start
// at the visible sunset the evening before, whatever the preset's own sunset line (Yom Kippur ends with havdalah, shown on its own row).
// Each edge is printed with its own rounding, the stringent side for its use: a start is the end of the
// eating time (alot as the end of the night, or sunset), so it rounds DOWN (earlier) even though the alot
// line of the day rounds up; the end is a nightfall, so it rounds UP (later).
import { months, type HDate } from '@hebcal/hdate'
import { HebrewCalendar } from '@hebcal/core/dist/esm/hebcal'
import { flags } from '@hebcal/core/dist/esm/event'
import { formatTime, type Rounding, type ZmanGroup, type ZmanName } from 'kleikodesh-zmanim'
import type { DayTimedZmanim } from './zmanimPlaces'
import { alwaysShownEnds, notBeforeFirst, SHABBAT_END } from './shabbatEnd'
import { roundSign, type RoundSign } from './zmanRounding'

type PrimaryGroups = Partial<Record<ZmanGroup, ZmanName>>

/**
 * The lines used when the preset names none. The end of a fast waits for three medium stars (Mishnah Berurah 562:3),
 * R. Tucazinsky's 6.45 deg line, not for the weekday nightfall by minutes.
 */
export const DEFAULT_FAST_LINES = { alot: 'alot90', sunset: 'sunset', tzeit: 'tzeit645' } as const satisfies Record<string, ZmanName>

/** The further lines of a fast's end: three small stars (8.5 deg), and the Chazon Ish and Rabbeinu Tam, whose
 *  followers keep them here as at the end of Shabbat (main). The start's other opinions are the fast day's own
 *  special lines (specialDayZmanim.ts). */
export function moreFastEnds(zmanim: DayTimedZmanim, primary: PrimaryGroups, tzid: string): { name: ZmanName, time: string, sign: RoundSign, main: boolean }[] {
  const always = alwaysShownEnds(primary)
  const own = fastLine('end', primary)
  return notBeforeFirst([own, SHABBAT_END, ...always], zmanim).slice(1).flatMap((name) => {
    const time = printEdge('end', zmanim, name, tzid)
    return name === own || !time ? [] : [{ name, time, sign: edgeSign('end', zmanim, name), main: always.includes(name) }]
  })
}

/** Weekday nightfalls of 3/4 mil: before the medium stars are seen, so a fast does not end by them. */
const BY_MINUTES: ReadonlySet<ZmanName> = new Set(['tzeit13p5z', 'tzeit18Sun'])

export type FastEdge = 'minorStart' | 'majorStart' | 'end'

/**
 * The fast edges of a day, by its date alone: hebcal's timed events leave out the end of a Friday fast, and the
 * start where the sun does not reach hebcal's own dawn. Yom Kippur's end is the end of its holiness (shabbatEnd.ts).
 */
export function fastEdges(hd: HDate): FastEdge[] {
  const has = (day: HDate, flag: number) => (HebrewCalendar.getHolidaysOnDate(day) ?? [])
    .some((e) => e.getFlags() & flag && !(e.getFlags() & flags.YOM_KIPPUR_KATAN) && !e.getDesc().startsWith('Erev'))
  const edges: FastEdge[] = []
  if (has(hd, flags.MINOR_FAST)) {
    edges.push('minorStart')
    // The firstborn's fast on the eve of Pesach ends with the seder.
    if (!(hd.getMonth() === months.NISAN && hd.getDate() === 14)) edges.push('end')
  }
  if (has(hd, flags.MAJOR_FAST) && hd.getMonth() === months.AV) edges.push('end')
  if (has(hd.next(), flags.MAJOR_FAST)) edges.push('majorStart')
  return edges
}

/** Rounding of each fast edge: the starts are deadlines (round down, earlier), the end a nightfall (round up, later). */
export const FAST_EDGE_ROUNDING: Readonly<Record<FastEdge, Rounding>> = { minorStart: 'down', majorStart: 'down', end: 'up' }

function printEdge(edge: FastEdge, zmanim: DayTimedZmanim, name: ZmanName, tzid: string): string | null {
  const z = zmanim[name]
  return z ? formatTime(z.time.getTime(), FAST_EDGE_ROUNDING[edge], tzid) : null
}

function edgeSign(edge: FastEdge, zmanim: DayTimedZmanim, name: ZmanName): RoundSign {
  const z = zmanim[name]
  return z ? roundSign(z.time.getTime(), FAST_EDGE_ROUNDING[edge]) : null
}

/** Which way a fast edge's printed minute was rounded (null until the preset is loaded). */
export function fastSign(edge: FastEdge, zmanim: DayTimedZmanim, primary: PrimaryGroups | null): RoundSign {
  return primary ? edgeSign(edge, zmanim, fastLine(edge, primary)) : null
}

/** The line a fast edge follows under a preset. */
export function fastLine(edge: FastEdge, primary: PrimaryGroups): ZmanName {
  if (edge === 'minorStart') return primary.alot ?? DEFAULT_FAST_LINES.alot
  if (edge === 'majorStart') return DEFAULT_FAST_LINES.sunset
  return primary.tzeit && !BY_MINUTES.has(primary.tzeit) ? primary.tzeit : DEFAULT_FAST_LINES.tzeit
}

/** The printed time of a fast edge on this day (null until the preset is loaded, or where there is no such time). */
export function fastTime(edge: FastEdge, zmanim: DayTimedZmanim, primary: PrimaryGroups | null, tzid: string): string | null {
  return primary ? printEdge(edge, zmanim, fastLine(edge, primary), tzid) : null
}
