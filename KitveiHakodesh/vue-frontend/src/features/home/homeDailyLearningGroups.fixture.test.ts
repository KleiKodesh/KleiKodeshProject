import { writeFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

/**
 * Fixture for the C# parity rig `--daily-learning-parity` (KitveiHakodeshService.Tests,
 * DailyLearningParity.cs): the EXACT book-name groups the home page sends to findBooksByName,
 * produced by the real item code (homeDailyLearningItems.ts + hebcal) for every day of a range.
 * Runs only when DAILY_LEARNING_GROUPS_OUT is set (CI); a normal `npm test` skips it.
 *
 *   DAILY_LEARNING_GROUPS_OUT=groups.json [DAILY_LEARNING_FROM=2020-01-01] [DAILY_LEARNING_TO=2030-12-31]
 *   npx vitest run --config vitest.config.ts src/features/home/homeDailyLearningGroups.fixture.test.ts
 *
 * Output: { from, to, days, items: [{ cycle, books: [{ title, section? }], days, firstDate }], perDay } -
 * one item per distinct (cycle, group), with how many days sent it; perDay[d] = the item indexes
 * day d sends, in page order (the page looks them all up in ONE findBooksByName call).
 */

vi.mock('@/i18n', () => ({ t: (key: string) => key }))

const out = process.env.DAILY_LEARNING_GROUPS_OUT

describe('daily-learning name groups fixture', () => {
  it.skipIf(!out)('writes every cycle\'s name groups for every day of the range', async () => {
    const { computeHomeDailyLearningItems } = await import('./homeDailyLearningItems')
    const from = new Date(`${process.env.DAILY_LEARNING_FROM ?? '2020-01-01'}T12:00:00`)
    const to = new Date(`${process.env.DAILY_LEARNING_TO ?? '2030-12-31'}T12:00:00`)
    const perDay: number[][] = []
    const indexOf = new Map<string, number>()
    const groups = new Map<string, { cycle: string; books: Array<{ title: string; section?: string }>; days: number; firstDate: string }>()
    const perCycleDays = new Map<string, number>()
    let days = 0
    for (const day = new Date(from); day <= to; day.setDate(day.getDate() + 1)) {
      days++
      const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
      const today: number[] = []
      perDay.push(today)
      for (const item of await computeHomeDailyLearningItems(new Date(day))) {
        perCycleDays.set(item.key, (perCycleDays.get(item.key) ?? 0) + 1)
        const books = item.target.books.map((b) => (b.section ? { title: b.title, section: b.section } : { title: b.title }))
        const id = `${item.key}\u0000${JSON.stringify(books)}`
        const known = groups.get(id)
        if (known) known.days++
        else {
          indexOf.set(id, groups.size)
          groups.set(id, { cycle: item.key, books, days: 1, firstDate: date })
        }
        today.push(indexOf.get(id)!)
      }
      if (days % 365 === 0) console.log(`fixture: ${date}, ${days} days, ${groups.size} distinct groups`)
    }
    writeFileSync(out!, JSON.stringify({ from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10), days, items: [...groups.values()], perDay }), 'utf8')
    for (const [cycle, n] of [...perCycleDays].sort()) console.log(`fixture: cycle ${cycle}: ${n} day-items`)
    console.log(`fixture: ${days} days, ${groups.size} distinct groups -> ${out}`)
    expect(groups.size).toBeGreaterThan(0)
  }, 30 * 60_000)
})
