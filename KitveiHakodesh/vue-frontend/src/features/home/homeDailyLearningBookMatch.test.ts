import { describe, it, expect } from 'vitest'
import { normalizeHeadingText } from './homeDailyLearningBookMatch'

// Book and TOC matching moved to Core: KitveiHakodeshService.Tests --daily-learning-toc.
describe('normalizeHeadingText', () => {
  it('maqaf becomes a space, niqqud and geresh go', () => {
    expect(normalizeHeadingText('לֶךְ־לְךָ')).toBe('לך לך')
    expect(normalizeHeadingText('דף ע״ב:')).toBe('דף עב:')
  })
})
