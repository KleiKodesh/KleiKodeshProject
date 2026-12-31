import { describe, expect, it, vi } from 'vitest'

vi.mock('@/composables/detachedWindow/hostWindow', () => ({ onNextHostFrame: () => {} }))
import { dimThemeText, getAllThemes, TEXT_BRIGHTNESS_DEFAULT, TEXT_BRIGHTNESS_MIN, TEXT_MIN_CONTRAST } from './themes'
import { contrastRatio } from './themeColorUtils'
import type { ThemeColors } from './themeTypes'

const themes = Object.entries(getAllThemes())
const dark = themes.filter(([, t]) => t.isDark)
const worst = (c: ThemeColors, text: string) =>
  Math.min(...[c.bgPrimary, c.bgSecondary, c.bgTertiary ?? c.bgPrimary].map((bg) => contrastRatio(text, bg)))

describe('text brightness of dark themes', () => {
  it('measures contrast as WCAG does', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2)
  })

  it('leaves light themes, and every theme at the default, as they are', () => {
    for (const [, t] of themes) expect(dimThemeText(t, TEXT_BRIGHTNESS_DEFAULT)).toBe(t)
    for (const [, t] of themes) if (!t.isDark) expect(dimThemeText(t, TEXT_BRIGHTNESS_MIN)).toBe(t)
  })

  it('never takes text under the minimum contrast; text already under it stays', () => {
    for (const [key, t] of dark) {
      const dimmed = dimThemeText(t, TEXT_BRIGHTNESS_MIN)
      for (const part of ['ui', 'reading'] as const)
        for (const text of ['textPrimary', 'textSecondary'] as const) {
          const before = worst(t[part], t[part][text])
          const after = worst(t[part], dimmed[part][text])
          if (before <= TEXT_MIN_CONTRAST) expect(dimmed[part][text], key).toBe(t[part][text])
          else {
            expect(after, key).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
            expect(after, key).toBeLessThan(TEXT_MIN_CONTRAST + 0.2)
          }
        }
    }
  })

  it('dims step by step, and changes nothing but the text', () => {
    for (const [key, t] of dark) {
      let last = worst(t.ui, t.ui.textPrimary)
      for (const b of [75, 50, 25, 0]) {
        const d = dimThemeText(t, b)
        const now = worst(d.ui, d.ui.textPrimary)
        expect(now, key).toBeLessThanOrEqual(last)
        last = now
        const { textPrimary, textSecondary } = t.ui
        expect({ ...d.ui, textPrimary, textSecondary }).toEqual(t.ui)
      }
    }
  })
})
