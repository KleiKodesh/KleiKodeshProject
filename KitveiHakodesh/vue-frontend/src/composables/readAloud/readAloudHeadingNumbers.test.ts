// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { withSpelledHeadingNumbers } from './readAloudHeadingNumbers'
import { readAloudTextOfLine, readAloudTextOfPlain } from './readAloudSkip'

// the letter names are spoken pointed (LETTER_NAMES: the voice must not guess the vowels); compared without the points
const unpointed = (s: string) => s.replace(/[\u0591-\u05C7]/g, '')
const spoken = (s: string, heading = true) => unpointed(withSpelledHeadingNumbers(readAloudTextOfPlain(s, null), heading).spoken)

describe('withSpelledHeadingNumbers', () => {
  it('spells the number after a known label', () => {
    expect(spoken('פרק ג')).toBe('פרק גימל')
    expect(spoken('סימן י"ב')).toBe('סימן יוד בית')
    expect(spoken('פרק ג פסוק א')).toBe('פרק גימל פסוק אלף')
    expect(spoken('סימן, טו')).toBe('סימן, טית וו')
    expect(spoken("דף ב'")).toBe('דף בית')
  })
  it('speaks the letter names pointed (LETTER_NAMES), exactly', () => {
    expect(withSpelledHeadingNumbers(readAloudTextOfPlain('פרק ג', null), true).spoken).toBe('פרק גִּימֶל')
    expect(withSpelledHeadingNumbers(readAloudTextOfPlain('סימן י"ב', null), true).spoken).toBe('סימן יוֹד בֵּית')
  })
  it('leaves words and other lines alone', () => {
    expect(spoken('פרק שירה')).toBe('פרק שירה')
    expect(spoken('הלכות שבת פרק ג')).toBe('הלכות שבת פרק ג')
    expect(spoken('ומשה היה רועה', false)).toBe('ומשה היה רועה')
    expect(spoken('פרק ג', false)).toBe('פרק גימל')
  })
  it('reads the heading tag and keeps the map to the shown text', () => {
    const t = readAloudTextOfLine('<h2>פרק ג</h2>', null)
    expect(t.heading).toBe(true)
    const out = withSpelledHeadingNumbers(t, true)
    expect(unpointed(out.spoken)).toBe('פרק גימל')
    expect(out.toFull[out.spoken.length - 1]).toBe(4)
  })
})
