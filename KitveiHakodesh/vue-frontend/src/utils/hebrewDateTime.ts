import { HDate } from '@hebcal/hdate'

/**
 * A date as the app shows it: the Hebrew date in letters (כ"ח כסלו תשפ"ז), then the time
 * (14:05) unless `withTime` is false. The ONE formatter for note dates - book view notes, the
 * PDF side bar comments tab and the PDF viewer's note popups - so they all read alike.
 */
export function formatHebrewDateTime(date: Date, withTime = true): string {
  const hebrew = new HDate(date).renderGematriya(true)
  if (!withTime) return hebrew
  return `${hebrew}, ${date.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`
}

// Lists re-render rows often and many files share a day: one text per day.
const dayTexts = new Map<number, string>()

/** A file's modified date (Unix ms) as the Hebrew date in letters, no time; '' when unknown. */
export function formatHebrewDay(unixMs: number | undefined): string {
  if (!unixMs) return ''
  const date = new Date(unixMs)
  const dayKey = date.getFullYear() * 10000 + date.getMonth() * 100 + date.getDate()
  let text = dayTexts.get(dayKey)
  if (text === undefined) {
    text = formatHebrewDateTime(date, false)
    dayTexts.set(dayKey, text)
  }
  return text
}
