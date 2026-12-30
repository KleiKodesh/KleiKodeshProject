import { describe, expect, it } from 'vitest'
import { readSpelledNumber } from './hebrewSpelledNumber'

const M = ['', 'אחד', 'שנים', 'שלשה', 'ארבעה', 'חמשה', 'ששה', 'שבעה', 'שמונה', 'תשעה', 'עשרה']
const F = ['', 'אחת', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש', 'שבע', 'שמונה', 'תשע', 'עשר']
const TENS = ['', '', 'עשרים', 'שלשים', 'ארבעים', 'חמשים', 'ששים', 'שבעים', 'שמונים', 'תשעים']
const HUNDREDS = ['', 'מאה', 'מאתים', ...F.slice(3, 10).map((u) => `${u} מאות`)]

function below100(n: number, units: string[], unitFirst: boolean): string {
  if (n <= 10) return units[n]!
  if (n < 20) return `${units[n - 10]} ${units[10]}`
  const [ten, unit] = [TENS[Math.floor(n / 10)]!, units[n % 10]!]
  return !unit ? ten : unitFirst ? `${unit} ו${ten}` : `${ten} ו${unit}`
}

describe('readSpelledNumber', () => {
  it('reads every number from 1 to 999, masculine and feminine, in either order', () => {
    const wrong: string[] = []
    for (const units of [M, F])
      for (const unitFirst of [false, true])
        for (let n = 1; n <= 999; n++) {
          const rest = below100(n % 100, units, unitFirst)
          const text = [HUNDREDS[Math.floor(n / 100)], rest && (n > 100 ? `ו${rest}` : rest)].filter(Boolean).join(' ')
          const read = readSpelledNumber([...text.split(' '), 'שבת'].slice(0, 5))
          if (read?.value !== n || read.text !== text) wrong.push(`${n} ${text}: ${read?.value} ${read?.text}`)
        }
    expect(wrong).toEqual([])
  })

  it('leaves other words alone', () => {
    for (const text of ['שבת', 'מלבן', 'תשובה', 'מאות']) expect(readSpelledNumber([text, 'שבת'])).toBeNull()
    expect(readSpelledNumber(['מאה', 'שבת'])?.text).toBe('מאה')
  })
})
