import { describe, it, expect } from 'vitest'
import { annotationRangeText, annotationOffsetLength } from './useBookViewLineRenderer'

describe('annotationRangeText', () => {
  it('cuts the range in the annotation offset space', () => {
    const content = '<b>שלום</b> &amp; עולם'
    expect(annotationRangeText(content, 0, 4)).toBe('שלום')
    expect(annotationRangeText(content, 5, 6)).toBe('&')
    expect(annotationRangeText(content, 7, 11)).toBe('עולם')
  })
  it('keeps diacritics without counting them', () => {
    const content = 'בְּרֵאשִׁית בָּרָא'
    const whole = annotationOffsetLength(content)
    expect(annotationRangeText(content, 0, whole)).toBe(content)
    expect(annotationRangeText(content, 0, 6)).toBe('בְּרֵאשִׁית')
  })
})
