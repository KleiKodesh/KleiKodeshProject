// A day's special times (candle lighting, end of Shabbat, a fast, erev Pesach, kiddush levana) stand in the
// zmanim list at their own time, not above it.
import type { ZmanName } from 'kleikodesh-zmanim'
import type { RoundSign } from './zmanRounding'

/** One special time of a day. */
export interface DayEventTime {
  key: string
  label: string
  /** Printed; null where the sun never reaches it that day. */
  time: string | null
  sign: RoundSign
  /** Its instant; null when it has none. */
  ms: number | null
  /** The library line it is, when it is one. */
  zman?: ZmanName
  /** Shown in the day's own row of the week too, not only among its zmanim. */
  main?: boolean
}

/**
 * `lines` in their own order with every event right before the first line that is later than it, else at the end
 * (an event without a time goes first). The lines keep the library's order: variants stay beside their siblings.
 */
export function inTimeSlots<T extends { ms: number | null }>(lines: readonly T[], events: readonly T[]): T[] {
  const slots: T[][] = Array.from({ length: lines.length + 1 }, () => [])
  const sorted = [...events].sort((a, b) => (a.ms ?? 0) - (b.ms ?? 0))
  for (const e of sorted) {
    const later = lines.findIndex((l) => l.ms !== null && e.ms !== null && l.ms > e.ms)
    const slot = e.ms === null ? 0 : later < 0 ? lines.length : later
    slots[slot]!.push(e)
  }
  return [...slots[0]!, ...lines.flatMap((l, i) => [l, ...slots[i + 1]!])]
}
